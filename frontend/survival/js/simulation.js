// 十万策略淘汰引擎（模拟演示模式）
// 每个策略拥有独立状态；死亡不可复活；所有统计数字均来自本引擎
import { CONFIG } from './config.js';
import { MONTHS, START_YEAR, generateMarket, mulberry32, gaussian, monthToYearMonth } from './market.js';

export const DEATH_CAUSES = [
  'MAX DRAWDOWN BREACH',
  'EQUITY BELOW LIQUIDATION',
  'LOSS STREAK LIMIT',
  'RISK LIMIT VIOLATED'
];

export const CAUSE_DD = 0;
export const CAUSE_LIQ = 1;
export const CAUSE_STREAK = 2;
export const CAUSE_RISK = 3;

// 策略在三维矩阵中的初始坐标
export function strategyPosition(i, out) {
  const g = CONFIG.grid;
  const ix = i % g.nx;
  const iy = Math.floor(i / g.nx) % g.ny;
  const iz = Math.floor(i / (g.nx * g.ny)) % g.nz;
  out.x = (ix - (g.nx - 1) / 2) * g.sx;
  out.y = (iy - (g.ny - 1) / 2) * g.sy;
  out.z = (iz - (g.nz - 1) / 2) * g.sz;
  return out;
}

export function strategyType(i) {
  const g = CONFIG.grid;
  const ix = i % g.nx;
  const colsPerType = g.nx / CONFIG.types.length;
  return Math.min(CONFIG.types.length - 1, Math.floor(ix / colsPerType));
}

export class StrategySimulation {
  constructor(seed = CONFIG.seed) {
    this.seed = seed;
    this.market = generateMarket(seed);
    this.N = CONFIG.total;
    const N = this.N;
    const rng = mulberry32(seed ^ 0x51ed270b);

    this.equity = new Float32Array(N);
    this.peak = new Float32Array(N);
    this.dd = new Float32Array(N);
    this.maxDD = new Float32Array(N);
    this.limit = new Float32Array(N);
    this.leverage = new Float32Array(N);
    this.beta = new Float32Array(N);
    this.idio = new Float32Array(N);
    this.cost = new Float32Array(N);
    this.heat = new Float32Array(N); // 0..1+ 风险热度，供着色器使用
    this.type = new Uint8Array(N);
    this.alive = new Uint8Array(N);
    this.deathMonth = new Int16Array(N);
    this.deathCause = new Uint8Array(N);
    this.streak = new Uint8Array(N);
    this.loads = new Float32Array(N * 6); // growth trend liq rates vol

    const heroIndex = Math.max(0, Math.min(N - 1, CONFIG.sim.heroId - 1));

    for (let i = 0; i < N; i++) {
      const t = strategyType(i);
      const T = CONFIG.types[t];
      this.type[i] = t;
      this.equity[i] = 1;
      this.peak[i] = 1;
      this.alive[i] = 1;
      this.deathMonth[i] = -1;
      this.deathCause[i] = 0;

      const lev = 0.70 + Math.pow(rng(), 1.3) * 1.8;
      this.leverage[i] = lev;
      this.beta[i] = T.beta * (0.8 + rng() * 0.42);
      this.limit[i] = CONFIG.sim.ddLimitMin + Math.pow(rng(), 1.1) * (CONFIG.sim.ddLimitMax - CONFIG.sim.ddLimitMin);
      this.idio[i] = 0.004 + rng() * 0.009;
      this.cost[i] = 0.0005 + rng() * 0.0018;
      const o = i * 6;
      this.loads[o] = T.growth * (0.72 + rng() * 0.58);
      this.loads[o + 1] = T.trend * (0.72 + rng() * 0.58);
      this.loads[o + 2] = T.liq * (0.72 + rng() * 0.58);
      this.loads[o + 3] = T.rates * (0.72 + rng() * 0.58);
      this.loads[o + 4] = T.vol * (0.72 + rng() * 0.58);
      this.loads[o + 5] = T.alpha * (0.7 + rng() * 0.65);
    }

    // 叙事主角 #42871：低杠杆、高风控的稳健策略，穿越多轮危机并在 2022 年倒下
    {
      const h = heroIndex;
      const o = h * 6;
      this.type[h] = 7;
      this.leverage[h] = 1.0;
      this.beta[h] = 0.26;
      this.limit[h] = 0.42;
      this.idio[h] = 0.0042;
      this.cost[h] = 0.001;
      this.loads[o] = 0.15;
      this.loads[o + 1] = 0.12;
      this.loads[o + 2] = 0.12;
      this.loads[o + 3] = 0.50;
      this.loads[o + 4] = 0.04;
      this.loads[o + 5] = 0.0062;
    }

    this.processed = 0;
    this.aliveCount = N;
    this.eliminated = 0;
    this.deaths = [];
    this.survivalHistory = new Float32Array(MONTHS + 1);
    this.survivalHistory[0] = 1;
    this.simRng = mulberry32(seed ^ 0x77aa11bb);
    this.lastMonthDeaths = new Int32Array(MONTHS);
    this.heroIndex = heroIndex;
    this.featuredIndex = -1;
    this.totalDeathsSeen = 0;
  }

  get currentMonth() {
    return this.processed;
  }

  get currentYear() {
    return this.processed === 0 ? START_YEAR : START_YEAR + Math.floor((this.processed - 1) / 12);
  }

  // 推进一个月，返回本月死亡索引数组（复用数组）
  stepNext() {
    if (this.processed >= MONTHS) return this.deaths;
    const m = this.processed;
    const F = this.market.factors;
    const mkt = F.mkt[m];
    const growth = F.growth[m];
    const trend = F.trend[m];
    const liq = F.liq[m];
    const rates = F.rates[m];
    const volF = F.vol[m];
    const rng = this.simRng;
    const deaths = this.deaths;
    deaths.length = 0;

    const N = this.N;
    const eq = this.equity;
    const peak = this.peak;
    const ddArr = this.dd;
    const maxDD = this.maxDD;
    const limit = this.limit;
    const levArr = this.leverage;
    const betaArr = this.beta;
    const idio = this.idio;
    const cost = this.cost;
    const heat = this.heat;
    const type = this.type;
    const alive = this.alive;
    const deathMonth = this.deathMonth;
    const deathCause = this.deathCause;
    const streak = this.streak;
    const loads = this.loads;
    const liqThreshold = CONFIG.sim.liquidation;
    const streakLimit = CONFIG.sim.streakLimit;
    let aliveCount = this.aliveCount;

    for (let i = 0; i < N; i++) {
      if (alive[i] === 0) continue;
      const t = type[i];
      const T = CONFIG.types[t];
      const o = i * 6;
      const lev = levArr[i];
      const f =
        loads[o + 5] +
        betaArr[i] * mkt +
        loads[o] * growth +
        loads[o + 1] * trend +
        loads[o + 2] * liq +
        loads[o + 3] * rates +
        loads[o + 4] * volF;
      const r = lev * f + (0.6 * lev + 0.4) * idio[i] * gaussian(rng) - cost[i];
      let e = eq[i] * (1 + r);
      if (e < 0.001) e = 0.001;
      eq[i] = e;
      if (e > peak[i]) peak[i] = e;
      const dd = 1 - e / peak[i];
      ddArr[i] = dd;
      if (dd > maxDD[i]) maxDD[i] = dd;

      let dead = 0;
      let cause = 0;
      if (dd > limit[i]) { dead = 1; cause = CAUSE_DD; }
      else if (e <= liqThreshold) { dead = 1; cause = CAUSE_LIQ; }
      else if (r < 0) {
        streak[i]++;
        if (streak[i] > streakLimit) { dead = 1; cause = CAUSE_STREAK; }
      } else {
        streak[i] = 0;
      }

      if (dead) {
        alive[i] = 0;
        heat[i] = 2;
        deathMonth[i] = m;
        deathCause[i] = cause;
        deaths.push(i);
        aliveCount--;
      } else {
        heat[i] = Math.min(1.6, dd / limit[i]);
      }
    }

    this.aliveCount = aliveCount;
    this.eliminated = N - aliveCount;
    this.processed = m + 1;
    this.lastMonthDeaths[m] = deaths.length;
    this.totalDeathsSeen += deaths.length;
    this.survivalHistory[this.processed] = aliveCount / N;
    return deaths;
  }

  stepTo(targetMonth) {
    let n = 0;
    while (this.processed < targetMonth) {
      this.stepNext();
      n++;
    }
    return n;
  }

  getSurvivors(out = []) {
    out.length = 0;
    const alive = this.alive;
    for (let i = 0; i < this.N; i++) if (alive[i]) out.push(i);
    return out;
  }

  // 选取一名表现优异的存活策略用于微距镜头（优先叙事主角 #42871）
  pickFeatured() {
    const alive = this.alive;
    if (this.heroIndex >= 0 && alive[this.heroIndex]) {
      this.featuredIndex = this.heroIndex;
      return this.featuredIndex;
    }
    let best = -1;
    let bestScore = -1e9;
    const off = 137;
    for (let k = 0; k < 4000; k++) {
      const i = (k * 7919 + off) % this.N;
      if (!alive[i]) continue;
      const eq = this.equity[i];
      const dd = this.dd[i];
      const score = eq * (1 - dd * 1.5) + (this.type[i] === 3 ? 0.15 : 0);
      if (score > bestScore && this.equity[i] > 1.05) {
        bestScore = score;
        best = i;
      }
    }
    if (best < 0) {
      for (let i = 0; i < this.N; i++) if (alive[i]) { best = i; break; }
    }
    this.featuredIndex = best;
    return best;
  }

  annualizedReturn(i) {
    const months = Math.max(1, this.processed);
    const e = Math.max(0.001, this.equity[i]);
    return Math.pow(e, 12 / months) - 1;
  }

  strategyVol(i) {
    return this.idio[i] * (0.6 * this.leverage[i] + 0.4) * Math.sqrt(12);
  }

  getStrategyInfo(i) {
    if (i < 0 || i >= this.N) return null;
    const t = this.type[i];
    const alive = this.alive[i] === 1;
    const dm = this.deathMonth[i];
    return {
      index: i,
      id: i + 1,
      typeIndex: t,
      typeName: CONFIG.types[t].name,
      typeEn: CONFIG.types[t].en,
      alive,
      equity: this.equity[i],
      peak: this.peak[i],
      dd: this.dd[i],
      maxDD: this.maxDD[i],
      limit: this.limit[i],
      leverage: this.leverage[i],
      beta: this.beta[i],
      annReturn: this.annualizedReturn(i),
      annVol: this.strategyVol(i),
      heat: this.heat[i],
      deathMonth: dm,
      deathYear: dm >= 0 ? monthToYearMonth(dm).year : -1,
      deathCause: DEATH_CAUSES[this.deathCause[i]]
    };
  }

  getStats() {
    const y = this.currentYear;
    return {
      total: this.N,
      alive: this.aliveCount,
      eliminated: this.eliminated,
      extinction: this.eliminated / this.N,
      month: this.processed,
      year: y,
      ddLimitMin: CONFIG.sim.ddLimitMin,
      ddLimitMax: CONFIG.sim.ddLimitMax
    };
  }
}

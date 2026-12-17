// 确定性合成金融市场：2000-01 至 2025-12，共 312 个月
// 仅用于电影演示模式，不代表任何真实历史行情或真实回测
import { CONFIG } from './config.js';

export const MONTHS = CONFIG.sim.months;
export const START_YEAR = CONFIG.sim.startYear;

export function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(rng) {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

export const FACTOR_KEYS = ['mkt', 'growth', 'trend', 'liq', 'rates', 'vol'];

// 平静期 / 修复期的因子漂移与波动（月度）
const PHASES = {
  normal: {
    mkt: [0.0058, 0.017], growth: [0.0032, 0.011], trend: [0.0016, 0.011],
    liq: [0.0010, 0.007], rates: [0.0005, 0.006], vol: [-0.0050, 0.011]
  },
  rebound: {
    mkt: [0.0165, 0.020], growth: [0.0068, 0.013], trend: [0.0045, 0.014],
    liq: [0.0026, 0.009], rates: [0.0008, 0.006], vol: [-0.0070, 0.013]
  },
  // 危机窗口内非主因子的背景参数（主因子由 CRISIS 数组精确驱动）
  crisis: {
    mkt: [0, 0.012], growth: [0, 0.012], trend: [0, 0.014],
    liq: [0, 0.009], rates: [0, 0.007], vol: [0, 0.012]
  }
};

// 生成一条线性的冲击路径：前 crashLen 个月从 a→b，之后从 c 缓慢修复到 d
function ramp(len, crashLen, a, b, c, d) {
  const out = [];
  for (let i = 0; i < len; i++) {
    if (i < crashLen) {
      const k = crashLen <= 1 ? 0 : i / (crashLen - 1);
      out.push(a + (b - a) * k);
    } else {
      const k = len - crashLen <= 1 ? 0 : (i - crashLen) / (len - crashLen - 1);
      out.push(c + (d - c) * k);
    }
  }
  return out;
}

function scale(arr, k) {
  return arr.map((v) => v * k);
}

// 六次危机的核心因子路径（长度与事件月份区间一致，可复现）
function buildCrisisPaths() {
  const P = {};
  // 2000 互联网泡沫：成长股崩塌 → 缓慢修复
  const dcMkt = ramp(32, 16, -0.006, -0.021, 0.016, 0.024);
  P.dotcom = {
    mkt: dcMkt,
    growth: scale(dcMkt, 1.25),
    trend: scale(dcMkt, 1.0),
    liq: scale(dcMkt, 0.25),
    vol: scale(dcMkt, -0.3),
    rates: ramp(32, 16, 0.001, 0.003, 0.001, 0.001)
  };
  // 2008 全球金融危机：流动性枯竭 + 系统性下跌
  const gMkt = ramp(14, 10, -0.015, -0.04, 0.018, 0.026);
  P.gfc = {
    mkt: gMkt,
    growth: scale(gMkt, 0.6),
    trend: scale(gMkt, 0.45),
    liq: ramp(14, 10, -0.024, -0.046, 0.017, 0.024),
    vol: ramp(14, 10, 0.035, 0.05, -0.015, -0.02),
    rates: ramp(14, 10, -0.003, -0.006, -0.002, -0.001)
  };
  // 2015 A股异常波动：趋势因子踩踏
  const c15Trend = ramp(9, 6, -0.10, -0.145, 0.025, 0.035);
  P.crash2015 = {
    mkt: ramp(9, 6, -0.05, -0.08, 0.03, 0.04),
    growth: ramp(9, 6, -0.035, -0.05, 0.014, 0.02),
    trend: c15Trend,
    liq: ramp(9, 6, -0.038, -0.065, 0.018, 0.026),
    vol: ramp(9, 6, 0.06, 0.085, -0.02, -0.03),
    rates: ramp(9, 6, -0.004, -0.007, 0.0, 0.0)
  };
  // 2018 全球下行：缓慢侵蚀
  const b18 = ramp(12, 10, -0.042, -0.065, -0.012, 0.015);
  P.bear2018 = {
    mkt: b18,
    growth: scale(b18, 0.6),
    trend: scale(b18, 0.45),
    liq: scale(b18, 0.5),
    vol: ramp(12, 10, 0.018, 0.024, 0.006, 0.0),
    rates: ramp(12, 10, -0.004, -0.006, -0.002, 0.0)
  };
  // 2020 全球市场熔断：五个月连续脉冲
  const shocks = [-0.12, -0.21, -0.185, -0.135, -0.09];
  P.crash2020 = {
    mkt: shocks,
    growth: scale(shocks, 0.4),
    trend: scale(shocks, 0.3),
    liq: [-0.10, -0.13, -0.12, -0.09, -0.055],
    vol: [0.07, 0.10, 0.095, 0.08, 0.065],
    rates: [-0.01, -0.014, -0.01, -0.007, -0.005]
  };
  // 2022 全球加息周期：贴现率高压收缩
  P.hike2022 = {
    mkt: ramp(11, 9, -0.017, -0.034, 0.006, 0.012),
    growth: ramp(11, 9, -0.024, -0.046, 0.006, 0.01),
    trend: ramp(11, 9, -0.015, -0.028, 0.0, 0.006),
    liq: ramp(11, 9, -0.017, -0.032, 0.0, 0.005),
    vol: ramp(11, 9, 0.019, 0.031, 0.0, -0.005),
    rates: ramp(11, 9, -0.055, -0.135, -0.03, -0.025)
  };
  return P;
}

// 每个月份对应的市场阶段
export function phaseOfMonth(m) {
  const ev = CONFIG.events;
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    if (m >= e.monthStart && m <= e.monthEnd) {
      if (e.id === 'dotcom') return 'dotcom';
      if (e.id === 'gfc') return 'gfc';
      if (e.id === 'crash2015') return 'crash2015';
      if (e.id === 'bear2018') return 'bear2018';
      if (e.id === 'crash2020') return 'crash2020';
      if (e.id === 'hike2022') return 'hike2022';
    }
  }
  // 危机后的修复阶段
  if (m > 33 && m <= 48) return 'rebound';
  if (m > 110 && m <= 121) return 'rebound';
  if (m > 193 && m <= 205) return 'rebound';
  if (m > 245 && m <= 258) return 'rebound';
  return 'normal';
}

// 生成完整市场序列
export function generateMarket(seed = CONFIG.seed) {
  const rng = mulberry32(seed ^ 0x9e3779b9);
  const factors = {};
  for (const k of FACTOR_KEYS) factors[k] = new Float32Array(MONTHS);

  for (let m = 0; m < MONTHS; m++) {
    const ph = phaseOfMonth(m);
    const p = PHASES[ph] || PHASES.crisis;
    for (const k of FACTOR_KEYS) {
      const [drift, vol] = p[k];
      factors[k][m] = drift + vol * gaussian(rng);
    }
  }

  // 用核心路径覆盖危机窗口（叠加少量噪声以保持个体差异）
  const paths = buildCrisisPaths();
  for (const e of CONFIG.events) {
    const path = paths[e.id];
    if (!path) continue;
    const len = e.monthEnd - e.monthStart + 1;
    for (let i = 0; i < len; i++) {
      const m = e.monthStart + i;
      if (m >= MONTHS) break;
      for (const k of FACTOR_KEYS) {
        const base = path[k] ? path[k][Math.min(i, path[k].length - 1)] : 0;
        const noise = k === 'mkt' || k === 'liq' ? 0.35 : 0.5;
        const amp = Math.abs(base) * noise + 0.004;
        factors[k][m] = base + amp * gaussian(rng);
      }
    }
  }

  // 钳制极端值
  for (let m = 0; m < MONTHS; m++) {
    factors.mkt[m] = Math.max(-0.22, Math.min(0.16, factors.mkt[m]));
    factors.liq[m] = Math.max(-0.16, Math.min(0.10, factors.liq[m]));
  }

  const index = new Float32Array(MONTHS + 1);
  index[0] = CONFIG.chart.marketBase;
  for (let m = 0; m < MONTHS; m++) {
    index[m + 1] = index[m] * (1 + factors.mkt[m]);
  }

  return { months: MONTHS, factors, index, phaseOfMonth };
}

export function monthToYear(m) {
  return START_YEAR + Math.floor(Math.max(0, m) / 12);
}

export function monthToYearMonth(m) {
  const mm = Math.max(0, Math.min(MONTHS - 1, Math.floor(m)));
  return { year: START_YEAR + Math.floor(mm / 12), month: mm % 12 };
}

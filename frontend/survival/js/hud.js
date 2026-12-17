// HUD：存活数字、残影、危机提示、微距卡、字幕、事件条
import { CONFIG } from './config.js';
import { subtitleAt, isMacro } from './timeline.js';

const $ = id => document.getElementById(id);
const fmt = n => Math.max(0, Math.round(n)).toLocaleString('en-US');

export class HUD {
  constructor(sim, audio = null) {
    this.sim = sim;
    this.audio = audio;
    this.deltas = [];
    this.count = $('count');
    this.ghost = $('count-ghost');
    this.deltaLayer = $('delta-layer');
    this.elim = $('m-elim');
    this.extinct = $('m-extinct');
    this.ddlimit = $('m-ddlimit');
    this.mode = $('m-mode');
    this.year = $('year');
    this.eventBox = $('event-box');
    this.eventTitle = $('event-title');
    this.eventZh = $('event-zh');
    this.macroCard = $('macro-card');
    this.macroId = $('macro-id');
    this.macroStatus = $('macro-status');
    this.macroType = $('macro-type');
    this.macroEquity = $('macro-equity');
    this.macroDd = $('macro-dd');
    this.macroVol = $('macro-vol');
    this.macroAnn = $('macro-ann');
    this.macroBar = $('macro-bar-fill');
    this.elimTag = $('eliminated-tag');
    this.elimSub = $('elim-sub');
    this.subBox = $('subtitles');
    this.subZh = $('sub-zh');
    this.subEn = $('sub-en');

    $('brand-name').textContent = CONFIG.software.name;
    $('brand-cn').textContent = CONFIG.software.cnName;
    $('start-name').textContent = CONFIG.software.name;

    this.reset();
  }

  reset() {
    this.display = CONFIG.total;
    this.ghostVal = CONFIG.total;
    this.ghostHold = 0;
    this.dangerTimer = 0;
    this.gold = false;
    this.lastEventId = null;
    this.lastSub = -2;
    this.lastGhostText = '';
    this.deltas.length = 0;
    this.deltaLayer.innerHTML = '';
    this.subBox.classList.remove('show');
    this.eventBox.classList.add('hidden');
    this.macroCard.classList.add('hidden');
    this.elimTag.classList.add('hidden');
    this.count.classList.remove('danger', 'gold');
    this.count.textContent = fmt(CONFIG.total);
    this.ghost.textContent = fmt(CONFIG.total);
    this.elim.textContent = fmt(this.sim.eliminated);
    this.extinct.textContent = (this.sim.eliminated / this.sim.N * 100).toFixed(3) + '%';
    this.year.textContent = String(this.sim.currentYear);
    this.lastElim = this.sim.aliveCount;
    this.lastYear = this.sim.currentYear;
  }

  // 每次模拟月推进后调用：刷新淘汰统计并触发数字特效
  onStep(deathsThisMonth) {
    const sim = this.sim;
    if (sim.aliveCount !== this.lastElim) {
      this.lastElim = sim.aliveCount;
      this.elim.textContent = fmt(sim.eliminated);
      this.extinct.textContent = (sim.eliminated / sim.N * 100).toFixed(3) + '%';
    }
    const yr = sim.currentYear;
    if (yr !== this.lastYear) {
      this.lastYear = yr;
      this.year.textContent = String(yr);
    }
    if (deathsThisMonth > 0) {
      if (deathsThisMonth > 4000) this.ghostHold = 0.9;
      if (deathsThisMonth >= 240) {
        this.dangerTimer = deathsThisMonth > 4000 ? 1.8 : 1.0;
        this.count.classList.add('danger');
      }
      if (deathsThisMonth >= 300) this.spawnDelta(deathsThisMonth);
    }
  }

  spawnDelta(n) {
    while (this.deltas.length >= 4) {
      const old = this.deltas.shift();
      if (old.el.parentNode === this.deltaLayer) this.deltaLayer.removeChild(old.el);
    }
    const el = document.createElement('div');
    el.className = 'delta-float';
    el.textContent = '-' + fmt(n) + ' STRATEGIES';
    this.deltaLayer.appendChild(el);
    this.deltas.push({ el, age: 0 });
    if (this.audio) this.audio.digital();
  }

  update(t, dt, event) {
    const sim = this.sim;
    const target = sim.aliveCount;

    // 数字浮标完全由时间轴 dt 驱动回收，不依赖独立定时器
    for (let i = this.deltas.length - 1; i >= 0; i--) {
      const d = this.deltas[i];
      d.age += dt;
      if (d.age >= 2.0) {
        if (d.el.parentNode === this.deltaLayer) this.deltaLayer.removeChild(d.el);
        this.deltas.splice(i, 1);
      }
    }

    // 数字严格跟随引擎存活数；残影延迟回落
    this.display = target;
    this.count.textContent = fmt(this.display);
    if (this.ghostVal < target) this.ghostVal = target;
    if (this.ghostHold > 0) this.ghostHold -= dt;
    else if (this.ghostVal > target) this.ghostVal = Math.max(target, this.ghostVal - Math.max(1, (this.ghostVal - target) * dt * 6 + 40));
    const gt = fmt(this.ghostVal);
    if (gt !== this.lastGhostText) { this.lastGhostText = gt; this.ghost.textContent = gt; }

    if (this.dangerTimer > 0) {
      this.dangerTimer -= dt;
      if (this.dangerTimer <= 0) this.count.classList.remove('danger');
    }
    const gold = t >= 50.0;
    if (gold !== this.gold) {
      this.gold = gold;
      this.count.classList.toggle('gold', gold);
      if (gold) this.count.classList.remove('danger');
    }

    // 事件条
    const evId = event ? event.id : null;
    if (evId !== this.lastEventId) {
      this.lastEventId = evId;
      if (event) {
        this.eventTitle.textContent = event.title;
        this.eventZh.textContent = event.zh + ' · ' + event.year;
        this.eventBox.classList.remove('hidden');
        this.year.textContent = String(event.year);
      } else {
        this.eventBox.classList.add('hidden');
      }
    }

    // 微距卡
    const showMacro = isMacro(t);
    if (showMacro) {
      if (this.macroCard.classList.contains('hidden')) this.macroCard.classList.remove('hidden');
      const info = sim.getStrategyInfo(sim.heroIndex);
      this.macroId.textContent = 'STRATEGY #' + info.id;
      this.macroStatus.textContent = info.alive ? 'ALIVE' : 'ELIMINATED';
      this.macroType.textContent = info.typeEn + ' · ' + info.typeName;
      this.macroEquity.textContent = info.equity.toFixed(3);
      this.macroDd.textContent = (info.dd * 100).toFixed(1) + '%';
      this.macroVol.textContent = (info.annVol * 100).toFixed(1) + '%';
      this.macroAnn.textContent = (info.annReturn * 100).toFixed(1) + '%';
      const pct = Math.max(0, Math.min(100, info.dd / info.limit * 100));
      this.macroBar.style.width = pct.toFixed(1) + '%';
      this.macroBar.style.background = pct > 85 ? CONFIG.colors.red : (pct > 55 ? CONFIG.colors.orange : CONFIG.colors.ice);
    } else if (!this.macroCard.classList.contains('hidden')) {
      this.macroCard.classList.add('hidden');
    }

    // 2022 单颗粒子淘汰特写标签
    const showElim = t >= 45.95 && t <= 48.2;
    if (showElim) {
      if (this.elimTag.classList.contains('hidden')) {
        this.elimTag.classList.remove('hidden');
        const info = sim.getStrategyInfo(sim.heroIndex);
        this.elimSub.textContent = 'STRATEGY #' + info.id + ' · ' + (info.deathCause || 'MAX DRAWDOWN BREACH');
      }
    } else if (!this.elimTag.classList.contains('hidden')) {
      this.elimTag.classList.add('hidden');
    }

    // 字幕
    const si = subtitleAt(t);
    if (si !== this.lastSub) {
      this.lastSub = si;
      if (si >= 0) {
        const s = CONFIG.subtitles[si];
        this.subZh.textContent = s.zh;
        this.subEn.textContent = s.en;
        this.subBox.classList.add('show');
      } else {
        this.subBox.classList.remove('show');
      }
    }
  }
}

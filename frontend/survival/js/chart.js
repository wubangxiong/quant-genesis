// 底部行情图：高精度发光细线、扫描线、危机标记、时间游标
import { CONFIG } from './config.js';

export class ChartPanel {
  constructor(sim, market) {
    this.sim = sim;
    this.canvas = document.getElementById('chart');
    this.ctx = this.canvas.getContext('2d');
    this.title = document.getElementById('chart-title');
    this.btn = document.getElementById('chart-mode-btn');
    this.modes = CONFIG.chartModes;
    this.modeIdx = 0;
    this.w = 0; this.h = 0; this.dpr = 1;
    this.mkt = market.index;
    this.mktN = Math.max(1, this.mkt.length - 1);
    this.mn = 0; this.mx = 1;
    this.btn.addEventListener('click', () => this.toggleMode());
    this.applyLabels();
  }

  applyLabels() {
    const cur = this.modes[this.modeIdx];
    const next = this.modes[(this.modeIdx + 1) % this.modes.length];
    this.title.textContent = cur === 'MARKET' ? 'MARKET INDEX · 2000-2025' : 'SURVIVAL COUNT · 2000-2025';
    this.btn.textContent = next;
  }

  toggleMode() {
    this.modeIdx = (this.modeIdx + 1) % this.modes.length;
    this.applyLabels();
  }

  reset() {
    this.modeIdx = 0;
    this.applyLabels();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(10, Math.round(rect.width));
    this.h = Math.max(10, Math.round(rect.height));
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < this.mkt.length; i++) {
      const v = this.mkt[i];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    this.mn = mn; this.mx = mx;
  }

  // 当前模式下的归一化数值 0..1
  valueAt(m) {
    const total = CONFIG.sim.months;
    const f = Math.max(0, Math.min(1, m / total));
    if (this.modeIdx === 0) {
      const idx = f * this.mktN;
      const i0 = Math.floor(idx), i1 = Math.min(this.mktN, i0 + 1);
      const v = this.mkt[i0] + (this.mkt[i1] - this.mkt[i0]) * (idx - i0);
      return (v - this.mn) / Math.max(1e-6, this.mx - this.mn);
    }
    const hist = this.sim.survivalHistory;
    const idx = f * (hist.length - 1);
    const i0 = Math.floor(idx), i1 = Math.min(hist.length - 1, i0 + 1);
    return hist[i0] + (hist[i1] - hist[i0]) * (idx - i0);
  }

  update(time, month, flash = 0) {
    if (!this.w || !this.h) return;
    const ctx = this.ctx, w = this.w, h = this.h;
    const padX = 14, padT = 10, padB = 8;
    const iw = w - padX * 2, ih = h - padT - padB;
    const total = CONFIG.sim.months;
    const xAt = m => padX + Math.max(0, Math.min(1, m / total)) * iw;
    const yAt = v => padT + (1 - Math.max(0, Math.min(1, v))) * ih;
    ctx.clearRect(0, 0, w, h);

    // 水平参考线
    ctx.strokeStyle = 'rgba(52,67,83,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= 2; i++) {
      const y = Math.round(padT + ih * i / 2) + 0.5;
      ctx.moveTo(padX, y); ctx.lineTo(w - padX, y);
    }
    ctx.stroke();

    // 危机区带
    for (const ev of CONFIG.events) {
      const x0 = xAt(ev.monthStart), x1 = xAt(ev.monthEnd + 1);
      const isCur = month >= ev.monthStart - 0.5 && month <= ev.monthEnd + 1;
      const a = isCur ? 0.2 + 0.08 * Math.sin(time * 10) : 0.065;
      ctx.fillStyle = 'rgba(255,23,61,' + a.toFixed(3) + ')';
      ctx.fillRect(x0, padT, Math.max(1.5, x1 - x0), ih);
    }

    const trace = (mEnd) => {
      ctx.beginPath();
      const steps = Math.max(2, Math.ceil(mEnd / total * 200));
      for (let s = 0; s <= steps; s++) {
        const m = mEnd * s / steps;
        const x = xAt(m), y = yAt(this.valueAt(m));
        if (s === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
    };

    // 全量暗线
    trace(total);
    ctx.strokeStyle = 'rgba(55,123,255,0.26)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // 已发生部分：渐变发光
    const cur = Math.max(0.001, Math.min(total, month));
    const curX = xAt(cur), curY = yAt(this.valueAt(cur));
    trace(cur);
    const grad = ctx.createLinearGradient(padX, 0, w - padX, 0);
    grad.addColorStop(0, 'rgba(55,123,255,0.85)');
    grad.addColorStop(0.55, CONFIG.colors.ice);
    grad.addColorStop(1, month > total * 0.94 ? CONFIG.colors.gold : CONFIG.colors.cold);
    ctx.save();
    ctx.shadowColor = CONFIG.colors.ice;
    ctx.shadowBlur = 9;
    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.restore();

    // 线下渐变填充
    ctx.lineTo(curX, padT + ih);
    ctx.lineTo(padX, padT + ih);
    ctx.closePath();
    const fill = ctx.createLinearGradient(0, padT, 0, padT + ih);
    fill.addColorStop(0, 'rgba(0,217,255,0.16)');
    fill.addColorStop(1, 'rgba(0,217,255,0)');
    ctx.fillStyle = fill;
    ctx.fill();

    // 扫描线
    const sx = padX + ((time * 0.14) % 1) * iw;
    const sweep = ctx.createLinearGradient(sx - 26, 0, sx + 26, 0);
    sweep.addColorStop(0, 'rgba(232,243,255,0)');
    sweep.addColorStop(0.5, 'rgba(232,243,255,0.055)');
    sweep.addColorStop(1, 'rgba(232,243,255,0)');
    ctx.fillStyle = sweep;
    ctx.fillRect(sx - 26, padT, 52, ih);

    // 时间游标（与冲击波同步，危机峰值时闪亮放大）
    ctx.strokeStyle = 'rgba(232,243,255,' + (0.26 + 0.36 * flash).toFixed(3) + ')';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(curX) + 0.5, padT);
    ctx.lineTo(Math.round(curX) + 0.5, padT + ih);
    ctx.stroke();

    ctx.save();
    ctx.shadowColor = flash > 0.08 ? CONFIG.colors.red : CONFIG.colors.ice;
    ctx.shadowBlur = 12 + flash * 16;
    ctx.fillStyle = flash > 0.45 ? CONFIG.colors.red : CONFIG.colors.cold;
    ctx.beginPath();
    ctx.arc(curX, curY, 2.4 + flash * 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

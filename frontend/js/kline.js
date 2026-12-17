// 500 日动态 K 线：只消费已到达的 BAR_ADVANCED 数据，严格不显示未来
const C = {
  up: '#FF4D5E', down: '#00C98D', ai: '#00D9FF', gold: '#FFD36A',
  neural: '#756BFF', warn: '#FF9700', dim: '#7592AB', grid: 'rgba(22,50,73,.55)',
  text: '#E2F1FF', bg: '#02050B',
};
const MA_COLORS = { ma5: C.gold, ma10: C.ai, ma20: C.neural, ma60: C.warn };

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function fmt(v, d = 2) {
  if (v === null || v === undefined || !isFinite(v)) return '--';
  return Number(v).toFixed(d);
}
function pct(v) {
  if (v === null || v === undefined || !isFinite(v)) return '--';
  return (v >= 0 ? '+' : '') + Number(v).toFixed(2) + '%';
}

export class KlineChart {
  constructor({ canvas, tip, legend }) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.tip = tip;
    this.legendEl = legend;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.bars = [];
    this.eq = [];          // {equity, benchmark, return_pct, benchmark_pct}
    this.signals = [];     // {date, side, price, reason, exec}
    this.fills = [];       // {date, side, price, shares, pnl, reason, fee}
    this.dateIndex = new Map();
    this.visible = 120;
    this.back = 0;         // 回看偏移（0 = 跟随最新）
    this.indMode = 'MA';   // MA | BOLL
    this.curveMode = 'equity'; // equity | benchmark
    this.hoverIdx = -1;
    this.mouse = { x: 0, y: 0 };
    this.strategyLabel = '';
    this._bind();
    this._resize();
    this._observe();
    this._updateLegend();
    this._last = performance.now();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  _bind() {
    this.cv.addEventListener('mousemove', e => {
      const r = this.cv.getBoundingClientRect();
      this.mouse.x = e.clientX - r.left;
      this.mouse.y = e.clientY - r.top;
      this._updateHover();
    });
    this.cv.addEventListener('mouseleave', () => {
      this.hoverIdx = -1;
      if (this.tip) this.tip.classList.add('hidden');
    });
    this.cv.addEventListener('wheel', e => {
      if (this.bars.length <= this.visible) return;
      e.preventDefault();
      const step = e.deltaY > 0 ? 6 : -6;
      const maxBack = this.bars.length - this.visible;
      this.back = clamp(this.back + step, 0, maxBack);
    }, { passive: false });
  }

  _observe() {
    if (window.ResizeObserver) {
      this._ro = new ResizeObserver(() => this._resize());
      this._ro.observe(this.cv.parentElement || this.cv);
    } else {
      window.addEventListener('resize', () => this._resize());
    }
  }

  _resize() {
    const p = this.cv.parentElement;
    const w = Math.max(200, (p ? p.clientWidth : this.cv.clientWidth) || 600);
    const h = Math.max(120, (p ? p.clientHeight : this.cv.clientHeight) || 240);
    this.w = w; this.h = h;
    this.cv.width = Math.floor(w * this.dpr);
    this.cv.height = Math.floor(h * this.dpr);
    this.cv.style.width = w + 'px';
    this.cv.style.height = h + 'px';
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  // ---------- 数据接口 ----------
  reset() {
    this.bars = []; this.eq = []; this.signals = []; this.fills = [];
    this.dateIndex.clear();
    this.back = 0; this.hoverIdx = -1;
    if (this.tip) this.tip.classList.add('hidden');
    this._updateLegend();
  }

  setVisible(n) { this.visible = clamp(Math.round(n), 100, 150); }

  toggleIndicator() {
    this.indMode = this.indMode === 'MA' ? 'BOLL' : 'MA';
    this._updateLegend();
    return this.indMode;
  }

  toggleCurve() {
    this.curveMode = this.curveMode === 'equity' ? 'benchmark' : 'equity';
    this._updateLegend();
    return this.curveMode;
  }

  setStrategyLabel(s) { this.strategyLabel = s || ''; }

  addBar(p) {
    const bar = p.bar || {};
    const idx = this.bars.length;
    this.bars.push(bar);
    this.eq.push({
      equity: p.equity, benchmark: p.benchmark,
      return_pct: p.return_pct, benchmark_pct: p.benchmark_pct,
    });
    if (bar.date) this.dateIndex.set(bar.date, idx);
    if (this.bars.length <= this.visible) this.back = 0;
  }

  addSignal({ side, date, price, reason, exec }) {
    if (!date) return;
    this.signals.push({ date, side, price, reason: reason || '', exec: exec || '次日开盘' });
  }

  addFill({ side, date, price, shares, pnl, reason, fee }) {
    if (!date) return;
    this.fills.push({ date, side, price, shares: shares || 0, pnl: pnl ?? null, reason: reason || '', fee: fee || 0 });
  }

  // 页面刷新后用已存回测恢复：只恢复到回放当前位置，绝不提前展示未来
  loadHistory(bars, equity, benchmark, signals, trades, upto) {
    this.reset();
    const n = Math.min(bars.length, upto ?? bars.length);
    const init = equity && equity.length ? equity[0] : 100000;
    for (let i = 0; i < n; i++) {
      const bar = bars[i];
      const eq = equity && equity[i] !== undefined ? equity[i] : init;
      const bm = benchmark && benchmark[i] !== undefined ? benchmark[i] : init;
      this.bars.push(bar);
      this.eq.push({
        equity: eq, benchmark: bm,
        return_pct: (eq / init - 1) * 100,
        benchmark_pct: (bm / init - 1) * 100,
      });
      if (bar.date) this.dateIndex.set(bar.date, i);
    }
    const lastDate = this.bars.length ? this.bars[this.bars.length - 1].date : null;
    (signals || []).forEach(sg => {
      if (!lastDate || sg.date > lastDate) return;
      if (sg.type === 'BUY_SIGNAL' || sg.type === 'SELL_SIGNAL') {
        this.signals.push({
          date: sg.date, side: sg.type === 'BUY_SIGNAL' ? 'BUY' : 'SELL',
          price: sg.price, reason: sg.reason || '', exec: '次日开盘',
        });
      } else if (sg.type === 'BUY' || sg.type === 'SELL') {
        this.fills.push({
          date: sg.date, side: sg.type, price: sg.price, shares: sg.shares || 0,
          pnl: null, reason: sg.reason || '', fee: 0,
        });
      }
    });
    const pnlByExit = new Map();
    (trades || []).forEach(t => { if (t.exit_date) pnlByExit.set(t.exit_date, t.pnl); });
    this.fills.forEach(f => { if (f.side === 'SELL' && pnlByExit.has(f.date)) f.pnl = pnlByExit.get(f.date); });
    this.back = 0;
  }

  _updateLegend() {
    if (!this.legendEl) return;
    const parts = [];
    if (this.indMode === 'MA') {
      parts.push(['MA5', MA_COLORS.ma5], ['MA10', MA_COLORS.ma10], ['MA20', MA_COLORS.ma20], ['MA60', MA_COLORS.ma60]);
    } else {
      parts.push(['BOLL上', C.neural], ['BOLL中', C.dim], ['BOLL下', C.neural]);
    }
    parts.push([this.curveMode === 'equity' ? '策略净值 ●' : '基准曲线 ●', this.curveMode === 'equity' ? C.ai : C.dim]);
    parts.push(['基准', '#5C7C99']);
    let html = parts.map(([t, c]) => `<span><i style="background:${c}"></i>${t}</span>`).join('');
    if (this.back > 0) html += `<span style="color:${C.gold}">· 历史回看（滚轮回到最新）</span>`;
    this.legendEl.innerHTML = html;
  }

  // ---------- 布局与坐标 ----------
  _geom() {
    const W = this.w, H = this.h;
    const right = 58, left = 8, top = 6, bottom = 15;
    const plotW = Math.max(60, W - left - right);
    const usable = Math.max(60, H - top - bottom);
    const priceH = usable * 0.62;
    const volTop = top + priceH + 6;
    const volH = usable * 0.14;
    const curveTop = volTop + volH + 8;
    const curveH = Math.max(20, H - bottom - curveTop);
    const n = this.bars.length;
    const count = Math.min(this.visible, Math.max(1, n));
    const end = n - this.back;
    const start = Math.max(0, end - count);
    const slot = plotW / Math.max(1, count);
    const x = idx => left + (idx - start + 0.5) * slot;
    return { W, H, left, right, top, bottom, plotW, priceH, volTop, volH, curveTop, curveH, start, end, count, slot, x };
  }

  _updateHover() {
    if (!this.bars.length) return;
    const g = this._geom();
    if (this.mouse.x < g.left || this.mouse.x > g.left + g.plotW || this.mouse.y > g.volTop + g.volH) {
      this.hoverIdx = -1;
      if (this.tip) this.tip.classList.add('hidden');
      return;
    }
    const idx = g.start + Math.floor((this.mouse.x - g.left) / g.slot);
    this.hoverIdx = clamp(idx, g.start, g.end - 1);
    this._showTip(this.hoverIdx);
  }

  _showTip(i) {
    if (!this.tip) return;
    const bar = this.bars[i];
    const e = this.eq[i];
    if (!bar) return;
    const prev = i > 0 ? this.bars[i - 1].close : bar.open;
    const chg = prev ? (bar.close / prev - 1) * 100 : 0;
    const cls = chg >= 0 ? 'up' : 'down';
    const sigs = this.signals.filter(s => s.date === bar.date);
    const fills = this.fills.filter(f => f.date === bar.date);
    let extra = '';
    sigs.forEach(s => {
      extra += `<div><b>${s.side === 'BUY' ? '买入信号' : '卖出信号'}</b> ${fmt(s.price)} · ${s.exec}成交 · ${s.reason || '规则触发'}</div>`;
    });
    fills.forEach(f => {
      const pnlTxt = f.pnl !== null && f.pnl !== undefined
        ? ` · 盈亏 <b class="${f.pnl >= 0 ? 'up' : 'down'}">${f.pnl >= 0 ? '+' : ''}${fmt(f.pnl, 0)}</b>` : '';
      extra += `<div><b>${f.side === 'BUY' ? '成交买入' : '成交卖出'}</b> ${fmt(f.price)} × ${f.shares}股${pnlTxt} · ${f.reason || ''}</div>`;
    });
    this.tip.innerHTML =
      `<b>${bar.date}</b> 开 ${fmt(bar.open)} 高 ${fmt(bar.high)} 低 ${fmt(bar.low)} 收 <b class="${cls}">${fmt(bar.close)}</b> ` +
      `<span class="${cls}">${pct(chg)}</span><br>` +
      `量 ${(bar.volume / 10000).toFixed(1)}万手 · MA5 ${fmt(bar.ma5)} · MA20 ${fmt(bar.ma20)}<br>` +
      `策略净值 ${fmt(e.return_pct)}% · 基准 ${fmt(e.benchmark_pct)}%` + extra;
    this.tip.classList.remove('hidden');
    const tw = 300, th = this.tip.offsetHeight || 70;
    let lx = this.mouse.x + 14, ly = this.mouse.y + 12;
    if (lx + tw > this.w) lx = this.mouse.x - tw - 10;
    if (ly + th > this.h) ly = Math.max(2, this.mouse.y - th - 8);
    this.tip.style.left = Math.max(2, lx) + 'px';
    this.tip.style.top = Math.max(2, ly) + 'px';
  }

  // ---------- 绘制 ----------
  _loop(now) {
    const dt = Math.min(50, now - this._last);
    this._last = now;
    this._draw(now, dt);
    requestAnimationFrame(this._loop);
  }

  _draw(now) {
    const ctx = this.ctx;
    const W = this.w, H = this.h;
    ctx.clearRect(0, 0, W, H);
    const n = this.bars.length;
    if (!n) {
      ctx.fillStyle = C.dim;
      ctx.font = '12px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('等待历史回放数据 · HISTORICAL REPLAY', W / 2, H / 2 - 6);
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillStyle = '#46607A';
      ctx.fillText('行情仅在回放推进时逐根揭示，不提前显示未来', W / 2, H / 2 + 12);
      return;
    }
    const g = this._geom();
    const vis = [];
    for (let i = g.start; i < g.end; i++) vis.push(i);
    // 价格范围
    let lo = Infinity, hi = -Infinity, hiIdx = g.start, loIdx = g.start;
    for (const i of vis) {
      const b = this.bars[i];
      if (b.low < lo) { lo = b.low; loIdx = i; }
      if (b.high > hi) { hi = b.high; hiIdx = i; }
    }
    if (!isFinite(lo) || !isFinite(hi)) return;
    const pad = (hi - lo || hi * 0.02 || 1) * 0.06;
    const pMin = lo - pad, pMax = hi + pad;
    const py = v => g.top + (pMax - v) / (pMax - pMin) * g.priceH;

    // ---- 价格网格与右侧刻度 ----
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let k = 0; k <= 3; k++) {
      const v = pMin + (pMax - pMin) * k / 3;
      const y = py(v);
      ctx.strokeStyle = C.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(g.left, y + 0.5);
      ctx.lineTo(g.left + g.plotW, y + 0.5);
      ctx.stroke();
      ctx.fillStyle = C.dim;
      ctx.fillText(fmt(v), g.left + g.plotW + 5, y);
    }

    // ---- 区间高低点标注 ----
    const markHL = (idx, text, color) => {
      const b = this.bars[idx];
      if (!b) return;
      const x = g.x(idx);
      const y = py(text === '高' ? b.high : b.low);
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.65;
      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(text, x, y + (text === '高' ? -6 : 9));
      ctx.globalAlpha = 1;
    };
    markHL(hiIdx, '高', C.up);
    markHL(loIdx, '低', C.down);

    // ---- 分割区背景（训练/验证/测试）----
    const splitBg = (i) => i < 300 ? 'rgba(0,217,255,.018)' : i < 400 ? 'rgba(255,211,106,.025)' : 'rgba(117,107,255,.03)';
    let segStart = g.start;
    for (let i = g.start + 1; i <= g.end; i++) {
      const cur = i < g.end ? splitBg(i) : null;
      if (cur !== splitBg(segStart)) {
        ctx.fillStyle = splitBg(segStart);
        ctx.fillRect(g.x(segStart) - g.slot / 2, g.top, (i - segStart) * g.slot, g.priceH);
        segStart = i;
      }
    }

    // ---- K 线 ----
    const bw = clamp(g.slot * 0.62, 1, 11);
    for (const i of vis) {
      const b = this.bars[i];
      const x = g.x(i);
      const up = b.close >= b.open;
      const col = up ? C.up : C.down;
      const yO = py(b.open), yC = py(b.close), yH = py(b.high), yL = py(b.low);
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, yH);
      ctx.lineTo(x, yL);
      ctx.stroke();
      const top = Math.min(yO, yC), bh = Math.max(1, Math.abs(yC - yO));
      if (up) {
        ctx.globalAlpha = 0.88;
        ctx.fillRect(x - bw / 2, top, bw, bh);
      } else {
        ctx.globalAlpha = 0.92;
        ctx.fillRect(x - bw / 2, top, bw, bh);
      }
      ctx.globalAlpha = 1;
    }

    // ---- 指标叠加 ----
    if (this.indMode === 'MA') {
      ['ma5', 'ma10', 'ma20', 'ma60'].forEach(key => {
        this._polyline(ctx, g, vis, key, MA_COLORS[key], 1.2, py);
      });
    } else {
      ctx.save();
      // BOLL 带
      ctx.beginPath();
      let started = false;
      for (const i of vis) {
        const v = this.bars[i].boll_up;
        if (v === null || v === undefined) continue;
        const x = g.x(i), y = py(v);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      for (let k = vis.length - 1; k >= 0; k--) {
        const i = vis[k];
        const v = this.bars[i].boll_dn;
        if (v === null || v === undefined) continue;
        ctx.lineTo(g.x(i), py(v));
      }
      if (started) {
        ctx.closePath();
        ctx.fillStyle = 'rgba(117,107,255,.07)';
        ctx.fill();
      }
      ctx.restore();
      this._polyline(ctx, g, vis, 'boll_up', C.neural, 1, py);
      this._polyline(ctx, g, vis, 'boll_mid', C.dim, 1, py);
      this._polyline(ctx, g, vis, 'boll_dn', C.neural, 1, py);
    }

    // ---- 成交量 ----
    let vMax = 0;
    for (const i of vis) vMax = Math.max(vMax, this.bars[i].volume || 0);
    vMax = vMax || 1;
    for (const i of vis) {
      const b = this.bars[i];
      const x = g.x(i);
      const h = Math.max(1, (b.volume / vMax) * g.volH);
      ctx.fillStyle = b.close >= b.open ? 'rgba(255,77,94,.55)' : 'rgba(0,201,141,.55)';
      ctx.fillRect(x - bw / 2, g.volTop + g.volH - h, bw, h);
    }
    ctx.strokeStyle = C.grid;
    ctx.beginPath();
    ctx.moveTo(g.left, g.volTop + 0.5);
    ctx.lineTo(g.left + g.plotW, g.volTop + 0.5);
    ctx.stroke();
    ctx.fillStyle = '#46607A';
    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText('VOL', g.left + g.plotW + 5, g.volTop + 8);

    // ---- 日期刻度 ----
    ctx.fillStyle = C.dim;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textBaseline = 'top';
    const ticks = Math.min(5, vis.length);
    for (let k = 0; k < ticks; k++) {
      const idx = vis[Math.floor(k * (vis.length - 1) / Math.max(1, ticks - 1))];
      const x = g.x(idx);
      ctx.textAlign = k === 0 ? 'left' : k === ticks - 1 ? 'right' : 'center';
      ctx.fillText(this.bars[idx].date, clamp(x, g.left, g.left + g.plotW), g.volTop + g.volH + 4);
    }

    // ---- 净值 / 基准曲线面板 ----
    this._drawCurve(ctx, g, vis);

    // ---- 最新价呼吸 + 扫描线（仅跟随最新时）----
    if (this.back === 0) {
      const lastI = n - 1;
      const b = this.bars[lastI];
      if (b && lastI >= g.start && lastI < g.end) {
        const x = g.x(lastI);
        const y = py(b.close);
        const up = b.close >= (lastI > 0 ? this.bars[lastI - 1].close : b.open);
        const col = up ? C.up : C.down;
        // 扫描线
        const grd = ctx.createLinearGradient(0, g.top, 0, g.volTop + g.volH);
        grd.addColorStop(0, 'rgba(0,217,255,0)');
        grd.addColorStop(0.5, 'rgba(0,217,255,.22)');
        grd.addColorStop(1, 'rgba(0,217,255,0)');
        ctx.strokeStyle = grd;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 0.5, g.top);
        ctx.lineTo(x + 0.5, g.volTop + g.volH);
        ctx.stroke();
        // 现价虚线
        ctx.setLineDash([3, 4]);
        ctx.strokeStyle = col;
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.moveTo(g.left, y + 0.5);
        ctx.lineTo(g.left + g.plotW, y + 0.5);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        // 呼吸光点
        const phase = (now % 1400) / 1400;
        const pulse = 4 + 10 * Math.abs(Math.sin(phase * Math.PI));
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.22 * (1 - phase);
        ctx.beginPath();
        ctx.arc(x, y, pulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.shadowColor = col;
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.arc(x, y, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
        // 右侧现价标签
        ctx.fillStyle = col;
        const tagY = clamp(y, g.top + 8, g.top + g.priceH - 8);
        ctx.fillRect(g.left + g.plotW + 2, tagY - 8, 52, 16);
        ctx.fillStyle = '#04090F';
        ctx.font = '700 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(fmt(b.close), g.left + g.plotW + 28, tagY);
      }
    }

    // ---- 信号 / 成交标记 ----
    this._drawMarks(ctx, g, vis, py);

    // ---- 十字光标 ----
    if (this.hoverIdx >= g.start && this.hoverIdx < g.end) {
      const b = this.bars[this.hoverIdx];
      const x = g.x(this.hoverIdx);
      ctx.strokeStyle = 'rgba(226,241,255,.35)';
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, g.top);
      ctx.lineTo(x + 0.5, g.curveTop + g.curveH);
      ctx.stroke();
      const y = py(b.close);
      ctx.beginPath();
      ctx.moveTo(g.left, y + 0.5);
      ctx.lineTo(g.left + g.plotW, y + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  _polyline(ctx, g, vis, key, color, width, py) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    let started = false;
    for (const i of vis) {
      const v = this.bars[i][key];
      if (v === null || v === undefined) { started = false; continue; }
      const x = g.x(i), y = py(v);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  _drawCurve(ctx, g, vis) {
    const xs = [], ePct = [], bPct = [];
    for (const i of vis) {
      const e = this.eq[i];
      if (!e) continue;
      xs.push(i);
      ePct.push(e.return_pct ?? 0);
      bPct.push(e.benchmark_pct ?? 0);
    }
    if (!xs.length) return;
    let lo = 0, hi = 0;
    ePct.forEach(v => { if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
    bPct.forEach(v => { if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } });
    if (hi - lo < 0.5) { hi += 0.5; lo -= 0.5; }
    const pad = (hi - lo) * 0.1;
    lo -= pad; hi += pad;
    const cy = v => g.curveTop + (hi - v) / (hi - lo) * g.curveH;
    // 零轴
    ctx.strokeStyle = 'rgba(22,50,73,.8)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(g.left, cy(0) + 0.5);
    ctx.lineTo(g.left + g.plotW, cy(0) + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
    const line = (vals, color, width, alpha, fill) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      vals.forEach((v, k) => {
        const x = g.x(xs[k]), y = cy(v);
        if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      if (fill) {
        ctx.lineTo(g.x(xs[xs.length - 1]), g.curveTop + g.curveH);
        ctx.lineTo(g.x(xs[0]), g.curveTop + g.curveH);
        ctx.closePath();
        const grd = ctx.createLinearGradient(0, g.curveTop, 0, g.curveTop + g.curveH);
        grd.addColorStop(0, 'rgba(0,217,255,.18)');
        grd.addColorStop(1, 'rgba(0,217,255,0)');
        ctx.fillStyle = grd;
        ctx.fill();
      }
      ctx.restore();
    };
    if (this.curveMode === 'equity') {
      line(bPct, '#5C7C99', 1, 0.75, false);
      line(ePct, C.ai, 1.5, 0.95, true);
    } else {
      line(ePct, 'rgba(0,217,255,.35)', 1, 0.8, false);
      line(bPct, C.gold, 1.5, 0.95, true);
    }
    // 曲线标签
    const lastE = ePct[ePct.length - 1], lastB = bPct[bPct.length - 1];
    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#46607A';
    ctx.fillText('净值%', g.left + 2, g.curveTop + 6);
    ctx.fillStyle = this.curveMode === 'equity' ? C.ai : 'rgba(0,217,255,.5)';
    ctx.fillText('策略 ' + pct(lastE), g.left + g.plotW - 150, g.curveTop + 6);
    ctx.fillStyle = this.curveMode === 'benchmark' ? C.gold : '#5C7C99';
    ctx.fillText('基准 ' + pct(lastB), g.left + g.plotW - 72, g.curveTop + 6);
  }

  _drawMarks(ctx, g, vis, py) {
    if (!this.signals.length && !this.fills.length) return;
    const visSet = new Set(vis);
    // 持仓区间与持仓天数
    const fillIdx = this.fills
      .map(f => ({ ...f, idx: this.dateIndex.get(f.date) }))
      .filter(f => f.idx !== undefined)
      .sort((a, b) => a.idx - b.idx);
    let openBuy = null;
    const sellHold = new Map();
    for (const f of fillIdx) {
      if (f.side === 'BUY') openBuy = f;
      else if (f.side === 'SELL' && openBuy) {
        sellHold.set(f.date, f.idx - openBuy.idx);
        openBuy = null;
      }
    }
    // 信号标记：收盘价处小菱形（空心）
    for (const s of this.signals) {
      const i = this.dateIndex.get(s.date);
      if (i === undefined || !visSet.has(i)) continue;
      const b = this.bars[i];
      const x = g.x(i), y = py(s.price ?? b.close);
      const col = s.side === 'BUY' ? C.up : C.down;
      ctx.save();
      ctx.strokeStyle = col;
      ctx.fillStyle = 'rgba(2,5,11,.85)';
      ctx.lineWidth = 1.2;
      const off = s.side === 'BUY' ? 12 : -12;
      const yy = y + off;
      ctx.beginPath();
      ctx.moveTo(x, yy - 4); ctx.lineTo(x + 4, yy); ctx.lineTo(x, yy + 4); ctx.lineTo(x - 4, yy);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.restore();
      // 信号到成交的虚线连接（次日开盘）
      const fi = this.fills.find(f => f.side === s.side && (this.dateIndex.get(f.date) || -1) === i + 1);
      if (fi && i + 1 < g.end) {
        ctx.save();
        ctx.strokeStyle = col;
        ctx.globalAlpha = 0.4;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(g.x(i + 1), py(fi.price));
        ctx.stroke();
        ctx.restore();
      }
    }
    // 成交标记：实心箭头 + 价格/盈亏/持仓天数
    for (const f of fillIdx) {
      const i = f.idx;
      if (!visSet.has(i)) continue;
      const b = this.bars[i];
      const x = g.x(i);
      const isBuy = f.side === 'BUY';
      const col = isBuy ? C.up : C.down;
      const y = isBuy ? py(b.low) + 10 : py(b.high) - 10;
      ctx.save();
      ctx.fillStyle = col;
      ctx.shadowColor = col;
      ctx.shadowBlur = 8;
      ctx.beginPath();
      if (isBuy) { ctx.moveTo(x, y - 7); ctx.lineTo(x + 5, y + 1); ctx.lineTo(x - 5, y + 1); }
      else { ctx.moveTo(x, y + 7); ctx.lineTo(x + 5, y - 1); ctx.lineTo(x - 5, y - 1); }
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = isBuy ? 'top' : 'bottom';
      ctx.fillText(isBuy ? 'B' : 'S', x, isBuy ? y + 3 : y - 3);
      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.fillStyle = '#BFD9EC';
      let info = fmt(f.price);
      if (!isBuy && f.pnl !== null && f.pnl !== undefined) {
        const p = (f.pnl / 1000).toFixed(1);
        info = `${f.pnl >= 0 ? '+' : ''}${Math.round(f.pnl)}`;
        const hd = sellHold.get(f.date);
        if (hd !== undefined) info += ` · ${hd}日`;
      }
      ctx.textBaseline = isBuy ? 'top' : 'bottom';
      ctx.fillText(info, x, isBuy ? y + 27 : y - 27);
      ctx.restore();
    }
  }
}

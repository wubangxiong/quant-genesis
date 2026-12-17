// 信号面板：信号灯与持仓状态分离、风险仪表环、规则原因、四项统计（来自真实回测指标）
const NS = 'http://www.w3.org/2000/svg';

function polar(cx, cy, r, deg) {
  const a = deg * Math.PI / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}
function arcPath(cx, cy, r, a0, a1) {
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, a1);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
function fmtPct(v, digits = 2) {
  if (v === null || v === undefined || !isFinite(v)) return '--';
  return (v >= 0 ? '+' : '') + (v * 100).toFixed(digits) + '%';
}

export class SignalPanel {
  constructor({ lightEl, stateEl, reasonEl, gaugeSvg, riskVal, retEl, winEl, ddEl, sharpeEl }) {
    this.lightEl = lightEl;
    this.stateEl = stateEl;
    this.reasonEl = reasonEl;
    this.gaugeSvg = gaugeSvg;
    this.riskVal = riskVal;
    this.retEl = retEl;
    this.winEl = winEl;
    this.ddEl = ddEl;
    this.sharpeEl = sharpeEl;
    this.baseMetrics = null;
    this.long = false;
    this._buildGauge();
    this.reset();
  }

  _buildGauge() {
    if (!this.gaugeSvg) return;
    const cx = 60, cy = 56, r = 44;
    this.gaugeSvg.innerHTML = `
      <path d="${arcPath(cx, cy, r, 180, 243)}" stroke="#00E7A0" stroke-width="8" fill="none" stroke-linecap="round" opacity=".55"/>
      <path d="${arcPath(cx, cy, r, 246, 294)}" stroke="#FF9700" stroke-width="8" fill="none" stroke-linecap="round" opacity=".55"/>
      <path d="${arcPath(cx, cy, r, 297, 360)}" stroke="#FF365D" stroke-width="8" fill="none" stroke-linecap="round" opacity=".55"/>
      <line id="rg-needle" x1="${cx}" y1="${cy}" x2="${cx - 30}" y2="${cy}" stroke="#E2F1FF" stroke-width="2" stroke-linecap="round"/>
      <circle cx="${cx}" cy="${cy}" r="3.4" fill="#0B1B2D" stroke="#E2F1FF" stroke-width="1.4"/>
      <text x="18" y="69" fill="#46607A" font-size="8" font-family="JetBrains Mono, monospace">0</text>
      <text x="92" y="69" fill="#46607A" font-size="8" font-family="JetBrains Mono, monospace">40%+</text>`;
    this.needle = this.gaugeSvg.querySelector('#rg-needle');
  }

  reset() {
    this.baseMetrics = null;
    this.long = false;
    this._setLight('WAIT', '');
    this.setPosition(false);
    if (this.reasonEl) this.reasonEl.textContent = '等待信号';
    this._setRisk(null, '--');
    [this.retEl, this.winEl, this.ddEl, this.sharpeEl].forEach(el => { if (el) el.textContent = '--'; });
  }

  _setLight(text, cls) {
    if (!this.lightEl) return;
    this.lightEl.classList.remove('buy', 'sell');
    if (cls) this.lightEl.classList.add(cls);
    this.lightEl.innerHTML = `<span>${text}</span>`;
  }

  // 信号灯（BUY / SELL / WAIT）
  showSignal({ side, price, reason, date, exec }) {
    const isBuy = side === 'BUY';
    this._setLight(isBuy ? 'BUY' : 'SELL', isBuy ? 'buy' : 'sell');
    if (this.reasonEl) {
      this.reasonEl.textContent =
        `${date || ''} 收 ${price !== undefined ? Number(price).toFixed(2) : '--'} · ${reason || '规则触发'} · ${exec || '次日开盘'}成交`;
      this.reasonEl.title = this.reasonEl.textContent;
    }
  }

  clearSignal() {
    this._setLight('WAIT', '');
    if (this.reasonEl) this.reasonEl.textContent = '本根无新信号 · 维持当前状态';
  }

  // 持仓状态独立于信号灯：LONG / FLAT
  setPosition(isLong) {
    this.long = !!isLong;
    if (!this.stateEl) return;
    this.stateEl.textContent = this.long ? 'LONG · 持仓中' : 'FLAT · 空仓';
    this.stateEl.style.color = this.long ? '#FFD36A' : '';
    this.stateEl.style.borderColor = this.long ? 'rgba(255,211,106,.55)' : '';
  }

  _setRisk(ddFraction, label) {
    if (this.riskVal) {
      this.riskVal.textContent = label || '--';
      this.riskVal.style.color = ddFraction === null ? '' : ddFraction < 0.30 ? '#00E7A0' : ddFraction < 0.60 ? '#FF9700' : '#FF365D';
    }
    if (this.needle) {
      const ratio = ddFraction === null ? 0 : Math.max(0, Math.min(1, ddFraction));
      const deg = 180 + ratio * 180;
      const [x, y] = polar(60, 56, 30, deg);
      this.needle.setAttribute('x2', x.toFixed(2));
      this.needle.setAttribute('y2', y.toFixed(2));
      this.needle.setAttribute('stroke', ddFraction === null ? '#7592AB' : ratio < 0.5 ? '#00E7A0' : ratio < 0.8 ? '#FF9700' : '#FF365D');
    }
  }

  // 汇总指标（来自真实回测 metrics，值为小数）
  setMetrics(item) {
    if (!item) { this.reset(); return; }
    const m = item.metrics || item || {};
    this.baseMetrics = m;
    if (this.retEl) this.retEl.textContent = fmtPct(m.total_return);
    if (this.winEl) this.winEl.textContent = m.win_rate === undefined || m.win_rate === null ? '--' : (m.win_rate * 100).toFixed(1) + '%';
    if (this.ddEl) this.ddEl.textContent = m.max_drawdown === undefined || m.max_drawdown === null ? '--' : '-' + (m.max_drawdown * 100).toFixed(1) + '%';
    if (this.sharpeEl) this.sharpeEl.textContent = m.sharpe === undefined || m.sharpe === null ? '--' : Number(m.sharpe).toFixed(2);
    const dd = m.max_drawdown;
    if (dd !== undefined && dd !== null && isFinite(dd)) {
      this._setRisk(dd / 0.40, (dd * 100).toFixed(1) + '%');
    } else {
      this._setRisk(null, '--');
    }
  }

  // 回放实时更新：模拟收益与当前回撤
  updateReplay({ returnPct, drawdownPct }) {
    if (returnPct !== undefined && returnPct !== null && this.retEl) {
      this.retEl.textContent = (returnPct >= 0 ? '+' : '') + Number(returnPct).toFixed(2) + '%';
      this.retEl.style.color = returnPct >= 0 ? '#FF8F9A' : '#6BE8C1';
    }
    if (drawdownPct !== undefined && drawdownPct !== null) {
      const dd = Math.abs(drawdownPct) / 100;
      this._setRisk(dd / 0.40, Math.abs(drawdownPct).toFixed(1) + '%');
    }
  }
}

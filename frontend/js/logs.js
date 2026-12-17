// 底部单一日志流：固定 DOM 行数防增长、悬停暂停、只显示真实事件
// 信号 / 成交 / 风控 / 引擎日志统一合并进同一日志流（买/卖配色区分），不再占用额外列。
const CH_LABEL = {
  ai: 'AI', strategy: 'STRAT', backtest: '回测', risk: '风控',
  system: 'SYS', buy: '买', sell: '卖', trade: '成交',
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function ts(t) {
  const d = t ? new Date(t * 1000) : new Date();
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

class LogList {
  constructor(el, max) {
    this.el = el;
    this.max = max;
    this.paused = false;
    this.buffer = [];
    if (!el) return;
    el.addEventListener('mouseenter', () => { this.paused = true; });
    el.addEventListener('mouseleave', () => {
      this.paused = false;
      if (this.buffer.length) {
        const items = this.buffer.splice(0);
        // 缓冲按时间顺序，倒序插入保证最新在上
        for (let i = items.length - 1; i >= 0; i--) this._mount(items[i]);
      }
    });
  }
  push(cls, label, msg, time) {
    if (!this.el || !msg) return;
    const line = { cls, label, msg, time: ts(time) };
    if (this.paused) {
      this.buffer.push(line);
      if (this.buffer.length > this.max) this.buffer.shift();
      return;
    }
    this._mount(line);
  }
  _mount(line) {
    if (!this.el) return;
    const div = document.createElement('div');
    div.className = `log-line ${line.cls}`;
    div.title = line.msg;
    div.innerHTML = `<span class="ts">${line.time}</span><span class="ch">${esc(line.label)}</span><span class="msg">${esc(line.msg)}</span>`;
    this.el.insertBefore(div, this.el.firstChild);
    while (this.el.childElementCount > this.max) this.el.removeChild(this.el.lastChild);
  }
  clear() {
    this.buffer.length = 0;
    if (this.el) this.el.innerHTML = '';
  }
}

export class Logs {
  constructor({ engineEl }) {
    this.engine = new LogList(engineEl, 80);
  }

  clearAll() {
    this.engine.clear();
  }

  // 引擎日志（LOG 事件）
  engineLog(payload = {}, time) {
    const channel = payload.channel || 'system';
    const msg = payload.message || '';
    if (!msg) return;
    const cls = ['ai', 'strategy', 'backtest', 'risk', 'system'].includes(channel) ? channel : 'system';
    this.engine.push(cls, CH_LABEL[cls] || 'SYS', msg, time);
  }

  // 信号（SIGNAL_BUY / SIGNAL_SELL）合并进主日志流
  signalLog(side, msg, time) {
    const isBuy = side === 'BUY';
    this.engine.push(isBuy ? 'buy' : 'sell', isBuy ? '信号买' : '信号卖', msg, time);
  }

  // 成交记录（ORDER_FILLED）合并进主日志流
  tradeLog(side, msg, time) {
    const isBuy = side === 'BUY';
    this.engine.push(isBuy ? 'buy' : 'sell', isBuy ? '成交买' : '成交卖', msg, time);
  }

  // 风控事件（RISK_WARNING）
  riskLog(msg, time) {
    this.engine.push('risk', '风控', msg, time);
  }

  // 策略淘汰 / 晋级等摘要
  strategyLog(msg, cls = 'strategy', time) {
    this.engine.push(cls, CH_LABEL[cls] || 'STRAT', msg, time);
  }
}

// 统一事件总线：WebSocket 连接、自动重连、心跳与事件分发
import { getKeyHeader, getModelHeader } from './aiKey.js';

export class EventBus {
  constructor() {
    this.handlers = new Map();
    this.statusHandlers = [];
    this.status = 'CONNECTING';
    this.ws = null;
    this.pingTimer = null;
    this.retry = 0;
    this.connect();
  }
  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
    return () => {
      const a = this.handlers.get(type) || [];
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    };
  }
  onStatus(fn) { this.statusHandlers.push(fn); fn(this.status); }
  _setStatus(s) {
    this.status = s;
    this.statusHandlers.forEach(fn => { try { fn(s); } catch (e) { /* 忽略 */ } });
  }
  connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws;
    try { ws = new WebSocket(`${proto}://${location.host}/ws`); } catch (e) { this._retry(); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this._setStatus('ONLINE');
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === 1) this.ws.send('ping');
      }, 15000);
    };
    ws.onclose = () => { this._setStatus('OFFLINE'); this._retry(); };
    ws.onerror = () => { try { ws.close(); } catch (e) { /* 忽略 */ } };
    ws.onmessage = ev => {
      if (ev.data === 'pong') return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      // 握手补发快照事件不重复驱动界面（状态由 /api/state 恢复）
      if (msg.payload && msg.payload.type === 'snapshot') return;
      this.dispatch(msg);
    };
  }
  _retry() {
    this.retry = Math.min(this.retry + 1, 5);
    setTimeout(() => this.connect(), 800 * this.retry);
  }
  dispatch(msg) {
    const t = msg.event_type;
    const list = (this.handlers.get(t) || []).slice();
    for (const fn of list) {
      try { fn(msg); } catch (e) { console.error('[bus]', t, e); }
    }
    const all = (this.handlers.get('*') || []).slice();
    for (const fn of all) {
      try { fn(msg); } catch (e) { console.error('[bus]', t, e); }
    }
  }
  async api(path, opts = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...getKeyHeader(),
      ...getModelHeader(),
      ...(opts.headers || {}),
    };
    const res = await fetch(path, { ...opts, headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
}

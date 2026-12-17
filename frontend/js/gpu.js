// 中央三维大逃杀组件桥：iframe postMessage 双向通信 + 双击全屏
export class SurvivalBridge {
  constructor(frame, onState) {
    this.frame = frame;
    this.onState = onState;
    this.ready = false;
    this.last = { t: 0, alive: 0, year: 0, paused: false, started: false };
    window.addEventListener('message', ev => {
      const d = ev.data || {};
      if (d.type === 'qg:state') {
        this.ready = true;
        this.last = d;
        this.onState && this.onState(d);
      }
    });
    this.frame.addEventListener('load', () => {
      setTimeout(() => this.cmd('play'), 300);
    });
  }
  cmd(cmd, value) {
    try {
      this.frame.contentWindow.postMessage({ type: 'qg:cmd', cmd, value }, '*');
    } catch (e) { /* iframe 尚未就绪 */ }
  }
  setPaused(paused) { this.cmd(paused ? 'pause' : 'play'); }
  restart() { this.cmd('restart'); }
  cycleShot() { this.cmd('shot'); }
  jump(t) { this.cmd('jump', t); }
  mute() { this.cmd('mute'); }
  setSpeed(v) { this.cmd('speed', v); }
}

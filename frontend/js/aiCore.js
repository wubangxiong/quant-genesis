// 左侧 AI 核心：真实状态驱动的神经网络球（不伪造运行状态）
export class AICore {
  constructor(canvas) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.mode = 'LOCAL EVOLUTION';
    this.enabled = false;
    this.active = false;       // 是否处于 AI 苏醒/生成阶段
    this.statusText = '待机';
    this.nodes = [];
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const N = 86;
    // Fibonacci 球面均匀分布
    for (let i = 0; i < N; i++) {
      const y = 1 - (i / (N - 1)) * 2;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const th = i * Math.PI * (3 - Math.sqrt(5));
      this.nodes.push({ x: Math.cos(th) * r, y, z: Math.sin(th) * r, pulse: Math.random() * Math.PI * 2 });
    }
    this.edges = [];
    for (let i = 0; i < N; i++) {
      for (let j = i + 1; j < N; j++) {
        const a = this.nodes[i], b = this.nodes[j];
        const d = (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
        if (d < 0.26) this.edges.push([i, j]);
      }
    }
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.ry = 0;
    this._last = performance.now();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }
  resize() {
    const r = this.cv.getBoundingClientRect();
    this.w = Math.max(120, r.width); this.h = Math.max(80, r.height);
    this.cv.width = Math.floor(this.w * this.dpr);
    this.cv.height = Math.floor(this.h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }
  setState({ mode, enabled, active, text } = {}) {
    if (mode !== undefined) this.mode = mode;
    if (enabled !== undefined) this.enabled = enabled;
    if (active !== undefined) this.active = active;
    if (text !== undefined) this.statusText = text;
  }
  _loop(now) {
    const dt = Math.min(50, now - this._last); this._last = now;
    const ctx = this.ctx;
    const w = this.w, h = this.h;
    ctx.clearRect(0, 0, w, h);
    // 背景光晕
    const cx = w * 0.5, cy = h * 0.5;
    const R = Math.min(w, h) * 0.34;
    const main = this.enabled ? '#00D9FF' : '#756BFF';
    const g = ctx.createRadialGradient(cx, cy, R * 0.1, cx, cy, R * 1.7);
    g.addColorStop(0, this.active ? 'rgba(0,217,255,.16)' : 'rgba(117,107,255,.10)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    this.ry += dt * (this.active ? 0.00075 : 0.00028);
    const cos = Math.cos(this.ry), sin = Math.sin(this.ry);
    const proj = this.nodes.map((n, i) => {
      const x = n.x * cos - n.z * sin;
      const z = n.x * sin + n.z * cos;
      const p = 1 / (2.4 - z); // 透视
      const scale = R * 2.4 * p;
      return { x: cx + x * scale, y: cy + n.y * scale, z, p, i };
    });
    // 连线
    ctx.lineWidth = 1;
    for (const [a, b] of this.edges) {
      const A = proj[a], B = proj[b];
      const depth = (A.z + B.z) / 2;
      ctx.strokeStyle = main;
      ctx.globalAlpha = (0.05 + 0.16 * (depth + 1) / 2) * (this.active ? 1.35 : 0.85);
      ctx.beginPath();
      ctx.moveTo(A.x, A.y);
      ctx.lineTo(B.x, B.y);
      ctx.stroke();
    }
    // 节点
    for (const P of proj) {
      const n = this.nodes[P.i];
      const tw = 0.6 + 0.4 * Math.sin(n.pulse + now * (this.active ? 0.006 : 0.0018));
      const r = (1.0 + 1.9 * (P.z + 1) / 2) * tw;
      ctx.globalAlpha = 0.35 + 0.6 * (P.z + 1) / 2;
      ctx.fillStyle = main;
      ctx.shadowColor = main;
      ctx.shadowBlur = P.z > 0.2 ? 8 : 0;
      ctx.beginPath();
      ctx.arc(P.x, P.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
    // 活跃时的扫描环
    if (this.active) {
      const t = (now % 1600) / 1600;
      ctx.strokeStyle = '#00D9FF';
      ctx.globalAlpha = (1 - t) * 0.6;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(cx, cy, R * (1.0 + t * 0.55), 0, Math.PI * 2);
      ctx.stroke();
    }
    // 中央脉冲文字
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = this.enabled ? '#B8F4FF' : '#C6C1FF';
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(this.active ? (this.enabled ? 'DEEPSEEK CALLING' : 'LOCAL EVOLUTION') : 'AI CORE', cx, cy + 3);
    requestAnimationFrame(this._loop);
  }
}

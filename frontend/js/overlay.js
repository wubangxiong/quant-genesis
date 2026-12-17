// 全屏透明粒子覆盖层：跨区域策略飞入 / 晋级 / 信号脉冲 / DNA 回流 / 墓地沉积
export class OverlayFX {
  constructor(canvas) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.parts = [];
    this.pulses = [];
    this.graves = [];
    this.maxGraves = 240;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.t0 = performance.now();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }
  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.w = w; this.h = h;
    this.cv.width = Math.floor(w * this.dpr);
    this.cv.height = Math.floor(h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }
  center(sel) {
    const el = document.querySelector(sel);
    if (!el) return { x: this.w * 0.5, y: this.h * 0.45 };
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  point(sel, fx = 0.5, fy = 0.5) {
    const el = document.querySelector(sel);
    if (!el) return { x: this.w * 0.5, y: this.h * 0.45 };
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width * fx, y: r.top + r.height * fy };
  }
  // 左侧 → 中央：策略诞生粒子
  birth(count = 8, color = '#00D9FF') {
    const a = this.point('#ai-core-wrap', 0.5, 0.5);
    const b = this.center('#survival-wrap');
    for (let i = 0; i < count; i++) {
      setTimeout(() => {
        this.parts.push({
          x: a.x + (Math.random() - 0.5) * 40, y: a.y + (Math.random() - 0.5) * 24,
          tx: b.x + (Math.random() - 0.5) * 120, ty: b.y + (Math.random() - 0.5) * 90,
          t: 0, dur: 900 + Math.random() * 300, size: 2 + Math.random() * 1.6,
          color, trail: [], mode: 'bezier', curve: (Math.random() - 0.5) * 160, alive: true, kind: 'birth',
        });
      }, i * 45);
    }
  }
  // 中央 → 右侧：晋级金色粒子
  promote(count = 14, color = '#FFD36A') {
    const a = this.center('#survival-wrap');
    const b = this.point('#right-panel', 0.5, 0.35);
    for (let i = 0; i < count; i++) {
      setTimeout(() => {
        this.parts.push({
          x: a.x + (Math.random() - 0.5) * 140, y: a.y + (Math.random() - 0.5) * 100,
          tx: b.x + (Math.random() - 0.5) * 70, ty: b.y + (Math.random() - 0.5) * 60,
          t: 0, dur: 1200 + Math.random() * 500, size: 2.4 + Math.random() * 2,
          color, trail: [], mode: 'bezier', curve: (Math.random() - 0.5) * 190, alive: true, kind: 'promote',
        });
      }, i * 55);
    }
    this.pulses.push({ x: a.x, y: a.y, r: 4, max: 190, t: 0, dur: 1100, color, width: 2 });
    this.pulses.push({ x: b.x, y: b.y, r: 4, max: 120, t: 0, dur: 1000, color, width: 1.6, delay: 550 });
  }
  // 中央 → 底部：淘汰坠落 / 墓地沉积
  eliminate(count = 10, color = '#FF365D') {
    const a = this.center('#survival-wrap');
    const b = this.point('#bottom-panel', 0.5, 0.1);
    for (let i = 0; i < count; i++) {
      setTimeout(() => {
        this.parts.push({
          x: a.x + (Math.random() - 0.5) * 180, y: a.y + (Math.random() - 0.5) * 110,
          tx: b.x + (Math.random() - 0.5) * Math.max(200, this.w * 0.35), ty: b.y,
          t: 0, dur: 1000 + Math.random() * 600, size: 2 + Math.random() * 1.8,
          color: Math.random() < 0.3 ? '#FF9700' : color, trail: [],
          mode: 'fall', curve: 0, alive: true, kind: 'eliminate',
        });
      }, i * 35);
    }
    this.graves.push({
      x: b.x + (Math.random() - 0.5) * Math.max(220, this.w * 0.38),
      y: b.y + Math.random() * 8, age: 0, life: 12, color,
    });
    if (this.graves.length > this.maxGraves) this.graves.shift();
  }
  // 中央 → 左侧：DNA 回流（下一代进化）
  dna(count = 12, color = '#756BFF') {
    const a = this.center('#survival-wrap');
    const b = this.point('#ai-core-wrap', 0.5, 0.5);
    for (let i = 0; i < count; i++) {
      setTimeout(() => {
        this.parts.push({
          x: a.x + (Math.random() - 0.5) * 120, y: a.y + (Math.random() - 0.5) * 90,
          tx: b.x + (Math.random() - 0.5) * 40, ty: b.y + (Math.random() - 0.5) * 30,
          t: 0, dur: 1100 + Math.random() * 450, size: 2 + Math.random() * 1.6,
          color, trail: [], mode: 'bezier', curve: (Math.random() - 0.5) * 130, alive: true, kind: 'dna',
        });
      }, i * 50);
    }
    this.pulses.push({ x: b.x, y: b.y, r: 4, max: 110, t: 0, dur: 1000, color, width: 1.5, delay: 800 });
  }
  // 信号脉冲：中央 + 行情 + 右侧 三区共振
  resonance(side) {
    const color = side === 'SELL' ? '#00C98D' : '#FF4D5E';
    const zones = ['#market', '#survival-wrap', '#signal-box'];
    zones.forEach((sel, i) => {
      const p = this.center(sel);
      this.pulses.push({ x: p.x, y: p.y, r: 2, max: 140, t: 0, dur: 750, color, width: 1.5, delay: i * 90 });
    });
  }
  // 风险冲击波（中央）
  shock(color = '#FF365D') {
    const p = this.center('#survival-wrap');
    this.pulses.push({ x: p.x, y: p.y, r: 6, max: 240, t: 0, dur: 900, color, width: 2.2 });
  }
  _loop(now) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);
    const dt = Math.min(50, now - (this._last || now));
    this._last = now;
    // 脉冲环
    for (const p of this.pulses) {
      if (p.delay && p.delay > 0) { p.delay -= dt; continue; }
      p.t += dt;
      const k = p.t / p.dur;
      if (k >= 1) { p.dead = true; continue; }
      const r = p.r + (p.max - p.r) * (1 - Math.pow(1 - k, 2.2));
      ctx.save();
      ctx.globalAlpha = (1 - k) * 0.75;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = p.width * (1 - k * 0.5);
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    this.pulses = this.pulses.filter(p => !p.dead);
    // 墓地沉积层
    for (const g of this.graves) {
      g.age += dt / 1000;
      const k = Math.max(0, 1 - g.age / g.life);
      if (k <= 0) continue;
      ctx.save();
      ctx.globalAlpha = 0.28 * k;
      ctx.fillStyle = g.color;
      ctx.beginPath();
      ctx.ellipse(g.x, g.y, 10 + (1 - k) * 8, 2.5 + (1 - k) * 1.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    this.graves = this.graves.filter(g => g.age < g.life);
    // 粒子
    for (const pt of this.parts) {
      pt.t += dt;
      const k = Math.min(1, pt.t / pt.dur);
      let x, y;
      if (pt.mode === 'fall') {
        const ease = k * k * 0.35 + k * 0.65;
        x = pt.x + (pt.tx - pt.x) * ease + Math.sin(k * 9 + pt.size) * 14 * (1 - k);
        y = pt.y + (pt.ty - pt.y) * ease;
      } else {
        const e = 1 - Math.pow(1 - k, 2.4);
        x = pt.x + (pt.tx - pt.x) * e;
        y = pt.y + (pt.ty - pt.y) * e + Math.sin(e * Math.PI) * pt.curve;
      }
      pt.trail.push({ x, y });
      if (pt.trail.length > 7) pt.trail.shift();
      const alpha = k > 0.82 ? (1 - k) / 0.18 : 1;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = pt.color;
      ctx.fillStyle = pt.color;
      ctx.shadowColor = pt.color;
      ctx.shadowBlur = 10;
      ctx.lineWidth = Math.max(0.6, pt.size * 0.55);
      ctx.beginPath();
      pt.trail.forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y));
      ctx.stroke();
      ctx.globalAlpha = alpha * 0.95;
      ctx.beginPath();
      ctx.arc(x, y, pt.size, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      if (k >= 1) pt.alive = false;
    }
    this.parts = this.parts.filter(p => p.alive);
    if (this.graves.length) {
      // 墓地微光
      for (const g of this.graves) {
        ctx.save();
        ctx.globalAlpha = 0.12 * Math.max(0, 1 - g.age / g.life);
        ctx.strokeStyle = '#FF365D';
        ctx.beginPath();
        ctx.arc(g.x, g.y, 14, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
    requestAnimationFrame(this._loop);
  }
}

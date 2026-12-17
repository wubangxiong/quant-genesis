// Web Audio 全程序化音效：环境低频、计算脉冲、破裂、危机冲击、死亡浪潮
import { CONFIG } from './config.js';

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.ready = false;
    this.noiseBuf = null;
    this.ambGain = null;
    this.waveGain = null;
    this.chargeGain = null;
    this.chargeOsc = null;
    this.chargeCache = 0;
    this.tension = 0;
    this.crackleAcc = 0;
    this.pulseTimer = 0;
  }

  start() {
    if (this.ready) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : CONFIG.audio.master;
    this.master.connect(ctx.destination);

    // 噪声缓冲
    const len = Math.floor(ctx.sampleRate);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let s = 0;
    for (let i = 0; i < len; i++) { s = s * 0.9 + (Math.random() * 2 - 1) * 0.1; d[i] = s * 2.6; }
    this.noiseBuf = buf;

    // 深空环境低频
    const amb = ctx.createGain();
    amb.gain.value = 0;
    amb.connect(this.master);
    amb.gain.setTargetAtTime(CONFIG.audio.ambient, ctx.currentTime, 1.8);
    this.ambGain = amb;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 230; lp.Q.value = 0.7;
    lp.connect(amb);
    for (const f of [55, 82.41, 110.3]) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = f;
      o.detune.value = (Math.random() - 0.5) * 10;
      const g = ctx.createGain();
      g.gain.value = 0.26;
      o.connect(g); g.connect(lp); o.start();
    }
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.09;
    const lg = ctx.createGain();
    lg.gain.value = 0.05;
    lfo.connect(lg); lg.connect(amb.gain); lfo.start();

    // 死亡浪潮噪声层
    const ws = ctx.createBufferSource();
    ws.buffer = buf; ws.loop = true;
    const wf = ctx.createBiquadFilter();
    wf.type = 'lowpass'; wf.frequency.value = 760;
    this.waveGain = ctx.createGain();
    this.waveGain.gain.value = 0;
    ws.connect(wf); wf.connect(this.waveGain); this.waveGain.connect(this.master);
    ws.start();

    // 危机前窒息蓄力：极低频暗涌，随时间迅速抬升
    const co = ctx.createOscillator();
    co.type = 'sine';
    co.frequency.value = 36;
    const cg = ctx.createGain();
    cg.gain.value = 0;
    co.connect(cg); cg.connect(this.master);
    co.start();
    this.chargeOsc = co;
    this.chargeGain = cg;

    this.ready = true;
    if (ctx.state === 'suspended') ctx.resume();
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.ready) this.master.gain.setTargetAtTime(this.muted ? 0 : CONFIG.audio.master, this.ctx.currentTime, 0.05);
    return this.muted;
  }

  noise(dur, vol, freq, q = 1, ftype = 'bandpass') {
    if (!this.ready || this.muted) return;
    const ctx = this.ctx, now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = ftype; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0003, vol), now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(now, Math.random() * 0.5);
    src.stop(now + dur + 0.05);
  }

  crackle() {
    this.noise(0.04 + Math.random() * 0.09, 0.08 + Math.random() * 0.14, 1300 + Math.random() * 3200, 1.3);
  }

  boom(strength = 1) {
    if (!this.ready || this.muted) return;
    const ctx = this.ctx, now = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(118, now);
    o.frequency.exponentialRampToValueAtTime(30, now + 1.15);
    const g = ctx.createGain();
    g.gain.setValueAtTime(CONFIG.audio.boom * strength, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.5);
    o.connect(g); g.connect(this.master);
    o.start(now); o.stop(now + 1.6);
    this.noise(1.0, 0.42 * strength, 150, 0.8, 'lowpass');
  }

  // 危机前蓄力电平（0..1），在危机到来瞬间由外部归零
  setCharge(v) {
    const val = Math.max(0, Math.min(1, v));
    this.tension = val;
    if (!this.ready) return;
    if (Math.abs(val - this.chargeCache) < 0.01) return;
    this.chargeCache = val;
    const now = this.ctx.currentTime;
    // 窒息感：背景环境音被抽空，只剩极低频暗涌抬升，随后危机爆发
    if (this.ambGain) this.ambGain.gain.setTargetAtTime(CONFIG.audio.ambient * (1 - 0.9 * val), now, 0.06);
    this.chargeGain.gain.setTargetAtTime(val * (this.muted ? 0 : 0.6), now, 0.04);
    this.chargeOsc.frequency.setTargetAtTime(36 + val * 28, now, 0.05);
  }

  // 死亡倒计时钟声：最后存活者每消失一个敲一下
  tickBell() {
    if (!this.ready || this.muted) return;
    const ctx = this.ctx, now = ctx.currentTime;
    const base = 660 + Math.random() * 30;
    for (const [mult, vol, type] of [[1, 0.65, 'triangle'], [2.02, 0.22, 'sine'], [3.01, 0.08, 'sine']]) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = base * mult;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(CONFIG.audio.bell * vol, now + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 1.6);
      o.connect(g); g.connect(this.master);
      o.start(now); o.stop(now + 1.7);
    }
  }

  // 数字机械音
  digital() {
    if (!this.ready || this.muted) return;
    const ctx = this.ctx, now = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(880 + Math.random() * 520, now);
    o.frequency.exponentialRampToValueAtTime(420, now + 0.03);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.035, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    o.connect(g); g.connect(this.master);
    o.start(now); o.stop(now + 0.06);
  }

  // 终局金属音
  chime() {
    if (!this.ready || this.muted) return;
    const ctx = this.ctx, now = ctx.currentTime;
    [523.25, 783.99, 1046.5, 1567.98].forEach((f, i) => {
      const o = ctx.createOscillator();
      o.type = i === 3 ? 'sine' : 'triangle';
      o.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now + i * 0.06);
      g.gain.exponentialRampToValueAtTime(CONFIG.audio.bell * (i === 3 ? 0.3 : 0.55), now + i * 0.06 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.06 + 2.8);
      o.connect(g); g.connect(this.master);
      o.start(now + i * 0.06); o.stop(now + i * 0.06 + 3.0);
    });
  }

  // 每帧驱动：deathCount 为当前死亡密度（本月死亡或衰减值）
  update(dt, deathCount, finale = false) {
    if (!this.ready) return;
    const density = Math.max(0, Math.min(1, deathCount / 1800));
    const sil = 1 - this.tension;
    const now = this.ctx.currentTime;
    this.waveGain.gain.setTargetAtTime(density * 0.17 * sil, now, 0.15);

    if (deathCount > 0 && this.tension < 0.6) {
      this.crackleAcc += dt * (14 + 54 * density);
      let voices = 0;
      while (this.crackleAcc >= 1 && voices < 3) {
        this.crackleAcc -= 1;
        this.crackle();
        voices++;
      }
      if (this.crackleAcc > 4) this.crackleAcc = 4;
    }

    this.pulseTimer -= dt;
    if (this.pulseTimer <= 0) {
      this.pulseTimer = finale ? 1.1 : 0.62;
      if (!this.muted && this.tension < 0.3) {
        const ctx = this.ctx, t = ctx.currentTime;
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.value = 420 + Math.random() * 180;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.022, t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
        o.connect(g); g.connect(this.master);
        o.start(t); o.stop(t + 0.16);
      }
    }
  }
}

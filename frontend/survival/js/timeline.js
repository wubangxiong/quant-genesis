// 60 秒统一时间轴：所有演出均由 t 推导，无独立定时器
import { CONFIG } from './config.js';
import { strategyPosition } from './simulation.js';

const TL = CONFIG.timeline;
const EVENTS = CONFIG.events;
const heroPos = { x: 0, y: 0, z: 0 };
strategyPosition(CONFIG.sim.heroId - 1, heroPos);

// 危机镜头与震动强度
const MODE_INFO = {
  implode: { shot: 'wide', amp: 0.45, win: 0.55 },
  wall: { shot: 'crisis', amp: 0.75, win: 1.1 },
  gravity: { shot: 'fall', amp: 0.8, win: 0.6 },
  erode: { shot: 'disaster', amp: 0.3, win: 1.6 },
  pulse: { shot: 'crisis', amp: 0.9, win: 0.7 },
  squeeze: { shot: 'squeeze', amp: 0.55, win: 1.1 }
};

// 2020 四轮脉冲时刻（与冲击波同步）
export const PULSE_TIMES = (() => {
  const ev = EVENTS.find(e => e.mode === 'pulse');
  if (!ev) return [];
  const span = (ev.end - 1.15 - ev.peak) / 3;
  return [0, 1, 2, 3].map(i => ev.peak + span * i);
})();

// 非危机段机位表
const SEGS = [
  { t0: 0.0, t1: 3.0, name: 'flyin' },
  { t0: 3.0, t1: 5.4, name: 'wide' },
  { t0: 5.4, t1: 7.4, name: 'orbit' },
  { t0: 7.4, t1: 13.6, name: 'crisis' },
  { t0: 13.6, t1: 16.4, name: 'orbit' },
  { t0: 16.4, t1: 20.0, name: 'macro' },
  { t0: 20.0, t1: 22.2, name: 'orbit' },
  { t0: 22.2, t1: 25.1, name: 'fall' },
  { t0: 25.1, t1: 27.4, name: 'wide' },
  { t0: 27.4, t1: 31.5, name: 'disaster' },
  { t0: 31.5, t1: 33.7, name: 'orbit' },
  { t0: 33.7, t1: 39.4, name: 'crisis' },
  { t0: 39.4, t1: 42.0, name: 'wide' },
  { t0: 42.0, t1: 44.6, name: 'orbit' },
  { t0: 44.6, t1: 45.2, name: 'wide' },
  { t0: 45.2, t1: 48.7, name: 'squeeze' },
  { t0: 48.7, t1: 50.0, name: 'wide' },
  { t0: 50.0, t1: 60.0, name: 'finale' }
];

export function monthAt(t) {
  if (t <= TL[0].t) return TL[0].m;
  for (let i = 1; i < TL.length; i++) {
    const b = TL[i];
    if (t <= b.t) {
      const a = TL[i - 1];
      const k = (t - a.t) / Math.max(1e-6, b.t - a.t);
      return a.m + (b.m - a.m) * k;
    }
  }
  return TL[TL.length - 1].m;
}

export function eventAt(t) {
  for (const ev of EVENTS) if (t >= ev.time && t <= ev.end) return ev;
  return null;
}

export function subtitleAt(t) {
  for (let i = 0; i < CONFIG.subtitles.length; i++) {
    const s = CONFIG.subtitles[i];
    if (t >= s.t0 && t <= s.t1) return i;
  }
  return -1;
}

export function isMacro(t) {
  return t >= 16.4 && t <= 20.0;
}

export function isFinale(t) {
  return t >= 50.0;
}

export function isLogo(t) {
  return t >= CONFIG.logoStart;
}

// 重大危机前 0.55 秒的窒息蓄力（0..1）；到达危机时刻硬切归零，先安静再爆发
export function preCrisisAt(t) {
  let v = 0;
  for (const ev of EVENTS) {
    const d = ev.time - t;
    if (d > 0 && d < 0.55) {
      const k = 1 - d / 0.55;
      const e = k * k * (3 - 2 * k);
      if (e > v) v = e;
    }
  }
  return v;
}

export function preCrisisEventAt(t) {
  for (const ev of EVENTS) {
    const d = ev.time - t;
    if (d > 0 && d < 0.55) return ev;
  }
  return null;
}

// 当前机位：返回 { name, p, shake, focus }
export function shotAt(t) {
  let seg = SEGS[SEGS.length - 1];
  for (const s of SEGS) {
    if (t >= s.t0 && t < s.t1) { seg = s; break; }
  }
  const p = Math.max(0, Math.min(1, (t - seg.t0) / Math.max(1e-6, seg.t1 - seg.t0)));
  let shake = 0;
  for (const ev of EVENTS) {
    if (t < ev.time || t > ev.end) continue;
    const info = MODE_INFO[ev.mode] || { amp: 0.4, win: 0.7 };
    const d = Math.abs(t - ev.peak) / info.win;
    shake = Math.max(shake, info.amp * (0.12 + 0.88 * Math.exp(-d * d)));
  }
  if (PULSE_TIMES.length) {
    for (const pt of PULSE_TIMES) {
      const d = Math.abs(t - pt) / 0.42;
      shake = Math.max(shake, 0.9 * Math.exp(-d * d));
    }
  }
  const focus = seg.name === 'macro' ? heroPos : null;
  return { name: seg.name, p, shake, focus };
}

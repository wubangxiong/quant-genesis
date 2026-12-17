// 主入口：组装全部模块，由 60 秒统一时间轴驱动整场演出
import { CONFIG } from './config.js';
import { generateMarket } from './market.js';
import { StrategySimulation } from './simulation.js';
import { createScene } from './scene.js';
import { StrategyParticles } from './particles.js';
import { DeathEffects } from './deathEffects.js';
import { CrisisFX } from './shockwave.js';
import { CameraDirector } from './camera.js';
import { monthAt, eventAt, shotAt, PULSE_TIMES, isLogo, preCrisisAt } from './timeline.js';
import { HUD } from './hud.js';
import { ChartPanel } from './chart.js';
import { AudioEngine } from './audio.js';
import { Controls } from './controls.js';
import { Finale } from './finale.js';

const $ = id => document.getElementById(id);
const market = generateMarket(CONFIG.seed);
let sim = new StrategySimulation(CONFIG.seed);

const {
  scene, camera, resize: resizeScene, render,
  setTension: setSceneTension, setQuality, getQuality, getPixelRatio
} = createScene($('gl'));
const particles = new StrategyParticles(scene, sim);
const deathFx = new DeathEffects(scene, sim);
const crisis = new CrisisFX(scene);
const director = new CameraDirector(camera);
const audio = new AudioEngine();
const hud = new HUD(sim, audio);
const chart = new ChartPanel(sim, market);
const finale = new Finale(sim, particles, camera);

let t = 0;            // 演出时间（秒，0..63.5 后循环）
let time = 0;         // 渲染时钟（持续累加，用于呼吸/扫描线/尘埃）
let speed = 1;
let paused = false;
let started = false;
let last = performance.now();
let lastEv = null;
let pulseIdx = 0;
let chimed = false;
let bellPending = 0;  // 死亡倒计时待敲钟数
let bellTimer = 0;
let emaDt = 1 / 60;   // 帧耗时平滑值，用于自适应画质
let qCheck = 0;

// 事件峰与脉冲形成的图表闪光
function calcFlash(tt) {
  let f = 0;
  for (const ev of CONFIG.events) {
    const d = (tt - ev.peak) / 0.55;
    const v = Math.exp(-d * d) * 0.7;
    if (v > f) f = v;
  }
  for (const pt of PULSE_TIMES) {
    const d = (tt - pt) / 0.45;
    const v = Math.exp(-d * d);
    if (v > f) f = v;
  }
  return f;
}

// 重置整场演出；targetT > 0 时静默快进模拟到对应月份（跳转事件用）
function resetAll(targetT = 0) {
  finale.reset();
  sim = new StrategySimulation(CONFIG.seed);
  hud.sim = sim;
  chart.sim = sim;
  finale.sim = sim;
  const targetMonth = Math.min(CONFIG.sim.months, Math.floor(monthAt(targetT)));
  while (sim.processed < targetMonth) sim.stepNext();
  particles.reset(sim);
  particles.sync();
  deathFx.reset(sim);
  crisis.startEvent(null);
  director.reset();
  hud.reset();
  chart.reset();
  t = targetT;
  lastEv = null;
  pulseIdx = PULSE_TIMES.filter(pt => pt <= targetT).length;
  chimed = false;
  bellPending = 0;
  bellTimer = 0;
}

// 按时间轴推进模拟月份，并把死亡交给碎片系统
function advanceSim() {
  const targetMonth = Math.min(CONFIG.sim.months, Math.floor(monthAt(t)));
  let remaining = CONFIG.render.deathBudgetPerFrame;
  let deaths = 0;
  let stepped = false;
  while (sim.processed < targetMonth) {
    const m = sim.processed;
    const before = sim.aliveCount;
    const list = sim.stepNext();
    stepped = true;
    const n = list.length;
    hud.onStep(n);
    deaths += n;
    // 死亡倒计时：仅剩 100 个之后，每消失一个排队敲一声钟
    const after = sim.aliveCount;
    if (n > 0) {
      const under = before <= 100 ? n : Math.max(0, Math.min(n, 100 - after));
      if (under > 0) bellPending += under;
    }
    if (n && remaining > 0) {
      const ev = CONFIG.events.find(e => m >= e.monthStart && m <= e.monthEnd);
      remaining -= deathFx.spawnDeaths(list, sim, ev ? ev.mode : 'default', remaining);
    }
  }
  if (stepped) particles.sync();
  return deaths;
}

// —— 尺寸与竖屏 ——
function applyAspect() {
  if (document.body.classList.contains('force-portrait')) {
    camera.aspect = 9 / 16;
    camera.updateProjectionMatrix();
  }
}
function syncPixelRatio() {
  const pr = getPixelRatio();
  particles.setPixelRatio(pr);
  deathFx.setPixelRatio(pr);
}
function onResize() {
  resizeScene();
  applyAspect();
  syncPixelRatio();
  chart.resize();
  finale.resize();
}
window.addEventListener('resize', onResize);
onResize();

// —— 控制回调 ——
function jumpEvent(dir) {
  const evs = CONFIG.events;
  let target = 0;
  if (dir > 0) {
    const next = evs.find(e => e.time > t + 0.2);
    target = next ? next.time : 0;
  } else {
    const prev = [...evs].reverse().find(e => e.time < t - 0.5);
    target = prev ? prev.time : 0;
  }
  resetAll(target);
  paused = false;
  controls.setPaused(false);
}

const controls = new Controls({
  togglePause() { paused = !paused; controls.setPaused(paused); },
  restart() { resetAll(0); paused = false; controls.setPaused(false); },
  toggleMute() { controls.setMuted(audio.toggleMute()); },
  nextCamera() { director.cycleShot(); },
  cycleSpeed() {
    speed = speed === 1 ? 2 : speed === 2 ? 3 : 1;
    controls.setSpeed(speed);
  },
  setSpeed(s) { speed = s; controls.setSpeed(s); },
  toggleFullscreen() {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
    else document.exitFullscreen?.();
  },
  toggleHide() {
    const hidden = document.body.classList.toggle('hide-ui');
    controls.setHide(hidden);
  },
  togglePortrait() {
    document.body.classList.toggle('force-portrait');
    resizeScene();
    applyAspect();
    syncPixelRatio();
    chart.resize();
    finale.resize();
  },
  jumpEvent
});

// —— 启动 ——
const startScreen = $('start-screen');
function begin() {
  if (started) return;
  started = true;
  audio.start();
  startScreen.classList.add('gone');
  last = performance.now();
  audio.boom(0.5);
}
$('start-btn').addEventListener('click', begin);
document.addEventListener('visibilitychange', () => { last = performance.now(); });

// —— 嵌入模式（QUANT GENESIS 中央组件）：自动开场 + postMessage 桥 ——
const EMBED = new URLSearchParams(location.search).has('embed') || document.body.classList.contains('embed');
if (EMBED) {
  document.body.classList.add('embed');
  setTimeout(() => { audio.muted = true; begin(); paused = false; }, 60);
  window.addEventListener('message', ev => {
    const d = ev.data || {};
    if (d.type === 'qg:cmd') {
      if (d.cmd === 'pause') paused = true;
      else if (d.cmd === 'play') { paused = false; if (!started) begin(); }
      else if (d.cmd === 'restart') { resetAll(0); paused = false; }
      else if (d.cmd === 'speed') { speed = Math.max(0.25, Math.min(4, +d.value || 1)); }
      else if (d.cmd === 'shot') director.cycleShot();
      else if (d.cmd === 'jump') resetAll(+d.value || 0);
      else if (d.cmd === 'mute') audio.muted = true;
    }
  });
  setInterval(() => {
    try {
      parent.postMessage({
        type: 'qg:state', t, alive: sim.aliveCount, year: sim.currentYear,
        paused, started, mode: 'SURVIVAL'
      }, '*');
    } catch (e) { /* 父窗口不可达时忽略 */ }
  }, 500);
}

// —— 主循环 ——
function frame(now) {
  requestAnimationFrame(frame);
  const rawDt = Math.min(0.05, Math.max(0, (now - last) / 1000));
  last = now;
  const dt = started && !paused ? rawDt : 0;
  time += rawDt;

  // 性能监测：持续低于 40fps 时逐级降低画质，保证时间轴不卡顿
  if (dt > 0) {
    emaDt = emaDt * 0.94 + rawDt * 0.06;
    qCheck += rawDt;
    if (qCheck > 2.0) {
      qCheck = 0;
      if (emaDt > 1 / 40 && getQuality() < 3) {
        setQuality(getQuality() + 1);
        applyAspect();
        syncPixelRatio();
      }
    }
  }

  let deaths = 0;
  if (dt > 0) {
    // 死亡倒计时：最后 100 个时整体放慢（镜头与演出同步减速）
    const slow = sim.aliveCount <= 100 ? 0.55 : 1;
    const sdt = dt * slow;
    t += sdt * speed;
    if (t >= CONFIG.duration + CONFIG.loopHold) resetAll(0);

    while (pulseIdx < PULSE_TIMES.length && t >= PULSE_TIMES[pulseIdx]) {
      crisis.pulse(0, 1);
      audio.boom(0.75);
      pulseIdx++;
    }
    const ev = eventAt(t);
    if (ev !== lastEv) {
      lastEv = ev;
      crisis.startEvent(ev);
      if (ev) audio.boom(ev.mode === 'wall' ? 1.0 : 0.85);
    }
    deaths = advanceSim();
    if (isLogo(t) && !chimed) { chimed = true; audio.chime(); }

    // 每消失一个敲一声钟，按节拍疏散避免叠音
    if (bellPending > 0) {
      bellTimer -= dt;
      let voices = 0;
      while (bellPending > 0 && bellTimer <= 0 && voices < 3) {
        audio.tickBell();
        bellPending--;
        bellTimer += 0.06;
        voices++;
      }
      if (bellTimer < 0) bellTimer = 0;
    }
  }

  // 窒息感：重大危机前短暂静默压暗，到达危机时刻一次爆发
  const tension = preCrisisAt(t);
  particles.setTension(tension);
  setSceneTension(tension);
  director.setTension(tension);
  audio.setCharge(tension);

  const shot = shotAt(t);
  director.setShot(shot.name, shot.p, shot.focus, shot.shake);
  const slowNow = sim.aliveCount <= 100 && dt > 0 ? 0.55 : 1;
  const edt = dt * slowNow;
  director.update(edt, time);
  crisis.update(edt, t, camera);
  deathFx.update(edt);
  particles.update(time);
  hud.update(t, edt, lastEv);
  chart.update(time, monthAt(t), calcFlash(t));
  finale.update(t, time);
  if (dt > 0) audio.update(edt, deaths, t >= 50);
  render(time);
}

requestAnimationFrame(frame);

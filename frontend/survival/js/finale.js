// 终局：幸存者亮金、统计、金句、金色粒子重组 3D LOGO、开源信息
import * as THREE from 'three';
import { CONFIG } from './config.js';
import { mulberry32 } from './market.js';
import { LOGO_VERTEX, LOGO_FRAGMENT } from './shaders.js';

const $ = id => document.getElementById(id);
const ease = p => { p = Math.max(0, Math.min(1, p)); return p * p * (3 - 2 * p); };

export class Finale {
  constructor(sim, particles, camera) {
    this.sim = sim;
    this.particles = particles;
    this.camera = camera;
    this.root = $('finale');
    this.linesEl = $('finale-lines');
    this.brand = $('finale-brand');
    this.canvas = $('logo');
    this.nameEl = $('finale-name');
    this.cnEl = $('finale-cn');
    this.ghEl = $('finale-gh');
    this.entered = false;
    this.logoBuilt = false;
    this.logoShown = false;
    this.logoPoints = null;
    this.logoMat = null;
    this.lines3d = null;
    this.ldpr = Math.min(window.devicePixelRatio || 1, CONFIG.render.maxPixelRatio);
  }

  resize() {
    this.ldpr = Math.min(window.devicePixelRatio || 1, CONFIG.render.maxPixelRatio);
    if (this.logoMat) this.logoMat.uniforms.uPixelRatio.value = this.ldpr;
    // 窗口尺寸或横竖屏变化后，按新的相机取景重建 LOGO 粒子
    if (this.logoPoints) this.disposeLogo();
  }

  disposeLogo() {
    if (this.logoPoints) {
      this.particles.scene.remove(this.logoPoints);
      this.logoPoints.geometry.dispose();
      if (this.logoMat) this.logoMat.dispose();
    }
    this.logoPoints = null;
    this.logoMat = null;
    this.logoBuilt = false;
  }

  reset() {
    this.entered = false;
    this.logoShown = false;
    this.disposeLogo();
    this.root.classList.add('hidden');
    this.brand.style.opacity = '0';
    this.canvas.style.opacity = '0';
    this.linesEl.innerHTML = '';
    if (this.lines3d) {
      this.particles.scene.remove(this.lines3d);
      this.lines3d.geometry.dispose();
      this.lines3d.material.dispose();
      this.lines3d = null;
    }
    this.particles.setGold(0);
  }

  enter() {
    this.entered = true;
    this.root.classList.remove('hidden');
    const stats = this.sim.getStats();
    const rate = ((stats.alive / stats.total) * 100).toFixed(3) + '%';
    this.linesEl.style.opacity = '0';
    this.linesEl.innerHTML =
      `<div class="fin-row"><span>TOTAL STRATEGIES</span><b>${stats.total.toLocaleString('en-US')}</b></div>` +
      `<div class="fin-row"><span>SURVIVED</span><b>${stats.alive.toLocaleString('en-US')}</b></div>` +
      `<div class="fin-row"><span>SURVIVAL RATE</span><b>${rate}</b></div>` +
      `<div class="fin-quote">活下来，比预测未来更难。</div>`;
    this.nameEl.textContent = CONFIG.software.name;
    this.cnEl.textContent = CONFIG.software.finalCn;
    this.ghEl.textContent = CONFIG.software.github;
    const survivors = this.sim.getSurvivors([]);
    this.lines3d = this.particles.buildSurvivorLines(survivors);
  }

  // 采样项目名称字形，映射到相机前方空间的 3D 目标点
  buildLogo() {
    this.disposeLogo();
    const w = 640, h = 150;
    const off = document.createElement('canvas');
    off.width = w; off.height = h;
    const c = off.getContext('2d', { willReadFrequently: true });
    c.fillStyle = '#fff';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    let size = 96;
    c.font = `300 ${size}px "Arial", "Helvetica Neue", sans-serif`;
    while (c.measureText(CONFIG.software.name).width > w * 0.92 && size > 16) {
      size -= 4;
      c.font = `300 ${size}px "Arial", "Helvetica Neue", sans-serif`;
    }
    c.fillText(CONFIG.software.name, w / 2, h / 2);
    const img = c.getImageData(0, 0, w, h).data;
    const pts = [];
    for (let y = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        if (img[(y * w + x) * 4 + 3] > 110) pts.push(x, y);
      }
    }
    const total = pts.length / 2;
    if (!total) return;

    const D = 110;
    const cam = this.camera;
    const vh = 2 * D * Math.tan((cam.fov * Math.PI / 180) / 2);
    const vw = vh * cam.aspect;
    const logoW = Math.min(vw * 0.68, 98);
    const scale = logoW / w;

    // 目标点数：兼顾字形细节与性能
    const keep = Math.min(total, 2400);
    const rng = mulberry32(CONFIG.seed ^ 0x2545f491);
    const pos = new Float32Array(keep * 3);
    const start = new Float32Array(keep * 3);
    const seeds = new Float32Array(keep);
    const sizes = new Float32Array(keep);

    for (let i = 0; i < keep; i++) {
      // 确定性抽样：若点数少于总采样则随机抽取
      const j = total > keep ? Math.floor(rng() * total) * 2 : i * 2;
      const tx = (pts[j] - w / 2) * scale;
      const ty = -(pts[j + 1] - h / 2) * scale;
      pos[i * 3] = tx;
      pos[i * 3 + 1] = ty;
      pos[i * 3 + 2] = -D;

      // 起始位置：散布在视野四周的 3D 空间，随后向字形汇聚
      const ang = rng() * Math.PI * 2;
      const rad = 0.45 + rng() * 0.85;
      start[i * 3] = Math.cos(ang) * vw * 0.62 * rad;
      start[i * 3 + 1] = Math.sin(ang) * vh * 0.46 * rad;
      start[i * 3 + 2] = -D + (rng() - 0.5) * 64;

      seeds[i] = rng();
      sizes[i] = 1.7 + rng() * 1.5;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aStart', new THREE.BufferAttribute(start, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -D), 240);

    this.logoMat = new THREE.ShaderMaterial({
      vertexShader: LOGO_VERTEX,
      fragmentShader: LOGO_FRAGMENT,
      uniforms: {
        uProgress: { value: 0 },
        uTime: { value: 0 },
        uPixelRatio: { value: this.ldpr }
      },
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending
    });
    this.logoPoints = new THREE.Points(geo, this.logoMat);
    this.logoPoints.frustumCulled = false;
    this.logoPoints.renderOrder = 10;
    this.particles.scene.add(this.logoPoints);
    this.logoBuilt = true;
  }

  update(t, time) {
    const s = CONFIG.logoStart;
    if (t < 50) {
      if (this.entered) this.reset();
      return;
    }
    if (!this.entered) this.enter();

    const pin = ease((t - 50) / 1.2);
    if (t < s) this.linesEl.style.opacity = String(pin);
    else if (!this.logoShown) this.linesEl.style.opacity = String(Math.max(0, 1 - (t - s) / 0.45));

    const gold = ease((t - 50) / 2.0);
    this.particles.setGold(gold);
    if (this.lines3d) {
      const fade = t >= s ? Math.max(0, 1 - (t - s) / 0.9) : 1;
      this.lines3d.material.opacity = 0.13 * gold * fade * (0.75 + 0.25 * Math.sin(time * 2.2));
    }

    if (t >= s) {
      if (!this.logoBuilt) this.buildLogo();
      if (!this.logoShown) {
        this.logoShown = true;
        this.linesEl.innerHTML = CONFIG.software.finalLines
          .map(l => `<div class="fin-row"><b>${l}</b></div>`).join('');
        this.linesEl.style.opacity = '1';
        this.canvas.style.opacity = '0';
        if (this.logoPoints) this.logoPoints.visible = true;
      }
      const p = Math.max(0, Math.min(1, (t - s) / (CONFIG.logoEnd - s)));
      if (this.logoMat && this.logoPoints) {
        this.logoMat.uniforms.uProgress.value = p;
        this.logoMat.uniforms.uTime.value = time;
        // LOGO 粒子始终悬浮在镜头正前方，随拉远镜头一起后退
        this.logoPoints.position.copy(this.camera.position);
        this.logoPoints.quaternion.copy(this.camera.quaternion);
      }
      if (p > 0.66) this.brand.style.opacity = '1';
    } else {
      this.canvas.style.opacity = '0';
      if (this.logoPoints) this.logoPoints.visible = false;
    }
  }
}

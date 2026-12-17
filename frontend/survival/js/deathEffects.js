// 死亡特效：红色碎片、短拖尾、重力坠落瀑布
import * as THREE from 'three';
import { CONFIG } from './config.js';
import { strategyPosition } from './simulation.js';
import { mulberry32 } from './market.js';
import { FRAG_VERTEX, FRAG_FRAGMENT } from './shaders.js';

export class DeathEffects {
  constructor(scene, sim) {
    this.scene = scene;
    this.sim = sim;
    const P = CONFIG.render.fragmentPool;
    this.P = P;
    this.count = 0;
    this.pos = new Float32Array(P * 3);
    this.vel = new Float32Array(P * 3);
    this.age = new Float32Array(P);
    this.life = new Float32Array(P);
    this.grav = new Float32Array(P);
    this.size = new Float32Array(P);
    this.baseAlpha = new Float32Array(P);
    this.aColor = new Float32Array(P * 3);
    this.aAlpha = new Float32Array(P);
    this.aSize = new Float32Array(P);
    this.rng = mulberry32(CONFIG.seed ^ 0x5bd1e995);
    this.tmp = { x: 0, y: 0, z: 0 };

    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.BufferAttribute(this.aColor, 3).setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr = new THREE.BufferAttribute(this.aAlpha, 1).setUsage(THREE.DynamicDrawUsage);
    this.sizeAttr = new THREE.BufferAttribute(this.aSize, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('aColor', this.colorAttr);
    geo.setAttribute('aAlpha', this.alphaAttr);
    geo.setAttribute('aSize', this.sizeAttr);
    geo.setDrawRange(0, 0);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 600);
    this.material = new THREE.ShaderMaterial({
      vertexShader: FRAG_VERTEX, fragmentShader: FRAG_FRAGMENT,
      uniforms: { uPixelRatio: { value: 1 } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    scene.add(this.points);
    this.geometry = geo;
  }

  reset(sim) {
    if (sim) this.sim = sim;
    this.count = 0;
    this.geometry.setDrawRange(0, 0);
  }

  addOne(x, y, z, vx, vy, vz, life, size, grav, baseAlpha, r, g, b) {
    if (this.count >= this.P) return;
    const i = this.count++;
    const o = i * 3;
    this.pos[o] = x; this.pos[o + 1] = y; this.pos[o + 2] = z;
    this.vel[o] = vx; this.vel[o + 1] = vy; this.vel[o + 2] = vz;
    this.age[i] = 0; this.life[i] = life; this.grav[i] = grav;
    this.size[i] = size; this.baseAlpha[i] = baseAlpha;
    this.aColor[o] = r; this.aColor[o + 1] = g; this.aColor[o + 2] = b;
    this.aSize[i] = size; this.aAlpha[i] = baseAlpha;
  }

  // 批量生成死亡碎片；按帧预算采样，保证大规模死亡时呈红色浪潮
  spawnDeaths(deaths, sim, mode, maxFrag) {
    const n = deaths.length;
    if (!n) return 0;
    this.sim = sim;
    const budget = { used: 0, max: maxFrag };
    const detailed = n <= 80;
    const stride = n > 1400 ? Math.ceil(n / 1400) : 1;
    for (let k = 0; k < n && budget.used < budget.max; k += stride) {
      this.spawnDeath(sim, deaths[k], mode || 'default', detailed, budget);
    }
    return budget.used;
  }

  // 单个策略死亡：3-8 个碎片 + 短拖尾，方向与运动随危机类型变化
  spawnDeath(sim, idx, mode, detailed, budget) {
    const rng = this.rng;
    const tmp = this.tmp;
    strategyPosition(idx, tmp);
    const hot = rng();
    const r = 1.0;
    const g = hot > 0.72 ? 0.72 : hot > 0.35 ? 0.28 : 0.09;
    const b = hot > 0.72 ? 0.5 : hot > 0.35 ? 0.16 : 0.2;
    const shards = detailed ? 3 + Math.floor(rng() * 6) : (rng() < 0.38 ? 2 : 1);
    for (let s = 0; s < shards; s++) {
      if (budget.used >= budget.max || this.count >= this.P) break;
      let dx = rng() * 2 - 1, dy = rng() * 2 - 1, dz = rng() * 2 - 1;
      const dl = Math.hypot(dx, dy, dz) || 1;
      dx /= dl; dy /= dl; dz /= dl;
      const px = tmp.x + (rng() - 0.5) * 0.9;
      const py = tmp.y + (rng() - 0.5) * 0.9;
      const pz = tmp.z + (rng() - 0.5) * 1.4;
      let vx, vy, vz, life, size, grav;
      if (mode === 'gravity') {
        // 重力崩塌：先短暂上抛，再被强重力拉成红色碎片瀑布
        vx = dx * (2.5 + rng() * 5); vy = 1.5 - rng() * 16; vz = dz * (2 + rng() * 3.5);
        life = 1.8 + rng() * 1.7; size = 1.6 + rng() * 2.8; grav = 23;
      } else if (mode === 'implode') {
        const pl = Math.hypot(tmp.x, tmp.y, tmp.z) || 1;
        const sp = 5 + rng() * 13;
        vx = -tmp.x / pl * sp + dx * 2; vy = -tmp.y / pl * sp + dy * 2; vz = -tmp.z / pl * sp + dz * 2;
        life = 0.45 + rng() * 0.65; size = 1.2 + rng() * 1.6; grav = 0;
      } else if (mode === 'pulse') {
        const sp = 10 + rng() * 20;
        vx = dx * sp; vy = dy * sp; vz = dz * sp;
        life = 0.7 + rng() * 1.0; size = 1.4 + rng() * 2.2; grav = 3;
      } else if (mode === 'erode') {
        vx = dx * 3 + 0.8; vy = -1 - rng() * 2.5; vz = dz * 3;
        life = 1.0 + rng() * 1.3; size = 1.2 + rng() * 1.8; grav = 2.4;
      } else if (mode === 'squeeze') {
        const pl = Math.hypot(px, py, pz) || 1;
        const sp = 4 + rng() * 8;
        vx = -px / pl * sp + dx * 2.5; vy = -py / pl * sp + dy * 2.5; vz = -pz / pl * sp + dz * 2.5;
        life = 0.8 + rng() * 1.1; size = 1.3 + rng() * 1.9; grav = 0;
      } else {
        const sp = 7 + rng() * 15;
        vx = dx * sp; vy = dy * sp + 2; vz = dz * sp;
        life = 0.6 + rng() * 0.95; size = 1.3 + rng() * 2.2; grav = 8;
      }
      this.addOne(px, py, pz, vx, vy, vz, life, size, grav, 1, r, g, b);
      budget.used++;
      // 短拖尾
      if (detailed && rng() > 0.35 && budget.used < budget.max) {
        this.addOne(px - vx * 0.04, py - vy * 0.04, pz - vz * 0.04,
          vx * 0.28, vy * 0.28, vz * 0.28, life * 0.55, size * 0.55, grav * 0.5, 0.5, r, g * 0.8, b * 0.8);
        budget.used++;
      }
    }
  }

  // 每帧积分：重力下坠、淡出、熄灭回收
  update(dt) {
    const count = this.count;
    if (count === 0) return;
    const pos = this.pos, vel = this.vel, age = this.age, life = this.life;
    const grav = this.grav, size = this.size, baseAlpha = this.baseAlpha;
    const aColor = this.aColor, aAlpha = this.aAlpha, aSize = this.aSize;
    for (let i = count - 1; i >= 0; i--) {
      const na = age[i] + dt;
      if (na >= life[i]) {
        const last = --this.count;
        if (i !== last) {
          const oi = i * 3, ol = last * 3;
          pos[oi] = pos[ol]; pos[oi + 1] = pos[ol + 1]; pos[oi + 2] = pos[ol + 2];
          vel[oi] = vel[ol]; vel[oi + 1] = vel[ol + 1]; vel[oi + 2] = vel[ol + 2];
          aColor[oi] = aColor[ol]; aColor[oi + 1] = aColor[ol + 1]; aColor[oi + 2] = aColor[ol + 2];
          age[i] = age[last]; life[i] = life[last]; grav[i] = grav[last];
          size[i] = size[last]; baseAlpha[i] = baseAlpha[last];
          aAlpha[i] = aAlpha[last]; aSize[i] = aSize[last];
        }
        continue;
      }
      age[i] = na;
      const o = i * 3;
      vel[o + 1] -= grav[i] * dt;
      const drag = 1 - Math.min(0.85, 0.55 * dt);
      vel[o] *= drag; vel[o + 1] *= drag; vel[o + 2] *= drag;
      pos[o] += vel[o] * dt;
      pos[o + 1] += vel[o + 1] * dt;
      pos[o + 2] += vel[o + 2] * dt;
      const k = na / life[i];
      const fade = (1 - k) * (1 - k);
      aAlpha[i] = baseAlpha[i] * fade * (0.72 + 0.28 * Math.sin(na * 32 + i * 1.7));
      aSize[i] = size[i] * (0.5 + 0.5 * (1 - k));
    }
    if (this.count === 0) {
      this.geometry.setDrawRange(0, 0);
      return;
    }
    this.posAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
    this.geometry.setDrawRange(0, this.count);
  }

  setPixelRatio(pr) {
    this.material.uniforms.uPixelRatio.value = pr;
  }
}

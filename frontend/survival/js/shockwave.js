// 六类危机视觉：内爆、能量墙、重力冲击、侵蚀、脉冲冲击波、空间压缩
import * as THREE from 'three';
import { CONFIG } from './config.js';
import { mulberry32 } from './market.js';
import {
  WALL_VERTEX, WALL_FRAGMENT, RING_VERTEX, RING_FRAGMENT, BEAM_VERTEX, BEAM_FRAGMENT
} from './shaders.js';

export class CrisisFX {
  constructor(scene) {
    this.scene = scene;
    this.rng = mulberry32(CONFIG.seed ^ 0x3c6ef372);
    this.activeEvent = null;

    // 红色能量墙（GFC）
    this.wallMat = new THREE.ShaderMaterial({
      vertexShader: WALL_VERTEX, fragmentShader: WALL_FRAGMENT,
      uniforms: { uTime: { value: 0 }, uAlpha: { value: 0 } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending
    });
    this.wall = new THREE.Mesh(new THREE.PlaneGeometry(156, 150), this.wallMat);
    this.wall.rotation.y = Math.PI / 2;
    this.wall.position.set(-90, 4, 0);
    this.wall.visible = false;
    scene.add(this.wall);

    // 冲击波环对象池（脉冲 / 内爆 / 侵蚀）
    this.rings = [];
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: RING_VERTEX, fragmentShader: RING_FRAGMENT,
        uniforms: {
          uRadius: { value: 0 }, uWidth: { value: 0.05 }, uTime: { value: 0 },
          uAlpha: { value: 0 }, uColor: { value: new THREE.Color(CONFIG.colors.red) }
        },
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      scene.add(mesh);
      this.rings.push({ mesh, mat, age: 0, dur: 1, r0: 0.05, r1: 0.95, alpha: 1, width: 0.05, active: false });
    }
    this.pendingPulses = [];

    // 垂直向下的红色重力光束（2015）
    this.beams = [];
    const brng = mulberry32(CONFIG.seed ^ 0x6a09e667);
    for (let i = 0; i < 9; i++) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: BEAM_VERTEX, fragmentShader: BEAM_FRAGMENT,
        uniforms: { uTime: { value: 0 }, uAlpha: { value: 0 }, uSeed: { value: brng() } },
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4.5 + brng() * 3.5, 260), mat);
      mesh.position.set(-58 + i * 14.5 + (brng() - 0.5) * 5, 24, (brng() - 0.5) * 16);
      mesh.rotation.y = (brng() - 0.5) * 0.5;
      mesh.visible = false;
      scene.add(mesh);
      this.beams.push({ mesh, mat, phase: brng() * 6.28 });
    }

    // 空间压缩红框（2022）
    this.squeezeGroup = new THREE.Group();
    const boxGeo = new THREE.BoxGeometry(104, 96, 22);
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(boxGeo),
      new THREE.LineBasicMaterial({ color: new THREE.Color(CONFIG.colors.red), transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    this.squeezeEdges = edges;
    this.squeezeFaces = new THREE.Mesh(boxGeo, new THREE.MeshBasicMaterial({
      color: new THREE.Color(CONFIG.colors.red), transparent: true, opacity: 0.045,
      side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending
    }));
    this.squeezeGroup.add(edges, this.squeezeFaces);
    this.squeezeGroup.visible = false;
    scene.add(this.squeezeGroup);

    // 侵蚀环（2018）：缓慢内缩的暗红边界
    this.erodeState = { active: false, radius: 0.98, alpha: 0 };
  }

  // 事件开始：重置所有效果
  startEvent(event) {
    this.activeEvent = event;
    this.pendingPulses.length = 0;
    this.wall.visible = false;
    this.wallMat.uniforms.uAlpha.value = 0;
    for (const b of this.beams) { b.mesh.visible = false; b.mat.uniforms.uAlpha.value = 0; }
    this.squeezeGroup.visible = false;
    this.erodeState.active = false;
    this.erodeState.alpha = 0;
    if (!event) return;
    if (event.mode === 'wall') {
      this.wall.visible = true;
      this.wall.position.x = -90;
    } else if (event.mode === 'implode') {
      this.spawnRing(0.95, 0.03, 1.05, 0.9, 0.07, 0.4);
      this.spawnRing(1.02, 0.12, 1.55, 0.55, 0.05, 0.16);
    } else if (event.mode === 'gravity') {
      for (const b of this.beams) b.mesh.visible = true;
    } else if (event.mode === 'erode') {
      this.erodeState.active = true;
      this.erodeState.radius = 0.99;
    } else if (event.mode === 'squeeze') {
      this.squeezeGroup.visible = true;
    }
  }

  // 单次脉冲（2020 每轮市场冲击 / 大规模死亡）
  pulse(delay = 0, strength = 1) {
    if (delay > 0) { this.pendingPulses.push({ delay, strength }); return; }
    this.spawnRing(0.05, 0.98, 1.15, 0.95 * strength, 0.045, 0.2);
    this.spawnRing(0.02, 0.9, 1.35, 0.45 * strength, 0.03, 0.35);
  }

  spawnRing(r0, r1, dur, alpha, width, delay) {
    const r = this.rings.find((s, i) => i < 7 && !s.active && s.dur < 1e5);
    if (!r) return;
    r.active = true;
    r.age = -delay;
    r.dur = dur; r.r0 = r0; r.r1 = r1; r.alpha = alpha; r.width = width;
    r.mesh.visible = true;
    r.mat.uniforms.uWidth.value = width;
    r.mat.uniforms.uColor.value.set(CONFIG.colors.red);
  }

  update(dt, time, camera) {
    // 待触发的延迟脉冲
    for (let i = this.pendingPulses.length - 1; i >= 0; i--) {
      const p = this.pendingPulses[i];
      p.delay -= dt;
      if (p.delay <= 0) {
        this.pendingPulses.splice(i, 1);
        this.pulse(0, p.strength);
      }
    }

    // 危机主效果
    const ev = this.activeEvent;
    if (ev) {
      const dur = Math.max(0.01, ev.end - ev.time);
      const p = Math.max(0, Math.min(1, (time - ev.time) / dur));
      const fadeIn = Math.min(1, p / 0.07);
      const fadeOut = Math.min(1, (1 - p) / 0.1);
      const env = fadeIn * fadeOut;
      if (ev.mode === 'wall') {
        const e = 0.35 * p + 0.65 * (p * p * (3 - 2 * p));
        this.wall.position.x = -86 + 172 * e;
        this.wallMat.uniforms.uTime.value = time;
        this.wallMat.uniforms.uAlpha.value = env * (0.85 + 0.15 * Math.sin(time * 20));
      } else if (ev.mode === 'gravity') {
        for (const b of this.beams) {
          b.mat.uniforms.uTime.value = time;
          b.mat.uniforms.uAlpha.value = env * (0.55 + 0.35 * Math.sin(time * 9 + b.phase));
        }
      } else if (ev.mode === 'squeeze') {
        const s = 1.12 - 0.66 * (p * p * (3 - 2 * p));
        this.squeezeGroup.scale.set(s, s, s);
        this.squeezeEdges.material.opacity = env * (0.5 + 0.25 * Math.sin(time * 14));
        this.squeezeFaces.material.opacity = env * 0.055;
      } else if (ev.mode === 'erode') {
        this.erodeState.radius = 0.99 - 0.4 * p;
        this.erodeState.alpha = env * (0.11 + 0.045 * Math.sin(time * 3));
        if (this.rings[7].active === false) {
          const r = this.rings[7];
          r.active = true; r.age = 0; r.dur = 1e6; r.r0 = 0; r.r1 = 0;
          r.alpha = 0.001; r.mesh.visible = true;
          r.mat.uniforms.uColor.value.set('#FF4B1F');
        }
        const er = this.rings[7];
        if (er.active && er.dur > 1e5) {
          er.mat.uniforms.uRadius.value = this.erodeState.radius;
          er.mat.uniforms.uWidth.value = 0.02;
          er.mat.uniforms.uTime.value = time;
          er.mat.uniforms.uAlpha.value = env > 0 ? this.erodeState.alpha : 0;
          er.mesh.position.set(0, 0, 0);
          er.mesh.scale.set(110, 110, 1);
          if (camera) er.mesh.quaternion.copy(camera.quaternion);
        }
      }
    } else if (this.erodeState.active) {
      this.erodeState.active = false;
    }

    // 更新环
    for (const r of this.rings) {
      if (!r.active) continue;
      if (r.dur > 1e5) {
        if (!ev || ev.mode !== 'erode') {
          r.active = false; r.mesh.visible = false;
        }
        continue;
      }
      r.age += dt;
      if (r.age >= r.dur) {
        r.active = false; r.mesh.visible = false;
        continue;
      }
      if (r.age < 0) { r.mesh.visible = false; continue; }
      r.mesh.visible = true;
      const k = r.age / r.dur;
      const e = 1 - Math.pow(1 - k, 2.4);
      const radius = r.r0 + (r.r1 - r.r0) * e;
      r.mat.uniforms.uRadius.value = radius;
      r.mat.uniforms.uTime.value = time;
      r.mat.uniforms.uAlpha.value = r.alpha * Math.pow(1 - k, 1.4);
      const size = r.r1 > 0.5 ? 300 : 260;
      r.mesh.scale.set(size, size, 1);
      r.mesh.position.set(0, 2, 0);
      if (camera) r.mesh.quaternion.copy(camera.quaternion);
    }
  }
}

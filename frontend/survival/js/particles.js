// 十万策略生命矩阵（GPU 实例化点云，每策略一个独立点）
import * as THREE from 'three';
import { CONFIG } from './config.js';
import { mulberry32 } from './market.js';
import { strategyPosition } from './simulation.js';
import { PARTICLE_VERTEX, PARTICLE_FRAGMENT } from './shaders.js';

export class StrategyParticles {
  constructor(scene, sim) {
    this.scene = scene;
    this.sim = sim;
    const N = CONFIG.total;
    this.N = N;

    this.basePos = new Float32Array(N * 3);
    this.attrAlive = new Float32Array(N);
    this.attrHeat = new Float32Array(N);
    this.attrEquity = new Float32Array(N);
    const seeds = new Float32Array(N);
    const types = new Float32Array(N);
    const rng = mulberry32(CONFIG.seed ^ 0x1d872b41);
    const tmp = { x: 0, y: 0, z: 0 };

    for (let i = 0; i < N; i++) {
      strategyPosition(i, tmp);
      this.basePos[i * 3] = tmp.x;
      this.basePos[i * 3 + 1] = tmp.y;
      this.basePos[i * 3 + 2] = tmp.z;
      seeds[i] = rng();
      types[i] = sim.type[i];
      this.attrAlive[i] = 1;
      this.attrHeat[i] = 0;
      this.attrEquity[i] = 1;
    }
    this.seeds = seeds;
    this.types = types;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.basePos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    geo.setAttribute('aType', new THREE.BufferAttribute(types, 1));
    this.aAlive = new THREE.BufferAttribute(this.attrAlive, 1);
    this.aHeat = new THREE.BufferAttribute(this.attrHeat, 1);
    this.aEquity = new THREE.BufferAttribute(this.attrEquity, 1);
    geo.setAttribute('aAlive', this.aAlive);
    geo.setAttribute('aHeat', this.aHeat);
    geo.setAttribute('aEquity', this.aEquity);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 160);

    this.material = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: 1 },
        uSize: { value: 1 },
        uGold: { value: 0 },
        uTension: { value: 0 },
        uDensity: { value: 1 }
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });

    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    scene.add(this.points);
    this.geometry = geo;
  }

  // 重新绑定一份新的模拟实例（重播）
  reset(sim) {
    this.sim = sim;
    const N = this.N;
    for (let i = 0; i < N; i++) {
      this.attrAlive[i] = 1;
      this.attrHeat[i] = 0;
      this.attrEquity[i] = 1;
      this.types[i] = sim.type[i];
    }
    this.aAlive.needsUpdate = true;
    this.aHeat.needsUpdate = true;
    this.aEquity.needsUpdate = true;
    this.types && (this.geometry.getAttribute('aType').needsUpdate = true);
    this.material.uniforms.uGold.value = 0;
    this.material.uniforms.uTension.value = 0;
    this.material.uniforms.uDensity.value = 1;
  }

  // 将引擎中的最新状态同步到 GPU 属性
  sync() {
    const sim = this.sim;
    const N = this.N;
    const alive = sim.alive, heat = sim.heat, eq = sim.equity;
    const aA = this.attrAlive, aH = this.attrHeat, aE = this.attrEquity;
    for (let i = 0; i < N; i++) {
      aA[i] = alive[i];
      aH[i] = alive[i] ? heat[i] : 1;
      aE[i] = eq[i];
    }
    this.aAlive.needsUpdate = true;
    this.aHeat.needsUpdate = true;
    this.aEquity.needsUpdate = true;
    this.material.uniforms.uDensity.value = sim.aliveCount / N;
  }

  setPixelRatio(pr) {
    this.material.uniforms.uPixelRatio.value = pr;
  }

  setGold(v) {
    this.material.uniforms.uGold.value = v;
  }

  setSizeScale(v) {
    this.material.uniforms.uSize.value = v;
  }

  setTension(v) {
    this.material.uniforms.uTension.value = v;
  }

  update(time) {
    this.material.uniforms.uTime.value = time;
  }

  // 取策略基础坐标（场景世界坐标）
  getPos(i, out) {
    out.x = this.basePos[i * 3];
    out.y = this.basePos[i * 3 + 1];
    out.z = this.basePos[i * 3 + 2];
    return out;
  }

  // 构建幸存者金色连接线
  buildSurvivorLines(survivors) {
    const n = survivors.length;
    if (n < 2) return null;
    const verts = new Float32Array(n * 9);
    let k = 0;
    for (let i = 0; i < n; i++) {
      const a = survivors[i] * 3;
      const b = survivors[(i + 1) % n] * 3;
      verts[k++] = this.basePos[a]; verts[k++] = this.basePos[a + 1]; verts[k++] = this.basePos[a + 2];
      verts[k++] = this.basePos[b]; verts[k++] = this.basePos[b + 1]; verts[k++] = this.basePos[b + 2];
    }
    // 每条连接引一条极细的金线，汇向中心
    for (let i = 0; i < n; i++) {
      const a = survivors[i] * 3;
      verts[k++] = this.basePos[a]; verts[k++] = this.basePos[a + 1]; verts[k++] = this.basePos[a + 2];
      verts[k++] = 0; verts[k++] = 0; verts[k++] = 0;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    const mat = new THREE.LineBasicMaterial({
      color: new THREE.Color(CONFIG.colors.gold),
      transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.frustumCulled = false;
    this.scene.add(lines);
    return lines;
  }
}

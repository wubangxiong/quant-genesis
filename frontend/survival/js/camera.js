// 自动电影摄像机：多种机位、平滑插值、手动切镜
import * as THREE from 'three';

const SHOTS = ['wide', 'orbit', 'macro', 'disaster', 'fall', 'top'];

function ease(p) { p = Math.max(0, Math.min(1, p)); return p * p * (3 - 2 * p); }

export class CameraDirector {
  constructor(camera) {
    this.camera = camera;
    this.pos = new THREE.Vector3(0, 120, 460);
    this.look = new THREE.Vector3(0, 0, 0);
    this.fov = 46;
    this.cur = { name: 'flyin', p: 0, focus: { x: 0, y: 0, z: 0 }, shake: 0 };
    this.override = null;
    this.overrideTimer = 0;
    this.overrideP = 0;
    this.overrideIdx = 0;
    this._dp = new THREE.Vector3();
    this._dl = new THREE.Vector3();
    this._targetFov = 46;
    this.snap = true;
    this.tension = 0;
  }

  reset() {
    this.snap = true;
    this.override = null;
    this.overrideTimer = 0;
    this.tension = 0;
  }

  // 危机前窒息蓄力：镜头趋于凝固，只余极细微颤
  setTension(v) {
    this.tension = Math.max(0, Math.min(1, v));
  }

  // 时间轴每帧指定当前镜头
  setShot(name, p, focus, shake = 0) {
    this.cur.name = name;
    this.cur.p = p;
    this.cur.shake = shake;
    if (focus) this.cur.focus = focus;
  }

  // 手动切镜（C 键），短时间覆盖导演机位
  cycleShot() {
    this.override = SHOTS[this.overrideIdx % SHOTS.length];
    this.overrideIdx++;
    this.overrideTimer = 5.0;
    this.overrideP = 0.15;
    return this.override;
  }

  get shotName() {
    return this.override && this.overrideTimer > 0 ? this.override : this.cur.name;
  }

  compute(src, time) {
    const p = Math.max(0, Math.min(1, src.p));
    const f = src.focus || { x: 0, y: 0, z: 0 };
    const pos = this._dp;
    const look = this._dl;
    let fov = 46;
    switch (src.name) {
      case 'flyin': {
        const e = ease(p);
        pos.set(-Math.sin(e * 1.4) * 165, 150 - 116 * e, 560 - 378 * e);
        look.set(0, 0, 0);
        fov = 48 + 6 * (1 - e);
        break;
      }
      case 'wide': {
        const a = -0.52 + p * 0.34;
        pos.set(Math.sin(a) * 252, 112, Math.cos(a) * 252);
        look.set(0, -2, 0);
        break;
      }
      case 'crisis': {
        const a = -0.36 + p * 0.78;
        const r = 186 + 14 * Math.sin(p * 3.1);
        pos.set(Math.sin(a) * r, 56 + 16 * Math.cos(p * 2.2), Math.cos(a) * r);
        look.set(0, -2, 0);
        fov = 50;
        break;
      }
      case 'orbit': {
        const a = 0.35 + p * 1.15;
        const r = 170;
        pos.set(Math.sin(a) * r, 44 + 13 * Math.sin(p * 2.6), Math.cos(a) * r);
        look.set(0, 0, 0);
        break;
      }
      case 'macro': {
        pos.set(f.x + 6.5 + 3.5 * Math.cos(p * 1.3), f.y + 2.4 + 1.2 * Math.sin(p * 2.2), f.z + 15.5 + 5.5 * p);
        look.set(f.x, f.y, f.z);
        fov = 38;
        break;
      }
      case 'disaster': {
        const a = -0.28 + p * 0.6;
        const r = 194 - 26 * Math.sin(p * Math.PI);
        pos.set(Math.sin(a) * r, 38 + 20 * Math.cos(p * 2.4), Math.cos(a) * r);
        look.set(0, -4, 0);
        fov = 52;
        break;
      }
      case 'fall': {
        const e = ease(p);
        pos.set(Math.sin(p * 1.1) * 24, 172 - 36 * e, 132 - 34 * e);
        look.set(0, -10, 0);
        fov = 50;
        break;
      }
      case 'squeeze': {
        const e = ease(p);
        const a = 0.24 - p * 0.42;
        const r = 244 - 48 * e;
        pos.set(Math.sin(a) * r, 92 - 26 * e, Math.cos(a) * r);
        look.set(0, -2, 0);
        break;
      }
      case 'finale': {
        // 孤独感：从残存矩阵缓慢拉远、抬升，显出 99.9% 消失后的空旷
        const e = ease(p);
        pos.set(Math.sin(p * 0.6) * 16, 20 + 42 * e, 112 + 252 * e);
        look.set(0, 2 + 6 * e, 0);
        fov = 43 + 4 * e;
        break;
      }
      case 'top': {
        pos.set(0, 214, 98);
        look.set(0, 0, 0);
        break;
      }
      default: {
        const a = -0.2 + p * 0.5;
        pos.set(Math.sin(a) * 210, 80, Math.cos(a) * 210);
        look.set(0, 0, 0);
      }
    }
    if (this.camera.aspect < 0.85) {
      // 竖屏：拉远并扩大视角，避免矩阵两侧被裁切
      pos.x *= 1.3; pos.y = look.y + (pos.y - look.y) * 1.28 + 8; pos.z *= 1.3;
      fov += 10;
    }
    return { pos, look, fov };
  }

  update(dt, time) {
    if (this.overrideTimer > 0) {
      this.overrideTimer -= dt;
      this.overrideP += dt * 0.28;
    }
    const src = this.override && this.overrideTimer > 0
      ? { name: this.override, p: this.overrideP % 1, focus: this.cur.focus, shake: 0 }
      : this.cur;
    const d = this.compute(src, time);
    if (this.snap) {
      this.pos.copy(d.pos);
      this.look.copy(d.look);
      this.fov = d.fov;
      this.snap = false;
    } else {
      const freeze = 1 - 0.94 * this.tension;
      const k = (1 - Math.exp(-dt * (src.name === 'macro' ? 2.4 : 1.45))) * freeze;
      this.pos.lerp(d.pos, k);
      this.look.lerp(d.look, k);
      this.fov += (d.fov - this.fov) * (1 - Math.exp(-dt * 2.5)) * freeze;
    }
    // 蓄力期只有几乎不可察觉的细颤，随后由危机震屏一次性释放
    const sh = (src.shake || 0) * (src.name === 'macro' ? 0.22 : 1) + this.tension * 0.22;
    const cam = this.camera;
    cam.position.set(
      this.pos.x + Math.sin(time * 53.0) * sh,
      this.pos.y + Math.sin(time * 61.0 + 1.3) * sh * 0.8,
      this.pos.z + Math.cos(time * 47.0) * sh
    );
    cam.lookAt(this.look);
    if (Math.abs(cam.fov - this.fov) > 0.01) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
  }
}

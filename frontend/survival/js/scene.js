// Three.js 基础场景：渲染器、Bloom 后期、雾效、纵深网格、漂浮尘埃
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { CONFIG } from './config.js';
import { DUST_VERTEX, DUST_FRAGMENT, GRID_VERTEX, GRID_FRAGMENT } from './shaders.js';
import { mulberry32 } from './market.js';

export function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: false, alpha: false, powerPreference: 'high-performance'
  });
  renderer.setClearColor(new THREE.Color(CONFIG.colors.bg), 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(CONFIG.colors.bg);
  scene.fog = new THREE.FogExp2(new THREE.Color(CONFIG.colors.bg), 0.003);

  const camera = new THREE.PerspectiveCamera(46, 1, 0.5, 1600);
  camera.position.set(0, 46, 200);
  camera.lookAt(0, 0, 0);

  // 纵深网格地面
  const gridMat = new THREE.ShaderMaterial({
    vertexShader: GRID_VERTEX, fragmentShader: GRID_FRAGMENT,
    uniforms: { uTime: { value: 0 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide
  });
  const grid = new THREE.Mesh(new THREE.PlaneGeometry(760, 760), gridMat);
  grid.rotation.x = -Math.PI / 2;
  grid.position.set(0, -54, 0);
  scene.add(grid);

  // 漂浮尘埃
  const DUST_N = 1700;
  const rng = mulberry32(CONFIG.seed ^ 0x2f6e2b1);
  const dPos = new Float32Array(DUST_N * 3);
  const dSeed = new Float32Array(DUST_N);
  for (let i = 0; i < DUST_N; i++) {
    dPos[i * 3] = (rng() - 0.5) * 460;
    dPos[i * 3 + 1] = (rng() - 0.35) * 280;
    dPos[i * 3 + 2] = (rng() - 0.5) * 420;
    dSeed[i] = rng();
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dPos, 3));
  dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(dSeed, 1));
  const dustMat = new THREE.ShaderMaterial({
    vertexShader: DUST_VERTEX, fragmentShader: DUST_FRAGMENT,
    uniforms: { uTime: { value: 0 }, uPixelRatio: { value: 1 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  });
  const dust = new THREE.Points(dustGeo, dustMat);
  dust.frustumCulled = false;
  scene.add(dust);

  // 后期：Bloom
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(1, 1),
    CONFIG.render.bloomStrength,
    CONFIG.render.bloomRadius,
    CONFIG.render.bloomThreshold
  );
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const state = { width: 1, height: 1, pixelRatio: 1 };

  // 画质档位：性能不足时逐级降低分辨率、Bloom 与尘埃密度
  const QUALITY = [
    { pr: 1.0, bloom: 1.0, dust: 1.0 },
    { pr: 0.82, bloom: 0.7, dust: 0.62 },
    { pr: 0.64, bloom: 0.36, dust: 0.34 },
    { pr: 0.5, bloom: 0, dust: 0.14 }
  ];
  let quality = 0;
  let tension = 0;

  function applyLook() {
    const q = QUALITY[quality];
    bloom.enabled = q.bloom > 0;
    bloom.strength = CONFIG.render.bloomStrength * q.bloom * (1 - 0.55 * tension);
    dustGeo.setDrawRange(0, Math.max(1, Math.floor(DUST_N * q.dust)));
  }

  function resize() {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const pr = Math.min(window.devicePixelRatio || 1, CONFIG.render.maxPixelRatio) * QUALITY[quality].pr;
    state.width = w; state.height = h; state.pixelRatio = pr;
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    composer.setPixelRatio(pr);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    dustMat.uniforms.uPixelRatio.value = pr;
  }

  function setQuality(n) {
    const q = Math.max(0, Math.min(QUALITY.length - 1, n | 0));
    if (q === quality) return quality;
    quality = q;
    applyLook();
    resize();
    return quality;
  }

  // 危机前压暗：降低 Bloom 与环境亮度
  function setTension(v) {
    tension = Math.max(0, Math.min(1, v));
    applyLook();
  }

  applyLook();
  resize();

  function render(time) {
    gridMat.uniforms.uTime.value = time;
    dustMat.uniforms.uTime.value = time;
    composer.render();
  }

  return {
    renderer, scene, camera, composer, bloom, grid, dust, state,
    resize, render, setQuality, setTension,
    getQuality: () => quality,
    getPixelRatio: () => state.pixelRatio
  };
}

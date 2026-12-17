// 全部自定义 GLSL 着色器
export const PARTICLE_VERTEX = /* glsl */`
attribute float aSeed;
attribute float aType;
attribute float aAlive;
attribute float aHeat;
attribute float aEquity;

uniform float uTime;
uniform float uPixelRatio;
uniform float uSize;
uniform float uGold;
uniform float uTension;
uniform float uDensity;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vec3 p = position;
  float alive = aAlive;
  float seed = aSeed;
  float t = uTime;

  vec3 ice = vec3(0.0, 0.851, 1.0);
  vec3 ghost = vec3(0.216, 0.482, 1.0);
  vec3 cold = vec3(0.91, 0.953, 1.0);
  vec3 baseCol = mix(ghost, ice, 0.35 + 0.65 * fract(seed * 7.13));
  baseCol = mix(baseCol, cold, 0.22 * step(0.82, seed));

  float heat = clamp(aHeat, 0.0, 1.0);
  float eqGlow = clamp(0.36 + 0.42 * log2(max(aEquity, 1.0)) + 0.16 * (aEquity - 1.0), 0.0, 1.8);
  vec3 col = baseCol * (0.55 + eqGlow * 0.9);

  vec3 warm = mix(vec3(1.0, 0.475, 0.0), vec3(1.0, 0.09, 0.24), smoothstep(0.72, 1.05, heat));
  col = mix(col, warm, smoothstep(0.42, 1.02, heat));

  float breathe = 0.5 + 0.5 * sin(t * (0.7 + seed * 1.6) + seed * 31.0);
  float jit = heat * heat;
  p.x += sin(t * 47.0 + seed * 91.0) * 0.10 * jit;
  p.y += cos(t * 41.0 + seed * 57.0) * 0.10 * jit;
  p.z += sin(t * 39.0 + seed * 23.0) * 0.34 * jit;

  float crit = smoothstep(0.86, 1.0, heat);
  p += normalize(p + vec3(0.001)) * crit * (0.5 + 0.35 * sin(t * 26.0 + seed * 40.0));

  vec3 gold = vec3(1.0, 0.843, 0.416);
  float golden = uGold * step(0.5, alive);
  col = mix(col, gold * (1.05 + 0.25 * sin(t * 1.8 + seed * 12.0)), golden);

  float bright = 0.75 + 0.35 * breathe;
  bright += crit * 0.52 * (0.5 + 0.5 * sin(t * 30.0 + seed * 60.0));
  bright += golden * 0.45;

  // 危机前的短暂窒息：去饱和 + 压暗，随后一次性爆发
  col = mix(col, vec3(0.32, 0.4, 0.52), uTension * 0.5);
  col *= 1.0 - 0.35 * uTension;

  // 拥挤曝光控制：粒子越密，单颗越克制，避免叠加成一片死白；稀疏后恢复亮度
  float crowd = mix(1.0, 0.12, smoothstep(0.02, 0.4, uDensity));
  // 开场满员（density>0.45）再压一档，让 100×100×10 矩阵行列可辨而非整块光斑
  float packed = smoothstep(0.45, 0.95, uDensity);
  crowd *= mix(1.0, 0.56, packed);

  vColor = col;
  vAlpha = alive * clamp(bright, 0.0, 2.4) * (1.0 - 0.55 * uTension) * crowd;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float dist = max(1.0, -mv.z);
  gl_Position = alive > 0.5 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);

  float sizeBase = mix(1.35, 3.05, fract(seed * 13.7));
  float s = sizeBase * uSize * (0.78 + 0.34 * breathe + 0.42 * crit) * (1.0 + 0.28 * golden) * mix(1.0, 0.78, smoothstep(0.02, 0.4, uDensity)) * mix(1.0, 0.72, packed);
  gl_PointSize = alive > 0.5 ? clamp(s * uPixelRatio * 140.0 / dist, 1.1, 56.0) : 0.0;
}`;

export const PARTICLE_FRAGMENT = /* glsl */`
varying vec3 vColor;
varying float vAlpha;

void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  float core = smoothstep(0.5, 0.0, d);
  float halo = exp(-d * d * 9.0) * 0.55;
  float a = (core * core * 1.24 + halo) * vAlpha;
  if (a < 0.003) discard;
  vec3 col = vColor * (0.9 + core * 1.05);
  gl_FragColor = vec4(col, min(a, 1.0));
}`;

export const DUST_VERTEX = /* glsl */`
attribute float aSeed;
uniform float uTime;
uniform float uPixelRatio;
varying float vAlpha;

void main() {
  vec3 p = position;
  float t = uTime;
  p.x += sin(t * 0.06 + aSeed * 43.0) * 9.0;
  p.y += cos(t * 0.05 + aSeed * 71.0) * 7.0 + sin(t * 0.22 + aSeed * 17.0) * 0.9;
  p.z += sin(t * 0.04 + aSeed * 29.0) * 9.0;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float dist = max(1.0, -mv.z);
  gl_PointSize = clamp((0.7 + fract(aSeed * 5.3) * 1.6) * uPixelRatio * 90.0 / dist, 0.7, 5.0);
  vAlpha = (0.18 + 0.42 * fract(aSeed * 9.1)) * smoothstep(320.0, 40.0, dist);
}`;

export const DUST_FRAGMENT = /* glsl */`
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d) * vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(0.42, 0.68, 1.0, a);
}`;

export const GRID_VERTEX = /* glsl */`
varying vec3 vWorld;
varying vec2 vFade;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vec4 mv = viewMatrix * wp;
  vFade.x = smoothstep(420.0, 60.0, -mv.z);
  vFade.y = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

export const GRID_FRAGMENT = /* glsl */`
uniform float uTime;
varying vec3 vWorld;
varying vec2 vFade;

float gridLine(vec2 p, float cell) {
  vec2 q = p / cell;
  vec2 g = abs(fract(q - 0.5) - 0.5) / fwidth(q);
  return 1.0 - min(min(g.x, g.y), 1.0);
}

void main() {
  float fine = gridLine(vWorld.xz, 7.0);
  float coarse = gridLine(vWorld.xz, 35.0);
  float r = length(vWorld.xz);
  float fade = smoothstep(250.0, 30.0, r);
  float wave = 0.72 + 0.28 * sin(r * 0.055 - uTime * 1.4);
  float a = (fine * 0.13 + coarse * 0.26) * fade * wave;
  if (a < 0.003) discard;
  gl_FragColor = vec4(0.16, 0.42, 0.9, a);
}`;

export const FRAG_VERTEX = /* glsl */`
attribute vec3 aColor;
attribute float aAlpha;
attribute float aSize;
uniform float uPixelRatio;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float dist = max(1.0, -mv.z);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(aSize * uPixelRatio * 150.0 / dist, 1.2, 42.0);
  vColor = aColor;
  vAlpha = aAlpha;
}`;

export const FRAG_FRAGMENT = /* glsl */`
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c * vec2(1.35, 0.85));
  float core = smoothstep(0.5, 0.02, d);
  float a = (core * core * 1.5 + exp(-d * d * 8.0) * 0.35) * vAlpha;
  if (a < 0.004) discard;
  vec3 col = mix(vColor, vec3(1.0, 0.86, 0.78), core * 0.65);
  gl_FragColor = vec4(col, min(a, 1.0));
}`;

// 终局：金色粒子从四周汇聚并重组为项目 LOGO
export const LOGO_VERTEX = /* glsl */`
attribute vec3 aStart;
attribute float aSeed;
attribute float aSize;
uniform float uProgress;
uniform float uTime;
uniform float uPixelRatio;
varying float vAlpha;
varying float vGlow;
void main() {
  float delay = fract(aSeed * 7.31) * 0.34;
  float e = smoothstep(0.0, 0.62, (uProgress - delay) / 0.62);
  float wob = (1.0 - e) * 5.0;
  vec3 p = mix(aStart, position, e);
  p.x += sin(uTime * 1.7 + aSeed * 37.0) * wob;
  p.y += cos(uTime * 1.4 + aSeed * 53.0) * wob;
  p.z += sin(uTime * 1.1 + aSeed * 29.0) * wob * 0.6;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float dist = max(1.0, -mv.z);
  gl_PointSize = clamp(aSize * uPixelRatio * 150.0 / dist, 1.1, 26.0);
  vAlpha = 0.28 + 0.72 * e;
  vGlow = 0.8 + 0.2 * sin(uTime * 2.1 + aSeed * 41.0);
}`;

export const LOGO_FRAGMENT = /* glsl */`
varying float vAlpha;
varying float vGlow;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  float core = smoothstep(0.5, 0.0, d);
  float a = (core * core * 1.5 + exp(-d * d * 8.0) * 0.45) * vAlpha;
  if (a < 0.004) discard;
  vec3 col = mix(vec3(1.0, 0.69, 0.28), vec3(1.0, 0.93, 0.72), core);
  gl_FragColor = vec4(col * vGlow, min(a, 1.0));
}`;

export const WALL_VERTEX = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const WALL_FRAGMENT = /* glsl */`
uniform float uTime;
uniform float uAlpha;
varying vec2 vUv;
float hash(float n) { return fract(sin(n * 91.345) * 47453.5453); }
float noise1(float x) {
  float i = floor(x); float f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash(i), hash(i + 1.0), f);
}
void main() {
  float x = vUv.x; float y = vUv.y;
  float column = noise1(x * 34.0 + floor(uTime * 16.0) * 0.41);
  float flow = noise1(y * 10.0 - uTime * 3.4 + x * 13.0);
  float filament = pow(column, 3.2) * smoothstep(0.18, 0.95, flow);
  float scan = 0.5 + 0.5 * sin(y * 90.0 + uTime * 13.0 + x * 24.0);
  float edgeY = smoothstep(0.62, 1.0, abs(y - 0.5) * 2.0);
  float edgeX = smoothstep(0.44, 0.5, abs(x - 0.5));
  float a = (0.055 + filament * 0.72 + scan * 0.045 + edgeY * 0.5 + edgeX * 0.22) * uAlpha;
  a *= smoothstep(0.0, 0.06, y) * smoothstep(1.0, 0.94, y);
  vec3 col = mix(vec3(1.0, 0.05, 0.16), vec3(1.0, 0.74, 0.58), filament * 0.8 + edgeY * 0.28);
  gl_FragColor = vec4(col, min(a, 1.0));
}`;

export const RING_VERTEX = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const RING_FRAGMENT = /* glsl */`
uniform float uRadius;
uniform float uWidth;
uniform float uTime;
uniform float uAlpha;
uniform vec3 uColor;
varying vec2 vUv;
void main() {
  vec2 p = vUv - 0.5;
  float r = length(p) * 2.0;
  float diff = r - uRadius;
  float ring = smoothstep(uWidth, 0.0, abs(diff));
  float inside = smoothstep(0.0, 0.5, uRadius - r) * smoothstep(0.0, 1.0, (r - (uRadius - uWidth * 2.4)) / max(0.001, uWidth * 2.4));
  float ripple = 0.55 + 0.45 * sin(r * 130.0 - uTime * 24.0);
  float a = (ring * 1.25 + inside * 0.14 * ripple) * uAlpha;
  if (a < 0.004) discard;
  vec3 col = mix(uColor, vec3(1.0, 0.88, 0.8), ring * 0.55);
  gl_FragColor = vec4(col, min(a, 1.0));
}`;

export const BEAM_VERTEX = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const BEAM_FRAGMENT = /* glsl */`
uniform float uTime;
uniform float uAlpha;
uniform float uSeed;
varying vec2 vUv;
void main() {
  float x = abs(vUv.x - 0.5) * 2.0;
  float core = smoothstep(1.0, 0.0, x);
  core = pow(core, 2.2);
  float streak = fract(vUv.y * 3.0 - uTime * (1.9 + uSeed * 0.8) + uSeed * 7.0);
  float dash = smoothstep(0.0, 0.12, streak) * smoothstep(1.0, 0.55, streak);
  float a = core * (0.18 + dash * 0.65) * uAlpha;
  a *= smoothstep(0.0, 0.08, vUv.y) * smoothstep(1.0, 0.9, vUv.y);
  if (a < 0.004) discard;
  vec3 col = mix(vec3(1.0, 0.08, 0.2), vec3(1.0, 0.62, 0.34), dash * 0.7);
  gl_FragColor = vec4(col, min(a, 1.0));
}`;


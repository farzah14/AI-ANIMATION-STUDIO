import * as T from 'three';

export type ClayMicroConfig = {
  enabled?: boolean;
  bumpScale?: number;
  roughnessVariation?: number;
  fingerprintScale?: number;
  subsurface?: number;
  seed?: number;
};

const texCache = new Map<number, T.DataTexture>();

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrapDelta(a: number, b: number) {
  let d = a - b;
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  return d;
}

function periodicNoise(u: number, v: number, freq: number, grid: Float32Array) {
  const x = u * freq;
  const y = v * freq;
  const x0 = Math.floor(x) % freq;
  const y0 = Math.floor(y) % freq;
  const x1 = (x0 + 1) % freq;
  const y1 = (y0 + 1) % freq;
  const fx = x - Math.floor(x);
  const fy = y - Math.floor(y);
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const g00 = grid[y0 * freq + x0];
  const g10 = grid[y0 * freq + x1];
  const g01 = grid[y1 * freq + x0];
  const g11 = grid[y1 * freq + x1];
  const ix0 = g00 + (g10 - g00) * sx;
  const ix1 = g01 + (g11 - g01) * sx;
  return ix0 + (ix1 - ix0) * sy;
}

/**
 * Generates a compact 256x256 seamless tileable plasticine micro-surface texture:
 * R,G = analytic surface slope (dx, dy) for triplanar normal perturbation
 * B   = roughness modulation (0.5 neutral; pressed spots slightly smoother)
 * A   = normalized height (for subtle tactile cavity depth without grime)
 */
export function getClayMicroTexture(seed = 172): T.DataTexture {
  const cached = texCache.get(seed);
  if (cached) return cached;

  const size = 256;
  const rand = mulberry32(seed);
  const makeGrid = (n: number) => Float32Array.from({length: n * n}, () => rand() * 2 - 1);
  const g2 = makeGrid(2);
  const g4 = makeGrid(4);
  const g8 = makeGrid(8);

  // Soft asymmetric thumb-pressure dimples (broad, organic, non-uniform across tile)
  const dimples = Array.from({length: 5}, () => ({
    cx: rand(),
    cy: rand(),
    rx: 0.14 + rand() * 0.12,
    ry: 0.10 + rand() * 0.10,
    ang: rand() * Math.PI,
    depth: 0.28 + rand() * 0.30,
  }));

  // Sparse, localized, shallow directional fingerprint impressions (never corduroy stripes everywhere)
  const prints = Array.from({length: 3}, () => ({
    cx: rand(),
    cy: rand(),
    rad: 0.11 + rand() * 0.06,
    ang: rand() * Math.PI,
    arch: (rand() - 0.5) * 3.8,
    freq: 30 + rand() * 10,
    phase: rand() * Math.PI * 2,
    amp: 0.055 + rand() * 0.035,
  }));

  const height = new Float32Array(size * size);
  const press = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // 1. Broad hand-kneaded macro undulation (primary handmade plasticine feel at mobile scale)
      let h = 0.52 * periodicNoise(u, v, 2, g2)
            + 0.26 * periodicNoise(u, v, 4, g4)
            + 0.08 * periodicNoise(u, v, 8, g8);

      // 2. Local thumb-press hollows with gentle displaced rim
      let p = 0;
      for (const d of dimples) {
        const dx = wrapDelta(u, d.cx);
        const dy = wrapDelta(v, d.cy);
        const ca = Math.cos(d.ang);
        const sa = Math.sin(d.ang);
        const lx = (dx * ca + dy * sa) / d.rx;
        const ly = (-dx * sa + dy * ca) / d.ry;
        const r2 = lx * lx + ly * ly;
        if (r2 < 5.5) {
          const core = Math.exp(-r2 * 1.45);
          const rim = Math.exp(-Math.pow(Math.sqrt(r2) - 1.18, 2) * 3.5);
          h += (-core + 0.22 * rim) * d.depth * 1.25;
          p += core * d.depth;
        }
      }

      // 3. Delicate localized shallow fingerprint ridges (soft radial falloff)
      let ridgeSum = 0;
      for (const fp of prints) {
        const dx = wrapDelta(u, fp.cx);
        const dy = wrapDelta(v, fp.cy);
        const r2 = (dx * dx + dy * dy) / (fp.rad * fp.rad);
        if (r2 < 3.4) {
          const ca = Math.cos(fp.ang);
          const sa = Math.sin(fp.ang);
          const lx = dx * ca + dy * sa;
          const ly = -dx * sa + dy * ca;
          const curved = ly + fp.arch * lx * lx;
          const env = Math.exp(-r2 * 1.65);
          const wave = Math.sin(curved * fp.freq * Math.PI * 2 + fp.phase);
          const ridge = wave - 0.14 * Math.sin(3 * (curved * fp.freq * Math.PI * 2 + fp.phase));
          ridgeSum += ridge * env * fp.amp;
        }
      }
      h += ridgeSum * 0.70;
      height[y * size + x] = h;
      press[y * size + x] = p;
    }
  }

  // Normalize height and compute Sobel analytic gradients into RGBA8
  let minH = Infinity;
  let maxH = -Infinity;
  for (let i = 0; i < height.length; i++) {
    if (height[i] < minH) minH = height[i];
    if (height[i] > maxH) maxH = height[i];
  }
  const span = Math.max(1e-4, maxH - minH);
  for (let i = 0; i < height.length; i++) {
    height[i] = (height[i] - minH) / span;
  }

  const data = new Uint8Array(size * size * 4);
  const sampleH = (ix: number, iy: number) => height[((iy + size) & (size - 1)) * size + ((ix + size) & (size - 1))];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gx = (sampleH(x + 1, y - 1) + 2 * sampleH(x + 1, y) + sampleH(x + 1, y + 1))
               - (sampleH(x - 1, y - 1) + 2 * sampleH(x - 1, y) + sampleH(x - 1, y + 1));
      const gy = (sampleH(x - 1, y + 1) + 2 * sampleH(x, y + 1) + sampleH(x + 1, y + 1))
               - (sampleH(x - 1, y - 1) + 2 * sampleH(x, y - 1) + sampleH(x + 1, y - 1));
      const hVal = height[y * size + x];
      const pVal = Math.min(1, press[y * size + x]);
      // Pressed thumb hollows are slightly smoother satin-matte; untouched ridges slightly rougher
      const roughMod = T.MathUtils.clamp(0.54 - 0.24 * pVal + 0.16 * (0.5 - hVal), 0, 1);

      const idx = (y * size + x) * 4;
      data[idx] = Math.round(T.MathUtils.clamp(0.5 + gx * 1.35, 0, 1) * 255);
      data[idx + 1] = Math.round(T.MathUtils.clamp(0.5 + gy * 1.35, 0, 1) * 255);
      data[idx + 2] = Math.round(roughMod * 255);
      data[idx + 3] = Math.round(hVal * 255);
    }
  }

  const tex = new T.DataTexture(data, size, size, T.RGBAFormat);
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.RepeatWrapping;
  tex.colorSpace = T.NoColorSpace;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.magFilter = T.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  texCache.set(seed, tex);
  return tex;
}

function hashOffset(key: string): T.Vector3 {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const r = mulberry32(h >>> 0);
  return new T.Vector3(r() * 3.7, r() * 3.7, r() * 3.7);
}

export function isClayRoleMaterial(mesh: T.Mesh, mat: T.Material): boolean {
  if (!(mat instanceof T.MeshStandardMaterial)) return false;
  if (mat.transparent) return false;
  // Never overwrite glossy glass, metal, satin, toon, or paper roles.
  const name = (mat.name || '').toLowerCase();
  if (name.endsWith('-glass') || name.endsWith('-metal') || name.endsWith('-satin') || name.endsWith('-toon') || name.endsWith('-paper')) {
    return false;
  }
  if (mat.metalness >= 0.25 || mat.roughness <= 0.28) return false;
  // Never apply clay bump onto Eyes pivot meshes.
  let cur: T.Object3D | null = mesh;
  while (cur) {
    if (cur.name.endsWith('_Eyes') || cur.name === 'Eyes') return false;
    cur = cur.parent;
  }
  return true;
}

export function applyClayMicroSurface(
  mesh: T.Mesh,
  mat: T.MeshStandardMaterial,
  cfg: ClayMicroConfig,
  options: {isTerrain?: boolean; subsurfaceTint?: T.Color} = {},
) {
  if (!cfg.enabled || !isClayRoleMaterial(mesh, mat)) return;
  const tex = getClayMicroTexture(cfg.seed ?? 172);
  const bumpScale = (cfg.bumpScale ?? 0.24) * (options.isTerrain ? 0.78 : 1.0);
  const roughVar = cfg.roughnessVariation ?? 0.14;
  const tileScale = (cfg.fingerprintScale ?? 0.92) * (options.isTerrain ? 0.36 : 1.0);
  const subsurface = (cfg.subsurface ?? 0) * (options.isTerrain ? 0.35 : 1.0);
  const offset = hashOffset(`${mesh.parent?.name || ''}:${mesh.name}:${mat.name}`);
  const tint = options.subsurfaceTint ?? new T.Color('#FFE2C4');

  mat.customProgramCacheKey = () => 'clay-triplanar-pbr-v1';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uClayMap = {value: tex};
    shader.uniforms.uClayScale = {value: tileScale};
    shader.uniforms.uClayBump = {value: bumpScale};
    shader.uniforms.uClayRoughVar = {value: roughVar};
    shader.uniforms.uClayOffset = {value: offset};
    shader.uniforms.uClaySss = {value: subsurface};
    shader.uniforms.uClaySssTint = {value: tint};

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vClayPos;
varying vec3 vClayNorm;
varying vec3 vClayAxisX;
varying vec3 vClayAxisY;
varying vec3 vClayAxisZ;`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
vClayNorm = normalize(objectNormal);
vClayAxisX = normalize(normalMatrix * vec3(1.0, 0.0, 0.0));
vClayAxisY = normalize(normalMatrix * vec3(0.0, 1.0, 0.0));
vClayAxisZ = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vClayPos = position;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uClayMap;
uniform float uClayScale;
uniform float uClayBump;
uniform float uClayRoughVar;
uniform vec3 uClayOffset;
uniform float uClaySss;
uniform vec3 uClaySssTint;
varying vec3 vClayPos;
varying vec3 vClayNorm;
varying vec3 vClayAxisX;
varying vec3 vClayAxisY;
varying vec3 vClayAxisZ;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
vec3 clayW = pow(abs(normalize(vClayNorm)), vec3(4.0));
clayW /= max(clayW.x + clayW.y + clayW.z, 0.0001);
vec3 clayP = vClayPos * uClayScale + uClayOffset;
vec4 claySX = texture2D(uClayMap, clayP.zy);
vec4 claySY = texture2D(uClayMap, clayP.xz);
vec4 claySZ = texture2D(uClayMap, clayP.xy);
float clayRMod = claySX.b * clayW.x + claySY.b * clayW.y + claySZ.b * clayW.z;
float clayHVal = claySX.a * clayW.x + claySY.a * clayW.y + claySZ.a * clayW.z;
roughnessFactor = clamp(roughnessFactor + (clayRMod - 0.5) * 2.0 * uClayRoughVar, 0.36, 0.94);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
vec2 clayGX = claySX.rg * 2.0 - 1.0;
vec2 clayGY = claySY.rg * 2.0 - 1.0;
vec2 clayGZ = claySZ.rg * 2.0 - 1.0;
vec3 clayDObj = vec3(0.0, clayGX.y, clayGX.x) * clayW.x
              + vec3(clayGY.x, 0.0, clayGY.y) * clayW.y
              + vec3(clayGZ.x, clayGZ.y, 0.0) * clayW.z;
vec3 clayDView = clayDObj.x * normalize(vClayAxisX)
               + clayDObj.y * normalize(vClayAxisY)
               + clayDObj.z * normalize(vClayAxisZ);
clayDView -= normal * dot(clayDView, normal);
normal = normalize(normal + clayDView * uClayBump);`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
float clayCavity = 0.985 + 0.03 * clayHVal;
reflectedLight.directDiffuse *= clayCavity;
reflectedLight.indirectDiffuse *= clayCavity;
if (uClaySss > 0.001) {
  float clayNdv = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
  float clayRim = pow(1.0 - clayNdv, 2.4);
  reflectedLight.indirectDiffuse += diffuseColor.rgb * uClaySssTint * (0.06 + 0.24 * clayRim) * uClaySss;
}`,
      );
  };
  mat.needsUpdate = true;
}

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const moduleApi = require('node:module');
const path = require('node:path');
const test = require('node:test');

const DEFAULT_SKILL_ROOT = path.resolve(__dirname, '..');
const particlesPath = process.env.M4_A_PARTICLES_PATH
  ? path.resolve(process.env.M4_A_PARTICLES_PATH)
  : path.join(DEFAULT_SKILL_ROOT, 'engine/src/particles.ts');
const worldPath = process.env.M4_A_WORLD_PATH
  ? path.resolve(process.env.M4_A_WORLD_PATH)
  : path.join(DEFAULT_SKILL_ROOT, 'engine/src/world.tsx');
const skillRoot = process.env.M4_A_SKILL_ROOT
  ? path.resolve(process.env.M4_A_SKILL_ROOT)
  : DEFAULT_SKILL_ROOT;

function createThreeShim() {
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  }
  class Matrix4 {
    constructor() { this.elements = new Float32Array(16); this.elements[0] = this.elements[5] = this.elements[10] = this.elements[15] = 1; }
    compose(pos, rot, scale) {
      const e = this.elements;
      e.fill(0);
      e[0] = scale.x; e[5] = scale.y; e[10] = scale.z; e[15] = 1;
      e[12] = pos.x; e[13] = pos.y; e[14] = pos.z;
      return this;
    }
    toArray(target, offset = 0) {
      for (let i = 0; i < 16; i++) target[offset + i] = this.elements[i];
      return target;
    }
    fromArray(src, offset = 0) {
      for (let i = 0; i < 16; i++) this.elements[i] = src[offset + i];
      return this;
    }
  }
  class Object3D {
    constructor() {
      this.position = new Vector3();
      this.rotation = new Vector3();
      this.scale = new Vector3(1, 1, 1);
      this.matrix = new Matrix4();
    }
    updateMatrix() { this.matrix.compose(this.position, this.rotation, this.scale); }
  }
  class BufferGeometry { constructor(type) { this.type = type; } }
  class BoxGeometry extends BufferGeometry {
    constructor(w = 1, h = 1, d = 1) { super('BoxGeometry'); this.parameters = {width: w, height: h, depth: d}; }
  }
  class SphereGeometry extends BufferGeometry {
    constructor(r = 1, ws = 32, hs = 16) { super('SphereGeometry'); this.parameters = {radius: r, widthSegments: ws, heightSegments: hs}; }
  }
  class OctahedronGeometry extends BufferGeometry {
    constructor(r = 1, detail = 0) { super('OctahedronGeometry'); this.parameters = {radius: r, detail}; }
  }
  class Color {
    constructor(v) { this.value = typeof v === 'string' ? v.toLowerCase() : v; }
    getHexString() { return String(this.value).replace(/^#/, ''); }
  }
  class Material {
    constructor(type, params = {}) {
      this.type = type;
      this.opacity = 1;
      this.transparent = false;
      this.depthWrite = true;
      this.toneMapped = true;
      Object.assign(this, params);
      if ('color' in params) this.color = new Color(params.color);
      if ('emissive' in params) this.emissive = new Color(params.emissive);
    }
  }
  class MeshBasicMaterial extends Material { constructor(p) { super('MeshBasicMaterial', p); } }
  class MeshStandardMaterial extends Material { constructor(p) { super('MeshStandardMaterial', p); } }
  class InstancedMesh {
    constructor(geometry, material, count) {
      this.geometry = geometry;
      this.material = material;
      this.count = count;
      this.frustumCulled = true;
      this.visible = true;
      this.name = '';
      this.instanceMatrix = {array: new Float32Array(count * 16), needsUpdate: false};
    }
    setMatrixAt(index, matrix) { matrix.toArray(this.instanceMatrix.array, index * 16); }
    getMatrixAt(index, matrix) { matrix.fromArray(this.instanceMatrix.array, index * 16); }
  }
  return {
    __isShim: true,
    MathUtils: {euclideanModulo: (n, m) => ((n % m) + m) % m},
    Vector3,
    Matrix4,
    Object3D,
    BufferGeometry,
    BoxGeometry,
    SphereGeometry,
    OctahedronGeometry,
    MeshBasicMaterial,
    MeshStandardMaterial,
    InstancedMesh,
  };
}

function resolveThree() {
  if (process.env.M4_A_FORCE_SHIM === '1') return createThreeShim();
  const candidates = [
    process.env.M4_A_THREE_RESOLVE_FROM ? path.resolve(process.env.M4_A_THREE_RESOLVE_FROM) : null,
    path.join(skillRoot, 'engine/package.json'),
  ].filter(Boolean);
  for (const from of candidates) {
    try {
      const req = moduleApi.createRequire(from);
      return req('three');
    } catch {
      // Try next resolution candidate.
    }
  }
  return createThreeShim();
}

function transpileParticlesTs(raw) {
  const candidates = [
    process.env.M4_A_THREE_RESOLVE_FROM ? path.resolve(process.env.M4_A_THREE_RESOLVE_FROM) : null,
    path.join(skillRoot, 'engine/package.json'),
  ].filter(Boolean);
  if (process.env.M4_A_FORCE_SHIM !== '1') {
    for (const from of candidates) {
      try {
        const ts = moduleApi.createRequire(from)('typescript');
        return ts.transpileModule(raw, {
          compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS},
        }).outputText;
      } catch {
        // Fallback to zero-dependency TS stripping below.
      }
    }
  }
  const stripped = raw
    .replace(/import\s+\*\s+as\s+T\s+from\s+['"]three['"];?/, 'const T = require("three");')
    .replace(/export\s+type\s+\w+\s*=\s*\{[\s\S]*?\n\};\n/g, '')
    .replace(/export\s+type\s+\w+\s*=\s*[^;\n]+;\n/g, '')
    .replace(/new\s+T\.InstancedMesh<[\s\S]*?>\(/g, 'new T.InstancedMesh(')
    .replace(/export\s+function\s+(\w+)\(([^)\n]*)\)\s*:\s*[^\n]+\{/g, (_, name, params) => {
      const cleanParams = params
        .split(',')
        .map(p => p.trim().replace(/\??\s*:[\s\S]*$/, ''))
        .join(', ');
      return `function ${name}(${cleanParams}) {`;
    })
    .replace(/export\s+const\s+/g, 'const ');
  return `${stripped}\nmodule.exports = {DUST_DURATION_SECONDS, DEFAULT_DUST_BASE_OPACITY, CUBIC_DUST_BASE_OPACITY, resolveParticleMode, particleRng, computeParticleCounts, createParticleSystem, updateParticleSystem};`;
}

function loadParticlesModule(three) {
  const raw = fs.readFileSync(particlesPath, 'utf8');
  const cjs = transpileParticlesTs(raw);
  const mod = {exports: {}};
  const localRequire = (id) => {
    if (id === 'three') return three;
    return require(id);
  };
  new Function('require', 'module', 'exports', cjs)(localRequire, mod, mod.exports);
  return mod.exports;
}

function readInstanceTransform(mesh, index) {
  const a = mesh.instanceMatrix.array;
  const o = index * 16;
  const sx = Math.hypot(a[o], a[o + 1], a[o + 2]);
  const sy = Math.hypot(a[o + 4], a[o + 5], a[o + 6]);
  const sz = Math.hypot(a[o + 8], a[o + 9], a[o + 10]);
  return {
    position: [a[o + 12], a[o + 13], a[o + 14]],
    scale: [sx, sy, sz],
  };
}

const THREE = resolveThree();
const particles = loadParticlesModule(THREE);

test('Only voxel-terraced geometry enables cubic particles across bundled and legacy configs', () => {
  const {loadRegistry, resolveEngineStyleConfig} = require(path.join(skillRoot, 'scripts/styles/registry'));
  const reg = loadRegistry({skillRoot});
  assert.equal(reg.invalid.length, 0);
  assert.equal(reg.styles.length, 8);

  const voxelCfg = resolveEngineStyleConfig('voxel', {registry: reg});
  assert.equal(particles.resolveParticleMode(voxelCfg.geometry), 'cubic');
  const fallback = resolveEngineStyleConfig('voxel', {registry: {byId: {}, invalid: []}});
  assert.equal(fallback.version, 'legacy-fallback');
  assert.equal(particles.resolveParticleMode(fallback.geometry), 'default');
  assert.equal(particles.resolveParticleMode({mode: 'voxel'}), 'default');
  assert.equal(particles.resolveParticleMode({mode: 'voxel', terrainStyle: 'default'}), 'default');
  assert.equal(particles.resolveParticleMode({mode: 'smooth', terrainStyle: 'voxel-terraced'}), 'default');

  for (const id of ['clay', 'miniature', 'lowpoly', 'cutaway', 'cel', 'paper', 'cinematic']) {
    const cfg = resolveEngineStyleConfig(id, {registry: reg});
    assert.equal(particles.resolveParticleMode(cfg.geometry), 'default', `${id} must keep default particles`);
  }
  assert.equal(particles.resolveParticleMode(null), 'default');
  assert.equal(particles.resolveParticleMode(undefined), 'default');
  assert.equal(particles.resolveParticleMode({}), 'default');
});

test('Cubic effects respect the full footprint on raised ground and leave the legacy path alone', () => {
  const edge = 2.1;
  const floorHeight = (x, z, halfX, halfZ) => {
    assert.ok(halfX > 0 && halfZ > 0);
    return x + halfX >= edge ? 0.75 : -0.15;
  };
  const sys = particles.createParticleSystem({mode: 'cubic', dustColor: '#9D9EA6', floorHeight});
  for (const effect of ['dust', 'rain', 'spark']) {
    let lit = 0, culled = 0;
    const source = {position: {x: 2.1, y: effect === 'rain' ? 3 : 0.15, z: 0}, scale: 1};
    for (const frame of [10, 11, 20, 38]) {
      particles.updateParticleSystem(sys, {effect, frame, startFrame: 0, fps: 30, source});
      for (let k = 0; k < sys[effect].count; k++) {
        const {position: [x, y, z], scale: [sx, sy, sz]} = readInstanceTransform(sys[effect], k);
        if (sy === 0) {
          culled++;
          continue;
        }
        assert.ok(y - sy / 2 >= floorHeight(x, z, sx / 2, sz / 2));
        lit++;
      }
    }
    assert.ok(lit > 0);
    assert.equal(culled > 0, effect !== 'rain');
  }
  const legacy = particles.createParticleSystem({mode: 'default', dustColor: '#9D9EA6',
    floorHeight: () => assert.fail('legacy effects must keep their original trajectory')});
  const source = {position: {x: 2, y: 2.6, z: 0}, scale: 1, kind: 'cloud'};
  for (const effect of ['rain', 'spark', 'dust']) {
    particles.updateParticleSystem(legacy, {effect, frame: 20, startFrame: 0, fps: 30, source});
    assert.equal(legacy[effect].visible, true);
  }
});

test('Cubic particle system uses one shared BoxGeometry, instanced rendering, profile counts, and zero per-frame allocations', () => {
  const sys = particles.createParticleSystem({
    mode: 'cubic',
    particleScale: 1,
    dustColor: '#9D9EA6',
  });

  assert.ok(sys.dust instanceof THREE.InstancedMesh);
  assert.ok(sys.rain instanceof THREE.InstancedMesh);
  assert.ok(sys.spark instanceof THREE.InstancedMesh);
  assert.ok(sys.sharedGeometry instanceof THREE.BoxGeometry);
  assert.equal(sys.dust.geometry, sys.sharedGeometry);
  assert.equal(sys.rain.geometry, sys.sharedGeometry);
  assert.equal(sys.spark.geometry, sys.sharedGeometry);
  assert.equal(sys.dust.geometry instanceof THREE.SphereGeometry, false);
  assert.equal(sys.rain.geometry instanceof THREE.SphereGeometry, false);
  assert.equal(sys.spark.geometry instanceof THREE.OctahedronGeometry, false);
  assert.equal(sys.dust.frustumCulled, false);
  assert.equal(sys.rain.frustumCulled, false);
  assert.equal(sys.spark.frustumCulled, false);
  assert.equal(sys.dust.count, 64);
  assert.equal(sys.rain.count, 64);
  assert.equal(sys.spark.count, 48);

  // Profile scaling & floor clamping
  assert.deepEqual(particles.computeParticleCounts(0.5), {dust: 32, rain: 32, spark: 24});
  assert.deepEqual(particles.computeParticleCounts(1.5), {dust: 96, rain: 96, spark: 72});
  assert.deepEqual(particles.computeParticleCounts(0.05), {dust: 16, rain: 16, spark: 12});
  assert.deepEqual(particles.computeParticleCounts(5), {dust: 128, rain: 128, spark: 96});
  assert.deepEqual(particles.computeParticleCounts(NaN), {dust: 64, rain: 64, spark: 48});

  // Zero geometry/mesh/temp reallocation over repeated updates
  const {dust, rain, spark, sharedGeometry, temp} = sys;
  const source = {position: {x: -0.84, y: 0, z: -0.38}, scale: 1.09, kind: 'custom'};
  for (let f = 60; f < 105; f++) {
    particles.updateParticleSystem(sys, {effect: 'dust', frame: f, startFrame: 60, fps: 30, source});
  }
  assert.equal(sys.dust, dust);
  assert.equal(sys.rain, rain);
  assert.equal(sys.spark, spark);
  assert.equal(sys.dust.geometry, sharedGeometry);
  assert.equal(sys.temp, temp);
});

test('Cubic dust lifecycle: start, peak, fade, completion, cubic proportions, and no lingering particles', () => {
  const sys = particles.createParticleSystem({mode: 'cubic', particleScale: 1, dustColor: '#9D9EA6'});
  const source = {position: {x: -0.84, y: 0, z: -0.38}, scale: 1.09, kind: 'custom'};

  assert.equal(sys.dust.material.color.getHexString(), '9d9ea6');
  assert.equal(sys.dust.material.transparent, true);
  assert.equal(sys.dust.material.depthWrite, false);

  // Before shot start -> hidden
  particles.updateParticleSystem(sys, {effect: 'dust', frame: 59, startFrame: 60, fps: 30, source});
  assert.equal(sys.dust.visible, false);
  assert.equal(sys.dust.material.opacity, 0);

  // Start frame (age = 0) -> zero scale, max opacity, others hidden
  particles.updateParticleSystem(sys, {effect: 'dust', frame: 60, startFrame: 60, fps: 30, source});
  assert.equal(sys.dust.visible, true);
  assert.equal(sys.rain.visible, false);
  assert.equal(sys.spark.visible, false);
  assert.ok(Math.abs(sys.dust.material.opacity - particles.CUBIC_DUST_BASE_OPACITY) < 1e-9);
  for (let k = 0; k < sys.dust.count; k++) {
    const t = readInstanceTransform(sys.dust, k);
    assert.deepEqual(t.scale, [0, 0, 0]);
  }

  // Peak (frame 80 -> age = 20/40.5 ≈ 0.494) -> isotropic cubes, expanded radius, faded opacity
  particles.updateParticleSystem(sys, {effect: 'dust', frame: 80, startFrame: 60, fps: 30, source});
  assert.equal(sys.dust.visible, true);
  const peakOpacity = sys.dust.material.opacity;
  assert.ok(peakOpacity > 0 && peakOpacity < particles.CUBIC_DUST_BASE_OPACITY);
  const peakRadii = [];
  for (let k = 0; k < sys.dust.count; k++) {
    const {position: [x, y, z], scale: [sx, sy, sz]} = readInstanceTransform(sys.dust, k);
    assert.ok(sx > 0.05, `dust cube ${k} must be visible at peak`);
    assert.ok(Math.abs(sx - sy) < 1e-5 && Math.abs(sy - sz) < 1e-5, `dust ${k} must be cubic`);
    assert.ok(y > source.position.y, `dust ${k} must lift above source base`);
    peakRadii.push(Math.hypot(x - source.position.x, z - source.position.z));
  }

  // Late (frame 99 -> age = 39/40.5 ≈ 0.963) -> further outward, lower opacity, smaller cubes
  particles.updateParticleSystem(sys, {effect: 'dust', frame: 99, startFrame: 60, fps: 30, source});
  assert.equal(sys.dust.visible, true);
  assert.ok(sys.dust.material.opacity > 0 && sys.dust.material.opacity < peakOpacity);
  for (let k = 0; k < sys.dust.count; k++) {
    const {position: [x, , z]} = readInstanceTransform(sys.dust, k);
    const lateRadius = Math.hypot(x - source.position.x, z - source.position.z);
    assert.ok(lateRadius > peakRadii[k], `dust ${k} must continue expanding radially`);
  }

  // Completed (frame 101 -> age >= 1) and post-effect frame 119 -> fully hidden
  for (const frame of [101, 119]) {
    particles.updateParticleSystem(sys, {effect: 'dust', frame, startFrame: 60, fps: 30, source});
    assert.equal(sys.dust.visible, false);
    assert.equal(sys.dust.material.opacity, 0);
  }
});

test('Block-shaped rain lifecycle: vertical elongated blocks falling downward', () => {
  const sys = particles.createParticleSystem({mode: 'cubic', particleScale: 1, dustColor: '#9D9EA6'});
  const cloud = {position: {x: 0.2, y: 2.6, z: -0.3}, scale: 1.0, kind: 'cloud'};

  particles.updateParticleSystem(sys, {effect: 'rain', frame: 10, startFrame: 0, fps: 30, source: cloud});
  assert.equal(sys.rain.visible, true);
  assert.equal(sys.dust.visible, false);
  assert.equal(sys.spark.visible, false);
  assert.equal(sys.rain.material.color.getHexString(), '84dfff');
  assert.equal(sys.rain.material.emissive.getHexString(), '1269ae');
  const legacy = particles.createParticleSystem({mode:'default',dustColor:'#9D9EA6'});
  assert.equal(legacy.rain.material.color.getHexString(), '00a5fd');
  assert.equal(legacy.rain.material.emissive.getHexString(), '004384');

  const f10 = Array.from({length: sys.rain.count}, (_, k) => readInstanceTransform(sys.rain, k));
  for (let k = 0; k < sys.rain.count; k++) {
    const [sx, sy, sz] = f10[k].scale;
    assert.ok(Math.abs(sx - 0.072) < 1e-5 && Math.abs(sz - 0.072) < 1e-5);
    assert.ok(sy >= 0.18 - 1e-5 && sy <= 0.38 + 1e-5, `rain ${k} must be an elongated vertical block`);
  }

  particles.updateParticleSystem(sys, {effect: 'rain', frame: 11, startFrame: 0, fps: 30, source: cloud});
  let downwardCount = 0;
  for (let k = 0; k < sys.rain.count; k++) {
    const next = readInstanceTransform(sys.rain, k);
    assert.ok(Math.abs(next.position[0] - f10[k].position[0]) < 1e-5);
    assert.ok(Math.abs(next.position[2] - f10[k].position[2]) < 1e-5);
    if (next.position[1] < f10[k].position[1]) downwardCount++;
  }
  assert.ok(downwardCount >= Math.floor(sys.rain.count * 0.85), 'almost all non-wrapping drops must fall downward');
});

test('Cubic spark lifecycle: isotropic glowing cubes pulsing and orbiting around source', () => {
  const sys = particles.createParticleSystem({mode: 'cubic', particleScale: 1, dustColor: '#9D9EA6'});
  const actor = {position: {x: 0.4, y: 0.2, z: -0.1}, scale: 1.0, kind: 'custom'};

  particles.updateParticleSystem(sys, {effect: 'spark', frame: 25, startFrame: 0, fps: 30, source: actor});
  assert.equal(sys.spark.visible, true);
  assert.equal(sys.dust.visible, false);
  assert.equal(sys.rain.visible, false);
  assert.equal(sys.spark.material.color.getHexString(), 'fff39a');
  assert.equal(sys.spark.material.toneMapped, false);

  let litCount = 0;
  for (let k = 0; k < sys.spark.count; k++) {
    const {scale: [sx, sy, sz]} = readInstanceTransform(sys.spark, k);
    assert.ok(Math.abs(sx - sy) < 1e-5 && Math.abs(sy - sz) < 1e-5, `spark ${k} must be cubic`);
    assert.ok(sx >= 0 && sx <= 0.141);
    if (sx > 0.02) litCount++;
  }
  assert.ok(litCount > 0, 'spark shot must have active pulsing cubes');
});

test('Determinism across forward, reverse, and random frame order plus clean shot transitions and none', () => {
  const shots = [
    {startFrame: 0, endFrame: 29, effect: 'dust', source: {position: {x: -0.8, y: 0, z: -0.4}, scale: 1.05, kind: 'custom'}},
    {startFrame: 30, endFrame: 59, effect: 'rain', source: {position: {x: 0.1, y: 2.5, z: -0.2}, scale: 1.0, kind: 'cloud'}},
    {startFrame: 60, endFrame: 89, effect: 'spark', source: {position: {x: 0.6, y: 0.1, z: 0.2}, scale: 0.95, kind: 'custom'}},
    {startFrame: 90, endFrame: 119, effect: 'none', source: undefined},
  ];

  const evalOrder = (frames) => {
    const sys = particles.createParticleSystem({mode: 'cubic', particleScale: 1, dustColor: '#9D9EA6'});
    const snapshots = new Map();
    for (const frame of frames) {
      const shot = shots.find(s => frame >= s.startFrame && frame <= s.endFrame);
      particles.updateParticleSystem(sys, {
        effect: shot.effect,
        frame,
        startFrame: shot.startFrame,
        fps: 30,
        source: shot.source,
      });
      const active = shot.effect === 'dust' ? sys.dust : shot.effect === 'rain' ? sys.rain : shot.effect === 'spark' ? sys.spark : null;
      snapshots.set(frame, {
        dustVisible: sys.dust.visible,
        rainVisible: sys.rain.visible,
        sparkVisible: sys.spark.visible,
        dustOpacity: sys.dust.material.opacity,
        matrices: active && active.visible ? Array.from(active.instanceMatrix.array) : null,
      });
    }
    return snapshots;
  };

  const forward = Array.from({length: 120}, (_, i) => i);
  const reverse = [...forward].reverse();
  // Deterministic Fisher-Yates shuffle
  const random = [...forward];
  let seed = 172401;
  for (let i = random.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [random[i], random[j]] = [random[j], random[i]];
  }

  const fwdSnap = evalOrder(forward);
  const revSnap = evalOrder(reverse);
  const rndSnap = evalOrder(random);

  for (const frame of forward) {
    assert.deepEqual(revSnap.get(frame), fwdSnap.get(frame), `reverse mismatch at frame ${frame}`);
    assert.deepEqual(rndSnap.get(frame), fwdSnap.get(frame), `random mismatch at frame ${frame}`);
  }

  // Shot 4 (none) has zero visible particle meshes
  for (let frame = 90; frame < 120; frame++) {
    const snap = fwdSnap.get(frame);
    assert.equal(snap.dustVisible, false);
    assert.equal(snap.rainVisible, false);
    assert.equal(snap.sparkVisible, false);
    assert.equal(snap.dustOpacity, 0);
  }

  // Missing source on active effect must not leave stale particles visible or throw
  const sys = particles.createParticleSystem({mode: 'cubic', particleScale: 1, dustColor: '#9D9EA6'});
  particles.updateParticleSystem(sys, {effect: 'rain', frame: 35, startFrame: 30, fps: 30, source: shots[1].source});
  assert.equal(sys.rain.visible, true);
  particles.updateParticleSystem(sys, {effect: 'rain', frame: 36, startFrame: 30, fps: 30, source: undefined});
  assert.equal(sys.rain.visible, false);
  assert.equal(sys.dust.visible, false);
  assert.equal(sys.spark.visible, false);
});

test('Default mode preserves legacy SphereGeometry/OctahedronGeometry and opacity for non-voxel styles', () => {
  const sys = particles.createParticleSystem({mode: 'default', particleScale: 1, dustColor: '#D0BCB0'});
  assert.equal(sys.sharedGeometry, null);
  assert.ok(sys.dust.geometry instanceof THREE.SphereGeometry);
  assert.ok(sys.rain.geometry instanceof THREE.SphereGeometry);
  assert.ok(sys.spark.geometry instanceof THREE.OctahedronGeometry);
  assert.ok(sys.dust.material instanceof THREE.MeshBasicMaterial);
  assert.ok(sys.spark.material instanceof THREE.MeshBasicMaterial);

  const source = {position: {x: 0, y: 1.5, z: 0}, scale: 1, kind: 'custom'};
  particles.updateParticleSystem(sys, {effect: 'dust', frame: 15, startFrame: 0, fps: 30, source});
  const expectedAge = 15 / (30 * 1.35);
  assert.ok(Math.abs(sys.dust.material.opacity - 0.34 * (1 - expectedAge)) < 1e-9);
  const {scale: [sx, sy, sz]} = readInstanceTransform(sys.dust, 0);
  assert.ok(sx > sz && sz > sy, 'legacy dust preserves flattened ellipsoid ratios (0.26, 0.14, 0.19)');
});

test('world.tsx delegates particles to particles.ts without inline SphereGeometry/OctahedronGeometry', () => {
  const src = fs.readFileSync(worldPath, 'utf8');
  assert.match(src, /from '\.\/particles'/);
  assert.match(src, /createParticleSystem\(/);
  assert.match(src, /updateParticleSystem\(/);
  assert.doesNotMatch(src, /SphereGeometry/);
  assert.doesNotMatch(src, /OctahedronGeometry/);
});

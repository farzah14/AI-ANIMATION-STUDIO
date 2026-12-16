'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const root = path.resolve(__dirname, '..');
const studio = require(path.join(root, 'scripts/studio'));
const {loadRegistry, resolveEngineStyleConfig} = require(path.join(root, 'scripts/styles/registry'));
const {validateStyleManifest} = require(path.join(root, 'scripts/styles/schema'));
const {routeCommand} = require(path.join(root, 'scripts/styles/router'));

// Compile motion.ts & environment.ts once into a temp dir if tsc is available, or test via pure JS parity
function loadEngineMotionModule() {
  const tsPath = path.join(root, 'engine/src/motion.ts');
  const src = fs.readFileSync(tsPath, 'utf8');
  // Strip minimal TypeScript annotations cleanly for standalone Node execution without requiring npm install in skill root
  const js = src
    .replace(/export type [\s\S]*?;\n\n/g, '')
    .replace(/:\s*SquashStretchConfig\s*\|\s*null/g, '')
    .replace(/:\s*ClayMotionSample\['phase'\]/g, '')
    .replace(/:\s*ClayMotionSample/g, '')
    .replace(/params:\s*\{[\s\S]*?\},/g, 'params,')
    .replace(/(\b[a-zA-Z0-9_]+)\s*:\s*(?:number|string|boolean)/g, '$1')
    .replace(/\)\s*:\s*(?:boolean|number|string)/g, ')')
    .replace(/export function /g, 'function ');
  const mod = {exports: {}};
  new Function('module', 'exports', js + '\nmodule.exports = {evaluateClayMotion, isRigidActorKind};')(mod, mod.exports);
  return mod.exports;
}

test('v1.7.2-A Clay style manifest schema, optional fields, and isolation of other 7 styles', () => {
  const reg = loadRegistry({skillRoot: root});
  assert.equal(reg.invalid.length, 0);
  assert.equal(reg.styles.length, 8);

  const clay = reg.byId.clay;
  assert.ok(clay);
  assert.equal(clay.command, '/animation-clay');
  assert.deepStrictEqual(clay.defaults, {material: 'clay', lighting: 'soft', camera: 'push', motion: 'spring'});
  assert.equal(clay.engine.geometry.terrainStyle, 'clay-diorama');
  assert.equal(clay.engine.geometry.roundTips, true);
  assert.equal(clay.engine.rendering.clayMicroSurface.enabled, true);
  assert.equal(clay.engine.rendering.lightingProfile, 'clay-diorama');
  assert.equal(clay.engine.motion.squashStretch.enabled, true);

  // Reject invalid clayMicroSurface / squashStretch bounds
  const bad = structuredClone(JSON.parse(fs.readFileSync(path.join(root, 'styles/clay/style.json'), 'utf8')));
  bad.engine.rendering.clayMicroSurface.bumpScale = 9;
  bad.engine.motion.squashStretch.intensity = 2;
  const check = validateStyleManifest(bad);
  assert.equal(check.valid, false);
  assert.ok(check.errors.some(e => e.includes('bumpScale')));
  assert.ok(check.errors.some(e => e.includes('intensity')));

  // Other 7 styles remain completely unaffected
  for (const id of ['miniature', 'lowpoly', 'voxel', 'cutaway', 'cel', 'paper', 'cinematic']) {
    const cfg = resolveEngineStyleConfig(id, {registry: reg});
    assert.equal(cfg.rendering.clayMicroSurface, undefined, `${id} must not inherit clayMicroSurface`);
    assert.equal(cfg.motion, null, `${id} must not inherit clay squashStretch`);
  }
});

test('v1.7.2-A Clay CLI/NL/mode parity, explicit override preservation, and non-Clay install safety', () => {
  const reg = loadRegistry({skillRoot: root});
  const rCmd = routeCommand('/animation-clay Kelinci melompat di kebun 12 detik silent 1080p', {studio, registry: reg});
  const rNL = routeCommand('Buatkan animasi gaya clay Kelinci melompat di kebun 12 detik silent 1080p', {studio, registry: reg});
  assert.equal(rCmd.status, 'ready');
  assert.equal(rNL.status, 'ready');
  assert.deepStrictEqual(rCmd.brief.direction, rNL.brief.direction);
  assert.deepStrictEqual(rCmd.brief.video, rNL.brief.video);
  assert.ok(rCmd.skipQuestions.includes('style'));

  // Explicit overrides in Advanced mode must not be overwritten by Clay defaults
  const adv = studio.brief({
    mode: 'advanced',
    idea: 'Uji override clay',
    style: 'clay',
    material: 'metal',
    lighting: 'cool',
    camera: 'fixed',
    motion: 'precise',
  }, {registry: reg});
  assert.equal(adv.direction.material, 'metal');
  assert.equal(adv.direction.lighting, 'cool');
  assert.equal(adv.direction.camera, 'fixed');
  assert.equal(adv.direction.motion, 'precise');

  // Optional shape.surface in scene.js accepts valid surfaces & rejects invalid ones
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clay-surf-'));
  try {
    const lib = path.join(tmpDir, 'library');
    fs.mkdirSync(lib);
    fs.writeFileSync(path.join(lib, 'tool.json'), JSON.stringify({
      parts: [{name: 'Root', shapes: [{type: 'box', at: [0, 0.1, 0], size: [0.3, 0.05, 0.1], color: '#CCCCCC', surface: 'metal'}]}],
    }));
    const plan = studio.brief({mode: 'guided', idea: 'Alat logam', style: 'clay', seconds: 5, voice: 'silent', quality: 'draft'}, {registry: reg});
    const buildTool = () => studio.storyboard(plan, {
      title: 'Uji Surface',
      scene: {environment: 'studio', actors: [{id: 'Alat', kind: 'custom', model: 'tool', position: [0, 0, 0], scale: 1, color: '#CCCCCC'}]},
      shots: [1, 2, 3].map(id => ({id, action: 'Diam.', camera: 'Tetap.', narration: '', cue: {target: [0, 0.3, 0], width: 2.5, moves: {Alat: {to: [0, 0, 0]}}, effect: 'none', mood: 'playful', sound: 'none'}})),
    }, lib);
    const rootPart = buildTool().scene.models.tool.parts[0];
    assert.equal(rootPart.shapes[0].surface, 'metal');
    const cap = {name: 'Cap', parent: 'Root', at: [0, 0.2, 0], rigid: true, shapes: rootPart.shapes};
    const setParts = (...parts) => fs.writeFileSync(path.join(lib, 'tool.json'), JSON.stringify({parts}));
    setParts(rootPart, cap);
    assert.equal(buildTool().scene.models.tool.parts[1].rigid, true);
    setParts({...rootPart, rigid: false});
    assert.throws(buildTool, /Root: rigid harus boolean/);
    setParts(rootPart, {...cap, rigid: 'true'});
    assert.throws(buildTool, /Cap: rigid harus boolean/);
    setParts(rootPart, cap, {...cap, name: 'Lens', parent: 'Cap'});
    assert.throws(buildTool, /Lens: rigid harus boolean/);

    fs.writeFileSync(path.join(lib, 'bad-tool.json'), JSON.stringify({
      parts: [{name: 'Root', shapes: [{type: 'box', at: [0, 0.1, 0], size: [0.3, 0.05, 0.1], color: '#CCCCCC', surface: 'lava'}]}],
    }));
    assert.throws(() => studio.storyboard(plan, {
      title: 'Uji Bad Surface',
      scene: {environment: 'studio', actors: [{id: 'Alat', kind: 'custom', model: 'bad-tool', position: [0, 0, 0], scale: 1, color: '#CCCCCC'}]},
      shots: [1, 2, 3].map(id => ({id, action: 'Diam.', camera: 'Tetap.', narration: '', cue: {target: [0, 0.3, 0], width: 2.5, moves: {Alat: {to: [0, 0, 0]}}, effect: 'none', mood: 'playful', sound: 'none'}})),
    }, lib), /surface/);
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
});

test('v1.7.2-A Clay squash-and-stretch edge cases: idle, mid-air, contact, volume, rigid, repeated shots, random/reverse & 24/30/60fps', () => {
  const {evaluateClayMotion, isRigidActorKind} = loadEngineMotionModule();
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'styles/clay/style.json'), 'utf8')).engine.motion.squashStretch;

  // 1. Stationary character never pulses
  for (const u of [0, 0.25, 0.5, 0.75, 1]) {
    const m = evaluateClayMotion(u, {jump: 0, fromY: 0, toY: 0, rigid: false, config: cfg});
    assert.deepStrictEqual([m.sx, m.sy, m.sz, m.heightOffset], [1, 1, 1, 0]);
  }

  // 2. Mid-air character without landing never squashes
  for (const u of [0, 0.5, 0.82, 1]) {
    const m = evaluateClayMotion(u, {jump: 0, fromY: 1.8, toY: 1.8, rigid: false, config: cfg});
    assert.deepStrictEqual([m.sx, m.sy, m.sz], [1, 1, 1]);
  }

  const jumpAt = (u, toY, fromY = 0, jump = 1.3) =>
    evaluateClayMotion(u, {jump, fromY, toY, rigid: false, config: cfg});
  for (const toY of [1.8, 0.051, -0.051]) {
    for (const u of [0.055, 0.45, 0.81, 0.9, 1]) {
      const m = jumpAt(u, toY);
      assert.deepEqual([m.moveProgress, m.sx, m.sy, m.sz, m.phase], [null, 1, 1, 1, 'idle']);
    }
    assert.equal(jumpAt(0.81, toY, 2.2, 0).moveProgress, null);
  }
  for (const toY of [0.05, -0.05]) assert.ok(jumpAt(0.81, toY).sy < 1);
  assert.equal(jumpAt(0.055, 0, 0.6).phase, 'takeoff');
  assert.equal(jumpAt(0.81, 0, 0.6).phase, 'contact');

  // 3. Jump sequence: anticipation -> takeoff -> apex -> descent -> contact squash -> rebound -> settle
  const antic = evaluateClayMotion(0.055, {jump: 1.3, fromY: 0, toY: 0, rigid: false, config: cfg});
  assert.equal(antic.phase, 'anticipation');
  assert.equal(antic.heightOffset, 0);
  assert.ok(antic.sy < 0.96 && antic.sx > 1.02);

  const apex = evaluateClayMotion(0.435, {jump: 1.3, fromY: 0, toY: 0, rigid: false, config: cfg});
  assert.equal(apex.phase, 'apex');
  assert.ok(apex.heightOffset > 1.25);
  assert.deepStrictEqual([apex.sx, apex.sy, apex.sz], [1, 1, 1]);

  const squash = evaluateClayMotion(0.81, {jump: 1.3, fromY: 0, toY: 0, rigid: false, config: cfg});
  assert.equal(squash.phase, 'contact');
  assert.equal(squash.heightOffset, 0);
  assert.ok(squash.sy < 0.85, `Expected clear landing squash, got sy=${squash.sy}`);
  assert.ok(squash.sx > 1.08 && squash.sz > 1.08);
  assert.ok(Math.abs(squash.sx * squash.sy * squash.sz - 1) < 1e-6, 'Volume must be strictly preserved');

  const rebound = evaluateClayMotion(0.90, {jump: 1.3, fromY: 0, toY: 0, rigid: false, config: cfg});
  assert.equal(rebound.phase, 'rebound');
  assert.equal(rebound.heightOffset, 0);
  assert.ok(rebound.sy > 1.02);

  // 4. Shot boundaries u=0 and u=1 return cleanly to rest (1,1,1)
  const start = evaluateClayMotion(0, {jump: 1.3, fromY: 0, toY: 0, rigid: false, config: cfg});
  const end = evaluateClayMotion(1, {jump: 1.3, fromY: 0, toY: 0, rigid: false, config: cfg});
  assert.deepStrictEqual([start.sx, start.sy, start.sz, start.heightOffset], [1, 1, 1, 0]);
  assert.deepStrictEqual([end.sx, end.sy, end.sz, end.heightOffset], [1, 1, 1, 0]);

  // 5. Rigid actors (capsule, mug, cube, robot) NEVER stretch or squash
  for (const rigid of [
    isRigidActorKind('cube', false),
    isRigidActorKind('cylinder', false),
    isRigidActorKind('robot', true),
    isRigidActorKind('custom', false),
  ]) {
    assert.equal(rigid, true);
    for (const u of [0.05, 0.2, 0.81, 0.90, 1.0]) {
      const mj = evaluateClayMotion(u, {jump: 1.2, fromY: 0, toY: 0, rigid, config: cfg});
      const md = evaluateClayMotion(u, {jump: 0, fromY: 2.35, toY: 0, rigid, config: cfg});
      assert.deepStrictEqual([mj.sx, mj.sy, mj.sz], [1, 1, 1]);
      assert.deepStrictEqual([md.sx, md.sy, md.sz], [1, 1, 1]);
    }
  }
  assert.equal(isRigidActorKind('custom', true), false);
  assert.equal(isRigidActorKind('mascot', true), false);

  // 6. Determinism under random / reverse evaluation and 24/30/60 fps
  const samples = [0.81, 0.05, 0.90, 0.44, 0.76, 1.0, 0.0];
  const fwd = samples.map(u => evaluateClayMotion(u, {jump: 1.43, fromY: 0, toY: 0, rigid: false, lowGravity: true, config: cfg}));
  const rev = [...samples].reverse().map(u => evaluateClayMotion(u, {jump: 1.43, fromY: 0, toY: 0, rigid: false, lowGravity: true, config: cfg})).reverse();
  assert.deepStrictEqual(fwd, rev);
  for (const fps of [24, 30, 60]) {
    const frames = fps * 2;
    const fAt80 = Math.round(0.8 * frames);
    const u = fAt80 / frames;
    const m = evaluateClayMotion(u, {jump: 1.43, fromY: 0, toY: 0, rigid: false, lowGravity: true, config: cfg});
    assert.ok(Math.abs(m.sx * m.sy * m.sz - 1) < 1e-6);
    assert.equal(m.heightOffset, 0);
  }
});

test('v1.7.2-A build_glb.py syntax compiles cleanly', () => {
  const res = spawnSync('python3', ['-m', 'py_compile', path.join(root, 'scripts/build_glb.py')], {encoding: 'utf8'});
  assert.equal(res.status, 0, res.stderr);
});

'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {VERSION} = require('../scripts/installer/constants');
const {readPackageVersion} = require('../scripts/installer/config');
const {installStylePack, updateStylePack} = require('../scripts/installer/styles-manager');
const {loadRegistry, resolveEngineStyleConfig} = require('../scripts/styles/registry');
const {validateStyleManifest} = require('../scripts/styles/schema');

const skillRoot = path.resolve(__dirname, '..');
const voxelDir = path.join(skillRoot, 'styles', 'voxel');
const voxel = require('../styles/voxel/style.json');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-voxel-contract-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function packWithGeometry(edit) {
  const pack = structuredClone(voxel);
  edit(pack.engine.geometry);
  return pack;
}

test('Voxel terrain schema accepts explicit grid values and legacy packs, rejects invalid combinations', () => {
  assert.equal(VERSION, readPackageVersion(skillRoot));
  assert.equal(VERSION, require('../engine/package.json').version);
  assert.equal(voxel.compatibleEngine.min, VERSION);
  assert.equal(validateStyleManifest(voxel).valid, true);
  const lowerLimits = packWithGeometry(g => { g.terrainGrid = {cellSize: 0.125, stepHeight: 0.01}; });
  const upperLimits = packWithGeometry(g => { g.terrainGrid = {cellSize: 1, stepHeight: 1}; });
  assert.equal(validateStyleManifest(lowerLimits).valid, true);
  assert.equal(validateStyleManifest(upperLimits).valid, true);

  const legacy = packWithGeometry(g => { delete g.terrainStyle; delete g.terrainGrid; });
  legacy.version = '1.0.0';
  legacy.compatibleEngine.min = '1.7.0';
  assert.equal(validateStyleManifest(legacy).valid, true);
  legacy.engine.geometry.terrainStyle = 'default';
  assert.equal(validateStyleManifest(legacy).valid, true);

  const invalidGeometry = [
    [g => { g.mode = 'smooth'; }, /requires engine.geometry.mode/],
    [g => { g.mode = 'faceted'; }, /requires engine.geometry.mode/],
    [g => { g.terrainStyle = 'block-name'; }, /Invalid engine.geometry.terrainStyle/],
    [g => { delete g.terrainStyle; }, /terrainGrid requires terrainStyle/],
    [g => { g.terrainStyle = 'default'; }, /terrainGrid requires terrainStyle/],
    [g => { g.terrainStyle = 'clay-diorama'; }, /terrainGrid requires terrainStyle/],
    [g => { delete g.terrainGrid; }, /terrainGrid must be an object/],
    [g => { g.terrainGrid = []; }, /terrainGrid must be an object/],
    [g => { g.terrainGrid = null; }, /terrainGrid must be an object/],
    [g => { g.terrainGrid.budget = 9000000; }, /only accepts cellSize and stepHeight/],
  ];
  for (const [edit, reason] of invalidGeometry) {
    const verdict = validateStyleManifest(packWithGeometry(edit));
    assert.equal(verdict.valid, false);
    assert.match(verdict.errors.join('\n'), reason);
  }
  for (const [key, badValues] of [
    ['cellSize', [0, -1, 0.124, 2, '0.2', Infinity, NaN, null, undefined]],
    ['stepHeight', [0, -1, 0.009, 2, '0.05', Infinity, NaN, null, undefined]],
  ]) {
    for (const value of badValues) {
      const verdict = validateStyleManifest(packWithGeometry(g => { g.terrainGrid[key] = value; }));
      assert.equal(verdict.valid, false, `${key}: ${value}`);
      assert.ok(verdict.errors.some(reason => reason.includes(`terrainGrid.${key}`)));
    }
  }
  const misdeclared = {...voxel, compatibleEngine: {min: '1.7.1'}};
  assert.match(validateStyleManifest(misdeclared).errors.join('\n'), /requires compatibleEngine.min >= 1\.7\.2/);
  assert.match(validateStyleManifest(voxel, {engineVersion: '1.7.1'}).errors.join('\n'), /older than minimum 1\.7\.2/);
});

test('Registry passes through one grid, rejects broken manifests, and keeps legacy fallback after removal', t => {
  const dir = scratch(t);
  const copiedRoot = path.join(dir, 'core');
  const styles = path.join(copiedRoot, 'styles');
  fs.cpSync(path.join(skillRoot, 'styles'), styles, {recursive: true});
  const studioHome = path.join(dir, 'home');
  const duplicate = path.join(studioHome, 'styles', 'voxel');
  fs.cpSync(voxelDir, duplicate, {recursive: true});

  const options = {skillRoot: copiedRoot, studioHome};
  let registry = loadRegistry(options);
  assert.equal(registry.styles.length, 8);
  assert.equal(registry.styles.filter(pack => pack.id === 'voxel').length, 1);
  assert.equal(registry.byCommand['/animation-voxel'], registry.byId.voxel);
  assert.match(registry.invalid[0].errors[0], /Duplicate Style Pack ID/);
  const resolved = resolveEngineStyleConfig('voxel', {registry});
  assert.deepEqual(resolved.geometry, voxel.engine.geometry);
  const otherStyles = registry.styles.filter(pack => pack.id !== 'voxel').map(pack => pack.id);
  for (const id of otherStyles) {
    assert.notEqual(resolveEngineStyleConfig(id, {registry}).geometry.terrainStyle, 'voxel-terraced');
    assert.equal(resolveEngineStyleConfig(id, {registry}).geometry.terrainGrid, undefined);
  }

  fs.rmSync(duplicate, {recursive: true});
  const bundled = path.join(styles, 'voxel');
  const invalid = packWithGeometry(g => { g.terrainGrid.cellSize = 0; });
  fs.writeFileSync(path.join(bundled, 'style.json'), JSON.stringify(invalid));
  registry = loadRegistry(options);
  assert.deepEqual(registry.styles.map(pack => pack.id), otherStyles);
  assert.match(registry.invalid[0].errors[0], /cellSize.*mesh budget/);
  assert.throws(() => resolveEngineStyleConfig('voxel', {registry}), /rejected:.*cellSize/);

  fs.rmSync(bundled, {recursive: true});
  registry = loadRegistry(options);
  const fallback = resolveEngineStyleConfig('voxel', {registry});
  assert.equal(fallback.source, 'legacy-fallback');
  assert.equal(fallback.geometry.mode, 'voxel');
  assert.equal(fallback.geometry.terrainStyle, undefined);
  assert.equal(fallback.geometry.terrainGrid, undefined);
});

test('Pack install and update reject every incompatible installed target before touching either target', t => {
  const dir = scratch(t);
  const studioHome = path.join(dir, 'home');
  fs.mkdirSync(studioHome);
  const targets = [VERSION, '1.7.1'].map((version, index) => {
    const targetDir = path.join(dir, `target-${index}`);
    fs.mkdirSync(path.join(targetDir, 'config'), {recursive: true});
    fs.writeFileSync(path.join(targetDir, 'config/defaults.json'), JSON.stringify({version}));
    fs.cpSync(voxelDir, path.join(targetDir, 'styles', 'voxel'), {recursive: true});
    return {targetDir};
  });
  const manifest = path.join(studioHome, 'manifest.json');
  fs.writeFileSync(manifest, JSON.stringify({version: VERSION, targets}));
  const packFiles = targets.map(({targetDir}) => path.join(targetDir, 'styles/voxel/style.json'));
  const before = [...packFiles, manifest].map(file => fs.readFileSync(file));
  const options = {skillRoot, studioHome, force: true};
  const rejected = /Engine 1\.7\.1 is older than minimum 1\.7\.2\. Update the full studio first/;
  assert.throws(() => installStylePack(voxelDir, options), rejected);
  assert.throws(() => updateStylePack('voxel', {...options, packPath: voxelDir}), rejected);
  assert.throws(() => updateStylePack('voxel', {...options, packPath: voxelDir, dryRun: true}), rejected);
  assert.deepEqual([...packFiles, manifest].map(file => fs.readFileSync(file)), before);
  assert.equal(fs.existsSync(path.join(studioHome, 'backups')), false);
});

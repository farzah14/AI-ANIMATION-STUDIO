'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const SKILL_ROOT = path.resolve(__dirname, '..');
const studio = require('../scripts/studio');
const {VERSION, STATUS} = require('../scripts/installer/constants');
const {loadRegistry, loadStyleGuide, setStyleEnabled, resolveEngineStyleConfig} = require('../scripts/styles/registry');
const {routeCommand, buildCommandCatalog} = require('../scripts/styles/router');
const {runInstall, runUpdate, runUninstall} = require('../scripts/installer/lifecycle');
const {runDoctor} = require('../scripts/installer/doctor');
const {runRepair} = require('../scripts/installer/repair');
const {
  installStylePack,
  updateStylePack,
  removeStylePack,
  repairStylePack,
  toggleStylePack,
  runStylesDoctor,
} = require('../scripts/installer/styles-manager');
const {verifyInstalledSkill} = require('../scripts/installer/agents');

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeEngineSeed(dir) {
  for (const pkg of ['remotion', '@remotion/cli', '@remotion/three', '@react-three/fiber', 'three', 'react', 'react-dom', 'typescript']) {
    const p = path.join(dir, ...pkg.split('/'));
    fs.mkdirSync(p, {recursive: true});
    fs.writeFileSync(path.join(p, 'package.json'), JSON.stringify({name: pkg, version: '0.0.0-test'}));
  }
  return dir;
}

function makeCustomStylePack(dir, id = 'ocean-world', overrides = {}) {
  fs.mkdirSync(dir, {recursive: true});
  const base = JSON.parse(fs.readFileSync(path.join(SKILL_ROOT, 'styles', 'clay', 'style.json'), 'utf8'));
  const manifest = {
    ...base,
    id,
    name: overrides.name || 'Ocean World',
    command: overrides.command || `/animation-${id}`,
    version: overrides.version || '1.0.0',
    evidence: 'static',
    ...overrides,
  };
  fs.writeFileSync(path.join(dir, 'style.json'), JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'GUIDE.md'), `# Custom Style: ${manifest.name}\n\nOcean art direction.\n`);
  return manifest;
}

test('Test 2 — Style Registry loads all 8 packs, isolates broken packs, detects duplicates/incompatibilities/missing assets/disabled', () => {
  const reg = loadRegistry({skillRoot: SKILL_ROOT});
  const expected = ['clay', 'miniature', 'lowpoly', 'voxel', 'cutaway', 'cel', 'paper', 'cinematic'];
  assert.deepEqual(reg.styles.map(s => s.id), expected);
  assert.equal(reg.invalid.length, 0);
  assert.ok(reg.loadTimeMs < 200, `Registry too slow: ${reg.loadTimeMs} ms`);

  for (const id of expected) {
    const guide = loadStyleGuide(id, {registry: reg});
    assert.ok(guide.content.includes(id));
    const eng = resolveEngineStyleConfig(id, {registry: reg});
    assert.equal(eng.id, id);
    assert.ok(['smooth', 'faceted', 'voxel'].includes(eng.geometry.mode));
  }

  // Negative isolation test: broken packs in user styles dir must NOT break the 8 valid packs
  const tmp = makeTmp('studio-t2-reg-');
  const studioHome = path.join(tmp, 'home');
  const userStyles = path.join(studioHome, 'styles');
  try {
    // 1. Duplicate ID (clay)
    makeCustomStylePack(path.join(userStyles, 'clay'), 'clay', {name: 'Duplicate Clay', command: '/animation-clay'});
    // 2. Missing metadata
    fs.mkdirSync(path.join(userStyles, 'no-meta'), {recursive: true});
    // 3. Invalid JSON config
    fs.mkdirSync(path.join(userStyles, 'bad-json'), {recursive: true});
    fs.writeFileSync(path.join(userStyles, 'bad-json', 'style.json'), '{CORRUPT');
    // 4. Incompatible engine version
    makeCustomStylePack(path.join(userStyles, 'future-style'), 'future-style', {
      compatibleEngine: {min: '9.0.0', max: '9.x'},
    });
    // 5. Missing asset (GUIDE.md deleted)
    makeCustomStylePack(path.join(userStyles, 'missing-asset'), 'missing-asset');
    fs.unlinkSync(path.join(userStyles, 'missing-asset', 'GUIDE.md'));
    // 6. Forbidden executable script inside pack
    makeCustomStylePack(path.join(userStyles, 'evil-pack'), 'evil-pack');
    fs.writeFileSync(path.join(userStyles, 'evil-pack', 'inject.js'), 'process.exit(1)');
    // 7. Valid custom pack (proves extensibility without editing hardcoded lists!)
    makeCustomStylePack(path.join(userStyles, 'ocean-world'), 'ocean-world');

    const reg2 = loadRegistry({skillRoot: SKILL_ROOT, studioHome});
    assert.equal(reg2.styles.length, 9); // 8 official + ocean-world
    assert.ok(reg2.byId['ocean-world']);
    assert.equal(reg2.invalid.length, 6);
    assert.ok(reg2.invalid.some(x => x.id === 'clay' && x.errors.some(e => /duplicate/i.test(e))));
    assert.ok(reg2.invalid.some(x => x.id === 'no-meta' && x.errors.some(e => /missing style\.json/i.test(e))));
    assert.ok(reg2.invalid.some(x => x.id === 'bad-json' && x.errors.some(e => /invalid json/i.test(e))));
    assert.ok(reg2.invalid.some(x => x.id === 'future-style' && x.compatible === false));
    assert.ok(reg2.invalid.some(x => x.id === 'missing-asset' && x.errors.some(e => /missing style pack asset/i.test(e))));
    assert.ok(reg2.invalid.some(x => x.id === 'evil-pack' && x.errors.some(e => /forbidden/i.test(e))));

    // Custom pack immediately works in studio.brief without modifying studio.js
    const customBrief = studio.brief({idea: 'Ikan paus bercahaya', style: 'ocean-world'}, {registry: reg2});
    assert.equal(customBrief.direction.style, 'ocean-world');
    assert.equal(customBrief.direction.name, 'Ocean World');

    // Disable style hides it for new projects while preserving files
    setStyleEnabled('voxel', false, {skillRoot: SKILL_ROOT, studioHome});
    const reg3 = loadRegistry({skillRoot: SKILL_ROOT, studioHome});
    assert.equal(reg3.byId.voxel.enabled, false);
    assert.throws(() => studio.brief({idea: 'Mars', style: 'voxel'}, {registry: reg3, enforceEnabled: true}), /dinonaktifkan/i);
    // Re-enable works cleanly
    setStyleEnabled('voxel', true, {skillRoot: SKILL_ROOT, studioHome});
    assert.equal(loadRegistry({skillRoot: SKILL_ROOT, studioHome}).byId.voxel.enabled, true);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Test 3 — Modular Installation (Core Only -> add Clay -> add Voxel -> add Paper -> remove Voxel) shares one engine', async () => {
  const tmp = makeTmp('studio-t3-mod-');
  const studioHome = path.join(tmp, 'home');
  const fakeHome = path.join(tmp, 'fake-home');
  const seed = makeFakeEngineSeed(path.join(tmp, 'seed-nm'));
  try {
    // 1. Core Engine Only
    const core = await runInstall({
      skillRoot: SKILL_ROOT,
      studioHome,
      homeDir: fakeHome,
      agents: ['omp'],
      scope: 'user',
      installType: 'core',
      seedNodeModules: seed,
      offline: true,
    });
    const installedDir = core.targets[0].targetDir;
    assert.equal(core.coreOnly, true);
    assert.equal(core.readyForProduction, false);
    assert.ok(core.nextStepNote && core.nextStepNote.includes('styles install'));
    assert.equal(loadRegistry({skillRoot: installedDir, studioHome}).styles.length, 0);

    // 2. Add Clay, Voxel, Paper modularly from durable recovery store
    installStylePack('clay', {skillRoot: installedDir, studioHome, homeDir: fakeHome});
    installStylePack('voxel', {skillRoot: installedDir, studioHome, homeDir: fakeHome});
    installStylePack('paper', {skillRoot: installedDir, studioHome, homeDir: fakeHome});

    const regAfterAdd = loadRegistry({skillRoot: installedDir, studioHome});
    assert.deepEqual(regAfterAdd.styles.map(s => s.id), ['clay', 'voxel', 'paper']);
    // Verify ZERO engine or node_modules duplication inside styles/
    for (const id of ['clay', 'voxel', 'paper']) {
      assert.equal(fs.existsSync(path.join(installedDir, 'styles', id, 'engine')), false);
      assert.equal(fs.existsSync(path.join(installedDir, 'styles', id, 'node_modules')), false);
    }
    // Verify OMP commands synced (8 core/utility + 3 styles = 11)
    const ompCmdDir = path.join(fakeHome, '.omp', 'agent', 'commands');
    assert.equal(fs.existsSync(path.join(ompCmdDir, 'animation-clay.md')), true);
    assert.equal(fs.existsSync(path.join(ompCmdDir, 'animation-voxel.md')), true);
    assert.equal(fs.existsSync(path.join(ompCmdDir, 'animation-paper.md')), true);
    assert.equal(fs.existsSync(path.join(ompCmdDir, 'animation-cel.md')), false);

    // 3. Disable & re-enable paper
    toggleStylePack('paper', false, {skillRoot: installedDir, studioHome, homeDir: fakeHome});
    assert.equal(fs.existsSync(path.join(ompCmdDir, 'animation-paper.md')), false);
    toggleStylePack('paper', true, {skillRoot: installedDir, studioHome, homeDir: fakeHome});
    assert.equal(fs.existsSync(path.join(ompCmdDir, 'animation-paper.md')), true);

    // 4. Remove voxel safely (Core Engine + clay + paper remain intact)
    const rem = removeStylePack('voxel', {skillRoot: installedDir, studioHome, homeDir: fakeHome});
    assert.equal(rem.ok, true);
    assert.equal(fs.existsSync(path.join(installedDir, 'styles', 'voxel')), false);
    assert.equal(fs.existsSync(path.join(ompCmdDir, 'animation-voxel.md')), false);
    assert.equal(verifyInstalledSkill(installedDir).ok, true);
    assert.deepEqual(loadRegistry({skillRoot: installedDir, studioHome}).styles.map(s => s.id), ['clay', 'paper']);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Test 4 — Command Router routes all 16 commands, handles conflicts, disabled styles, ambiguity, and natural language', () => {
  const tmp = makeTmp('studio-t4-route-');
  const studioHome = path.join(tmp, 'home');
  try {
    const reg = loadRegistry({skillRoot: SKILL_ROOT, studioHome});
    const catalog = buildCommandCatalog(reg);
    assert.equal(catalog.length, 16);

    // Test all 8 style commands
    for (const s of reg.styles) {
      const r = routeCommand(`${s.command} Cerita kucing menjelajah 15 detik silent`, {skillRoot: SKILL_ROOT, studioHome});
      assert.equal(r.ok, true, s.command);
      assert.equal(r.style, s.id);
      assert.equal(r.brief.direction.style, s.id);
      assert.equal(r.brief.video.seconds, 15);
      assert.equal(r.brief.audio.voice, 'silent');
      assert.ok(r.skipQuestions.includes('style'));
    }

    // Core & utility commands
    assert.equal(routeCommand('/animation-studio', {skillRoot: SKILL_ROOT, studioHome}).status, 'menu');
    assert.equal(routeCommand('/animation-help', {skillRoot: SKILL_ROOT, studioHome}).status, 'help');
    assert.equal(routeCommand('/animation-doctor', {skillRoot: SKILL_ROOT, studioHome}).action, 'doctor');
    const settingsRes = routeCommand('/animation-settings', {skillRoot: SKILL_ROOT, studioHome});
    assert.equal(settingsRes.action, 'settings');
    assert.equal(settingsRes.requiresPermissionToModify, true);

    // /animation-auto with explicit Papercraft style
    const autoPaper = routeCommand('/animation-auto Buat animasi perkotaan dengan style Papercraft.', {skillRoot: SKILL_ROOT, studioHome});
    assert.equal(autoPaper.ok, true);
    assert.equal(autoPaper.style, 'paper');
    assert.equal(autoPaper.mode, 'automatic');

    // /animation-guided and /animation-advanced
    const adv = routeCommand('/animation-advanced Kucing di bulan 10 detik 16:9 24 fps silent', {skillRoot: SKILL_ROOT, studioHome});
    assert.equal(adv.ok, true);
    assert.equal(adv.mode, 'advanced');
    assert.equal(adv.brief.video.ratio, '16:9');
    assert.equal(adv.brief.video.fps, 24);

    // Natural language without slash command
    const nl = routeCommand('Buatkan video animasi 3D tentang kehidupan semut dengan style Premium Miniature selama 30 detik.', {skillRoot: SKILL_ROOT, studioHome});
    assert.equal(nl.ok, true);
    assert.equal(nl.naturalLanguage, true);
    assert.equal(nl.style, 'miniature');
    assert.equal(nl.brief.video.seconds, 30);

    // Conflict: /animation-miniature + voxel in prompt
    const conflict = routeCommand('/animation-miniature Buatkan animasi dengan gaya voxel.', {skillRoot: SKILL_ROOT, studioHome});
    assert.equal(conflict.ok, false);
    assert.equal(conflict.status, 'clarification_needed');
    assert.equal(conflict.conflict.commandStyle, 'miniature');

    // Disabled style NEVER silently falls back to Clay
    setStyleEnabled('cutaway', false, {skillRoot: SKILL_ROOT, studioHome});
    const dis = routeCommand('/animation-cutaway Jelaskan jantung manusia', {skillRoot: SKILL_ROOT, studioHome});
    assert.equal(dis.ok, false);
    assert.equal(dis.status, 'style_disabled');
    assert.equal(dis.styleId, 'cutaway');

    // /animation-render ambiguity handling with 2 projects
    const projRoot = path.join(tmp, 'projects');
    for (const name of ['proj-a', 'proj-b']) {
      const p = path.join(projRoot, name);
      fs.mkdirSync(p, {recursive: true});
      fs.writeFileSync(path.join(p, 'storyboard.json'), '{}');
    }
    const ambig = routeCommand('/animation-render', {skillRoot: SKILL_ROOT, studioHome, projectDir: projRoot});
    assert.equal(ambig.ok, false);
    assert.equal(ambig.status, 'clarification_needed');
    assert.equal(ambig.candidates.length, 2);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Test 8 — Existing v1.0-v1.7 projects remain 100% compatible with preserved custom overrides', () => {
  // Exact deep-equality check for legacy briefs (arahan.json, benih-brief.json, suara-brief.json)
  for (const rel of ['example/astronaut/arahan.json', 'example/astronaut/benih-brief.json', 'example/astronaut/suara-brief.json']) {
    const brief = JSON.parse(fs.readFileSync(path.join(SKILL_ROOT, rel), 'utf8'));
    assert.deepStrictEqual(brief, studio.brief(brief.request), `Legacy brief diverged: ${rel}`);
  }
  // Custom material/lighting/camera overrides remain honored
  const custom = studio.brief({
    mode: 'advanced',
    idea: 'Test override',
    style: 'clay',
    material: 'metal',
    lighting: 'cool',
    camera: 'fixed',
    motion: 'precise',
    seconds: 10,
    voice: 'silent',
  });
  assert.equal(custom.direction.style, 'clay');
  assert.equal(custom.direction.material, 'metal');
  assert.equal(custom.direction.lighting, 'cool');
  assert.equal(custom.direction.camera, 'fixed');
  assert.equal(custom.direction.motion, 'precise');
});

test('Test 10 — User Data Protection preserves modified files, custom style packs, user projects, unrelated skills, and conflicting commands', async () => {
  const tmp = makeTmp('studio-t10-prot-');
  const studioHome = path.join(tmp, 'home');
  const fakeHome = path.join(tmp, 'fake-home');
  const seed = makeFakeEngineSeed(path.join(tmp, 'seed-nm'));
  const userProjectsDir = path.join(tmp, 'user-projects');
  const userVideo = path.join(userProjectsDir, 'proj1', 'out', 'video.mp4');
  try {
    fs.mkdirSync(path.dirname(userVideo), {recursive: true});
    fs.writeFileSync(userVideo, 'rendered mp4 data');
    fs.writeFileSync(path.join(userProjectsDir, 'proj1', 'brief.json'), JSON.stringify({direction: {style: 'clay'}}));

    // Seed unrelated personal skill and conflicting user command
    const unrelatedSkill = path.join(fakeHome, '.omp', 'agent', 'skills', 'motion-3d-shorts', 'SKILL.md');
    fs.mkdirSync(path.dirname(unrelatedSkill), {recursive: true});
    fs.writeFileSync(unrelatedSkill, 'personal skill');
    const conflictingCmd = path.join(fakeHome, '.omp', 'agent', 'commands', 'animation-clay.md');
    fs.mkdirSync(path.dirname(conflictingCmd), {recursive: true});
    fs.writeFileSync(conflictingCmd, 'user custom clay command');

    // Seed custom user Style Pack in studioHome/styles/
    makeCustomStylePack(path.join(studioHome, 'styles', 'ocean-world'), 'ocean-world');

    const inst = await runInstall({
      skillRoot: SKILL_ROOT,
      studioHome,
      homeDir: fakeHome,
      agents: ['omp'],
      scope: 'user',
      projectsDir: userProjectsDir,
      seedNodeModules: seed,
      offline: true,
    });
    const installedDir = inst.targets[0].targetDir;

    // Conflicting command must NOT have been overwritten
    assert.equal(fs.readFileSync(conflictingCmd, 'utf8'), 'user custom clay command');
    assert.ok(inst.targets[0].commands.conflicts.some(c => c.command === '/animation-clay'));

    // Modify a distribution file and add a custom user file inside installedDir
    const guideFile = path.join(installedDir, 'styles', 'clay', 'GUIDE.md');
    fs.appendFileSync(guideFile, '\n## User Custom Clay Rule\n');
    const extraFile = path.join(installedDir, 'custom-user-asset.txt');
    fs.writeFileSync(extraFile, 'custom asset');

    // Warning emitted if removing a style referenced by a known project, while preserving user-modified GUIDE.md
    const rem = removeStylePack('clay', {skillRoot: installedDir, studioHome, homeDir: fakeHome, projectsDir: userProjectsDir});
    assert.ok(rem.warning && rem.warning.includes('proj1'));
    assert.equal(fs.existsSync(guideFile), true);
    assert.ok(fs.readFileSync(guideFile, 'utf8').includes('User Custom Clay Rule'));

    // Uninstall preserves user-modified file, extra file, custom style pack, user video, unrelated skill, conflicting command
    const un = runUninstall({skillRoot: installedDir, studioHome, keepConfig: true});
    assert.equal(un.ok, true);
    assert.equal(fs.existsSync(guideFile), true);
    assert.equal(fs.existsSync(extraFile), true);
    assert.equal(fs.existsSync(path.join(studioHome, 'styles', 'ocean-world', 'style.json')), true);
    assert.equal(fs.readFileSync(userVideo, 'utf8'), 'rendered mp4 data');
    assert.equal(fs.readFileSync(unrelatedSkill, 'utf8'), 'personal skill');
    assert.equal(fs.readFileSync(conflictingCmd, 'utf8'), 'user custom clay command');
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Test 11 — Style Pack Repair diagnoses missing/corrupt metadata, missing guide, incompatible version, missing command, and recovers from recovery store', async () => {
  const tmp = makeTmp('studio-t11-rep-');
  const studioHome = path.join(tmp, 'home');
  const fakeHome = path.join(tmp, 'fake-home');
  const seed = makeFakeEngineSeed(path.join(tmp, 'seed-nm'));
  try {
    const inst = await runInstall({
      skillRoot: SKILL_ROOT,
      studioHome,
      homeDir: fakeHome,
      agents: ['omp'],
      scope: 'user',
      seedNodeModules: seed,
      offline: true,
    });
    const installedDir = inst.targets[0].targetDir;
    const ompCmdDir = path.join(fakeHome, '.omp', 'agent', 'commands');

    // Damage 4 style packs + 1 command entry point simultaneously
    // 1. Missing metadata (clay)
    fs.unlinkSync(path.join(installedDir, 'styles', 'clay', 'style.json'));
    // 2. Corrupt metadata (voxel)
    fs.writeFileSync(path.join(installedDir, 'styles', 'voxel', 'style.json'), '{CORRUPT');
    // 3. Missing GUIDE.md asset (paper)
    fs.unlinkSync(path.join(installedDir, 'styles', 'paper', 'GUIDE.md'));
    // 4. Incompatible engine version (cel)
    const celPath = path.join(installedDir, 'styles', 'cel', 'style.json');
    const celJson = JSON.parse(fs.readFileSync(celPath, 'utf8'));
    celJson.compatibleEngine = {min: '9.0.0', max: '9.x'};
    fs.writeFileSync(celPath, JSON.stringify(celJson, null, 2));
    // 5. Missing command entry point (animation-lowpoly.md)
    fs.unlinkSync(path.join(ompCmdDir, 'animation-lowpoly.md'));

    const docBefore = runStylesDoctor({skillRoot: installedDir, studioHome});
    assert.equal(docBefore.status, STATUS.FAILED);
    assert.equal(docBefore.invalid.length, 4);
    assert.ok(docBefore.commandChecks[0].missing.includes('animation-lowpoly.md'));

    // Repair from installedDir itself (uses durable recovery store!)
    const rep = await runRepair({
      skillRoot: installedDir,
      studioHome,
      homeDir: fakeHome,
      seedNodeModules: seed,
      offline: true,
    });
    assert.equal(rep.failed.length, 0);

    const docAfter = runStylesDoctor({skillRoot: installedDir, studioHome});
    assert.equal(docAfter.status, STATUS.PASS);
    assert.equal(docAfter.enabledCount, 8);
    assert.equal(docAfter.invalid.length, 0);
    assert.equal(fs.existsSync(path.join(ompCmdDir, 'animation-lowpoly.md')), true);

    // Style pack update + rollback test
    const installedVoxel = loadRegistry({skillRoot: installedDir, studioHome}).byId.voxel;
    const updSrc = path.join(tmp, 'voxel-update');
    fs.cpSync(installedVoxel.packDir, updSrc, {recursive: true});
    const updateManifestPath = path.join(updSrc, 'style.json');
    const updateManifest = JSON.parse(fs.readFileSync(updateManifestPath, 'utf8'));
    const [major, minor, patch] = updateManifest.version.split('.').map(Number);
    updateManifest.version = `${major}.${minor}.${patch + 1}`;
    fs.writeFileSync(updateManifestPath, JSON.stringify(updateManifest));
    const failUpd = updateStylePack('voxel', {
      skillRoot: installedDir,
      studioHome,
      homeDir: fakeHome,
      packPath: updSrc,
      simulateFailure: true,
    });
    assert.equal(failUpd.ok, false);
    assert.equal(failUpd.rolledBack, true);
    const restoredVoxel = loadRegistry({skillRoot: installedDir, studioHome}).byId.voxel;
    assert.equal(restoredVoxel.version, installedVoxel.version);
    assert.deepEqual(restoredVoxel.engine, installedVoxel.engine);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

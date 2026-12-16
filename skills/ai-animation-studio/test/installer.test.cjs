'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const SKILL_ROOT = path.resolve(__dirname, '..');
const {STATUS, VERSION} = require('../scripts/installer/constants');
const {detectSystem} = require('../scripts/installer/detect');
const {runMicroBenchmark, scoreHardware, buildCustomProfile, checkRenderFeasibility} = require('../scripts/installer/profile');
const {sha256File, verifyChecksum, verifyEngineCache, engineLockHash, prepareEngineCache} = require('../scripts/installer/deps');
const {loadJsonSafe, savePreferences, resolveRuntimeConfig} = require('../scripts/installer/config');
const {detectAgents, resolveAgentTarget, verifyInstalledSkill} = require('../scripts/installer/agents');
const {runDoctor} = require('../scripts/installer/doctor');
const {runRepair} = require('../scripts/installer/repair');
const {runInstall, runUpdate, runUninstall, safeExtractZip} = require('../scripts/installer/lifecycle');

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeEngineSeed(dir) {
  const pkgs = [
    'remotion',
    '@remotion/cli',
    '@remotion/three',
    '@react-three/fiber',
    'three',
    'react',
    'react-dom',
    'typescript',
  ];
  for (const pkg of pkgs) {
    const p = path.join(dir, ...pkg.split('/'));
    fs.mkdirSync(p, {recursive: true});
    fs.writeFileSync(path.join(p, 'package.json'), JSON.stringify({name: pkg, version: '0.0.0-test'}));
  }
  return dir;
}

test('Test 1 — System Detection & Hardware Profiling report real values without fabrication', async () => {
  const tmp = makeTmp('studio-t1-');
  try {
    const sys = await detectSystem({installDir: tmp, outputDir: tmp, offline: true});
    assert.ok(sys.os.platform);
    assert.notEqual(sys.cpu.model, '');
    assert.ok(typeof sys.memory.totalGb === 'number' && sys.memory.totalGb > 0);
    assert.equal(sys.permissions.install.writable, true);
    assert.equal(sys.dependencies.node.installed, true);
    assert.equal(sys.dependencies.node.compatible, true);
    // Offline mode must not fabricate internet availability
    assert.equal(sys.internet.available, false);
    assert.equal(sys.internet.checked, false);

    const bench = runMicroBenchmark(sys);
    assert.ok(typeof bench.cpuMs === 'number' && bench.cpuMs > 0);

    const prof = scoreHardware(sys, bench);
    assert.ok(['low', 'balanced', 'high'].includes(prof.recommended));
    assert.ok(prof.profile.concurrency >= 1);

    const custom = buildCustomProfile(prof.profile, {concurrency: 1, shadows: false, gl: 'swiftshader'});
    assert.equal(custom.id, 'custom');
    assert.equal(custom.concurrency, 1);
    assert.equal(custom.shadows, false);
    assert.equal(custom.gl, 'swiftshader');

    // Feasibility check warns without mutating requested video spec
    const reqVideo = {width: 2160, height: 3840, fps: 60};
    const feas = checkRenderFeasibility({memory: {totalGb: 8, availableGb: 2}}, {id: 'low', label: 'Low / Potato Mode'}, reqVideo);
    assert.equal(feas.feasible, false);
    assert.ok(feas.warnings.length >= 2);
    assert.equal(reqVideo.width, 2160);
    assert.equal(reqVideo.fps, 60);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Test 2 — Dry Run produces plan without modifying target or studioHome', async () => {
  const tmp = makeTmp('studio-t2-');
  const studioHome = path.join(tmp, 'home');
  const targetDir = path.join(tmp, 'target');
  try {
    const res = await runInstall({
      skillRoot: SKILL_ROOT,
      studioHome,
      agents: ['custom'],
      customDir: targetDir,
      dryRun: true,
      offline: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.dryRun, true);
    assert.equal(fs.existsSync(studioHome), false);
    assert.equal(fs.existsSync(targetDir), false);
    assert.ok(res.depsPlan.actions.length > 0);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Explicit CLI scope resolves manifest agents in that scope and preserves other targets', async t => {
  const tmp = makeTmp('studio-scope-');
  t.after(() => fs.rmSync(tmp, {recursive: true, force: true}));
  const homeDir = path.join(tmp, 'user');
  const projectDir = path.join(tmp, 'project');
  const studioHome = path.join(tmp, 'config');
  const env = {...process.env, HOME: homeDir, USERPROFILE: homeDir, CODEX_HOME: path.join(homeDir, '.codex')};
  fs.mkdirSync(projectDir);
  const first = await runInstall({
    skillRoot: SKILL_ROOT, studioHome, homeDir, projectDir, env,
    agents: ['codex', 'custom'], customDir: path.join(tmp, 'custom'),
    seedNodeModules: makeFakeEngineSeed(path.join(tmp, 'seed')), offline: true,
    profile: 'low', voiceProvider: 'recorded', outputDir: path.join(tmp, 'renders'),
  });
  const [user, custom] = first.manifest.targets;
  const inventory = dir => Object.fromEntries(fs.readdirSync(dir, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile()).map(entry => {
      const file = path.join(entry.parentPath, entry.name);
      return [path.relative(dir, file), sha256File(file)];
    }));
  fs.writeFileSync(path.join(user.targetDir, 'user-note.txt'), 'Keep this.');
  const untargetedPaths = [user.targetDir, user.commands.baseDir, custom.targetDir].filter(Boolean);
  const previousFiles = untargetedPaths.map(inventory);
  const manifestFile = path.join(studioHome, 'manifest.json');
  const preferencesFile = path.join(studioHome, 'preferences.json');
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const savedPrefs = read(preferencesFile);
  savedPrefs.styles = {disabled: ['voxel'], defaultStyle: 'paper'};
  savePreferences({preferencesFile, backupsDir: path.join(studioHome, 'backups')}, savedPrefs);
  const effectivePrefs = ({updatedAt, ...prefs}) => prefs;
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [
      path.join(SKILL_ROOT, 'scripts/installer.js'), 'install',
      '--studio-home', studioHome, '--offline', '--json', '--yes', ...args,
    ], {cwd: projectDir, env, encoding: 'utf8', timeout: 120000});
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };

  const project = cli('--scope', 'project');
  assert.deepEqual(project.targets.map(({agentId, scope, targetDir}) => ({agentId, scope, targetDir})), [{
    agentId: 'codex', scope: 'project', targetDir: path.join(projectDir, '.agents', 'skills', 'ai-animation-studio'),
  }]);
  assert.deepEqual(project.manifest.targets.slice(0, 2), [user, custom]);
  assert.deepEqual(untargetedPaths.map(inventory), previousFiles);
  assert.deepEqual(effectivePrefs(read(preferencesFile)), effectivePrefs(savedPrefs));

  const manifestAfter = fs.readFileSync(manifestFile);
  const prefsAfter = fs.readFileSync(preferencesFile);
  const userPlan = cli('--scope=user', '--dry-run');
  assert.deepEqual(userPlan.targets.map(target => target.targetDir), [user.targetDir]);
  assert.equal(userPlan.targets[0].scope, 'user');
  const storedPlan = cli('--dry-run');
  assert.deepEqual(storedPlan.targets, project.manifest.targets);
  assert.deepEqual(fs.readFileSync(manifestFile), manifestAfter);
  assert.deepEqual(fs.readFileSync(preferencesFile), prefsAfter);
  assert.deepEqual(untargetedPaths.map(inventory), previousFiles);
});

test('Guided option 4 lists installed styles and exits before installation', async t => {
  const tmp = makeTmp('studio-guided-manage-');
  t.after(() => fs.rmSync(tmp, {recursive: true, force: true}));
  const targetDir = path.join(tmp, 'selective');
  fs.mkdirSync(path.join(targetDir, 'styles'), {recursive: true});
  fs.cpSync(path.join(SKILL_ROOT, 'styles', 'clay'), path.join(targetDir, 'styles', 'clay'), {recursive: true});
  const manifest = JSON.stringify({targets: [{targetDir, agentId: 'custom', scope: 'custom'}]});
  const preferences = JSON.stringify({voiceover: {defaultProvider: 'recorded'}, styles: {disabled: ['clay']}});
  fs.writeFileSync(path.join(tmp, 'manifest.json'), manifest);
  fs.writeFileSync(path.join(tmp, 'preferences.json'), preferences);

  // Exercise the real CLI dispatch with input and output supplied by a terminal fixture.
  const preload = path.join(tmp, 'terminal.cjs');
  fs.writeFileSync(preload, `
    process.stdin.isTTY = process.stdout.isTTY = true;
    require('node:readline/promises').createInterface = () => ({
      question: async prompt => {
        require('node:assert/strict').match(prompt, /^Installation type/);
        return '4';
      },
      close() {},
    });
  `);
  const run = config => spawnSync(process.execPath, [
    '--require', preload, path.join(SKILL_ROOT, 'scripts/installer.js'),
    'install', '--mode', 'guided', '--offline', '--studio-home', config,
  ], {cwd: tmp, encoding: 'utf8', timeout: 10000});
  const result = run(tmp);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Style Packs \(0\/1 active,/);
  assert.match(result.stdout, /clay.*\[disabled\]/);
  assert.match(result.stdout, /styles doctor/);
  assert.doesNotMatch(result.stdout, /Checking your device|Preparing animation engine/);
  assert.equal(fs.readFileSync(path.join(tmp, 'manifest.json'), 'utf8'), manifest);
  assert.equal(fs.readFileSync(path.join(tmp, 'preferences.json'), 'utf8'), preferences);
  assert.deepEqual(fs.readdirSync(tmp).sort(), ['manifest.json', 'preferences.json', 'selective', 'terminal.cjs']);

  const emptyConfig = path.join(tmp, 'absent');
  const missing = run(emptyConfig);
  assert.ifError(missing.error);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /No installed target recorded/);
  assert.equal(fs.existsSync(emptyConfig), false);
});

test('Test 3 & Test 4 — Fresh isolated install is verified and second install is idempotent', async () => {
  const tmp = makeTmp('studio-t34-');
  const studioHome = path.join(tmp, 'studio-home');
  const targetDir = path.join(tmp, 'skill-target');
  const seed = makeFakeEngineSeed(path.join(tmp, 'seed-nm'));
  try {
    const first = await runInstall({
      skillRoot: SKILL_ROOT,
      studioHome,
      agents: ['custom'],
      customDir: targetDir,
      profile: 'low',
      voiceProvider: 'recorded',
      seedNodeModules: seed,
      offline: true,
    });
    assert.equal(first.targets.length, 1);
    const installedPath = first.targets[0].targetDir;
    assert.equal(verifyInstalledSkill(installedPath).ok, true);
    assert.equal(first.engineCache.reused, false);
    assert.equal(first.manifest.version, VERSION);

    // Customize user preference and ensure second install preserves it and reuses cache
    const prefsBefore = loadJsonSafe(path.join(studioHome, 'preferences.json')).data;
    assert.equal(prefsBefore.profile.selected, 'low');
    assert.equal(prefsBefore.voiceover.defaultProvider, 'recorded');

    const second = await runInstall({
      skillRoot: SKILL_ROOT,
      studioHome,
      agents: ['custom'],
      customDir: targetDir,
      seedNodeModules: seed,
      offline: true,
    });
    assert.equal(second.engineCache.reused, true);
    assert.equal(second.manifest.targets.length, 1);
    const prefsAfter = loadJsonSafe(path.join(studioHome, 'preferences.json')).data;
    assert.equal(prefsAfter.profile.selected, 'low');
    assert.equal(prefsAfter.voiceover.defaultProvider, 'recorded');

    // Runtime config actually reflects low profile and preserves discovered executables (never overwritten by null)
    const runtimeCfg = resolveRuntimeConfig({skillRoot: installedPath, studioHome});
    assert.equal(runtimeCfg.profile.id, 'low');
    assert.equal(runtimeCfg.profile.shadows, false);
    assert.equal(runtimeCfg.profile.concurrency, 1);
    assert.ok(runtimeCfg.executables.node);
    if (first.detection.dependencies.browser.installed) {
      assert.equal(runtimeCfg.executables.browser, first.detection.dependencies.browser.path);
    }
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Test 5 — Missing dependencies diagnosed accurately under controlled empty PATH', async () => {
  const tmp = makeTmp('studio-t5-');
  try {
    const emptyBin = path.join(tmp, 'empty-bin');
    fs.mkdirSync(emptyBin);
    const controlledEnv = {PATH: emptyBin, HOME: tmp};
    const report = await runDoctor({
      skillRoot: SKILL_ROOT,
      studioHome: path.join(tmp, 'home'),
      outputDir: tmp,
      env: controlledEnv,
      offline: true,
      voiceProvider: 'local',
    });
    assert.equal(report.overallStatus, STATUS.FAILED);
    const byId = Object.fromEntries(report.findings.map(f => [f.id, f]));
    assert.equal(byId['dep:blender'].status, STATUS.NOT_INSTALLED);
    assert.equal(byId['dep:ffmpeg'].status, STATUS.NOT_INSTALLED);
    assert.equal(byId['dep:python'].status, STATUS.NOT_INSTALLED);
    assert.equal(byId['dep:browser'].status, STATUS.NOT_INSTALLED);
    assert.equal(byId['voiceover:readiness'].status, STATUS.NOT_INSTALLED);
    assert.ok(byId['dep:blender'].recommendation.includes('blender.org'));
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Test 6 — Broken installation (corrupt config, moved exe, missing skill file, interrupted cache) repaired safely', async () => {
  const tmp = makeTmp('studio-t6-');
  const studioHome = path.join(tmp, 'home');
  const targetDir = path.join(tmp, 'target');
  const seed = makeFakeEngineSeed(path.join(tmp, 'seed-nm'));
  try {
    const inst = await runInstall({
      skillRoot: SKILL_ROOT,
      studioHome,
      agents: ['custom'],
      customDir: targetDir,
      profile: 'balanced',
      seedNodeModules: seed,
      offline: true,
    });
    const installedPath = inst.targets[0].targetDir;
    // Save a second preference write so backup exists
    savePreferences({preferencesFile: path.join(studioHome, 'preferences.json'), backupsDir: path.join(studioHome, 'backups')}, {
      profile: {selected: 'low', custom: {}},
      voiceover: {defaultProvider: 'silent', defaultLanguage: 'id', defaultProfile: 'standard'},
      paths: {projectsDir: null, outputDir: null, cacheDir: null, executables: {}},
    });

    // Break 4 things simultaneously:
    // 1. Corrupt preferences.json
    fs.writeFileSync(path.join(studioHome, 'preferences.json'), '{CORRUPT JSON');
    // 2. Inject nonexistent moved executable into machine.json
    const machinePath = path.join(studioHome, 'machine.json');
    const machine = JSON.parse(fs.readFileSync(machinePath, 'utf8'));
    machine.executables.blender = path.join(tmp, 'moved-away', 'blender');
    fs.writeFileSync(machinePath, JSON.stringify(machine, null, 2));
    // 3. Delete a required skill file
    fs.unlinkSync(path.join(installedPath, 'scripts', 'qa.js'));
    // 4. Simulate interrupted engine cache installation
    const lockHash = engineLockHash(SKILL_ROOT);
    const cacheEntry = path.join(studioHome, 'cache', 'engine-deps', lockHash);
    fs.writeFileSync(path.join(cacheEntry, '.installing.lock'), '{"pid":99999}');

    const dry = await runRepair({skillRoot: SKILL_ROOT, studioHome, dryRun: true, offline: true});
    const actions = dry.planned.map(a => a.action);
    assert.ok(actions.includes('restore_or_reset_preferences'));
    assert.ok(actions.includes('relocate_executables'));
    assert.ok(actions.includes('rebuild_engine_cache'));
    assert.ok(actions.includes('repair_skill_files'));

    const fixed = await runRepair({
      skillRoot: SKILL_ROOT,
      studioHome,
      seedNodeModules: seed,
      offline: true,
    });
    assert.equal(fixed.failed.length, 0);
    assert.equal(verifyInstalledSkill(installedPath).ok, true);
    assert.equal(verifyEngineCache(cacheEntry, lockHash).ready, true);
    const restoredPrefs = loadJsonSafe(path.join(studioHome, 'preferences.json'));
    assert.equal(restoredPrefs.valid, true);
    const fixedMachine = JSON.parse(fs.readFileSync(machinePath, 'utf8'));
    assert.notEqual(fixedMachine.executables.blender, path.join(tmp, 'moved-away', 'blender'));
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Test 7 — Path compatibility: spaces, Unicode, long names, custom paths, read-only rejection', async () => {
  const tmp = makeTmp('studio-t7-');
  const seed = makeFakeEngineSeed(path.join(tmp, 'seed-nm'));
  const complexBase = path.join(
    tmp,
    'Folder With Spaces',
    'Animasi 🎬 Bulan — 日本語',
    'long-segment-name-for-compatibility-validation-0123456789abcdef'
  );
  const studioHome = path.join(complexBase, 'studio home');
  const targetDir = path.join(complexBase, 'custom target');
  const roDir = path.join(tmp, 'readonly-dir');
  try {
    const res = await runInstall({
      skillRoot: SKILL_ROOT,
      studioHome,
      agents: ['custom'],
      customDir: targetDir,
      seedNodeModules: seed,
      offline: true,
    });
    assert.equal(verifyInstalledSkill(res.targets[0].targetDir).ok, true);
    // Run install.sh version from a path with spaces
    const shRun = spawnSync('sh', [path.join(res.targets[0].targetDir, 'install.sh'), 'version'], {encoding: 'utf8'});
    assert.equal(shRun.status, 0);
    assert.match(shRun.stdout, new RegExp(VERSION.replaceAll('.', '\\.')));

    // Read-only folder rejection (skip if running as root uid 0)
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
      fs.mkdirSync(roDir, {mode: 0o555});
      await assert.rejects(
        () => runInstall({
          skillRoot: SKILL_ROOT,
          studioHome: path.join(roDir, 'home'),
          agents: ['custom'],
          customDir: path.join(roDir, 'skill'),
          offline: true,
        }),
        /not writable/i
      );
      fs.chmodSync(roDir, 0o755);
    }
  } finally {
    if (fs.existsSync(roDir)) {
      try { fs.chmodSync(roDir, 0o755); } catch {}
    }
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Test 8 — Offline failure safety & checksum integrity verification', async () => {
  const tmp = makeTmp('studio-t8-');
  const cacheDir = path.join(tmp, 'empty-cache');
  const sampleFile = path.join(tmp, 'download.bin');
  try {
    // Offline prepareEngineCache with completely empty cache must fail safely without leaving .installed.json
    const failRes = prepareEngineCache(SKILL_ROOT, cacheDir, {offline: true});
    assert.equal(failRes.ok, false);
    const lockHash = engineLockHash(SKILL_ROOT);
    const entryDir = path.join(cacheDir, 'engine-deps', lockHash);
    assert.equal(fs.existsSync(path.join(entryDir, '.installed.json')), false);
    assert.equal(verifyEngineCache(entryDir, lockHash).ready, false);

    // Invalid checksum detection
    fs.writeFileSync(sampleFile, 'corrupted payload');
    const bad = verifyChecksum(sampleFile, '0'.repeat(64));
    assert.equal(bad.verified, false);
    const good = verifyChecksum(sampleFile, bad.actual);
    assert.equal(good.verified, true);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Test 9 — Update preserves preferences, blocks downgrade, rolls back on failure, blocks Zip Slip', async () => {
  const tmp = makeTmp('studio-t9-');
  const studioHome = path.join(tmp, 'home');
  const targetDir = path.join(tmp, 'target');
  const seed = makeFakeEngineSeed(path.join(tmp, 'seed-nm'));
  const oldSrc = path.join(tmp, 'src-1.6.0');
  const newSrc = path.join(tmp, 'src-1.7.1');
  try {
    fs.cpSync(SKILL_ROOT, oldSrc, {recursive: true, filter: p => path.basename(p) !== 'node_modules'});
    const oldDef = JSON.parse(fs.readFileSync(path.join(oldSrc, 'config', 'defaults.json'), 'utf8'));
    oldDef.version = '1.6.0';
    fs.writeFileSync(path.join(oldSrc, 'config', 'defaults.json'), JSON.stringify(oldDef, null, 2));

    fs.cpSync(SKILL_ROOT, newSrc, {recursive: true, filter: p => path.basename(p) !== 'node_modules'});
    const newDef = JSON.parse(fs.readFileSync(path.join(newSrc, 'config', 'defaults.json'), 'utf8'));
    newDef.version = '1.7.1';
    fs.writeFileSync(path.join(newSrc, 'config', 'defaults.json'), JSON.stringify(newDef, null, 2));

    await runInstall({
      skillRoot: oldSrc,
      studioHome,
      agents: ['custom'],
      customDir: targetDir,
      profile: 'low',
      voiceProvider: 'recorded',
      seedNodeModules: seed,
      offline: true,
    });

    // Successful update 1.6.0 -> 1.7.1 preserves preferences
    const upd = await runUpdate({skillRoot: oldSrc, studioHome, source: newSrc});
    assert.equal(upd.ok, true);
    assert.equal(upd.fromVersion, '1.6.0');
    assert.equal(upd.toVersion, '1.7.1');
    const prefs = loadJsonSafe(path.join(studioHome, 'preferences.json')).data;
    assert.equal(prefs.profile.selected, 'low');
    assert.equal(prefs.voiceover.defaultProvider, 'recorded');

    // Downgrade blocked by default
    await assert.rejects(
      () => runUpdate({skillRoot: newSrc, studioHome, source: oldSrc}),
      /downgrade/i
    );

    // Controlled update failure rolls back cleanly
    const newSrc2 = path.join(tmp, 'src-1.7.2');
    fs.cpSync(newSrc, newSrc2, {recursive: true});
    const d2 = JSON.parse(fs.readFileSync(path.join(newSrc2, 'config', 'defaults.json'), 'utf8'));
    d2.version = '1.7.2';
    fs.writeFileSync(path.join(newSrc2, 'config', 'defaults.json'), JSON.stringify(d2, null, 2));

    const failUpd = await runUpdate({skillRoot: newSrc, studioHome, source: newSrc2, simulateFailure: true});
    assert.equal(failUpd.ok, false);
    assert.equal(failUpd.rolledBack, true);
    const manifestAfter = loadJsonSafe(path.join(studioHome, 'manifest.json')).data;
    assert.equal(manifestAfter.version, '1.7.1');

    // Zip Slip traversal test
    const badZip = path.join(tmp, 'zipslip.zip');
    const py = spawnSync('python3', ['-c', `
import zipfile, sys
with zipfile.ZipFile(sys.argv[1], 'w') as zf:
    zf.writestr('../escaped.txt', 'evil')
`, badZip], {encoding: 'utf8'});
    assert.equal(py.status, 0);
    assert.throws(() => safeExtractZip(badZip, path.join(tmp, 'extract-bad')), /traversal/i);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Test 10 — Uninstall removes only manifest files and preserves user data & external symlinks', async () => {
  const tmp = makeTmp('studio-t10-');
  const studioHome = path.join(tmp, 'home');
  const targetDir = path.join(tmp, 'target');
  const userProject = path.join(tmp, 'my-animation-video');
  const outsideFile = path.join(userProject, 'video.mp4');
  const seed = makeFakeEngineSeed(path.join(tmp, 'seed-nm'));
  try {
    fs.mkdirSync(userProject, {recursive: true});
    fs.writeFileSync(outsideFile, 'precious user video');

    const inst = await runInstall({
      skillRoot: SKILL_ROOT,
      studioHome,
      agents: ['custom'],
      customDir: targetDir,
      profile: 'low',
      seedNodeModules: seed,
      offline: true,
    });
    const installedPath = inst.targets[0].targetDir;
    // Place an untracked user note inside skill folder and a symlink pointing outside
    const userNote = path.join(installedPath, 'my-personal-note.txt');
    fs.writeFileSync(userNote, 'keep me');
    fs.symlinkSync(outsideFile, path.join(installedPath, 'link-to-video.mp4'));

    const res = runUninstall({skillRoot: SKILL_ROOT, studioHome, keepConfig: true});
    assert.equal(res.ok, true);
    assert.ok(res.removedFiles.length >= 20);
    assert.equal(fs.existsSync(path.join(installedPath, 'SKILL.md')), false);
    // Untracked file, outside user video, and kept preferences remain intact
    assert.equal(fs.existsSync(userNote), true);
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'precious user video');
    assert.equal(fs.existsSync(path.join(studioHome, 'preferences.json')), true);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('Test 11 — AI Agent integration resolves all 7 official agent paths and preserves unrelated skills', async () => {
  const tmp = makeTmp('studio-t11-');
  const fakeHome = path.join(tmp, 'fake-home');
  const fakeProject = path.join(tmp, 'fake-project');
  const studioHome = path.join(tmp, 'studio-home');
  const seed = makeFakeEngineSeed(path.join(tmp, 'seed-nm'));
  try {
    // Seed an unrelated skill that must never be touched
    const unrelated = path.join(fakeHome, '.gemini', 'config', 'skills', 'motion-3d-shorts', 'SKILL.md');
    fs.mkdirSync(path.dirname(unrelated), {recursive: true});
    fs.writeFileSync(unrelated, 'unrelated personal skill');
    fs.mkdirSync(path.join(fakeHome, '.agents'), {recursive: true});

    const detected = detectAgents({homeDir: fakeHome, projectDir: fakeProject, env: {PATH: ''}});
    assert.equal(detected.find(a => a.id === 'antigravity').detected, true);
    assert.equal(detected.find(a => a.id === 'codex').detected, true);
    assert.equal(detected.find(a => a.id === 'cursor').detected, false);

    // Check official target resolution for all 7 agents
    const expectedSubpaths = {
      antigravity: path.join('.gemini', 'config', 'skills', 'ai-animation-studio'),
      'claude-code': path.join('.claude', 'skills', 'ai-animation-studio'),
      codex: path.join('.agents', 'skills', 'ai-animation-studio'),
      'gemini-cli': path.join('.gemini', 'skills', 'ai-animation-studio'),
      opencode: path.join('.config', 'opencode', 'skills', 'ai-animation-studio'),
      omp: path.join('.omp', 'agent', 'skills', 'ai-animation-studio'),
      cursor: path.join('.cursor', 'skills', 'ai-animation-studio'),
    };
    for (const [id, rel] of Object.entries(expectedSubpaths)) {
      const t = resolveAgentTarget(id, {homeDir: fakeHome, projectDir: fakeProject, scope: 'user', env: {}});
      assert.equal(t.targetDir, path.join(fakeHome, rel));
    }

    // Install into two selected agents simultaneously
    const inst = await runInstall({
      skillRoot: SKILL_ROOT,
      studioHome,
      homeDir: fakeHome,
      projectDir: fakeProject,
      agents: ['antigravity', 'codex'],
      scope: 'user',
      seedNodeModules: seed,
      offline: true,
    });
    assert.equal(inst.targets.length, 2);
    for (const t of inst.targets) {
      assert.equal(verifyInstalledSkill(t.targetDir).ok, true);
    }
    // Unrelated skill untouched
    assert.equal(fs.readFileSync(unrelated, 'utf8'), 'unrelated personal skill');
    // Unselected agent (cursor) was NOT installed automatically
    assert.equal(fs.existsSync(path.join(fakeHome, '.cursor', 'skills', 'ai-animation-studio')), false);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

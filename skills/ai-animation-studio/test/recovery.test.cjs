'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const SKILL_ROOT = path.resolve(__dirname, '..');
const {runInstall, runUpdate, runUninstall} = require('../scripts/installer/lifecycle');
const {runRepair} = require('../scripts/installer/repair');
const {loadJsonSafe} = require('../scripts/installer/config');
const {verifyInstalledSkill} = require('../scripts/installer/agents');
const {isInsideTempDir, verifyRecoveryStore} = require('../scripts/installer/recovery');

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

function zipDir(srcDir, outZip) {
  const py = spawnSync('python3', ['-c', `
import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in ('node_modules', '.git', '__pycache__')]
        for f in files:
            full = os.path.join(root, f)
            rel = os.path.relpath(full, src)
            zf.write(full, os.path.join('ai-animation-studio', rel))
`, srcDir, outZip], {encoding: 'utf8'});
  assert.equal(py.status, 0, py.stderr);
}

test('M1: Repair restores missing files even when skillRoot === targetDir via durable recovery store', async () => {
  const tmp = makeTmp('studio-m1-rec-');
  const studioHome = path.join(tmp, 'home');
  const targetDir = path.join(tmp, 'target');
  const seed = makeFakeEngineSeed(path.join(tmp, 'seed-nm'));
  try {
    const inst = await runInstall({
      skillRoot: SKILL_ROOT,
      studioHome,
      agents: ['custom'],
      customDir: targetDir,
      seedNodeModules: seed,
      offline: true,
    });
    const installedPath = inst.targets[0].targetDir;
    assert.equal(verifyRecoveryStore(studioHome, inst.manifest.version).valid, true);

    // Delete a required file inside installedPath
    const qaFile = path.join(installedPath, 'scripts', 'qa.js');
    fs.unlinkSync(qaFile);
    assert.equal(fs.existsSync(qaFile), false);

    // Run repair with skillRoot === installedPath (the v1.7 bug case!)
    const repaired = await runRepair({
      skillRoot: installedPath,
      studioHome,
      seedNodeModules: seed,
      offline: true,
    });
    assert.equal(repaired.failed.length, 0);
    assert.equal(fs.existsSync(qaFile), true);
    assert.equal(verifyInstalledSkill(installedPath).ok, true);

    // Now delete BOTH qa.js AND the recovery store, and point manifest.sourceRoot at installedPath
    fs.unlinkSync(qaFile);
    fs.rmSync(path.join(studioHome, 'recovery'), {recursive: true, force: true});
    const mPath = path.join(studioHome, 'manifest.json');
    const m = JSON.parse(fs.readFileSync(mPath, 'utf8'));
    m.sourceRoot = installedPath;
    fs.writeFileSync(mPath, JSON.stringify(m, null, 2));

    const honestFail = await runRepair({
      skillRoot: installedPath,
      studioHome,
      seedNodeModules: seed,
      offline: true,
    });
    assert.ok(honestFail.failed.some(f => f.action === 'repair_skill_files'));
    assert.equal(fs.existsSync(qaFile), false);

    // Supplying explicit --source ZIP recovers cleanly
    const distZip = path.join(tmp, 'dist.zip');
    zipDir(SKILL_ROOT, distZip);
    const recoveredFromZip = await runRepair({
      skillRoot: installedPath,
      studioHome,
      source: distZip,
      seedNodeModules: seed,
      offline: true,
    });
    assert.equal(recoveredFromZip.failed.length, 0);
    assert.equal(fs.existsSync(qaFile), true);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

test('M1: ZIP update persists durable recovery store (never tmp path) and protects user-modified files across update, repair, uninstall', async () => {
  const tmp = makeTmp('studio-m1-zip-');
  const studioHome = path.join(tmp, 'home');
  const targetDir = path.join(tmp, 'target');
  const seed = makeFakeEngineSeed(path.join(tmp, 'seed-nm'));
  const v170Src = path.join(tmp, 'src-1.7.0');
  const v171Src = path.join(tmp, 'src-1.7.1');
  const v171Zip = path.join(tmp, 'release-1.7.1.zip');
  try {
    fs.cpSync(SKILL_ROOT, v170Src, {recursive: true, filter: p => path.basename(p) !== 'node_modules'});
    const d0 = JSON.parse(fs.readFileSync(path.join(v170Src, 'config', 'defaults.json'), 'utf8'));
    d0.version = '1.7.0';
    fs.writeFileSync(path.join(v170Src, 'config', 'defaults.json'), JSON.stringify(d0, null, 2));

    fs.cpSync(SKILL_ROOT, v171Src, {recursive: true, filter: p => path.basename(p) !== 'node_modules'});
    const d1 = JSON.parse(fs.readFileSync(path.join(v171Src, 'config', 'defaults.json'), 'utf8'));
    d1.version = '1.7.1';
    fs.writeFileSync(path.join(v171Src, 'config', 'defaults.json'), JSON.stringify(d1, null, 2));
    fs.appendFileSync(path.join(v171Src, 'README.md'), '\n<!-- v1.7.1 release note -->\n');
    zipDir(v171Src, v171Zip);

    const inst = await runInstall({
      skillRoot: v170Src,
      studioHome,
      agents: ['custom'],
      customDir: targetDir,
      seedNodeModules: seed,
      offline: true,
    });
    const installedPath = inst.targets[0].targetDir;

    // User modifies a distribution file AND adds a custom file
    const userModifiedDoc = path.join(installedPath, 'README.md');
    const customMarker = '\n# My Personal Studio Notes\n';
    fs.appendFileSync(userModifiedDoc, customMarker);
    const userCustomFile = path.join(installedPath, 'my-notes.txt');
    fs.writeFileSync(userCustomFile, 'keep my custom file');

    // Update from ZIP
    const upd = await runUpdate({skillRoot: installedPath, studioHome, source: v171Zip});
    assert.equal(upd.ok, true);
    assert.equal(upd.toVersion, '1.7.1');

    // Delete original ZIP to prove recovery does not depend on ZIP or tmp extraction
    fs.unlinkSync(v171Zip);
    const manifestAfter = loadJsonSafe(path.join(studioHome, 'manifest.json')).data;
    assert.equal(manifestAfter.sourceRoot, manifestAfter.recoveryDir);
    assert.equal(fs.existsSync(manifestAfter.sourceRoot), true);
    assert.equal(manifestAfter.sourceRoot.includes('studio-update-'), false);
    assert.equal(verifyRecoveryStore(studioHome, '1.7.1').valid, true);

    // User-modified README.md and custom file MUST be preserved after update
    assert.ok(fs.readFileSync(userModifiedDoc, 'utf8').includes('# My Personal Studio Notes'));
    assert.equal(fs.readFileSync(userCustomFile, 'utf8'), 'keep my custom file');
    assert.ok(upd.preservedModified.some(p => p.files.includes('README.md')));

    // Delete scripts/qa.js and run repair from installedPath AFTER ZIP is deleted
    const qaFile = path.join(installedPath, 'scripts', 'qa.js');
    fs.unlinkSync(qaFile);
    const rep = await runRepair({
      skillRoot: installedPath,
      studioHome,
      seedNodeModules: seed,
      offline: true,
    });
    assert.equal(rep.failed.length, 0);
    assert.equal(fs.existsSync(qaFile), true);
    // User-modified README.md still untouched after repair
    assert.ok(fs.readFileSync(userModifiedDoc, 'utf8').includes('# My Personal Studio Notes'));

    // Uninstall preserves BOTH user-modified README.md and user-added file, while removing unchanged distribution files
    const un = runUninstall({skillRoot: installedPath, studioHome, keepConfig: true});
    assert.equal(un.ok, true);
    assert.equal(fs.existsSync(path.join(installedPath, 'SKILL.md')), false);
    assert.equal(fs.existsSync(userModifiedDoc), true);
    assert.ok(fs.readFileSync(userModifiedDoc, 'utf8').includes('# My Personal Studio Notes'));
    assert.equal(fs.existsSync(userCustomFile), true);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {sha256File} = require('./deps');
const {safeExec} = require('./detect');
const {loadJsonSafe, writeJsonAtomic} = require('./config');

const RECOVERY_SCHEMA_VERSION = 1;

function safeExtractZip(zipFile, destDir) {
  const resolvedZip = path.resolve(zipFile);
  const resolvedDest = path.resolve(destDir);
  if (!fs.existsSync(resolvedZip) || !fs.statSync(resolvedZip).isFile()) {
    throw Error(`Package ZIP not found: ${resolvedZip}`);
  }
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const script = [
    'import os, sys, zipfile, pathlib, stat',
    'zpath, out = sys.argv[1], pathlib.Path(sys.argv[2]).resolve()',
    'out.mkdir(parents=True, exist_ok=True)',
    'with zipfile.ZipFile(zpath, "r") as zf:',
    '  for info in zf.infolist():',
    '    mode = (info.external_attr >> 16) & 0o170000',
    '    if mode == stat.S_IFLNK:',
    '      raise ValueError("Refusing symlink inside ZIP: " + info.filename)',
    '    target = (out / info.filename).resolve()',
    '    if target != out and out not in target.parents:',
    '      raise ValueError("Path traversal blocked in ZIP: " + info.filename)',
    '    if info.is_dir():',
    '      target.mkdir(parents=True, exist_ok=True)',
    '    else:',
    '      target.parent.mkdir(parents=True, exist_ok=True)',
    '      with zf.open(info, "r") as src, open(target, "wb") as dst:',
    '        dst.write(src.read())',
  ].join('\n');
  const r = safeExec(py, ['-c', script, resolvedZip, resolvedDest], {timeout: 60000});
  if (!r.ok) throw Error(`Safe ZIP extraction failed: ${r.stderr || r.error}`);
  if (fs.existsSync(path.join(resolvedDest, 'SKILL.md'))) return resolvedDest;
  const nested = path.join(resolvedDest, 'ai-animation-studio');
  if (fs.existsSync(path.join(nested, 'SKILL.md'))) return nested;
  const sub = fs.readdirSync(resolvedDest, {withFileTypes: true})
    .find(d => d.isDirectory() && fs.existsSync(path.join(resolvedDest, d.name, 'SKILL.md')));
  if (sub) return path.join(resolvedDest, sub.name);
  throw Error('Extracted ZIP does not contain a valid ai-animation-studio SKILL.md.');
}

function isInsideTempDir(dirPath) {
  const resolved = path.resolve(dirPath);
  const tmp = path.resolve(os.tmpdir());
  return resolved === tmp || resolved.startsWith(tmp + path.sep);
}

function listFilesSafe(rootDir, excludedNames = new Set(['node_modules', '.git', '.venv', '__pycache__', '.DS_Store', 'Thumbs.db'])) {
  const files = [];
  const symlinks = [];
  const resolvedRoot = path.resolve(rootDir);
  if (!fs.existsSync(resolvedRoot)) return {files, symlinks};

  function walk(relDir) {
    const absDir = relDir ? path.join(resolvedRoot, relDir) : resolvedRoot;
    let entries;
    try {
      entries = fs.readdirSync(absDir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const ent of entries) {
      if (excludedNames.has(ent.name)) continue;
      if (ent.name.endsWith('.pyc') || ent.name.endsWith('.tmp')) continue;
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      if (ent.isSymbolicLink()) {
        symlinks.push(rel);
        continue;
      }
      if (ent.isDirectory()) walk(rel);
      else if (ent.isFile()) files.push(rel);
    }
  }
  walk('');
  return {files: files.sort(), symlinks: symlinks.sort()};
}

function classifyTargetFiles(targetDir, manifestFiles = {}) {
  const resolved = path.resolve(targetDir);
  const tracked = manifestFiles && typeof manifestFiles === 'object' ? manifestFiles : {};
  const unchanged = [];
  const modified = [];
  const missing = [];
  const symlinks = [];

  for (const [rel, expectedHash] of Object.entries(tracked)) {
    const abs = path.resolve(resolved, ...rel.split('/'));
    if (!abs.startsWith(resolved + path.sep)) continue;
    if (!fs.existsSync(abs)) {
      missing.push(rel);
      continue;
    }
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) {
      symlinks.push(rel);
      continue;
    }
    if (!st.isFile()) {
      missing.push(rel);
      continue;
    }
    const actualHash = sha256File(abs);
    if (actualHash === expectedHash) unchanged.push(rel);
    else modified.push({rel, expectedHash, actualHash});
  }

  const scanned = listFilesSafe(resolved);
  const userAdded = scanned.files.filter(rel => !Object.hasOwn(tracked, rel));
  for (const link of scanned.symlinks) {
    if (!symlinks.includes(link)) symlinks.push(link);
  }

  return {
    unchanged: unchanged.sort(),
    modified: modified.sort((a, b) => a.rel.localeCompare(b.rel)),
    missing: missing.sort(),
    userAdded: userAdded.sort(),
    symlinks: symlinks.sort(),
  };
}

function backupUserModified(targetDir, relPaths, backupsDir) {
  if (!backupsDir || !Array.isArray(relPaths) || !relPaths.length) return null;
  const resolvedTarget = path.resolve(targetDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const destRoot = path.join(backupsDir, `user-modified-${stamp}`);
  let copied = 0;
  for (const rel of relPaths) {
    const src = path.resolve(resolvedTarget, ...rel.split('/'));
    const dst = path.resolve(destRoot, ...rel.split('/'));
    if (!src.startsWith(resolvedTarget + path.sep) || !dst.startsWith(destRoot + path.sep)) continue;
    if (!fs.existsSync(src)) continue;
    const st = fs.lstatSync(src);
    if (st.isSymbolicLink() || !st.isFile()) continue;
    fs.mkdirSync(path.dirname(dst), {recursive: true});
    fs.copyFileSync(src, dst);
    copied++;
  }
  return copied > 0 ? destRoot : null;
}

function recoveryPaths(studioHome) {
  const base = path.join(path.resolve(studioHome), 'recovery');
  return {
    base,
    sourceDir: path.join(base, 'source'),
    metaFile: path.join(base, 'metadata.json'),
  };
}

function saveRecoveryStore(studioHome, sourceRoot, version) {
  const srcRoot = path.resolve(sourceRoot);
  const rec = recoveryPaths(studioHome);
  fs.mkdirSync(rec.base, {recursive: true});

  const staging = path.join(rec.base, `staging-${process.pid}-${Date.now()}`);
  fs.mkdirSync(staging, {recursive: true});

  try {
    const {files} = listFilesSafe(srcRoot);
    const hashes = {};
    for (const rel of files) {
      const src = path.join(srcRoot, ...rel.split('/'));
      const dst = path.join(staging, ...rel.split('/'));
      if (!dst.startsWith(staging + path.sep)) {
        throw Error(`Path traversal blocked while saving recovery store: ${rel}`);
      }
      fs.mkdirSync(path.dirname(dst), {recursive: true});
      fs.copyFileSync(src, dst);
      if (process.platform !== 'win32' && (rel === 'install.sh' || rel === 'install.command')) {
        try { fs.chmodSync(dst, 0o755); } catch {}
      }
      hashes[rel] = sha256File(dst);
    }

    const oldSwap = path.join(rec.base, `old-${process.pid}-${Date.now()}`);
    if (fs.existsSync(rec.sourceDir)) {
      fs.renameSync(rec.sourceDir, oldSwap);
    }
    fs.renameSync(staging, rec.sourceDir);
    if (fs.existsSync(oldSwap)) {
      fs.rmSync(oldSwap, {recursive: true, force: true});
    }

    const metadata = {
      schemaVersion: RECOVERY_SCHEMA_VERSION,
      product: 'ai-animation-studio',
      version: String(version || '0.0.0'),
      savedAt: new Date().toISOString(),
      fileCount: files.length,
      files: hashes,
    };
    writeJsonAtomic(rec.metaFile, metadata);
    return {ok: true, sourceDir: rec.sourceDir, metaFile: rec.metaFile, metadata};
  } catch (err) {
    if (fs.existsSync(staging)) fs.rmSync(staging, {recursive: true, force: true});
    throw err;
  }
}

function verifyRecoveryStore(studioHome, expectedVersion = null) {
  const rec = recoveryPaths(studioHome);
  if (!fs.existsSync(rec.sourceDir) || !fs.existsSync(rec.metaFile)) {
    return {valid: false, exists: false, reason: 'Managed recovery store is not present.', sourceDir: rec.sourceDir};
  }
  if (fs.lstatSync(rec.sourceDir).isSymbolicLink()) {
    return {valid: false, exists: true, reason: 'Recovery store is a symlink and cannot be trusted.', sourceDir: rec.sourceDir};
  }
  const metaRes = loadJsonSafe(rec.metaFile);
  if (!metaRes.valid || !metaRes.data || typeof metaRes.data.files !== 'object') {
    return {valid: false, exists: true, reason: `Corrupt recovery metadata: ${metaRes.error || 'missing files'}`, sourceDir: rec.sourceDir};
  }
  const meta = metaRes.data;
  if (expectedVersion && meta.version !== expectedVersion) {
    return {
      valid: false,
      exists: true,
      versionMismatch: true,
      expectedVersion,
      actualVersion: meta.version,
      reason: `Recovery store version (${meta.version}) does not match installed version (${expectedVersion}).`,
      sourceDir: rec.sourceDir,
    };
  }

  const missing = [];
  const corrupted = [];
  for (const [rel, expectedHash] of Object.entries(meta.files)) {
    const abs = path.resolve(rec.sourceDir, ...rel.split('/'));
    if (!abs.startsWith(rec.sourceDir + path.sep) || !fs.existsSync(abs)) {
      missing.push(rel);
      continue;
    }
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink() || !st.isFile()) {
      corrupted.push(rel);
      continue;
    }
    if (sha256File(abs) !== expectedHash) corrupted.push(rel);
  }

  if (missing.length || corrupted.length) {
    return {
      valid: false,
      exists: true,
      missing,
      corrupted,
      version: meta.version,
      reason: `Recovery store integrity check failed (${missing.length} missing, ${corrupted.length} corrupted).`,
      sourceDir: rec.sourceDir,
    };
  }

  return {
    valid: true,
    exists: true,
    version: meta.version,
    fileCount: Object.keys(meta.files).length,
    sourceDir: rec.sourceDir,
    metaFile: rec.metaFile,
  };
}

function readVersionFromDir(skillDir) {
  const def = loadJsonSafe(path.join(skillDir, 'config', 'defaults.json'));
  if (def.valid && def.data?.version) return String(def.data.version);
  const pkg = loadJsonSafe(path.join(skillDir, 'engine', 'package.json'));
  if (pkg.valid && pkg.data?.version) return String(pkg.data.version);
  return null;
}

function resolveRepairSource(paths, manifest, targetDir, options = {}) {
  const resolvedTarget = path.resolve(targetDir);
  const expectedVersion = manifest?.version || null;
  const verifySkill = options.verifyInstalledSkill;
  const extractZip = options.safeExtractZip;

  // 1. Explicit user-supplied source directory or ZIP
  if (options.source) {
    const srcInput = path.resolve(options.source);
    let candidate = srcInput;
    let cleanup = null;
    if (fs.existsSync(srcInput) && fs.statSync(srcInput).isFile() && srcInput.toLowerCase().endsWith('.zip')) {
      if (!extractZip) {
        return {ok: false, reason: 'ZIP extraction helper unavailable for --source.'};
      }
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-repair-src-'));
      try {
        candidate = extractZip(srcInput, tmp);
        cleanup = () => fs.rmSync(tmp, {recursive: true, force: true});
      } catch (err) {
        fs.rmSync(tmp, {recursive: true, force: true});
        return {ok: false, reason: `Explicit repair ZIP failed validation: ${err.message}`};
      }
    }
    if (path.resolve(candidate) === resolvedTarget) {
      if (cleanup) cleanup();
      return {ok: false, reason: 'Explicit repair source cannot be the same directory as the damaged target.'};
    }
    if (!fs.existsSync(candidate) || (verifySkill && !verifySkill(candidate).ok)) {
      if (cleanup) cleanup();
      return {ok: false, reason: `Explicit repair source is incomplete or invalid: ${srcInput}`};
    }
    const ver = readVersionFromDir(candidate);
    if (expectedVersion && ver && ver !== expectedVersion && !options.allowVersionMismatch) {
      if (cleanup) cleanup();
      return {
        ok: false,
        reason: `Explicit repair source version (${ver}) does not match installed version (${expectedVersion}). Use update instead.`,
      };
    }
    return {ok: true, sourceDir: candidate, origin: 'explicit-source', version: ver, cleanup};
  }

  // 2. Managed, checksum-verified recovery store in studioHome
  const recCheck = verifyRecoveryStore(paths.studioHome, expectedVersion);
  if (recCheck.valid && path.resolve(recCheck.sourceDir) !== resolvedTarget) {
    if (!verifySkill || verifySkill(recCheck.sourceDir).ok) {
      return {ok: true, sourceDir: recCheck.sourceDir, origin: 'recovery-store', version: recCheck.version, cleanup: null};
    }
  }

  // 3. Persistent manifest.sourceRoot (never temp dir, never same as targetDir)
  if (manifest?.sourceRoot) {
    const srcRoot = path.resolve(manifest.sourceRoot);
    if (srcRoot !== resolvedTarget && !isInsideTempDir(srcRoot) && fs.existsSync(srcRoot)) {
      const ver = readVersionFromDir(srcRoot);
      const versionOk = !expectedVersion || !ver || ver === expectedVersion;
      if (versionOk && (!verifySkill || verifySkill(srcRoot).ok)) {
        return {ok: true, sourceDir: srcRoot, origin: 'manifest-source-root', version: ver, cleanup: null};
      }
    }
  }

  // 4. Current skillRoot ONLY if distinct from targetDir and healthy
  const skillRoot = path.resolve(paths.skillRoot);
  if (skillRoot !== resolvedTarget && !isInsideTempDir(skillRoot) && fs.existsSync(skillRoot)) {
    const ver = readVersionFromDir(skillRoot);
    const versionOk = !expectedVersion || !ver || ver === expectedVersion;
    if (versionOk && (!verifySkill || verifySkill(skillRoot).ok)) {
      return {ok: true, sourceDir: skillRoot, origin: 'distinct-skill-root', version: ver, cleanup: null};
    }
  }

  const detail = recCheck.exists ? recCheck.reason : 'No verified recovery store or distinct distribution source found.';
  return {
    ok: false,
    reason: `Cannot repair ${resolvedTarget} safely because no valid durable source matches installed version ${expectedVersion || 'unknown'}. ${detail} Re-run with --source <path-to-distribution-folder-or-zip>.`,
  };
}

module.exports = {
  RECOVERY_SCHEMA_VERSION,
  safeExtractZip,
  isInsideTempDir,
  listFilesSafe,
  classifyTargetFiles,
  backupUserModified,
  recoveryPaths,
  saveRecoveryStore,
  verifyRecoveryStore,
  resolveRepairSource,
};

'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {VERSION, STATUS, parseSemver, compareSemver} = require('./constants');
const {getPaths, loadJsonSafe, readPackageVersion, writeJsonAtomic} = require('./config');
const {sha256File} = require('./deps');
const {
  listFilesSafe,
  backupUserModified,
  resolveRepairSource,
  safeExtractZip,
} = require('./recovery');
const {verifyInstalledSkill} = require('./agents');
const {syncAgentCommands, verifyAgentCommands} = require('./commands');
const {isEngineCompatible, validateStyleManifest, ID_RE} = require('../styles/schema');
const {loadRegistry, setStyleEnabled} = require('../styles/registry');

function resolveTargetSkillRoots(paths, manifest) {
  if (manifest && Array.isArray(manifest.targets) && manifest.targets.length > 0) {
    return manifest.targets;
  }
  return [{
    agentId: 'local',
    agentName: 'Local Skill Root',
    scope: 'local',
    targetDir: paths.skillRoot,
    files: {},
  }];
}

function requireCompatibleTargets(src, targets) {
  for (const {targetDir} of targets) {
    const check = isEngineCompatible(src.manifest.compatibleEngine, readPackageVersion(targetDir));
    if (!check.compatible) {
      throw Error(`Style Pack "${src.id}" cannot be written to ${targetDir}: ${check.reason} Update the full studio first.`);
    }
  }
}

function findProjectsUsingStyle(styleId, projectsDir) {
  if (!projectsDir || !fs.existsSync(projectsDir)) return [];
  const hits = [];
  const root = path.resolve(projectsDir);
  try {
    for (const ent of fs.readdirSync(root, {withFileTypes: true})) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      const dir = path.join(root, ent.name);
      for (const file of ['brief.json', 'storyboard.json']) {
        const p = path.join(dir, file);
        if (!fs.existsSync(p)) continue;
        const parsed = loadJsonSafe(p);
        if (parsed.valid && parsed.data?.direction?.style === styleId) {
          hits.push(dir);
          break;
        }
      }
    }
  } catch {
    // ignore
  }
  return hits;
}

function resolveStylePackSource(styleIdOrPath, paths, manifest, options = {}) {
  // Case 1: explicit local path to a style pack directory (contains style.json)
  const asPath = path.resolve(styleIdOrPath);
  if (fs.existsSync(asPath) && fs.statSync(asPath).isDirectory() && fs.existsSync(path.join(asPath, 'style.json'))) {
    const parsed = loadJsonSafe(path.join(asPath, 'style.json'));
    if (!parsed.valid || !parsed.data) {
      return {ok: false, reason: `Invalid style.json at ${asPath}: ${parsed.error}`};
    }
    const check = validateStyleManifest(parsed.data, {
      packDir: asPath,
      expectedDirName: parsed.data.id,
      engineVersion: options.engineVersion || VERSION,
    });
    if (!check.valid) {
      return {ok: false, reason: `Style Pack validation failed: ${check.errors.join('; ')}`};
    }
    return {ok: true, id: parsed.data.id, manifest: parsed.data, packDir: asPath, origin: 'local-pack', cleanup: null};
  }

  // Case 2: style ID from durable recovery store or explicit --source distribution
  if (!ID_RE.test(styleIdOrPath)) {
    return {ok: false, reason: `Invalid style ID "${styleIdOrPath}". Must be lowercase slug (e.g. clay, voxel) or valid pack directory.`};
  }
  const styleId = styleIdOrPath;

  const sampleTarget = manifest?.targets?.[0]?.targetDir || '';
  const src = resolveRepairSource(paths, manifest, sampleTarget, {
    source: options.source,
    verifyInstalledSkill,
    safeExtractZip,
    allowVersionMismatch: Boolean(options.allowVersionMismatch),
  });

  const candidateRoots = [];
  let cleanup = null;
  if (src.ok) {
    candidateRoots.push({root: src.sourceDir, origin: src.origin});
    cleanup = src.cleanup;
  }
  if (!candidateRoots.some(c => path.resolve(c.root) === path.resolve(paths.skillRoot))) {
    candidateRoots.push({root: paths.skillRoot, origin: 'skill-root'});
  }

  for (const cand of candidateRoots) {
    const packDir = path.join(cand.root, 'styles', styleId);
    const manifestFile = path.join(packDir, 'style.json');
    if (!fs.existsSync(manifestFile)) continue;
    const parsed = loadJsonSafe(manifestFile);
    if (!parsed.valid || !parsed.data) continue;
    const check = validateStyleManifest(parsed.data, {
      packDir,
      expectedDirName: styleId,
      engineVersion: options.engineVersion || VERSION,
    });
    if (!check.valid) {
      if (cleanup) cleanup();
      return {ok: false, reason: `Style Pack "${styleId}" in ${cand.origin} failed validation: ${check.errors.join('; ')}`};
    }
    return {ok: true, id: styleId, manifest: parsed.data, packDir, origin: cand.origin, cleanup};
  }

  if (cleanup) cleanup();
  return {
    ok: false,
    reason: `Style Pack "${styleId}" was not found in recovery store or source. Pass --source <distribution-folder-or-zip> or a path to the pack folder.`,
  };
}

function copyStylePackToTarget(srcPackDir, targetDir, styleId, prevFiles = {}, options = {}) {
  const destPackDir = path.join(path.resolve(targetDir), 'styles', styleId);
  const {files} = listFilesSafe(srcPackDir);
  const tracked = {};
  const preservedModified = [];
  const copied = [];

  if (fs.existsSync(destPackDir) && fs.lstatSync(destPackDir).isSymbolicLink()) {
    throw Error(`Refusing to write Style Pack into symlink: ${destPackDir}`);
  }
  fs.mkdirSync(destPackDir, {recursive: true});

  for (const rel of files) {
    const fullRel = `styles/${styleId}/${rel}`;
    const srcFile = path.join(srcPackDir, ...rel.split('/'));
    const dstFile = path.join(destPackDir, ...rel.split('/'));
    if (!dstFile.startsWith(destPackDir + path.sep)) {
      throw Error(`Path traversal blocked in Style Pack: ${rel}`);
    }
    fs.mkdirSync(path.dirname(dstFile), {recursive: true});
    const srcHash = sha256File(srcFile);

    if (fs.existsSync(dstFile)) {
      const st = fs.lstatSync(dstFile);
      if (st.isSymbolicLink()) throw Error(`Refusing to overwrite symlink in Style Pack: ${dstFile}`);
      if (st.isFile()) {
        const diskHash = sha256File(dstFile);
        if (diskHash === srcHash) {
          tracked[fullRel] = srcHash;
          continue;
        }
        if (Object.hasOwn(prevFiles, fullRel) && diskHash !== prevFiles[fullRel] && !options.force) {
          preservedModified.push(fullRel);
          tracked[fullRel] = prevFiles[fullRel];
          continue;
        }
        if (Object.hasOwn(prevFiles, fullRel) && diskHash !== prevFiles[fullRel] && options.backupsDir) {
          backupUserModified(targetDir, [fullRel], options.backupsDir);
        }
      }
    }

    fs.copyFileSync(srcFile, dstFile);
    tracked[fullRel] = srcHash;
    copied.push(fullRel);
  }

  if (preservedModified.length && options.backupsDir) {
    backupUserModified(targetDir, preservedModified, options.backupsDir);
  }

  return {destPackDir, tracked, copied, preservedModified};
}

function syncCommandsForManifest(paths, manifest, options = {}) {
  if (!manifest || !Array.isArray(manifest.targets) || !manifest.targets.length) return [];
  const results = [];
  for (const t of manifest.targets) {
    if (options.installCommands === false) continue;
    const reg = loadRegistry({skillRoot: t.targetDir, studioHome: paths.studioHome});
    const cmdRes = syncAgentCommands(t, reg, {
      homeDir: options.homeDir,
      projectDir: options.projectDir,
      env: options.env,
      dryRun: options.dryRun,
      force: options.force,
    });
    t.commands = {
      supported: cmdRes.supported,
      format: cmdRes.format || null,
      invocationPrefix: cmdRes.invocationPrefix || null,
      baseDir: cmdRes.baseDir || null,
      files: cmdRes.files || {},
      conflicts: cmdRes.conflicts || [],
    };
    results.push(cmdRes);
  }
  if (!options.dryRun) {
    manifest.updatedAt = new Date().toISOString();
    writeJsonAtomic(paths.manifestFile, manifest);
  }
  return results;
}

function installStylePack(styleIdOrPath, options = {}) {
  const paths = getPaths(options);
  const manifestRes = loadJsonSafe(paths.manifestFile);
  const manifest = manifestRes.valid && manifestRes.data ? manifestRes.data : null;
  const targets = resolveTargetSkillRoots(paths, manifest);

  const src = resolveStylePackSource(styleIdOrPath, paths, manifest, options);
  if (!src.ok) throw Error(src.reason);

  try {
    requireCompatibleTargets(src, targets);
    const installedTargets = [];
    for (const t of targets) {
      const prevFiles = t.files || {};
      const destPackDir = path.join(t.targetDir, 'styles', src.id);
      if (options.dryRun) {
        installedTargets.push({targetDir: t.targetDir, packDir: destPackDir, dryRun: true});
        continue;
      }
      const res = copyStylePackToTarget(src.packDir, t.targetDir, src.id, prevFiles, {
        force: options.force,
        backupsDir: paths.backupsDir,
      });
      // Re-validate installed pack on disk
      const verify = validateStyleManifest(
        loadJsonSafe(path.join(res.destPackDir, 'style.json')).data,
        {packDir: res.destPackDir, expectedDirName: src.id, engineVersion: readPackageVersion(t.targetDir)}
      );
      if (!verify.valid) {
        throw Error(`Installed Style Pack "${src.id}" failed verification: ${verify.errors.join('; ')}`);
      }
      if (manifest) {
        t.files = {...(t.files || {}), ...res.tracked};
        t.updatedAt = new Date().toISOString();
      }
      installedTargets.push({
        targetDir: t.targetDir,
        packDir: res.destPackDir,
        copied: res.copied,
        preservedModified: res.preservedModified,
      });
    }

    const commandSync = manifest && !options.dryRun
      ? syncCommandsForManifest(paths, manifest, options)
      : [];

    return {
      ok: true,
      dryRun: Boolean(options.dryRun),
      id: src.id,
      name: src.manifest.name,
      version: src.manifest.version,
      origin: src.origin,
      targets: installedTargets,
      commandSync,
    };
  } finally {
    if (src.cleanup) src.cleanup();
  }
}

function updateStylePack(styleId, options = {}) {
  const paths = getPaths(options);
  const manifestRes = loadJsonSafe(paths.manifestFile);
  const manifest = manifestRes.valid && manifestRes.data ? manifestRes.data : null;
  const targets = resolveTargetSkillRoots(paths, manifest);
  const primaryDir = targets[0].targetDir;
  const existingPath = path.join(primaryDir, 'styles', styleId, 'style.json');
  const existingRes = loadJsonSafe(existingPath);
  const oldVersion = existingRes.valid && existingRes.data?.version ? existingRes.data.version : null;
  if (!oldVersion) {
    throw Error(`Style Pack "${styleId}" is not currently installed. Use "styles install ${styleId}" instead.`);
  }

  const src = resolveStylePackSource(options.packPath || styleId, paths, manifest, {
    ...options,
    allowVersionMismatch: true,
  });
  if (!src.ok) throw Error(src.reason);

  try {
    requireCompatibleTargets(src, targets);
    const newVersion = src.manifest.version;
    const cmp = compareSemver(parseSemver(newVersion) || [0, 0, 0], parseSemver(oldVersion) || [0, 0, 0]);
    if (cmp < 0 && !options.allowDowngrade) {
      throw Error(`Refusing downgrade for Style Pack "${styleId}" (${oldVersion} -> ${newVersion}) without --allow-downgrade.`);
    }
    if (options.dryRun) {
      return {ok: true, dryRun: true, id: styleId, fromVersion: oldVersion, toVersion: newVersion};
    }

    // Backup each target's style folder for safe rollback
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const snapDir = path.join(paths.backupsDir, `style-update-${styleId}-${stamp}`);
    fs.mkdirSync(snapDir, {recursive: true});
    const backups = [];
    for (let i = 0; i < targets.length; i++) {
      const packDir = path.join(targets[i].targetDir, 'styles', styleId);
      const bak = path.join(snapDir, `target-${i}`);
      if (fs.existsSync(packDir)) fs.cpSync(packDir, bak, {recursive: true, dereference: false});
      backups.push({packDir, bak});
    }

    try {
      const preservedModified = [];
      for (const t of targets) {
        const res = copyStylePackToTarget(src.packDir, t.targetDir, styleId, t.files || {}, {
          force: options.force,
          backupsDir: paths.backupsDir,
        });
        if (options.simulateFailure) throw Error('Simulated style update failure for rollback test.');
        const verify = validateStyleManifest(
          loadJsonSafe(path.join(res.destPackDir, 'style.json')).data,
          {packDir: res.destPackDir, expectedDirName: styleId, engineVersion: readPackageVersion(t.targetDir)}
        );
        if (!verify.valid) throw Error(`Post-update validation failed: ${verify.errors.join('; ')}`);
        if (manifest) {
          t.files = {...(t.files || {}), ...res.tracked};
          t.updatedAt = new Date().toISOString();
        }
        preservedModified.push(...res.preservedModified);
      }
      if (manifest) syncCommandsForManifest(paths, manifest, options);
      return {
        ok: true,
        rolledBack: false,
        id: styleId,
        fromVersion: oldVersion,
        toVersion: newVersion,
        preservedModified,
        snapshotDir: snapDir,
      };
    } catch (err) {
      for (const b of backups) {
        if (fs.existsSync(b.packDir) && !fs.lstatSync(b.packDir).isSymbolicLink()) {
          fs.rmSync(b.packDir, {recursive: true, force: true});
        }
        if (fs.existsSync(b.bak)) {
          fs.cpSync(b.bak, b.packDir, {recursive: true, dereference: false});
        }
      }
      return {
        ok: false,
        rolledBack: true,
        id: styleId,
        fromVersion: oldVersion,
        toVersion: newVersion,
        error: err.message,
        snapshotDir: snapDir,
      };
    }
  } finally {
    if (src.cleanup) src.cleanup();
  }
}

function removeStylePack(styleId, options = {}) {
  if (!ID_RE.test(styleId)) throw Error(`Invalid style ID: ${styleId}`);
  const paths = getPaths(options);
  const manifestRes = loadJsonSafe(paths.manifestFile);
  const manifest = manifestRes.valid && manifestRes.data ? manifestRes.data : null;
  const targets = resolveTargetSkillRoots(paths, manifest);
  const prefsRes = loadJsonSafe(paths.preferencesFile);
  const projectsDir = options.projectsDir || prefsRes.data?.paths?.projectsDir || null;
  const affectedProjects = findProjectsUsingStyle(styleId, projectsDir);

  const prefix = `styles/${styleId}/`;
  const removedFiles = [];
  const preservedModified = [];
  const preservedUserFiles = [];

  for (const t of targets) {
    const packDir = path.join(path.resolve(t.targetDir), 'styles', styleId);
    if (!fs.existsSync(packDir)) continue;
    if (fs.lstatSync(packDir).isSymbolicLink()) {
      throw Error(`Refusing to remove symlinked Style Pack: ${packDir}`);
    }
    const prevFiles = t.files || {};
    const {files} = listFilesSafe(packDir);

    for (const rel of files) {
      const fullRel = `${prefix}${rel}`;
      const abs = path.join(packDir, ...rel.split('/'));
      if (!abs.startsWith(packDir + path.sep)) continue;
      const isTracked = Object.hasOwn(prevFiles, fullRel);
      if (!isTracked && manifest) {
        // Untracked user file inside style dir -> never delete silently
        preservedUserFiles.push(abs);
        continue;
      }
      if (isTracked && !options.force && sha256File(abs) !== prevFiles[fullRel]) {
        preservedModified.push(abs);
        continue;
      }
      if (!options.dryRun) {
        fs.unlinkSync(abs);
        if (manifest && t.files) delete t.files[fullRel];
      }
      removedFiles.push(abs);
    }

    if (!options.dryRun) {
      // Remove empty directories inside packDir only
      try {
        if (fs.readdirSync(packDir).length === 0) fs.rmdirSync(packDir);
      } catch {}
    }
  }

  const commandSync = manifest && !options.dryRun
    ? syncCommandsForManifest(paths, manifest, options)
    : [];

  return {
    ok: true,
    dryRun: Boolean(options.dryRun),
    id: styleId,
    removedFiles,
    preservedModified,
    preservedUserFiles,
    affectedProjects,
    warning: affectedProjects.length
      ? `Style "${styleId}" is still referenced by ${affectedProjects.length} known project(s): ${affectedProjects.join(', ')}. Existing projects were NOT modified.`
      : null,
    commandSync,
    note: 'Core Engine, shared dependencies, other Style Packs, and user projects were not touched.',
  };
}

function repairStylePack(styleId, options = {}) {
  return installStylePack(styleId, {...options, force: Boolean(options.force)});
}

function toggleStylePack(styleId, enabled, options = {}) {
  const paths = getPaths(options);
  const manifestRes = loadJsonSafe(paths.manifestFile);
  const manifest = manifestRes.valid && manifestRes.data ? manifestRes.data : null;
  const primarySkillRoot = manifest?.targets?.[0]?.targetDir || paths.skillRoot;
  const res = setStyleEnabled(styleId, enabled, {...options, skillRoot: primarySkillRoot, studioHome: paths.studioHome});
  const commandSync = manifest ? syncCommandsForManifest(paths, manifest, options) : [];
  return {...res, commandSync};
}

function runStylesDoctor(options = {}) {
  const paths = getPaths(options);
  const manifestRes = loadJsonSafe(paths.manifestFile);
  const manifest = manifestRes.valid && manifestRes.data ? manifestRes.data : null;
  const primarySkillRoot = manifest?.targets?.[0]?.targetDir || paths.skillRoot;
  const reg = loadRegistry({skillRoot: primarySkillRoot, studioHome: paths.studioHome});

  const commandChecks = [];
  if (manifest?.targets) {
    for (const t of manifest.targets) {
      commandChecks.push({
        agentId: t.agentId,
        scope: t.scope,
        ...verifyAgentCommands(t, reg),
      });
    }
  }

  const hasInvalid = reg.invalid.length > 0;
  const hasMissingCommands = commandChecks.some(c => c.checked && !c.ok);
  const noActiveStyles = reg.enabledStyles.length === 0;

  let status = STATUS.PASS;
  if (hasInvalid || hasMissingCommands) status = STATUS.FAILED;
  else if (noActiveStyles) status = STATUS.WARNING;

  return {
    status,
    engineVersion: reg.engineVersion,
    loadTimeMs: reg.loadTimeMs,
    defaultStyle: reg.defaultStyle,
    installedCount: reg.styles.length,
    enabledCount: reg.enabledStyles.length,
    disabledIds: reg.disabledIds,
    invalid: reg.invalid,
    commandChecks,
    stylesReady: !hasInvalid && !noActiveStyles && !hasMissingCommands,
    // Only the full Doctor checks rendering dependencies.
    readyForProduction: manifest?.targets?.length && !noActiveStyles && status === STATUS.PASS ? null : false,
    recommendation: noActiveStyles
      ? 'No active Style Packs installed. Run: node scripts/installer.js styles install clay'
      : hasInvalid
        ? 'Run: node scripts/installer.js styles repair <style-id> (or pass --source <path-or-zip>)'
        : hasMissingCommands
          ? 'Run: node scripts/installer.js repair to restore missing command entry points.'
          : '',
  };
}

module.exports = {
  installStylePack,
  updateStylePack,
  removeStylePack,
  repairStylePack,
  toggleStylePack,
  syncCommandsForManifest,
  runStylesDoctor,
};

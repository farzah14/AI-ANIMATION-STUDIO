'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  VERSION,
  MANIFEST_SCHEMA_VERSION,
  STATUS,
  PROFILE_PRESETS,
  parseSemver,
  compareSemver,
} = require('./constants');
const {detectSystem, safeExec} = require('./detect');
const {runMicroBenchmark, scoreHardware, buildCustomProfile} = require('./profile');
const {
  getPaths,
  loadJsonSafe,
  readPackageVersion,
  loadDefaults,
  saveMachineConfig,
  savePreferences,
  backupConfigFile,
  writeJsonAtomic,
  resolveRuntimeConfig,
} = require('./config');
const {
  planDependencies,
  prepareEngineCache,
  resolveBlenderNumpy,
  directorySizeBytes,
  cleanSafeCache,
  sha256File,
} = require('./deps');
const {
  detectAgents,
  resolveAgentTarget,
  installSkillToTarget,
  verifyInstalledSkill,
} = require('./agents');
const {
  safeExtractZip,
  isInsideTempDir,
  classifyTargetFiles,
  recoveryPaths,
  saveRecoveryStore,
} = require('./recovery');
const {syncAgentCommands, removeManagedAgentCommands} = require('./commands');
const {loadRegistry} = require('../styles/registry');
const {runDoctor, testPlanningSmoke} = require('./doctor');

async function runCheck(options = {}) {
  const paths = getPaths(options);
  const env = options.env || process.env;
  const runtimeCfg = resolveRuntimeConfig(options);
  const detection = await detectSystem({
    env,
    paths: options.executables || runtimeCfg.executables,
    installDir: paths.studioHome,
    outputDir: options.outputDir || runtimeCfg.paths.outputDir || paths.studioHome,
    offline: options.offline,
  });
  const benchmark = runMicroBenchmark(detection, env);
  const profiling = scoreHardware(detection, benchmark);
  const agents = detectAgents({homeDir: options.homeDir, projectDir: options.projectDir, env});
  const depsPlan = planDependencies(detection, {
    skillRoot: paths.skillRoot,
    cacheDir: options.cacheDir || runtimeCfg.paths.cacheDir,
    voiceProvider: options.voiceProvider || runtimeCfg.voiceover.defaultProvider,
    offline: options.offline,
    extraPyPath: runtimeCfg.extraPy,
  });

  return {
    version: VERSION,
    detection,
    profiling,
    agents,
    depsPlan,
  };
}

async function runInstall(options = {}) {
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const mode = options.mode || 'automatic';
  const dryRun = Boolean(options.dryRun);
  const offline = Boolean(options.offline);
  const env = options.env || process.env;
  const paths = getPaths(options);
  const existingCfg = resolveRuntimeConfig(options);
  const existingManifestRes = loadJsonSafe(paths.manifestFile);
  const existingManifest = existingManifestRes.valid && existingManifestRes.data ? existingManifestRes.data : null;
  const existingPrefsRes = loadJsonSafe(paths.preferencesFile);
  const existingPrefs = existingPrefsRes.valid && existingPrefsRes.data ? existingPrefsRes.data : null;

  // Resolve ambiguity before probing hardware or preparing dependencies.
  let agents = options.agents?.length ? options.agents : options.customDir ? ['custom'] : null;
  let stored = !agents && existingManifest?.targets?.length ? existingManifest.targets : null;
  if (stored && options.scope !== undefined) {
    agents = [...new Set(stored.map(target => target.agentId).filter(id => id !== 'custom'))];
    if (!agents.length) {
      throw Error('The manifest only contains custom targets. Specify --agent <id> to use --scope, or --target-dir for a custom installation.');
    }
    stored = null;
  }
  if (!agents && !stored) {
    const detected = detectAgents(options).filter(a => a.detected).map(a => a.id);
    if (detected.length === 1) agents = detected;
    else {
      if (options.chooseAgents && !options.json) agents = await options.chooseAgents(detected);
      if (!agents?.length) return {
        ok: false, dryRun, targets: [], detectedAgents: detected, coreInstalled: false,
        targetsValid: false, renderReady: false, readyForProduction: false, agentDiscovery: STATUS.NOT_TESTED,
        nextStepNote: `Terdeteksi: ${detected.join(', ') || 'tidak ada agen'}. Pilih --agent <id> (lihat matrix) atau --target-dir <folder skill>.`,
      };
    }
  }
  const resolvedTargets = stored || agents.map(id => resolveAgentTarget(id, options));

  // [1/6] Device detection & profiling
  onProgress(1, 6, 'Checking your device');
  const mergedExes = {
    ...(existingCfg.executables || {}),
    ...(options.executables || {}),
  };
  const targetOutputDir = options.outputDir || existingPrefs?.paths?.outputDir || paths.studioHome;
  const targetProjectsDir = options.projectsDir || existingPrefs?.paths?.projectsDir || null;
  const targetCacheDir = options.cacheDir || existingPrefs?.paths?.cacheDir || paths.cacheDir;

  const detection = await detectSystem({
    env,
    paths: mergedExes,
    installDir: paths.studioHome,
    outputDir: targetOutputDir,
    offline,
  });

  if (!detection.permissions.install.writable) {
    throw Error(`Install/config directory is not writable: ${detection.permissions.install.checkedPath} (${detection.permissions.install.reason})`);
  }
  if (!detection.permissions.output.writable) {
    throw Error(`Output directory is not writable: ${detection.permissions.output.checkedPath} (${detection.permissions.output.reason})`);
  }

  const benchmark = runMicroBenchmark(detection, env);
  const profiling = scoreHardware(detection, benchmark);

  let selectedProfileId = options.profile || existingPrefs?.profile?.selected || 'auto';
  let activeProfile = profiling.profile;
  let customSettings = existingPrefs?.profile?.custom || {};
  if (selectedProfileId === 'custom') {
    customSettings = {...customSettings, ...(options.customProfile || {})};
    activeProfile = buildCustomProfile(profiling.profile, customSettings);
  } else if (PROFILE_PRESETS[selectedProfileId]) {
    activeProfile = {...PROFILE_PRESETS[selectedProfileId]};
    if (detection.webgl?.backend === 'swiftshader') {
      activeProfile.gl = 'swiftshader';
      activeProfile.concurrency = 1;
    }
  } else {
    selectedProfileId = 'auto';
    activeProfile = profiling.profile;
  }

  // [2/6] Dependencies & voiceover planning
  onProgress(2, 6, 'Checking required components');
  const voiceProvider = options.voiceProvider || existingPrefs?.voiceover?.defaultProvider || 'silent';
  const depsPlan = planDependencies(detection, {
    skillRoot: paths.skillRoot,
    cacheDir: targetCacheDir,
    voiceProvider,
    offline,
    extraPyPath: options.extraPy || existingCfg.extraPy,
  });

  // Check write permission on each skill target parent directory
  for (const t of resolvedTargets) {
    const {checkDirectoryAccess} = require('./detect');
    const perm = checkDirectoryAccess(t.targetDir);
    if (!perm.writable) {
      throw Error(`Skill target directory is not writable: ${perm.checkedPath} (${perm.reason})`);
    }
  }

  // In dry-run mode, stop here before touching the filesystem
  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      mode,
      version: VERSION,
      studioHome: paths.studioHome,
      cacheDir: targetCacheDir,
      detection,
      profiling,
      activeProfile,
      voiceProvider,
      depsPlan,
      targets: resolvedTargets,
      notes: 'Dry run completed. No files were written and no dependencies were installed.',
    };
  }

  // [3/6] Prepare isolated Animation Engine environment
  onProgress(3, 6, 'Preparing animation engine');
  fs.mkdirSync(paths.studioHome, {recursive: true});
  fs.mkdirSync(targetCacheDir, {recursive: true});

  let numpyResult = {ok: true, needed: false, extraPy: options.extraPy || existingCfg.extraPy || null};
  if (detection.dependencies.blender.installed) {
    numpyResult = resolveBlenderNumpy(detection, {
      env,
      offline,
      extraPyPath: options.extraPy || existingCfg.extraPy,
      pythonPath: detection.dependencies.python.path,
    });
  }

  let engineCacheResult = {ok: false, skipped: true, reason: 'npm unavailable'};
  if (!options.skipEngineCache && detection.dependencies.npm.installed) {
    engineCacheResult = prepareEngineCache(paths.skillRoot, targetCacheDir, {
      npmPath: detection.dependencies.npm.path,
      offline,
      env,
      seedNodeModules: options.seedNodeModules,
    });
    if (!engineCacheResult.ok) {
      throw Error(`Engine dependency setup failed safely: ${engineCacheResult.error}`);
    }
  }

  // [4/6] Install AI Agent Skill(s) + Modular Style Packs + Lightweight Agent Commands
  onProgress(4, 6, 'Installing AI Agent Skill');
  const installType = options.installType || (Array.isArray(options.styles) ? 'select' : 'complete');
  let includeStyles = 'all';
  if (installType === 'core') {
    includeStyles = 'none';
  } else if (installType === 'select') {
    if (!Array.isArray(options.styles) || !options.styles.length) {
      throw Error('Selective installation (--install-type select) requires --styles <id1,id2>.');
    }
    const availableReg = loadRegistry({skillRoot: paths.skillRoot, studioHome: paths.studioHome});
    for (const sId of options.styles) {
      if (!availableReg.byId[sId]) {
        throw Error(`Requested Style Pack "${sId}" is not available in source. Available: ${availableReg.styles.map(s => s.id).join(', ')}`);
      }
    }
    includeStyles = options.styles;
  }

  const installedTargets = [];
  for (const target of resolvedTargets) {
    const prevTarget = existingManifest?.targets?.find(t => t.targetDir === target.targetDir);
    const res = installSkillToTarget(paths.skillRoot, target, {
      previousFiles: prevTarget?.files,
      includeStyles,
      protectModified: !options.force,
      forceOverwriteModified: Boolean(options.force),
      backupsDir: paths.backupsDir,
    });
    if (!res.ok) {
      throw Error(`Skill installation verification failed at ${target.targetDir}`);
    }
    let commandInfo = {supported: false, files: {}, conflicts: []};
    if (options.installCommands !== false) {
      const targetReg = loadRegistry({skillRoot: res.targetDir, studioHome: paths.studioHome});
      const cmdRes = syncAgentCommands(
        {...target, targetDir: res.targetDir, commands: prevTarget?.commands},
        targetReg,
        {
          homeDir: options.homeDir,
          projectDir: options.projectDir,
          env,
          force: options.force,
        }
      );
      commandInfo = {
        supported: cmdRes.supported,
        format: cmdRes.format || null,
        invocationPrefix: cmdRes.invocationPrefix || null,
        baseDir: cmdRes.baseDir || null,
        commandCount: cmdRes.commandCount || 0,
        files: cmdRes.files || {},
        conflicts: cmdRes.conflicts || [],
        note: cmdRes.note || null,
      };
    }
    installedTargets.push({
      agentId: res.agentId,
      agentName: res.agentName,
      scope: res.scope,
      targetDir: res.targetDir,
      fileCount: res.fileCount,
      files: res.files,
      commands: commandInfo,
      preservedModified: res.preservedModified || [],
      reloadMethod: res.reloadMethod,
      installedAt: prevTarget?.installedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }

  // [5/6] Save separated configurations & installation manifest
  onProgress(5, 6, 'Optimizing render settings');
  const discoveredExes = Object.fromEntries(
    Object.entries(detection.dependencies)
      .filter(([k]) => k !== 'espeakNg')
      .map(([k, v]) => [k, v.path || null])
  );
  saveMachineConfig(paths, {
    version: VERSION,
    os: detection.os,
    cpu: detection.cpu,
    memory: detection.memory,
    gpu: detection.gpu,
    webgl: detection.webgl,
    benchmark,
    recommendedProfile: profiling.recommended,
    profile: activeProfile,
    executables: discoveredExes,
    extraPy: numpyResult.extraPy || null,
    cacheDir: targetCacheDir,
    engineCache: engineCacheResult.ok
      ? {lockHash: engineCacheResult.lockHash, dir: engineCacheResult.entryDir}
      : existingCfg.engineCache,
  });

  const defaults = loadDefaults(paths.skillRoot);
  const nextPrefs = {
    styles: existingPrefs?.styles,
    profile: {
      selected: selectedProfileId,
      custom: selectedProfileId === 'custom' ? customSettings : (existingPrefs?.profile?.custom || {}),
    },
    voiceover: {
      defaultProvider: voiceProvider,
      defaultLanguage: options.voiceLanguage || existingPrefs?.voiceover?.defaultLanguage || defaults.voiceover.defaultLanguage,
      defaultProfile: existingPrefs?.voiceover?.defaultProfile || defaults.voiceover.defaultProfile,
    },
    paths: {
      projectsDir: targetProjectsDir,
      outputDir: targetOutputDir === paths.studioHome ? (existingPrefs?.paths?.outputDir || null) : targetOutputDir,
      cacheDir: options.cacheDir || existingPrefs?.paths?.cacheDir || null,
      executables: Object.fromEntries(
        Object.entries({
          ...(existingPrefs?.paths?.executables || {}),
          ...(options.executables || {}),
        }).filter(([, v]) => Boolean(v))
      ),
    },
    privacy: {
      telemetry: false,
      allowExternalServices: false,
    },
  };
  savePreferences(paths, nextPrefs);

  // Merge targets in manifest so adding a second agent does not drop the first
  const mergedTargets = [...(existingManifest?.targets || [])];
  for (const t of installedTargets) {
    const idx = mergedTargets.findIndex(x => x.targetDir === t.targetDir);
    if (idx >= 0) mergedTargets[idx] = t;
    else mergedTargets.push(t);
  }

  const pkgVersion = readPackageVersion(paths.skillRoot);
  const recovery = saveRecoveryStore(paths.studioHome, paths.skillRoot, pkgVersion);

  backupConfigFile(paths.manifestFile, paths.backupsDir);
  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    product: 'ai-animation-studio',
    version: pkgVersion,
    installType,
    installedAt: existingManifest?.installedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    studioHome: paths.studioHome,
    cacheDir: targetCacheDir,
    recoveryDir: recovery.sourceDir,
    sourceRoot: isInsideTempDir(paths.skillRoot) ? recovery.sourceDir : paths.skillRoot,
    sourceOrigin: {
      type: 'directory',
      label: path.basename(paths.skillRoot),
    },
    targets: mergedTargets,
  };
  writeJsonAtomic(paths.manifestFile, manifest);

  // [6/6] Verify installation via System Doctor
  onProgress(6, 6, 'Testing your installation');
  const doctorReport = await runDoctor({
    ...options,
    studioHome: paths.studioHome,
    cacheDir: targetCacheDir,
    skillRoot: installedTargets[0].targetDir,
    outputDir: targetOutputDir,
    voiceProvider,
  });

  const usedStorageBytes = directorySizeBytes(paths.studioHome)
    + (targetCacheDir.startsWith(paths.studioHome + path.sep) ? 0 : directorySizeBytes(targetCacheDir))
    + installedTargets.reduce((sum, t) => sum + directorySizeBytes(t.targetDir), 0);

  const primaryTargetDir = installedTargets[0].targetDir;
  const installedRegistry = loadRegistry({skillRoot: primaryTargetDir, studioHome: paths.studioHome});
  const {targetsValid, renderReady, agentDiscovery} = doctorReport;
  const readyForProduction = doctorReport.readyForProduction && installType !== 'core';

  return {
    ok: doctorReport.overallStatus !== STATUS.FAILED,
    coreInstalled: true, targetsValid, renderReady, agentDiscovery, readyForProduction,
    coreOnly: installType === 'core',
    installType,
    installedStyles: installedRegistry.styles.map(s => ({id: s.id, name: s.name, command: s.command, enabled: s.enabled})),
    nextStepNote: installedRegistry.styles.length === 0
      ? 'Core Engine installed without Style Packs. Add a style before rendering: node scripts/installer.js styles install clay'
      : !installedRegistry.enabledStyles.length ? 'Aktifkan gaya dengan styles enable <id>.'
      : !readyForProduction ? 'Periksa doctor dan selesaikan prasyarat render.'
      : 'Buka sesi agen baru dan periksa skill serta gaya aktif. Penemuan skill belum diuji.',
    dryRun: false,
    mode,
    version: manifest.version,
    studioHome: paths.studioHome,
    cacheDir: targetCacheDir,
    detection,
    profiling,
    activeProfile,
    voiceProvider,
    engineCache: engineCacheResult,
    numpyBridge: numpyResult,
    targets: installedTargets,
    manifest,
    doctorReport,
    storageUsedMb: Number((usedStorageBytes / (1024 ** 2)).toFixed(2)),
  };
}

async function runUpdate(options = {}) {
  const paths = getPaths(options);
  const env = options.env || process.env;
  const manifestRes = loadJsonSafe(paths.manifestFile);
  if (!manifestRes.exists || !manifestRes.valid || !manifestRes.data) {
    throw Error('No valid existing installation manifest found. Run install first.');
  }
  const manifest = manifestRes.data;
  const sourceInput = options.source ? path.resolve(options.source) : paths.skillRoot;
  let tmpExtract = null;
  let newSourceRoot = sourceInput;

  try {
    if (fs.existsSync(sourceInput) && fs.statSync(sourceInput).isFile() && sourceInput.toLowerCase().endsWith('.zip')) {
      tmpExtract = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-update-'));
      newSourceRoot = safeExtractZip(sourceInput, tmpExtract);
    }
    if (!fs.existsSync(path.join(newSourceRoot, 'SKILL.md'))) {
      throw Error(`Update source does not contain SKILL.md: ${newSourceRoot}`);
    }

    const currentVer = manifest.version || '0.0.0';
    const nextVer = readPackageVersion(newSourceRoot);
    const cmp = compareSemver(parseSemver(nextVer) || [0, 0, 0], parseSemver(currentVer) || [0, 0, 0]);
    if (cmp < 0 && !options.allowDowngrade) {
      throw Error(`Refusing downgrade from ${currentVer} to ${nextVer} without --allow-downgrade.`);
    }

    if (options.dryRun) {
      return {
        ok: true,
        dryRun: true,
        fromVersion: currentVer,
        toVersion: nextVer,
        targets: manifest.targets.map(t => t.targetDir),
        preservesPreferences: true,
      };
    }

    // Create full rollback snapshot of managed skill targets + manifest + recovery store
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const snapshotDir = path.join(paths.backupsDir, `update-${stamp}`);
    fs.mkdirSync(snapshotDir, {recursive: true});
    fs.copyFileSync(paths.manifestFile, path.join(snapshotDir, 'manifest.json'));
    const recPaths = recoveryPaths(paths.studioHome);
    const recoveryBackupDir = path.join(snapshotDir, 'recovery');
    if (fs.existsSync(recPaths.base)) {
      fs.cpSync(recPaths.base, recoveryBackupDir, {recursive: true, dereference: false});
    }
    const targetBackups = [];
    for (let i = 0; i < manifest.targets.length; i++) {
      const t = manifest.targets[i];
      const bakPath = path.join(snapshotDir, `target-${i}`);
      if (fs.existsSync(t.targetDir)) {
        fs.cpSync(t.targetDir, bakPath, {recursive: true, dereference: false});
      }
      targetBackups.push({targetDir: t.targetDir, bakPath});
    }

    try {
      const updatedTargets = [];
      const preservedModified = [];
      for (const t of manifest.targets) {
        // Respect selective installation if target previously had specific bundled styles installed
        let includeStyles = 'all';
        if (manifest.installType === 'core') {
          const curReg = loadRegistry({skillRoot: t.targetDir, studioHome: paths.studioHome});
          includeStyles = curReg.styles.length ? curReg.styles.map(s => s.id) : 'none';
        } else if (manifest.installType === 'select') {
          const curReg = loadRegistry({skillRoot: t.targetDir, studioHome: paths.studioHome});
          if (curReg.styles.length) includeStyles = curReg.styles.map(s => s.id);
        }
        const res = installSkillToTarget(newSourceRoot, t, {
          previousFiles: t.files,
          includeStyles,
          protectModified: !options.force,
          forceOverwriteModified: Boolean(options.force),
          backupsDir: paths.backupsDir,
        });
        if (!res.ok) throw Error(`Update verification failed for ${t.targetDir}`);
        if (options.simulateFailure) throw Error('Simulated update failure to test rollback.');
        const smoke = testPlanningSmoke(t.targetDir, process.execPath, env);
        if (!smoke.ok) throw Error(`Post-update smoke test failed at ${t.targetDir}: ${smoke.reason}`);
        if (res.preservedModified?.length) {
          preservedModified.push({targetDir: t.targetDir, files: res.preservedModified, backupDir: res.modifiedBackupDir});
        }
        let commandInfo = t.commands || {supported: false, files: {}, conflicts: []};
        if (options.installCommands !== false) {
          const targetReg = loadRegistry({skillRoot: t.targetDir, studioHome: paths.studioHome});
          const cmdRes = syncAgentCommands(
            {...t, commands: t.commands},
            targetReg,
            {homeDir: options.homeDir, projectDir: options.projectDir, env, force: options.force}
          );
          commandInfo = {
            supported: cmdRes.supported,
            format: cmdRes.format || null,
            invocationPrefix: cmdRes.invocationPrefix || null,
            baseDir: cmdRes.baseDir || null,
            commandCount: cmdRes.commandCount || 0,
            files: cmdRes.files || {},
            conflicts: cmdRes.conflicts || [],
            note: cmdRes.note || null,
          };
        }
        updatedTargets.push({
          ...t,
          fileCount: res.fileCount,
          files: res.files,
          commands: commandInfo,
          preservedModified: res.preservedModified || [],
          updatedAt: new Date().toISOString(),
        });
      }

      // Persist durable recovery store BEFORE temporary ZIP extraction is cleaned up
      const recovery = saveRecoveryStore(paths.studioHome, newSourceRoot, nextVer);
      const isZipSource = Boolean(tmpExtract);
      const durableSourceRoot = (isZipSource || isInsideTempDir(newSourceRoot))
        ? recovery.sourceDir
        : newSourceRoot;

      const nextManifest = {
        ...manifest,
        version: nextVer,
        updatedAt: new Date().toISOString(),
        recoveryDir: recovery.sourceDir,
        sourceRoot: durableSourceRoot,
        sourceOrigin: isZipSource
          ? {type: 'zip', label: path.basename(sourceInput), sha256: sha256File(sourceInput)}
          : {type: 'directory', label: path.basename(newSourceRoot)},
        targets: updatedTargets,
      };
      writeJsonAtomic(paths.manifestFile, nextManifest);

      return {
        ok: true,
        rolledBack: false,
        fromVersion: currentVer,
        toVersion: nextVer,
        snapshotDir,
        recoveryDir: recovery.sourceDir,
        preservedModified,
        targets: updatedTargets,
        preservesPreferences: true,
      };
    } catch (err) {
      // Automatic rollback to pre-update snapshot (targets + manifest + recovery store)
      for (const b of targetBackups) {
        if (fs.existsSync(b.targetDir)) {
          const st = fs.lstatSync(b.targetDir);
          if (!st.isSymbolicLink()) fs.rmSync(b.targetDir, {recursive: true, force: true});
        }
        if (fs.existsSync(b.bakPath)) {
          fs.cpSync(b.bakPath, b.targetDir, {recursive: true, dereference: false});
        }
      }
      if (fs.existsSync(recPaths.base)) {
        fs.rmSync(recPaths.base, {recursive: true, force: true});
      }
      if (fs.existsSync(recoveryBackupDir)) {
        fs.cpSync(recoveryBackupDir, recPaths.base, {recursive: true, dereference: false});
      }
      fs.copyFileSync(path.join(snapshotDir, 'manifest.json'), paths.manifestFile);
      return {
        ok: false,
        rolledBack: true,
        fromVersion: currentVer,
        toVersion: nextVer,
        error: err.message,
        snapshotDir,
      };
    }
  } finally {
    if (tmpExtract) fs.rmSync(tmpExtract, {recursive: true, force: true});
  }
}

function pruneEmptyDirsUpward(dir, stopAt) {
  let cur = path.resolve(dir);
  const rootStop = path.resolve(stopAt);
  while (cur.startsWith(rootStop) && cur !== rootStop) {
    try {
      const entries = fs.readdirSync(cur);
      if (entries.length === 0) fs.rmdirSync(cur);
      else break;
    } catch {
      break;
    }
    cur = path.dirname(cur);
  }
  // Finally remove stopAt itself if completely empty
  try {
    if (fs.existsSync(rootStop) && fs.readdirSync(rootStop).length === 0) {
      fs.rmdirSync(rootStop);
    }
  } catch {
    // keep if non-empty (e.g. user left custom files)
  }
}

function runUninstall(options = {}) {
  const paths = getPaths(options);
  const keepConfig = Boolean(options.keepConfig);
  const dryRun = Boolean(options.dryRun);
  const manifestRes = loadJsonSafe(paths.manifestFile);

  if (!manifestRes.exists) {
    return {
      ok: true,
      dryRun,
      nothingInstalled: true,
      removedFiles: [],
      preservedItems: [],
      note: 'No installation manifest found; nothing to remove.',
    };
  }
  if (!manifestRes.valid || !manifestRes.data) {
    throw Error(`Cannot uninstall safely because manifest.json is corrupt: ${manifestRes.error}`);
  }

  const manifest = manifestRes.data;
  const plannedRemovals = [];
  const skippedUnsafe = [];
  const preservedModified = [];
  const preservedUserFiles = [];
  const forceRemoveModified = Boolean(options.force);

  for (const target of manifest.targets || []) {
    const baseDir = path.resolve(target.targetDir);
    if (!fs.existsSync(baseDir)) continue;
    if (fs.lstatSync(baseDir).isSymbolicLink()) {
      skippedUnsafe.push({path: baseDir, reason: 'Target is a symlink; never followed on uninstall.'});
      continue;
    }
    const classified = classifyTargetFiles(baseDir, target.files || {});
    for (const rel of classified.userAdded) {
      preservedUserFiles.push(path.join(baseDir, ...rel.split('/')));
    }
    for (const item of classified.modified) {
      const abs = path.resolve(baseDir, ...item.rel.split('/'));
      if (!forceRemoveModified) {
        preservedModified.push(abs);
      } else {
        plannedRemovals.push({file: abs, targetDir: baseDir});
      }
    }
    for (const rel of classified.unchanged) {
      const abs = path.resolve(baseDir, ...rel.split('/'));
      if (!abs.startsWith(baseDir + path.sep)) {
        skippedUnsafe.push({path: abs, reason: 'Outside managed target directory.'});
        continue;
      }
      if (!fs.existsSync(abs)) continue;
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) {
        skippedUnsafe.push({path: abs, reason: 'Symlink not followed.'});
        continue;
      }
      if (st.isFile()) plannedRemovals.push({file: abs, targetDir: baseDir});
    }
    for (const rel of classified.symlinks) {
      skippedUnsafe.push({path: path.join(baseDir, ...rel.split('/')), reason: 'Symlink not followed.'});
    }
  }

  const configFiles = keepConfig
    ? [paths.manifestFile]
    : [paths.manifestFile, paths.machineFile, paths.preferencesFile];

  const cacheDir = manifest.cacheDir || paths.cacheDir;
  const recBase = recoveryPaths(paths.studioHome).base;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      plannedFiles: plannedRemovals.map(r => r.file),
      plannedConfigFiles: configFiles.filter(f => fs.existsSync(f)),
      plannedCacheDir: fs.existsSync(cacheDir) ? cacheDir : null,
      preservedModified,
      preservedUserFiles,
      skippedUnsafe,
      preservedNote: 'User-modified files, custom files, projects, videos, asset libraries, global dependencies, and secrets are never deleted.',
    };
  }

  const removedFiles = [];
  const removedCommandFiles = [];
  const touchedTargets = new Set();
  for (const item of plannedRemovals) {
    fs.unlinkSync(item.file);
    removedFiles.push(item.file);
    touchedTargets.add(item.targetDir);
  }
  for (const target of manifest.targets || []) {
    const cmdClean = removeManagedAgentCommands(target, {dryRun: false, force: forceRemoveModified});
    removedCommandFiles.push(...cmdClean.removed);
    preservedModified.push(...cmdClean.preservedModified);
    skippedUnsafe.push(...cmdClean.skippedUnsafe);
  }
  for (const tDir of touchedTargets) {
    // Walk nested subdirectories to remove empty managed folders without touching untracked/modified user files
    const walkDirs = [];
    const stack = [tDir];
    while (stack.length) {
      const d = stack.pop();
      try {
        for (const ent of fs.readdirSync(d, {withFileTypes: true})) {
          if (ent.isDirectory() && !ent.isSymbolicLink()) {
            const child = path.join(d, ent.name);
            walkDirs.push(child);
            stack.push(child);
          }
        }
      } catch {
        // ignore
      }
    }
    walkDirs.sort((a, b) => b.length - a.length);
    for (const d of walkDirs) pruneEmptyDirsUpward(d, tDir);
    pruneEmptyDirsUpward(tDir, tDir);
  }

  const removedConfig = [];
  for (const cf of configFiles) {
    if (fs.existsSync(cf) && !fs.lstatSync(cf).isSymbolicLink()) {
      fs.unlinkSync(cf);
      removedConfig.push(cf);
    }
  }

  if (fs.existsSync(recBase) && !fs.lstatSync(recBase).isSymbolicLink()) {
    fs.rmSync(recBase, {recursive: true, force: true});
  }

  let cacheRemoved = false;
  if (!keepConfig && cacheDir && fs.existsSync(cacheDir) && !fs.lstatSync(cacheDir).isSymbolicLink()) {
    fs.rmSync(cacheDir, {recursive: true, force: true});
    cacheRemoved = true;
  }

  return {
    ok: true,
    dryRun: false,
    removedFiles,
    removedCommandFiles,
    removedConfig,
    cacheRemoved,
    keptConfig: keepConfig,
    preservedModified,
    preservedUserFiles,
    skippedUnsafe,
    preservedNote: 'User-modified files, custom files, global dependencies, user projects, rendered videos, and custom asset libraries were not touched.',
  };
}

module.exports = {
  readPackageVersion,
  safeExtractZip,
  runCheck,
  runInstall,
  runUpdate,
  runUninstall,
  cleanSafeCache,
};

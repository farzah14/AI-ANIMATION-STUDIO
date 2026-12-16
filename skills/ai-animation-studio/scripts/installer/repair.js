'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {STATUS} = require('./constants');
const {
  getPaths,
  loadJsonSafe,
  saveMachineConfig,
  savePreferences,
  restoreConfigFromBackup,
  loadDefaults,
  resolveRuntimeConfig,
  writeJsonAtomic,
} = require('./config');
const {detectSystem} = require('./detect');
const {scoreHardware, runMicroBenchmark} = require('./profile');
const {prepareEngineCache, resolveBlenderNumpy} = require('./deps');
const {installSkillToTarget, verifyInstalledSkill} = require('./agents');
const {safeExtractZip, resolveRepairSource, saveRecoveryStore} = require('./recovery');
const {repairStylePack, syncCommandsForManifest} = require('./styles-manager');
const {runDoctor} = require('./doctor');

function planRepairs(doctorReport) {
  const actions = [];
  for (const f of doctorReport.findings) {
    if (!f.autoFixable || f.status === STATUS.PASS) continue;
    if (f.id === 'config:machine') {
      actions.push({id: f.id, action: 'restore_or_rebuild_machine', reason: f.cause, requiresApproval: false});
    } else if (f.id === 'config:preferences') {
      actions.push({id: f.id, action: 'restore_or_reset_preferences', reason: f.cause, requiresApproval: false});
    } else if (f.id === 'skill:manifest') {
      actions.push({id: f.id, action: 'restore_manifest', reason: f.cause, requiresApproval: false});
    } else if (f.id === 'executables:moved') {
      actions.push({id: f.id, action: 'relocate_executables', reason: f.cause, requiresApproval: false});
    } else if (f.id === 'blender:numpy') {
      actions.push({id: f.id, action: 'prepare_blender_numpy', reason: f.cause, requiresApproval: false});
    } else if (f.id === 'engine:deps-cache') {
      actions.push({id: f.id, action: 'rebuild_engine_cache', reason: f.cause, requiresApproval: true});
    } else if (f.id === 'renderer:webgl') {
      actions.push({id: f.id, action: 'switch_renderer_swiftshader', reason: f.cause, requiresApproval: false});
    } else if (f.id === 'recovery:source') {
      actions.push({id: f.id, action: 'rebuild_recovery_store', reason: f.cause, requiresApproval: false});
    } else if (f.id === 'styles:registry') {
      actions.push({
        id: f.id,
        action: 'repair_style_packs',
        reason: f.cause,
        invalidPacks: f.evidence?.invalid || [],
        requiresApproval: false,
      });
    } else if (f.id.startsWith('commands:')) {
      actions.push({
        id: f.id,
        action: 'repair_agent_commands',
        reason: f.cause,
        targetDir: f.evidence?.targetDir,
        requiresApproval: false,
      });
    } else if (f.id.startsWith('skill:')) {
      actions.push({
        id: f.id,
        action: 'repair_skill_files',
        reason: f.cause,
        targetDir: f.evidence?.targetDir,
        corruptFrontmatter: Boolean(f.evidence?.corruptFrontmatter),
        requiresApproval: false,
      });
    }
  }
  return actions;
}

async function runRepair(options = {}) {
  const paths = getPaths(options);
  const env = options.env || process.env;
  const before = await runDoctor(options);
  const planned = planRepairs(before);

  if (options.dryRun) {
    return {
      ok: true,
      dryRun: true,
      beforeStatus: before.overallStatus,
      planned,
      applied: [],
      unfixable: before.findings.filter(f => f.status === STATUS.FAILED && !f.autoFixable),
    };
  }

  const applied = [];
  const failed = [];

  for (const item of planned) {
    try {
      if (item.action === 'restore_or_rebuild_machine') {
        const res = restoreConfigFromBackup(paths, 'machine');
        if (res.restored) {
          applied.push({...item, result: `Restored machine.json from ${res.from}`});
        } else {
          const sys = await detectSystem({env, installDir: paths.studioHome, outputDir: paths.studioHome, offline: options.offline});
          const bench = runMicroBenchmark(sys, env);
          const prof = scoreHardware(sys, bench);
          const executables = Object.fromEntries(
            Object.entries(sys.dependencies)
              .filter(([k]) => k !== 'espeakNg')
              .map(([k, v]) => [k, v.path || null])
          );
          saveMachineConfig(paths, {
            os: sys.os,
            cpu: sys.cpu,
            memory: sys.memory,
            gpu: sys.gpu,
            webgl: sys.webgl,
            recommendedProfile: prof.recommended,
            profile: prof.profile,
            executables,
            cacheDir: paths.cacheDir,
          });
          applied.push({...item, result: 'Regenerated machine.json from fresh system detection.'});
        }
      } else if (item.action === 'restore_or_reset_preferences') {
        const res = restoreConfigFromBackup(paths, 'preferences');
        if (res.restored) {
          applied.push({...item, result: `Restored preferences.json from ${res.from}`});
        } else {
          const defaults = loadDefaults(paths.skillRoot);
          savePreferences(paths, {
            profile: defaults.profile,
            voiceover: defaults.voiceover,
            paths: defaults.paths,
          });
          applied.push({...item, result: 'Reset corrupt preferences.json to safe defaults.'});
        }
      } else if (item.action === 'restore_manifest') {
        const res = restoreConfigFromBackup(paths, 'manifest');
        if (res.restored) applied.push({...item, result: `Restored manifest.json from ${res.from}`});
        else failed.push({...item, error: res.reason});
      } else if (item.action === 'relocate_executables') {
        const sys = await detectSystem({env, installDir: paths.studioHome, outputDir: paths.studioHome, skipWebGL: true, skipInternet: true});
        const existing = loadJsonSafe(paths.machineFile).data || {};
        const updatedExes = {...(existing.executables || {})};
        for (const [k, dep] of Object.entries(sys.dependencies)) {
          if (k === 'espeakNg') continue;
          updatedExes[k] = dep.path || null;
        }
        delete updatedExes.espeakNg;
        saveMachineConfig(paths, {...existing, executables: updatedExes});
        // Also clear stale executable paths from preferences.json if they no longer exist
        const prefsRes = loadJsonSafe(paths.preferencesFile);
        if (prefsRes.exists && prefsRes.valid && prefsRes.data?.paths?.executables) {
          let touched = false;
          const nextPrefs = structuredClone(prefsRes.data);
          for (const [k, p] of Object.entries(nextPrefs.paths.executables)) {
            if (p && !fs.existsSync(p)) {
              nextPrefs.paths.executables[k] = null;
              touched = true;
            }
          }
          if (touched) savePreferences(paths, nextPrefs);
        }
        applied.push({...item, result: 'Rediscovered executable locations and updated machine.json.'});
      } else if (item.action === 'prepare_blender_numpy') {
        const res = resolveBlenderNumpy(before.detection, {env, offline: options.offline});
        if (!res.ok) throw Error(res.error);
        const existing = loadJsonSafe(paths.machineFile).data || {};
        saveMachineConfig(paths, {...existing, extraPy: res.extraPy});
        applied.push({...item, result: `Configured Blender EXTRA_PY=${res.extraPy}`});
      } else if (item.action === 'rebuild_engine_cache') {
        const cfg = resolveRuntimeConfig(options);
        fs.mkdirSync(cfg.paths.cacheDir, {recursive: true});
        const res = prepareEngineCache(paths.skillRoot, cfg.paths.cacheDir, {
          npmPath: before.detection.dependencies.npm?.path || 'npm',
          offline: options.offline,
          env,
          force: true,
          seedNodeModules: options.seedNodeModules,
        });
        if (!res.ok) throw Error(res.error);
        const existing = loadJsonSafe(paths.machineFile).data || {};
        saveMachineConfig(paths, {...existing, engineCache: {lockHash: res.lockHash, dir: res.entryDir}});
        applied.push({...item, result: `Rebuilt isolated engine cache at ${res.entryDir}`});
      } else if (item.action === 'switch_renderer_swiftshader') {
        const existing = loadJsonSafe(paths.machineFile).data || {};
        const nextProfile = {...(existing.profile || before.profile), gl: 'swiftshader', hardwareAcceleration: 'software', concurrency: 1};
        saveMachineConfig(paths, {...existing, profile: nextProfile});
        applied.push({...item, result: 'Switched renderer profile to safe swiftshader fallback (concurrency=1).'});
      } else if (item.action === 'rebuild_recovery_store') {
        const manifestRes = loadJsonSafe(paths.manifestFile);
        const manifest = manifestRes.valid ? manifestRes.data : null;
        const sampleTarget = manifest?.targets?.[0]?.targetDir || '';
        const src = resolveRepairSource(paths, manifest, sampleTarget, {
          source: options.source,
          verifyInstalledSkill,
          safeExtractZip,
        });
        if (!src.ok) throw Error(src.reason);
        try {
          const rec = saveRecoveryStore(paths.studioHome, src.sourceDir, manifest?.version || src.version);
          if (manifest) {
            manifest.recoveryDir = rec.sourceDir;
            writeJsonAtomic(paths.manifestFile, manifest);
          }
          applied.push({...item, result: `Rebuilt verified recovery store from ${src.origin} at ${rec.sourceDir}`});
        } finally {
          if (src.cleanup) src.cleanup();
        }
      } else if (item.action === 'repair_skill_files') {
        const manifestRes = loadJsonSafe(paths.manifestFile);
        const targets = manifestRes.valid && Array.isArray(manifestRes.data?.targets) ? manifestRes.data.targets : [];
        const target = targets.find(t => t.targetDir === item.targetDir);
        if (!target) throw Error(`Target not found in manifest: ${item.targetDir}`);
        const src = resolveRepairSource(paths, manifestRes.data, target.targetDir, {
          source: options.source,
          verifyInstalledSkill,
          safeExtractZip,
        });
        if (!src.ok) throw Error(src.reason);
        try {
          const forceFiles = item.corruptFrontmatter ? ['SKILL.md'] : [];
          const res = installSkillToTarget(src.sourceDir, target, {
            previousFiles: target.files,
            onlyMissing: !options.force,
            forceFiles,
            protectModified: !options.force,
            forceOverwriteModified: Boolean(options.force),
            backupsDir: paths.backupsDir,
          });
          if (!res.ok) throw Error('Skill verification still failed after repair copy.');
          target.files = res.files;
          target.preservedModified = res.preservedModified || [];
          target.updatedAt = new Date().toISOString();
          writeJsonAtomic(paths.manifestFile, manifestRes.data);
          const preservedNote = res.preservedModified?.length
            ? ` (preserved ${res.preservedModified.length} user-modified file(s))`
            : '';
          applied.push({
            ...item,
            result: `Repaired ${res.restoredFiles.length} file(s) at ${target.targetDir} from ${src.origin}${preservedNote}`,
          });
        } finally {
          if (src.cleanup) src.cleanup();
        }
      } else if (item.action === 'repair_style_packs') {
        const repairedIds = [];
        for (const bad of item.invalidPacks || []) {
          const styleId = bad.id || path.basename(bad.dir || '');
          if (!styleId) throw Error('Cannot determine invalid Style Pack ID.');
          repairStylePack(styleId, {...options, force: true});
          repairedIds.push(styleId);
        }
        const manifestRes = loadJsonSafe(paths.manifestFile);
        if (manifestRes.valid && manifestRes.data) {
          syncCommandsForManifest(paths, manifestRes.data, options);
        }
        applied.push({...item, result: `Repaired Style Pack(s): ${repairedIds.join(', ')}`});
      } else if (item.action === 'repair_agent_commands') {
        const manifestRes = loadJsonSafe(paths.manifestFile);
        if (!manifestRes.valid || !manifestRes.data) throw Error('Valid manifest.json required to repair commands.');
        syncCommandsForManifest(paths, manifestRes.data, options);
        applied.push({...item, result: 'Restored missing managed agent command entry points.'});
      }
    } catch (err) {
      failed.push({...item, error: err.message});
    }
  }

  // Re-verify once (never infinite retry)
  const after = await runDoctor(options);
  return {
    ok: failed.length === 0 && after.overallStatus !== STATUS.FAILED,
    dryRun: false,
    beforeStatus: before.overallStatus,
    afterStatus: after.overallStatus,
    planned,
    applied,
    failed,
    unfixable: after.findings.filter(f => [STATUS.FAILED, STATUS.NEEDS_USER_ACTION, STATUS.NOT_INSTALLED].includes(f.status) && !f.autoFixable),
    afterReport: after,
  };
}

module.exports = {
  planRepairs,
  runRepair,
};

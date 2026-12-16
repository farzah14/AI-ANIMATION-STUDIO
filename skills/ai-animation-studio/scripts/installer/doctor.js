'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {STATUS, VERSION} = require('./constants');
const {detectSystem, safeExec, findExecutable} = require('./detect');
const {
  getPaths,
  loadJsonSafe,
  validateMachineConfig,
  validatePreferences,
  inspectSecretsStatus,
  resolveRuntimeConfig,
} = require('./config');
const {verifyEngineCache, engineLockHash, installAdvice} = require('./deps');
const {verifyInstalledSkill} = require('./agents');
const {verifyRecoveryStore, classifyTargetFiles} = require('./recovery');
const {verifyAgentCommands} = require('./commands');
const {loadRegistry} = require('../styles/registry');

function makeFinding({
  id,
  name,
  component,
  status,
  severity = 'info',
  cause = '',
  recommendation = '',
  autoFixable = false,
  requiresApproval = false,
  evidence = null,
}) {
  return {
    id,
    name,
    component,
    status,
    severity,
    cause,
    recommendation,
    autoFixable,
    requiresApproval,
    evidence,
  };
}

function testBlenderGltfExport(blenderPath, extraPy, env = process.env) {
  if (!blenderPath) {
    return {ok: false, skipped: true, reason: 'Blender executable not available'};
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-doc-glb-'));
  const outGlb = path.join(tmpDir, 'probe.glb');
  try {
    const runEnv = {...env};
    if (extraPy) runEnv.EXTRA_PY = extraPy;
    const script = [
      'import os, sys, bpy',
      'if os.environ.get("EXTRA_PY"): sys.path.insert(0, os.environ["EXTRA_PY"])',
      'import numpy',
      'bpy.ops.wm.read_factory_settings(use_empty=True)',
      'bpy.ops.mesh.primitive_cube_add(size=1)',
      `bpy.ops.export_scene.gltf(filepath=${JSON.stringify(outGlb)}, export_format="GLB")`,
      'print("STUDIO_GLB_OK")',
    ].join('\n');
    const r = safeExec(
      blenderPath,
      ['--background', '--factory-startup', '--python-exit-code', '1', '--python-expr', script],
      {env: runEnv, timeout: 30000}
    );
    if (!r.ok || !fs.existsSync(outGlb)) {
      return {ok: false, skipped: false, reason: r.stderr || r.stdout || r.error || 'GLB export failed'};
    }
    const buf = fs.readFileSync(outGlb);
    const validHeader = buf.length >= 20 && buf.toString('ascii', 0, 4) === 'glTF' && buf.readUInt32LE(8) === buf.length;
    if (!validHeader) {
      return {ok: false, skipped: false, reason: 'Exported file is not a valid glTF binary (GLB)'};
    }
    return {ok: true, skipped: false, bytes: buf.length};
  } catch (err) {
    return {ok: false, skipped: false, reason: err.message};
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

function testFfmpegEncode(ffmpegPath, ffprobePath, env = process.env) {
  if (!ffmpegPath) return {ok: false, skipped: true, reason: 'FFmpeg executable not available'};
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-doc-ff-'));
  const outMp4 = path.join(tmpDir, 'probe.mp4');
  try {
    const r = safeExec(
      ffmpegPath,
      [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'color=c=blue:s=160x160:d=0.25:r=24',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=0.25',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-shortest', outMp4,
      ],
      {env, timeout: 15000}
    );
    if (!r.ok || !fs.existsSync(outMp4)) {
      return {ok: false, skipped: false, reason: r.stderr || r.error || 'FFmpeg encode failed'};
    }
    let probed = null;
    if (ffprobePath) {
      const p = safeExec(
        ffprobePath,
        ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', outMp4],
        {env, timeout: 8000}
      );
      if (p.ok) {
        try {
          probed = JSON.parse(p.stdout);
        } catch {
          probed = null;
        }
      }
    }
    const bytes = fs.statSync(outMp4).size;
    return {ok: bytes > 0, skipped: false, bytes, streams: probed?.streams || []};
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

function testPlanningSmoke(skillRoot, nodePath, env = process.env) {
  const studioJs = path.join(skillRoot, 'scripts', 'studio.js');
  const reqFile = path.join(skillRoot, 'example', 'request.json');
  if (!fs.existsSync(studioJs) || !fs.existsSync(reqFile)) {
    return {ok: false, reason: 'Missing studio.js or example/request.json'};
  }
  // Core-only and selective installations need not include the example's Miniature pack.
  const reg = loadRegistry({skillRoot, studioHome: env.STUDIO_HOME});
  const args = reg.defaultStyle ? ['route', 'Bunga mekar'] : ['styles', 'list'];
  const r = safeExec(nodePath || process.execPath, [studioJs, ...args], {env, timeout: 10000});
  if (!r.ok) return {ok: false, reason: r.stderr || r.error || 'studio.js planning failed'};
  try {
    const parsed = JSON.parse(r.stdout);
    if (!reg.defaultStyle) return {ok: Array.isArray(parsed.styles), coreOnly: true};
    return {ok: Array.isArray(parsed.brief?.shots), frames: parsed.brief?.video.frames};
  } catch (err) {
    return {ok: false, reason: `Invalid brief JSON output: ${err.message}`};
  }
}

async function runDoctor(options = {}) {
  const env = options.env || process.env;
  const paths = getPaths(options);
  const runtimeCfg = resolveRuntimeConfig(options);
  const findings = [];

  // 1. Configuration health check
  const machineRes = loadJsonSafe(paths.machineFile);
  const prefsRes = loadJsonSafe(paths.preferencesFile);
  const manifestRes = loadJsonSafe(paths.manifestFile);

  if (machineRes.exists && !machineRes.valid) {
    findings.push(makeFinding({
      id: 'config:machine',
      name: 'Invalid machine configuration',
      component: 'configuration',
      status: STATUS.FAILED,
      severity: 'error',
      cause: `machine.json is corrupt: ${machineRes.error}`,
      recommendation: 'Run repair to restore machine.json from backup or regenerate it.',
      autoFixable: true,
      requiresApproval: false,
      evidence: {file: paths.machineFile, error: machineRes.error},
    }));
  } else if (machineRes.exists) {
    const v = validateMachineConfig(machineRes.data);
    findings.push(makeFinding({
      id: 'config:machine',
      name: 'Machine configuration',
      component: 'configuration',
      status: v.valid ? STATUS.PASS : STATUS.FAILED,
      severity: v.valid ? 'info' : 'error',
      cause: v.valid ? 'machine.json is valid.' : v.errors.join('; '),
      recommendation: v.valid ? '' : 'Run repair to restore or regenerate machine.json.',
      autoFixable: !v.valid,
      evidence: {file: paths.machineFile},
    }));
  } else {
    findings.push(makeFinding({
      id: 'config:machine',
      name: 'Machine configuration',
      component: 'configuration',
      status: STATUS.NOT_INSTALLED,
      severity: 'warning',
      cause: 'machine.json has not been created yet.',
      recommendation: 'Run the Smart Installer to initialize machine configuration.',
      autoFixable: true,
      evidence: {file: paths.machineFile},
    }));
  }

  if (prefsRes.exists && !prefsRes.valid) {
    findings.push(makeFinding({
      id: 'config:preferences',
      name: 'Invalid user preferences',
      component: 'configuration',
      status: STATUS.FAILED,
      severity: 'error',
      cause: `preferences.json is corrupt: ${prefsRes.error}`,
      recommendation: 'Run repair to restore preferences.json from backup or defaults.',
      autoFixable: true,
      requiresApproval: false,
      evidence: {file: paths.preferencesFile, error: prefsRes.error},
    }));
  } else if (prefsRes.exists) {
    const v = validatePreferences(prefsRes.data);
    findings.push(makeFinding({
      id: 'config:preferences',
      name: 'User preferences',
      component: 'configuration',
      status: v.valid ? STATUS.PASS : STATUS.FAILED,
      severity: v.valid ? 'info' : 'error',
      cause: v.valid ? 'preferences.json is valid.' : v.errors.join('; '),
      recommendation: v.valid ? '' : 'Run repair to restore preferences.json.',
      autoFixable: !v.valid,
      evidence: {file: paths.preferencesFile},
    }));
  } else {
    findings.push(makeFinding({
      id: 'config:preferences',
      name: 'User preferences',
      component: 'configuration',
      status: STATUS.OPTIONAL,
      severity: 'info',
      cause: 'Using bundled defaults (no custom preferences.json yet).',
      evidence: {file: paths.preferencesFile},
    }));
  }

  // 2. Check for moved/broken configured executable paths before falling back to PATH
  const configuredExes = runtimeCfg.executables || {};
  const movedKeys = [];
  for (const [key, exePath] of Object.entries(configuredExes)) {
    if (key === 'espeakNg') continue;
    if (exePath && !fs.existsSync(exePath)) {
      movedKeys.push({key, configuredPath: exePath});
    }
  }
  if (movedKeys.length) {
    findings.push(makeFinding({
      id: 'executables:moved',
      name: 'Configured executable path missing',
      component: 'dependencies',
      status: STATUS.WARNING,
      severity: 'warning',
      cause: `Moved or deleted executable reference(s): ${movedKeys.map(m => `${m.key}=${m.configuredPath}`).join(', ')}`,
      recommendation: 'Run repair to rediscover executable locations on this system.',
      autoFixable: true,
      requiresApproval: false,
      evidence: movedKeys,
    }));
  }

  // 3. System detection (ignoring broken configured paths so PATH can be checked honestly)
  const validConfiguredPaths = {};
  for (const [k, v] of Object.entries(configuredExes)) {
    if (v && fs.existsSync(v)) validConfiguredPaths[k] = v;
  }
  const outputDir = options.outputDir || runtimeCfg.paths.outputDir || paths.studioHome;
  const detection = await detectSystem({
    env,
    paths: validConfiguredPaths,
    installDir: paths.studioHome,
    outputDir,
    offline: options.offline,
    skipInternet: options.skipInternet,
  });

  // 4. Dependency checks
  const requiredDeps = ['node', 'npm', 'python', 'blender', 'ffmpeg', 'ffprobe', 'browser'];
  for (const depId of requiredDeps) {
    const dep = detection.dependencies[depId];
    const ok = dep.installed && dep.compatible !== false;
    findings.push(makeFinding({
      id: `dep:${depId}`,
      name: `${dep.label} availability`,
      component: depId,
      status: ok ? STATUS.PASS : (dep.installed ? STATUS.FAILED : STATUS.NOT_INSTALLED),
      severity: ok ? 'info' : 'error',
      cause: ok
        ? `${dep.label} ${dep.version} found at ${dep.path}.`
        : dep.installed
          ? `${dep.label} ${dep.version} is incompatible (minimum ${dep.minVersion}).`
          : `${dep.label} executable was not found on PATH or standard locations.`,
      recommendation: ok ? '' : installAdvice(depId, detection.os.platform),
      autoFixable: false,
      requiresApproval: !ok,
      evidence: {path: dep.path, version: dep.version, minVersion: dep.minVersion},
    }));
  }

  const npx = findExecutable(['npx'], null, env);
  findings.push(makeFinding({
    id: 'dep:npx', name: 'npx availability', component: 'npm',
    status: npx ? STATUS.PASS : STATUS.NOT_INSTALLED, severity: npx ? 'info' : 'error',
    cause: npx || 'npx missing from PATH.', recommendation: npx ? '' : 'Restore npx with npm and run doctor again.',
  }));

  // 5. Blender execution, NumPy, and real GLB export test
  const blenderDep = detection.dependencies.blender;
  if (blenderDep.installed) {
    const cap = detection.blenderCapabilities;
    if (!cap.ok) {
      findings.push(makeFinding({
        id: 'blender:run',
        name: 'Blender headless execution',
        component: 'blender',
        status: STATUS.FAILED,
        severity: 'error',
        cause: `Blender failed headless startup: ${cap.error || 'unknown error'}`,
        recommendation: 'Reinstall Blender from https://www.blender.org/download/ or check executable permissions.',
        autoFixable: false,
        requiresApproval: true,
      }));
    } else {
      const hasExtraPy = Boolean(runtimeCfg.extraPy && fs.existsSync(runtimeCfg.extraPy));
      const numpyReady = cap.hasNumpy || hasExtraPy;
      findings.push(makeFinding({
        id: 'blender:numpy',
        name: 'Blender Python NumPy support',
        component: 'blender',
        status: numpyReady ? STATUS.PASS : STATUS.FAILED,
        severity: numpyReady ? 'info' : 'error',
        cause: cap.hasNumpy
          ? 'Blender bundles NumPy internally.'
          : hasExtraPy
            ? `Using isolated EXTRA_PY NumPy at ${runtimeCfg.extraPy}.`
            : 'Blender does not bundle NumPy and EXTRA_PY is not configured.',
        recommendation: numpyReady ? '' : 'Run repair (requires uv) or configure EXTRA_PY with NumPy matching Blender Python.',
        autoFixable: !numpyReady && Boolean(detection.dependencies.uv?.installed),
        requiresApproval: false,
        evidence: {blenderPython: cap.pythonVersion, hasBundledNumpy: cap.hasNumpy, extraPy: runtimeCfg.extraPy},
      }));

      if (numpyReady && cap.hasGltfExporter) {
        const glbTest = testBlenderGltfExport(blenderDep.path, cap.hasNumpy ? null : runtimeCfg.extraPy, env);
        findings.push(makeFinding({
          id: 'blender:glb-export',
          name: 'Blender GLB export smoke test',
          component: 'blender',
          status: glbTest.ok ? STATUS.PASS : STATUS.FAILED,
          severity: glbTest.ok ? 'info' : 'error',
          cause: glbTest.ok
            ? `Exported valid GLB test cube (${glbTest.bytes} bytes).`
            : `GLB export failed: ${glbTest.reason}`,
          recommendation: glbTest.ok ? '' : 'Verify Blender glTF add-on and NumPy compatibility.',
          autoFixable: false,
          evidence: glbTest,
        }));
      } else {
        findings.push(makeFinding({
          id: 'blender:glb-export',
          name: 'Blender GLB export smoke test',
          component: 'blender',
          status: cap.hasGltfExporter ? STATUS.NOT_TESTED : STATUS.FAILED,
          severity: cap.hasGltfExporter ? 'warning' : 'error',
          cause: 'Skipped because NumPy or glTF exporter is unavailable.',
          recommendation: 'Resolve Blender NumPy/glTF prerequisites first.',
        }));
      }
    }
  } else {
    findings.push(makeFinding({
      id: 'blender:glb-export',
      name: 'Blender GLB export smoke test',
      component: 'blender',
      status: STATUS.NOT_TESTED,
      severity: 'warning',
      cause: 'Blender is not installed.',
    }));
  }

  // 6. Chromium & WebGL check
  const webgl = detection.webgl;
  if (!detection.dependencies.browser.installed) {
    findings.push(makeFinding({
      id: 'renderer:webgl',
      name: 'Chromium WebGL rendering',
      component: 'browser',
      status: STATUS.NOT_TESTED,
      severity: 'error',
      cause: 'No Chromium/Chrome executable found to test WebGL.',
      recommendation: installAdvice('browser', detection.os.platform),
      requiresApproval: true,
    }));
  } else if (webgl.available === true) {
    const profileMismatch = runtimeCfg.profile.gl === 'angle' && webgl.hardwareAcceleration === false;
    findings.push(makeFinding({
      id: 'renderer:webgl',
      name: 'Chromium WebGL rendering',
      component: 'browser',
      status: profileMismatch ? STATUS.WARNING : STATUS.PASS,
      severity: profileMismatch ? 'warning' : 'info',
      cause: profileMismatch
        ? `Profile uses ANGLE hardware renderer, but only software WebGL (${webgl.renderer}) succeeded.`
        : `WebGL available (${webgl.renderer}, hwAccel=${webgl.hardwareAcceleration}).`,
      recommendation: profileMismatch ? 'Run repair to switch render profile to safe swiftshader fallback.' : '',
      autoFixable: profileMismatch,
      evidence: webgl,
    }));
  } else {
    findings.push(makeFinding({
      id: 'renderer:webgl',
      name: 'Chromium WebGL rendering',
      component: 'browser',
      status: STATUS.FAILED,
      severity: 'error',
      cause: webgl.note || 'WebGL context could not be created in headless Chromium.',
      recommendation: 'Check GPU drivers or install Chromium with SwiftShader support.',
      autoFixable: false,
      requiresApproval: true,
      evidence: webgl,
    }));
  }

  // 7. FFmpeg encoding smoke test
  const ffTest = testFfmpegEncode(detection.dependencies.ffmpeg.path, detection.dependencies.ffprobe.path, env);
  findings.push(makeFinding({
    id: 'ffmpeg:encode',
    name: 'FFmpeg H.264/AAC encoding test',
    component: 'ffmpeg',
    status: ffTest.skipped ? STATUS.NOT_TESTED : (ffTest.ok ? STATUS.PASS : STATUS.FAILED),
    severity: ffTest.ok ? 'info' : 'error',
    cause: ffTest.ok
      ? `Encoded synthetic MP4 successfully (${ffTest.bytes} bytes).`
      : `FFmpeg encoding check failed: ${ffTest.reason}`,
    recommendation: ffTest.ok ? '' : 'Install a full FFmpeg build with libx264 and aac encoders.',
    evidence: ffTest,
  }));

  // 8. Directory permissions & storage
  const outPerm = detection.permissions.output;
  findings.push(makeFinding({
    id: 'fs:output-writable',
    name: 'Output directory write access',
    component: 'filesystem',
    status: outPerm.writable ? STATUS.PASS : STATUS.FAILED,
    severity: outPerm.writable ? 'info' : 'error',
    cause: outPerm.writable
      ? `Writable: ${outPerm.checkedPath}`
      : `Cannot write to ${outPerm.checkedPath}: ${outPerm.reason}`,
    recommendation: outPerm.writable ? '' : 'Choose a writable output folder or fix folder permissions.',
    evidence: outPerm,
  }));

  const freeGb = detection.storage.output.freeGb;
  const storageStatus = freeGb === 'UNKNOWN'
    ? STATUS.UNKNOWN
    : freeGb < 1
      ? STATUS.FAILED
      : freeGb < 3
        ? STATUS.WARNING
        : STATUS.PASS;
  findings.push(makeFinding({
    id: 'fs:storage',
    name: 'Available disk space',
    component: 'storage',
    status: storageStatus,
    severity: storageStatus === STATUS.FAILED ? 'error' : storageStatus === STATUS.WARNING ? 'warning' : 'info',
    cause: freeGb === 'UNKNOWN' ? 'Could not measure free disk space.' : `${freeGb} GiB available on target drive.`,
    recommendation: storageStatus === STATUS.PASS ? '' : 'Free at least 3 GiB for engine cache and rendered videos.',
    evidence: detection.storage.output,
  }));

  // 9. Isolated engine dependency cache
  const lockHash = engineLockHash(paths.skillRoot);
  const cacheEntry = path.join(runtimeCfg.paths.cacheDir, 'engine-deps', lockHash);
  const cacheCheck = verifyEngineCache(cacheEntry, lockHash);
  findings.push(makeFinding({
    id: 'engine:deps-cache',
    name: 'Isolated Animation Engine dependencies',
    component: 'engine',
    status: cacheCheck.ready ? STATUS.PASS : (cacheCheck.interrupted || cacheCheck.corrupt ? STATUS.FAILED : STATUS.NOT_INSTALLED),
    severity: cacheCheck.ready ? 'info' : (cacheCheck.interrupted || cacheCheck.corrupt ? 'error' : 'warning'),
    cause: cacheCheck.ready ? `Verified engine cache (${lockHash}) at ${cacheEntry}.` : cacheCheck.reason,
    recommendation: cacheCheck.ready ? '' : 'Run install or repair to build the isolated engine dependency cache.',
    autoFixable: !cacheCheck.ready,
    requiresApproval: !cacheCheck.ready,
    evidence: {lockHash, cacheEntry, ...cacheCheck},
  }));

  // 10. Voiceover readiness & secrets safety
  const vp = options.voiceProvider || runtimeCfg.voiceover.defaultProvider || 'silent';
  const secretsInfo = inspectSecretsStatus(paths, env);
  let voStatus = STATUS.PASS;
  let voCause = 'Silent mode selected (no external voiceover dependency required).';
  let voRec = '';
  if (vp === 'local') {
    voStatus = detection.dependencies.espeakNg.installed ? STATUS.PASS : STATUS.NOT_INSTALLED;
    voCause = detection.dependencies.espeakNg.installed
      ? `Offline eSpeak NG library available (${detection.dependencies.espeakNg.path}).`
      : 'Local voiceover selected, but libespeak-ng is not installed.';
    voRec = detection.dependencies.espeakNg.installed ? '' : installAdvice('espeakNg', detection.os.platform);
  } else if (vp === 'edge') {
    const uvOk = detection.dependencies.uv.installed;
    const netOk = detection.internet.available !== false;
    voStatus = uvOk && netOk ? STATUS.WARNING : STATUS.NEEDS_USER_ACTION;
    voCause = !uvOk
      ? 'Edge TTS requires uv to run edge-tts==7.4.2.'
      : !netOk
        ? 'Edge TTS requires internet access (currently offline).'
        : 'Edge TTS requires explicit --allow-edge for each draft. Verify usage rights separately.';
    voRec = !uvOk ? installAdvice('uv', detection.os.platform) : '';
  } else if (vp === 'recorded') {
    voStatus = STATUS.PASS;
    voCause = 'User-supplied WAV + JSON alignment mode requires no external TTS dependency.';
  }
  findings.push(makeFinding({
    id: 'voiceover:readiness',
    name: `Voiceover provider (${vp})`,
    component: 'voiceover',
    status: voStatus,
    severity: voStatus === STATUS.PASS ? 'info' : 'warning',
    cause: voCause,
    recommendation: voRec,
    evidence: {provider: vp, secrets: secretsInfo},
  }));

  // 11. Installed Skill verification (from manifest) & durable recovery store
  if (manifestRes.exists && manifestRes.valid && Array.isArray(manifestRes.data?.targets) && manifestRes.data.targets.length) {
    const recCheck = verifyRecoveryStore(paths.studioHome, manifestRes.data.version);
    findings.push(makeFinding({
      id: 'recovery:source',
      name: 'Durable repair recovery store',
      component: 'recovery',
      status: recCheck.valid ? STATUS.PASS : STATUS.WARNING,
      severity: recCheck.valid ? 'info' : 'warning',
      cause: recCheck.valid
        ? `Verified recovery store (${recCheck.version}, ${recCheck.fileCount} files) at ${recCheck.sourceDir}.`
        : recCheck.reason,
      recommendation: recCheck.valid ? '' : 'Run repair with --source <path-or-zip> or reinstall to refresh recovery store.',
      autoFixable: !recCheck.valid,
      requiresApproval: false,
      evidence: recCheck,
    }));

    for (const t of manifestRes.data.targets) {
      const check = verifyInstalledSkill(t.targetDir);
      const ownership = classifyTargetFiles(t.targetDir, t.files || {});
      const missingTracked = ownership.missing;
      const skillOk = check.ok && missingTracked.length === 0;
      const missingAll = [...new Set([...check.missing, ...missingTracked])].sort();
      findings.push(makeFinding({
        id: `skill:${t.agentId}:${t.scope}`,
        name: `Installed skill (${t.agentName || t.agentId})`,
        component: 'skill',
        status: skillOk ? STATUS.PASS : STATUS.FAILED,
        severity: skillOk ? 'info' : 'error',
        cause: skillOk
          ? `Skill verified at ${t.targetDir}.`
          : `Skill installation incomplete at ${t.targetDir}: ${missingAll.join(', ') || check.frontmatter.error}`,
        recommendation: skillOk ? '' : 'Run repair to restore missing skill files from verified recovery store.',
        autoFixable: !skillOk,
        requiresApproval: false,
        evidence: {
          ...check,
          missing: missingAll,
          corruptFrontmatter: !check.frontmatter.valid,
          userModified: ownership.modified.map(m => m.rel),
          userAdded: ownership.userAdded,
        },
      }));
      if (ownership.modified.length > 0) {
        findings.push(makeFinding({
          id: `skill-modified:${t.agentId}:${t.scope}`,
          name: `User-modified distribution files (${t.agentName || t.agentId})`,
          component: 'skill',
          status: STATUS.WARNING,
          severity: 'warning',
          cause: `${ownership.modified.length} distribution file(s) modified by user: ${ownership.modified.map(m => m.rel).join(', ')}`,
          recommendation: 'Preserved automatically during repair, update, and uninstall. Pass --force only if you want to overwrite.',
          autoFixable: false,
          requiresApproval: true,
          evidence: {targetDir: t.targetDir, modified: ownership.modified},
        }));
      }
    }
  } else if (manifestRes.exists && !manifestRes.valid) {
    findings.push(makeFinding({
      id: 'skill:manifest',
      name: 'Installation manifest',
      component: 'skill',
      status: STATUS.FAILED,
      severity: 'error',
      cause: `manifest.json is corrupt: ${manifestRes.error}`,
      recommendation: 'Run repair to restore manifest.json from backup.',
      autoFixable: true,
    }));
  } else {
    findings.push(makeFinding({
      id: 'skill:installed',
      name: 'Installed AI Agent skill',
      component: 'skill',
      status: STATUS.NOT_INSTALLED,
      severity: 'warning',
      cause: 'No installed AI Agent target recorded in manifest yet.',
      recommendation: 'Run install --agent <id> (see matrix) or install --target-dir <folder>.',
      autoFixable: false,
      requiresApproval: true,
    }));
  }

  // 12. Style Pack Registry & Agent Command Entry Points verification
  const recordedTargets = Array.isArray(manifestRes.data?.targets) ? manifestRes.data.targets : [];
  const styleRoot = recordedTargets.find(t => t.targetDir === paths.skillRoot)?.targetDir
    || recordedTargets[0]?.targetDir || paths.skillRoot;
  const reg = loadRegistry({skillRoot: styleRoot, studioHome: paths.studioHome});
  if (reg.invalid.length > 0) {
    findings.push(makeFinding({
      id: 'styles:registry',
      name: 'Style Pack Registry integrity',
      component: 'styles',
      status: STATUS.FAILED,
      severity: 'error',
      cause: `${reg.invalid.length} invalid/corrupt Style Pack(s): ${reg.invalid.map(x => `${x.id || path.basename(x.dir)} (${x.errors[0]})`).join('; ')}`,
      recommendation: 'Run "styles repair <style-id>" or fix/remove invalid packs.',
      autoFixable: true,
      evidence: {invalid: reg.invalid, validCount: reg.styles.length},
    }));
  } else if (reg.enabledStyles.length === 0) {
    findings.push(makeFinding({
      id: 'styles:registry',
      name: 'Style Pack Registry availability',
      component: 'styles',
      status: STATUS.WARNING,
      severity: 'warning',
      cause: `Core Engine installed with 0 active Style Packs (${reg.disabledIds.length} disabled). Not ready for production until a style is installed/enabled.`,
      recommendation: 'Run "styles install clay" or "styles enable <style-id>".',
      autoFixable: false,
      evidence: {installedCount: reg.styles.length, disabledIds: reg.disabledIds},
    }));
  } else {
    findings.push(makeFinding({
      id: 'styles:registry',
      name: 'Style Pack Registry integrity',
      component: 'styles',
      status: STATUS.PASS,
      severity: 'info',
      cause: `${reg.enabledStyles.length}/${reg.styles.length} active Style Packs verified (${reg.loadTimeMs} ms, default=${reg.defaultStyle}).`,
      evidence: {
        loadTimeMs: reg.loadTimeMs,
        defaultStyle: reg.defaultStyle,
        enabledIds: reg.enabledStyles.map(s => s.id),
        disabledIds: reg.disabledIds,
      },
    }));
  }

  if (manifestRes.exists && manifestRes.valid && Array.isArray(manifestRes.data?.targets)) {
    for (const t of manifestRes.data.targets) {
      const cmdCheck = verifyAgentCommands(t, t.targetDir === styleRoot ? reg : loadRegistry({skillRoot:t.targetDir, studioHome:paths.studioHome}));
      if (!cmdCheck.checked) continue;
      findings.push(makeFinding({
        id: `commands:${t.agentId}:${t.scope}`,
        name: `Agent slash commands (${t.agentName || t.agentId})`,
        component: 'commands',
        status: cmdCheck.ok ? STATUS.PASS : STATUS.FAILED,
        severity: cmdCheck.ok ? 'info' : 'error',
        cause: cmdCheck.ok
          ? `${cmdCheck.expectedCount} managed command entry points verified at ${cmdCheck.baseDir}.`
          : `Missing ${cmdCheck.missing.length} command entry point(s): ${cmdCheck.missing.join(', ')}`,
        recommendation: cmdCheck.ok ? '' : 'Run repair to restore missing managed agent command files.',
        autoFixable: !cmdCheck.ok,
        evidence: {...cmdCheck, targetDir: t.targetDir},
      }));
    }
  }

  // 13. Planning CLI smoke test
  const smoke = testPlanningSmoke(styleRoot, detection.dependencies.node.path, {...env, STUDIO_HOME: paths.studioHome});
  findings.push(makeFinding({
    id: 'smoke:planning',
    name: 'Core planning CLI smoke test',
    component: 'core',
    status: smoke.ok ? STATUS.PASS : STATUS.FAILED,
    severity: smoke.ok ? 'info' : 'error',
    cause: smoke.ok ? (smoke.coreOnly ? 'Core CLI lists styles. No active style.' : `studio.js route generated valid plan (${smoke.frames} frames).`) : `Smoke test failed: ${smoke.reason}`,
    recommendation: smoke.ok ? '' : 'Check Node.js 22 runtime and skill file integrity.',
    evidence: smoke,
  }));

  const targets = findings.filter(f => f.id.startsWith('skill:'));
  const targetsValid = targets.length > 0 && targets.every(f => f.status === STATUS.PASS);
  const hasFail = findings.some(f => f.status === STATUS.FAILED || f.severity === 'error');
  const renderReady = !hasFail && cacheCheck.ready && reg.enabledStyles.length > 0 &&
    findings.some(f => f.id === 'blender:glb-export' && f.status === STATUS.PASS);
  const hasWarn = findings.some(f => [STATUS.WARNING, STATUS.NEEDS_USER_ACTION, STATUS.NOT_INSTALLED].includes(f.status));
  const overallStatus = hasFail ? STATUS.FAILED : (hasWarn ? STATUS.WARNING : STATUS.PASS);

  return {
    version: VERSION,
    timestamp: new Date().toISOString(),
    overallStatus, targetsValid, renderReady: targetsValid && renderReady, agentDiscovery: STATUS.NOT_TESTED,
    readyForProduction: targetsValid && renderReady,
    summary: {
      pass: findings.filter(f => f.status === STATUS.PASS).length,
      warning: findings.filter(f => f.status === STATUS.WARNING).length,
      failed: findings.filter(f => f.status === STATUS.FAILED).length,
      notInstalled: findings.filter(f => f.status === STATUS.NOT_INSTALLED).length,
      optional: findings.filter(f => f.status === STATUS.OPTIONAL).length,
      needsUserAction: findings.filter(f => f.status === STATUS.NEEDS_USER_ACTION).length,
      notTested: findings.filter(f => f.status === STATUS.NOT_TESTED).length,
      unknown: findings.filter(f => f.status === STATUS.UNKNOWN).length,
    },
    detection,
    profile: runtimeCfg.profile,
    findings,
  };
}

function formatDoctorReport(report) {
  const lines = [];
  lines.push(`AI ANIMATION STUDIO — System Doctor v${report.version}`);
  lines.push(`Overall Status : ${report.overallStatus}`);
  lines.push(`Targets valid: ${report.targetsValid} | Render ready: ${report.renderReady} | Agent discovery: ${report.agentDiscovery}`);
  lines.push(`Render Profile : ${report.profile.label} (concurrency=${report.profile.concurrency}, gl=${report.profile.gl})`);
  lines.push('');
  for (const f of report.findings) {
    const tag = `[${f.status}]`.padEnd(19);
    lines.push(`${tag} ${f.name} — ${f.cause}`);
    if (f.recommendation) {
      const fixTag = f.autoFixable ? ' (auto-repairable)' : '';
      lines.push(`                    Fix${fixTag}: ${f.recommendation}`);
    }
  }
  return lines.join('\n');
}

module.exports = {
  testBlenderGltfExport,
  testFfmpegEncode,
  testPlanningSmoke,
  runDoctor,
  formatDoctorReport,
};

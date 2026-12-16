'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  VERSION,
  CONFIG_SCHEMA_VERSION,
  PROFILE_PRESETS,
  defaultStudioHome,
  defaultCacheDir,
} = require('./constants');
const {buildCustomProfile} = require('./profile');

const SKILL_ROOT = path.resolve(__dirname, '..', '..');

function getPaths(options = {}) {
  const env = options.env || process.env;
  const studioHome = options.studioHome
    ? path.resolve(options.studioHome)
    : defaultStudioHome(process.platform, env, options.homeDir || os.homedir());
  const cacheDir = options.cacheDir
    ? path.resolve(options.cacheDir)
    : options.studioHome
      ? path.join(studioHome, 'cache')
      : defaultCacheDir(studioHome, process.platform, env, options.homeDir || os.homedir());
  return {
    skillRoot: options.skillRoot ? path.resolve(options.skillRoot) : SKILL_ROOT,
    studioHome,
    cacheDir,
    defaultsFile: path.join(options.skillRoot ? path.resolve(options.skillRoot) : SKILL_ROOT, 'config', 'defaults.json'),
    machineFile: path.join(studioHome, 'machine.json'),
    preferencesFile: path.join(studioHome, 'preferences.json'),
    manifestFile: path.join(studioHome, 'manifest.json'),
    secretsFile: path.join(studioHome, 'secrets.json'),
    backupsDir: path.join(studioHome, 'backups'),
    recoveryDir: path.join(studioHome, 'recovery'),
  };
}

function loadJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return {exists: false, valid: true, data: null, error: null};
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return {exists: true, valid: false, data: null, error: 'Root JSON value must be an object'};
    }
    return {exists: true, valid: true, data, error: null};
  } catch (err) {
    return {exists: true, valid: false, data: null, error: err.message};
  }
}

function readPackageVersion(skillDir) {
  const defaults = loadJsonSafe(path.join(skillDir, 'config', 'defaults.json'));
  if (defaults.valid && defaults.data?.version) return String(defaults.data.version);
  const engine = loadJsonSafe(path.join(skillDir, 'engine', 'package.json'));
  if (engine.valid && engine.data?.version) return String(engine.data.version);
  return '0.0.0';
}

function writeJsonAtomic(filePath, data, mode) {
  fs.mkdirSync(path.dirname(filePath), {recursive: true});
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', mode ? {mode} : undefined);
  fs.renameSync(tmp, filePath);
}

function backupConfigFile(filePath, backupsDir) {
  if (!fs.existsSync(filePath)) return null;
  fs.mkdirSync(backupsDir, {recursive: true});
  const base = path.basename(filePath, '.json');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(backupsDir, `${base}.${stamp}.bak.json`);
  fs.copyFileSync(filePath, dest);
  return dest;
}

function latestBackup(baseName, backupsDir) {
  if (!fs.existsSync(backupsDir)) return null;
  const prefix = `${baseName}.`;
  const files = fs.readdirSync(backupsDir)
    .filter(f => f.startsWith(prefix) && f.endsWith('.bak.json'))
    .sort()
    .reverse();
  for (const file of files) {
    const full = path.join(backupsDir, file);
    const parsed = loadJsonSafe(full);
    if (parsed.valid && parsed.data) return {path: full, data: parsed.data};
  }
  return null;
}

function loadDefaults(skillRoot = SKILL_ROOT) {
  const file = path.join(skillRoot, 'config', 'defaults.json');
  const res = loadJsonSafe(file);
  if (res.valid && res.data) return res.data;
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    product: 'ai-animation-studio',
    version: VERSION,
    profile: {selected: 'auto', custom: {}},
    voiceover: {defaultProvider: 'silent', defaultLanguage: 'id', defaultProfile: 'standard'},
    paths: {projectsDir: null, outputDir: null, cacheDir: null, executables: {}},
    privacy: {telemetry: false, allowExternalServices: false},
  };
}

function validatePreferences(prefs) {
  const errors = [];
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) {
    return {valid: false, errors: ['Preferences must be a JSON object.']};
  }
  if (prefs.schemaVersion !== undefined && (!Number.isInteger(prefs.schemaVersion) || prefs.schemaVersion < 1)) {
    errors.push('Invalid schemaVersion in preferences.json.');
  }
  const sel = prefs.profile?.selected;
  if (sel !== undefined && !['auto', 'low', 'balanced', 'high', 'custom'].includes(sel)) {
    errors.push(`Invalid profile.selected: ${sel}`);
  }
  const vp = prefs.voiceover?.defaultProvider;
  if (vp !== undefined && !['silent', 'local', 'edge', 'recorded'].includes(vp)) {
    errors.push(`Invalid voiceover.defaultProvider: ${vp}`);
  }
  if (prefs.profile?.selected === 'custom' && prefs.profile?.custom) {
    try {
      buildCustomProfile(PROFILE_PRESETS.balanced, prefs.profile.custom);
    } catch (err) {
      errors.push(err.message);
    }
  }
  return {valid: errors.length === 0, errors};
}

function validateMachineConfig(machine) {
  const errors = [];
  if (!machine || typeof machine !== 'object' || Array.isArray(machine)) {
    return {valid: false, errors: ['machine.json must be a JSON object.']};
  }
  if (machine.schemaVersion !== undefined && (!Number.isInteger(machine.schemaVersion) || machine.schemaVersion < 1)) {
    errors.push('Invalid schemaVersion in machine.json.');
  }
  if (machine.recommendedProfile && !['low', 'balanced', 'high'].includes(machine.recommendedProfile)) {
    errors.push(`Invalid recommendedProfile: ${machine.recommendedProfile}`);
  }
  if (machine.profile && typeof machine.profile !== 'object') {
    errors.push('machine.profile must be an object.');
  }
  return {valid: errors.length === 0, errors};
}

function saveMachineConfig(paths, data) {
  backupConfigFile(paths.machineFile, paths.backupsDir);
  const payload = {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    ...data,
  };
  writeJsonAtomic(paths.machineFile, payload);
  return payload;
}

function savePreferences(paths, prefs) {
  const check = validatePreferences(prefs);
  if (!check.valid) throw Error(`Invalid preferences: ${check.errors.join('; ')}`);
  backupConfigFile(paths.preferencesFile, paths.backupsDir);
  const payload = {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    ...prefs,
  };
  writeJsonAtomic(paths.preferencesFile, payload);
  return payload;
}

function saveSecrets(paths, secrets) {
  if (!secrets || typeof secrets !== 'object' || Array.isArray(secrets)) {
    throw Error('Secrets payload must be a plain object.');
  }
  // Never store secrets inside the skill directory or project working directory
  writeJsonAtomic(paths.secretsFile, {schemaVersion: 1, updatedAt: new Date().toISOString(), keys: secrets}, 0o600);
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(paths.secretsFile, 0o600);
    } catch {
      // ignore on filesystems without POSIX perms
    }
  }
}

function inspectSecretsStatus(paths, env = process.env) {
  const envKeys = ['ELEVENLABS_API_KEY', 'OPENAI_API_KEY', 'AZURE_SPEECH_KEY'].filter(k => Boolean(env[k]));
  const stored = loadJsonSafe(paths.secretsFile);
  const storedKeys = stored.valid && stored.data?.keys ? Object.keys(stored.data.keys).filter(k => Boolean(stored.data.keys[k])) : [];
  let permissionsOk = true;
  if (stored.exists && process.platform !== 'win32') {
    try {
      const mode = fs.statSync(paths.secretsFile).mode & 0o777;
      permissionsOk = (mode & 0o077) === 0;
    } catch {
      permissionsOk = false;
    }
  }
  return {
    fileExists: stored.exists,
    fileValid: stored.valid,
    permissionsOk,
    configuredEnvKeys: envKeys,
    configuredStoredKeys: storedKeys,
    note: 'Secret values are never logged or exported.',
  };
}

function restoreConfigFromBackup(paths, name) {
  const fileMap = {
    machine: paths.machineFile,
    preferences: paths.preferencesFile,
    manifest: paths.manifestFile,
  };
  const target = fileMap[name];
  if (!target) throw Error(`Unknown config target: ${name}`);
  const bak = latestBackup(name, paths.backupsDir);
  if (!bak) return {restored: false, reason: `No valid backup found for ${name}.json`};
  writeJsonAtomic(target, bak.data);
  return {restored: true, from: bak.path, target};
}

function resolveRuntimeConfig(options = {}) {
  const paths = getPaths(options);
  const defaults = loadDefaults(paths.skillRoot);
  const machineRes = loadJsonSafe(paths.machineFile);
  const prefsRes = loadJsonSafe(paths.preferencesFile);

  const machine = machineRes.valid && machineRes.data ? machineRes.data : null;
  const prefs = prefsRes.valid && prefsRes.data ? prefsRes.data : null;

  const selectedMode = prefs?.profile?.selected || defaults.profile.selected || 'auto';
  const baseProfile = machine?.profile
    ? {...PROFILE_PRESETS[machine.recommendedProfile || 'balanced'], ...machine.profile}
    : {...PROFILE_PRESETS.balanced};

  let activeProfile;
  if (selectedMode === 'auto') {
    activeProfile = baseProfile;
  } else if (selectedMode === 'custom') {
    try {
      activeProfile = buildCustomProfile(baseProfile, prefs?.profile?.custom || {});
    } catch {
      activeProfile = baseProfile;
    }
  } else if (PROFILE_PRESETS[selectedMode]) {
    activeProfile = {...PROFILE_PRESETS[selectedMode]};
  } else {
    activeProfile = baseProfile;
  }

  const executables = {};
  for (const src of [defaults.paths?.executables, machine?.executables, prefs?.paths?.executables]) {
    if (!src || typeof src !== 'object') continue;
    for (const [k, v] of Object.entries(src)) {
      if (v && typeof v === 'string') executables[k] = v;
      else if (!(k in executables)) executables[k] = null;
    }
  }

  // Environment variables always take highest precedence when explicitly set
  const env = options.env || process.env;
  if (env.STUDIO_BROWSER) executables.browser = env.STUDIO_BROWSER;
  if (env.STUDIO_PYTHON) executables.python = env.STUDIO_PYTHON;
  if (env.STUDIO_BLENDER) executables.blender = env.STUDIO_BLENDER;
  if (env.STUDIO_FFMPEG) executables.ffmpeg = env.STUDIO_FFMPEG;
  if (env.STUDIO_FFPROBE) executables.ffprobe = env.STUDIO_FFPROBE;

  const extraPy = env.EXTRA_PY || machine?.extraPy || null;
  const cacheDir = prefs?.paths?.cacheDir || machine?.cacheDir || paths.cacheDir;

  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    paths: {
      ...paths,
      cacheDir,
      projectsDir: prefs?.paths?.projectsDir || null,
      outputDir: prefs?.paths?.outputDir || null,
    },
    profile: activeProfile,
    executables,
    extraPy,
    engineCache: machine?.engineCache || null,
    voiceover: {
      ...defaults.voiceover,
      ...(prefs?.voiceover || {}),
    },
    configHealth: {
      machineValid: machineRes.valid,
      machineError: machineRes.error,
      preferencesValid: prefsRes.valid,
      preferencesError: prefsRes.error,
    },
  };
}

function toEngineRenderConfig(profile) {
  return {
    profileId: profile.id || 'balanced',
    concurrency: Number(profile.concurrency) || 2,
    previewMaxSide: Number(profile.previewMaxSide) || 360,
    jpegQuality: Number(profile.jpegQuality) || 92,
    shadows: profile.shadows !== false,
    shadowMapSize: Number(profile.shadowMapSize) || 1024,
    antialias: profile.antialias !== false,
    geometryDetail: profile.geometryDetail || 'medium',
    particleScale: typeof profile.particleScale === 'number' ? profile.particleScale : 1,
    gl: profile.gl || 'angle',
  };
}

module.exports = {
  getPaths,
  loadJsonSafe,
  readPackageVersion,
  writeJsonAtomic,
  backupConfigFile,
  latestBackup,
  loadDefaults,
  validatePreferences,
  validateMachineConfig,
  saveMachineConfig,
  savePreferences,
  saveSecrets,
  inspectSecretsStatus,
  restoreConfigFromBackup,
  resolveRuntimeConfig,
  toEngineRenderConfig,
};

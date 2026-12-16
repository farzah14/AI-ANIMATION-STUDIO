'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {STATUS, DEPENDENCY_SPECS} = require('./constants');
const {safeExec} = require('./detect');

const REQUIRED_ENGINE_PACKAGES = [
  'remotion',
  '@remotion/cli',
  '@remotion/three',
  '@react-three/fiber',
  'three',
  'react',
  'react-dom',
  'typescript',
];

const ESTIMATED_DOWNLOAD_MB = {
  enginePackages: 260,
  blenderNumpy: 35,
  edgeTts: 15,
};

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function verifyChecksum(filePath, expectedSha256) {
  if (!expectedSha256 || typeof expectedSha256 !== 'string') {
    return {verified: false, reason: 'No expected checksum provided'};
  }
  const actual = sha256File(filePath);
  const ok = actual.toLowerCase() === expectedSha256.trim().toLowerCase();
  return {verified: ok, actual, expected: expectedSha256.trim().toLowerCase()};
}

function engineLockHash(skillRoot) {
  const lockFile = path.join(skillRoot, 'engine', 'package-lock.json');
  if (!fs.existsSync(lockFile)) throw Error(`Missing lockfile: ${lockFile}`);
  return sha256File(lockFile).slice(0, 12);
}

function engineCachePath(cacheDir, skillRoot) {
  return path.join(cacheDir, 'engine-deps', engineLockHash(skillRoot));
}

function verifyEngineCache(cacheEntryDir, expectedLockHash) {
  const markerPath = path.join(cacheEntryDir, '.installed.json');
  const lockInProgress = path.join(cacheEntryDir, '.installing.lock');
  const nm = path.join(cacheEntryDir, 'node_modules');

  if (fs.existsSync(lockInProgress)) {
    return {ready: false, interrupted: true, reason: 'Previous dependency installation was interrupted.'};
  }
  if (!fs.existsSync(markerPath) || !fs.existsSync(nm)) {
    return {ready: false, interrupted: false, reason: 'Engine dependencies are not yet cached.'};
  }
  try {
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    if (expectedLockHash && marker.lockHash !== expectedLockHash) {
      return {ready: false, interrupted: false, reason: 'Lockfile hash mismatch; cache needs refresh.'};
    }
    const missing = [];
    for (const pkg of REQUIRED_ENGINE_PACKAGES) {
      const pkgJson = path.join(nm, ...pkg.split('/'), 'package.json');
      if (!fs.existsSync(pkgJson)) missing.push(pkg);
    }
    if (missing.length) {
      return {ready: false, corrupt: true, missing, reason: `Corrupt engine cache: missing ${missing.join(', ')}.`};
    }
    return {ready: true, interrupted: false, corrupt: false, marker, nodeModulesPath: nm};
  } catch (err) {
    return {ready: false, corrupt: true, reason: `Corrupt cache marker: ${err.message}`};
  }
}

function installAdvice(depId, platform = process.platform) {
  const spec = DEPENDENCY_SPECS[depId];
  const url = spec?.officialUrl || '';
  const map = {
    node: {
      linux: `Install Node.js 22 LTS from ${url} (or via nvm/fnm in user space).`,
      darwin: `Install Node.js 22 LTS from ${url} or: brew install node@22`,
      win32: `Install Node.js 22 LTS from ${url} or: winget install OpenJS.NodeJS.LTS`,
    },
    npm: {
      linux: `npm is bundled with Node.js 22 (${url}).`,
      darwin: `npm is bundled with Node.js 22 (${url}).`,
      win32: `npm is bundled with Node.js 22 (${url}).`,
    },
    python: {
      linux: `Install Python 3.10+ via your distro package manager (e.g. sudo apt install python3) or ${url}.`,
      darwin: `Install Python 3 from ${url} or: brew install python`,
      win32: `Install Python 3 from ${url} or: winget install Python.Python.3.12`,
    },
    blender: {
      linux: `Download official portable Blender 4+/5+ archive from ${url} (or distro package / snap / flatpak).`,
      darwin: `Download Blender from ${url} or: brew install --cask blender`,
      win32: `Download Blender from ${url} or: winget install BlenderFoundation.Blender`,
    },
    ffmpeg: {
      linux: `Install FFmpeg via your distro (e.g. sudo apt install ffmpeg) or download static build from ${url}.`,
      darwin: `Install FFmpeg via Homebrew: brew install ffmpeg (or ${url}).`,
      win32: `Install FFmpeg via: winget install Gyan.FFmpeg (or ${url}).`,
    },
    ffprobe: {
      linux: `ffprobe is included with FFmpeg (${url}).`,
      darwin: `ffprobe is included with FFmpeg (${url}).`,
      win32: `ffprobe is included with FFmpeg (${url}).`,
    },
    browser: {
      linux: `Install Chromium or Google Chrome (${url}), or let Remotion download Chrome Headless Shell automatically.`,
      darwin: `Install Google Chrome or Chromium (${url}), or let Remotion download Chrome Headless Shell.`,
      win32: `Install Chrome/Edge (${url}), or let Remotion download Chrome Headless Shell.`,
    },
    uv: {
      linux: `Install user-level uv from ${url} (official standalone binary, no root required).`,
      darwin: `Install uv via: brew install uv (or official binary at ${url}).`,
      win32: `Install uv via: winget install astral-sh.uv (or ${url}).`,
    },
    espeakNg: {
      linux: `Optional (offline voiceover): sudo apt install libespeak-ng1 espeak-ng-data`,
      darwin: `Optional (offline voiceover): brew install espeak-ng`,
      win32: `Optional (offline voiceover): install eSpeak NG from ${url}`,
    },
  };
  return map[depId]?.[platform] || `Install ${spec?.label || depId} from ${url}`;
}

function classifyDependencies(detection, options = {}) {
  const voiceProvider = options.voiceProvider || 'silent';
  const needUvForBlender = detection.dependencies?.blender?.installed && detection.blenderCapabilities?.hasNumpy === false;
  const needUvForEdge = voiceProvider === 'edge';

  const items = [];
  for (const [id, spec] of Object.entries(DEPENDENCY_SPECS)) {
    const d = detection.dependencies?.[id] || {installed: false, status: STATUS.UNKNOWN, version: 'UNKNOWN', path: null};
    let effectiveCategory = spec.category;
    let requiredNow = spec.category === 'required_core' || spec.category === 'required_rendering';
    if (id === 'uv' && (needUvForBlender || needUvForEdge)) {
      requiredNow = true;
      effectiveCategory = needUvForBlender ? 'required_rendering' : 'optional_voiceover';
    }
    if (id === 'espeakNg' && voiceProvider === 'local') {
      requiredNow = true;
    }

    let status = d.status;
    if (!d.installed && !requiredNow) status = STATUS.OPTIONAL;
    if (!d.installed && requiredNow) status = STATUS.NOT_INSTALLED;

    items.push({
      id,
      label: spec.label,
      category: effectiveCategory,
      requiredNow,
      installed: Boolean(d.installed),
      compatible: d.compatible,
      version: d.version,
      minVersion: spec.minVersion ? spec.minVersion.join('.') : null,
      path: d.path,
      status,
      license: spec.license,
      officialUrl: spec.officialUrl,
      advice: d.installed && d.compatible !== false ? null : installAdvice(id, detection.os?.platform),
    });
  }

  return items;
}

function planDependencies(detection, options = {}) {
  const {skillRoot, cacheDir, voiceProvider = 'silent', offline = false} = options;
  const classified = classifyDependencies(detection, {voiceProvider});
  const lockHash = engineLockHash(skillRoot);
  const engineEntry = path.join(cacheDir, 'engine-deps', lockHash);
  const engineCheck = verifyEngineCache(engineEntry, lockHash);

  const actions = [];
  let estimatedDownloadMb = 0;
  let requiresInternet = false;

  // Missing system dependencies require user action / approval (never auto-sudo)
  for (const item of classified) {
    if (item.requiredNow && (!item.installed || item.compatible === false)) {
      actions.push({
        id: `system:${item.id}`,
        type: 'user_action_required',
        component: item.label,
        reason: item.installed
          ? `${item.label} ${item.version} is below minimum ${item.minVersion}.`
          : `${item.label} is required for ${item.category === 'required_core' ? 'core planning' : 'rendering'}.`,
        requiresApproval: true,
        autoFixable: false,
        advice: item.advice,
      });
    }
  }

  // Isolated Engine npm packages (user-level, reproducible from lockfile)
  if (engineCheck.ready) {
    actions.push({
      id: 'engine:npm-cache',
      type: 'reuse',
      component: 'Animation Engine npm packages',
      target: engineEntry,
      reason: 'Matching isolated engine dependency cache already verified.',
      requiresApproval: false,
      autoFixable: true,
      estimatedDownloadMb: 0,
    });
  } else {
    const npmCacheExists = fs.existsSync(path.join(cacheDir, 'npm-cache'));
    const dl = offline ? 0 : ESTIMATED_DOWNLOAD_MB.enginePackages;
    estimatedDownloadMb += dl;
    if (!offline && !npmCacheExists) requiresInternet = true;
    actions.push({
      id: 'engine:npm-cache',
      type: engineCheck.interrupted || engineCheck.corrupt ? 'repair_install' : 'install_isolated',
      component: 'Animation Engine npm packages (Remotion, Three.js, React)',
      target: engineEntry,
      reason: engineCheck.reason,
      requiresApproval: true,
      largeDownload: dl >= 100,
      autoFixable: true,
      estimatedDownloadMb: dl,
    });
  }

  // Blender NumPy support if Blender does not bundle NumPy
  if (detection.dependencies?.blender?.installed && detection.blenderCapabilities?.hasNumpy === false) {
    const hasExtraPy = Boolean(options.extraPyPath && fs.existsSync(options.extraPyPath));
    if (hasExtraPy) {
      actions.push({
        id: 'blender:numpy',
        type: 'reuse',
        component: 'Blender NumPy site-packages',
        target: options.extraPyPath,
        reason: 'Configured EXTRA_PY path already exists.',
        requiresApproval: false,
        autoFixable: true,
        estimatedDownloadMb: 0,
      });
    } else if (detection.dependencies?.uv?.installed) {
      estimatedDownloadMb += offline ? 0 : ESTIMATED_DOWNLOAD_MB.blenderNumpy;
      actions.push({
        id: 'blender:numpy',
        type: 'prepare_isolated',
        component: 'Blender NumPy bridge (via isolated uv cache)',
        reason: 'Detected Blender does not bundle NumPy; glTF export requires NumPy.',
        requiresApproval: false,
        autoFixable: true,
        estimatedDownloadMb: offline ? 0 : ESTIMATED_DOWNLOAD_MB.blenderNumpy,
      });
    } else {
      actions.push({
        id: 'blender:numpy',
        type: 'user_action_required',
        component: 'Blender NumPy bridge',
        reason: 'Blender lacks bundled NumPy and uv is not installed.',
        requiresApproval: true,
        autoFixable: false,
        advice: installAdvice('uv', detection.os?.platform),
      });
    }
  }

  // Optional Voiceover preparation (only if selected)
  if (voiceProvider === 'edge') {
    estimatedDownloadMb += offline ? 0 : ESTIMATED_DOWNLOAD_MB.edgeTts;
    requiresInternet = true;
    actions.push({
      id: 'voiceover:edge',
      type: detection.dependencies?.uv?.installed ? 'prepare_isolated' : 'user_action_required',
      component: 'Edge TTS (edge-tts==7.4.2 via uv)',
      reason: 'Selected voiceover provider is Edge (online draft; verify commercial rights separately).',
      requiresApproval: true,
      autoFixable: Boolean(detection.dependencies?.uv?.installed),
      estimatedDownloadMb: offline ? 0 : ESTIMATED_DOWNLOAD_MB.edgeTts,
      advice: detection.dependencies?.uv?.installed ? null : installAdvice('uv', detection.os?.platform),
    });
  } else if (voiceProvider === 'local' && !detection.dependencies?.espeakNg?.installed) {
    actions.push({
      id: 'voiceover:local',
      type: 'user_action_required',
      component: 'eSpeak NG (libespeak-ng)',
      reason: 'Selected offline voiceover provider requires system libespeak-ng library.',
      requiresApproval: true,
      autoFixable: false,
      advice: installAdvice('espeakNg', detection.os?.platform),
    });
  }

  return {
    lockHash,
    engineCacheDir: engineEntry,
    engineCacheStatus: engineCheck,
    classified,
    actions,
    estimatedDownloadMb,
    estimatedStorageMb: engineCheck.ready ? 50 : 480,
    requiresInternet,
  };
}

function prepareEngineCache(skillRoot, cacheDir, options = {}) {
  const {npmPath = 'npm', offline = false, env = process.env, force = false, seedNodeModules = null} = options;
  const lockHash = engineLockHash(skillRoot);
  const entryDir = path.join(cacheDir, 'engine-deps', lockHash);
  const npmCacheDir = path.join(cacheDir, 'npm-cache');
  const current = verifyEngineCache(entryDir, lockHash);

  if (current.ready && !force) {
    return {ok: true, reused: true, entryDir, nodeModulesPath: current.nodeModulesPath, lockHash};
  }

  if (options.dryRun) {
    return {ok: true, dryRun: true, reused: false, entryDir, lockHash};
  }

  fs.mkdirSync(entryDir, {recursive: true});
  fs.mkdirSync(npmCacheDir, {recursive: true});

  const lockInProgress = path.join(entryDir, '.installing.lock');
  const markerPath = path.join(entryDir, '.installed.json');

  // Recover cleanly from interrupted or corrupt prior runs
  if (fs.existsSync(lockInProgress) || current.corrupt || force) {
    fs.rmSync(path.join(entryDir, 'node_modules'), {recursive: true, force: true});
    fs.rmSync(markerPath, {force: true});
  }

  fs.writeFileSync(lockInProgress, JSON.stringify({startedAt: new Date().toISOString(), pid: process.pid}));

  try {
    fs.copyFileSync(path.join(skillRoot, 'engine', 'package.json'), path.join(entryDir, 'package.json'));
    fs.copyFileSync(path.join(skillRoot, 'engine', 'package-lock.json'), path.join(entryDir, 'package-lock.json'));

    // If a verified local seed node_modules is provided (e.g. offline bundle or pre-warmed store), copy it safely
    if (seedNodeModules && fs.existsSync(seedNodeModules)) {
      copyEngineModules(seedNodeModules, path.join(entryDir, 'node_modules'));
    } else {
      const args = ['ci', '--no-audit', '--no-fund'];
      if (offline) {
        args.push('--offline', '--cache', npmCacheDir);
      } else {
        args.push('--prefer-offline', '--fetch-retries=3', '--fetch-retry-mintimeout=2000');
      }

      const res = safeExec(npmPath, args, {cwd: entryDir, env, timeout: 600000});
      if (!res.ok) {
        throw Error(
          offline
            ? `Offline npm ci failed (required packages not in local cache): ${res.stderr || res.error}`
            : `npm ci failed: ${res.stderr || res.error}`
        );
      }
    }

    // Remove progress lock before writing verified marker
    fs.rmSync(lockInProgress, {force: true});
    fs.writeFileSync(
      markerPath,
      JSON.stringify({
        lockHash,
        installedAt: new Date().toISOString(),
        packages: REQUIRED_ENGINE_PACKAGES,
      }, null, 2)
    );

    const verified = verifyEngineCache(entryDir, lockHash);
    if (!verified.ready) {
      throw Error(`Post-install engine verification failed: ${verified.reason}`);
    }
    return {ok: true, reused: false, entryDir, nodeModulesPath: verified.nodeModulesPath, lockHash};
  } catch (err) {
    // Keep failure clean and never leave a half-installed cache marked valid
    fs.rmSync(markerPath, {force: true});
    return {ok: false, reused: false, entryDir, lockHash, error: err.message};
  }
}

function resolveBlenderNumpy(detection, options = {}) {
  const env = options.env || process.env;
  if (detection.blenderCapabilities?.hasNumpy === true) {
    return {ok: true, needed: false, extraPy: null, source: 'blender-bundled'};
  }
  if (options.extraPyPath && fs.existsSync(options.extraPyPath)) {
    return {ok: true, needed: true, extraPy: path.resolve(options.extraPyPath), source: 'configured'};
  }
  if (env.EXTRA_PY && fs.existsSync(env.EXTRA_PY)) {
    return {ok: true, needed: true, extraPy: path.resolve(env.EXTRA_PY), source: 'env'};
  }
  const uvPath = detection.dependencies?.uv?.path;
  if (!uvPath) {
    return {ok: false, needed: true, extraPy: null, error: 'Blender lacks NumPy and uv is unavailable.'};
  }
  if (options.dryRun) {
    return {ok: true, dryRun: true, needed: true, extraPy: null, source: 'uv-planned'};
  }
  const pyExe = options.pythonPath || detection.dependencies?.python?.path || 'python3';
  const args = ['run', '--no-project', '--python', pyExe];
  if (options.offline) args.push('--offline');
  args.push('--with', 'numpy', 'python', '-c', 'import numpy,os;print(os.path.dirname(os.path.dirname(numpy.__file__)))');
  const r = safeExec(uvPath, args, {env, timeout: 120000});
  if (!r.ok || !r.stdout) {
    return {ok: false, needed: true, extraPy: null, error: r.stderr || r.error || 'Failed to resolve NumPy via uv'};
  }
  const siteDir = r.stdout.split(/\r?\n/).pop().trim();
  if (!fs.existsSync(siteDir)) {
    return {ok: false, needed: true, extraPy: null, error: `Resolved NumPy path does not exist: ${siteDir}`};
  }
  return {ok: true, needed: true, extraPy: siteDir, source: 'uv-isolated'};
}

function directorySizeBytes(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return 0;
  let total = 0;
  const stack = [dirPath];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, {withFileTypes: true});
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) stack.push(full);
      else if (ent.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          // ignore transient files
        }
      }
    }
  }
  return total;
}

// Preserve npm's relative .bin links so executables resolve inside the copy.
function copyEngineModules(source, destination) {
  fs.cpSync(source, destination, {
    recursive: true, dereference: false, verbatimSymlinks: true,
    filter: file => file !== path.join(source, '.cache'),
  });
}

function cleanSafeCache(cacheDir, options = {}) {
  const targets = [
    path.join(cacheDir, 'npm-cache'),
    path.join(cacheDir, 'tmp'),
  ];
  const removed = [];
  let freedBytes = 0;
  for (const t of targets) {
    if (!fs.existsSync(t)) continue;
    const size = directorySizeBytes(t);
    if (!options.dryRun) fs.rmSync(t, {recursive: true, force: true});
    removed.push(t);
    freedBytes += size;
  }
  return {removed, freedBytes, freedMb: Number((freedBytes / (1024 ** 2)).toFixed(2))};
}

module.exports = {
  copyEngineModules,
  REQUIRED_ENGINE_PACKAGES,
  sha256File,
  verifyChecksum,
  engineLockHash,
  engineCachePath,
  verifyEngineCache,
  installAdvice,
  classifyDependencies,
  planDependencies,
  prepareEngineCache,
  resolveBlenderNumpy,
  directorySizeBytes,
  cleanSafeCache,
};

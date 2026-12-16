'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dns = require('node:dns');
const {spawnSync} = require('node:child_process');
const {
  DEPENDENCY_SPECS,
  STATUS,
  parseSemver,
  compareSemver,
  formatVersion,
} = require('./constants');

function safeExec(command, args = [], opts = {}) {
  if (!command || typeof command !== 'string') {
    return {ok: false, status: null, stdout: '', stderr: 'Missing command', error: 'ENOENT'};
  }
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: opts.timeout ?? 12000,
    env: opts.env ?? process.env,
    cwd: opts.cwd,
    windowsHide: true,
    shell: false,
    maxBuffer: opts.maxBuffer ?? 2 * 1024 * 1024,
  });
  return {
    ok: !result.error && result.status === 0,
    status: result.status,
    stdout: (result.stdout || '').trim(),
    stderr: (result.stderr || '').trim(),
    error: result.error ? result.error.code || result.error.message : null,
  };
}

function findExecutable(names, customPath, env = process.env, extraCandidates = []) {
  const candidates = [];
  if (customPath && typeof customPath === 'string' && customPath.trim()) {
    candidates.push(path.resolve(customPath.trim()));
  }
  const pathDirs = (env.PATH || '').split(path.delimiter).filter(Boolean);
  const isWin = process.platform === 'win32';
  const exts = isWin ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean) : [''];

  for (const name of names) {
    if (path.isAbsolute(name)) {
      candidates.push(name);
      continue;
    }
    for (const dir of pathDirs) {
      for (const ext of exts) {
        const file = isWin && ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? name + ext : name;
        candidates.push(path.join(dir, file));
      }
    }
  }
  for (const extra of extraCandidates) {
    if (extra) candidates.push(extra);
  }

  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      const stat = fs.statSync(candidate);
      if (!stat.isFile()) continue;
      if (!isWin) fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // keep searching
    }
  }
  return null;
}

function detectOS() {
  const platform = process.platform;
  const release = os.release();
  let name = os.type();
  let prettyVersion = release;

  if (platform === 'linux') {
    try {
      const content = fs.readFileSync('/etc/os-release', 'utf8');
      const m = content.match(/^PRETTY_NAME=(?:"([^"]+)"|([^\n]+))/m);
      if (m) prettyVersion = (m[1] || m[2]).trim();
      name = 'Linux';
    } catch {
      prettyVersion = release || 'UNKNOWN';
    }
  } else if (platform === 'darwin') {
    name = 'macOS';
    const r = safeExec('sw_vers', ['-productVersion'], {timeout: 3000});
    prettyVersion = r.ok && r.stdout ? `macOS ${r.stdout}` : `macOS (${release})`;
  } else if (platform === 'win32') {
    name = 'Windows';
    prettyVersion = typeof os.version === 'function' ? os.version() : `Windows ${release}`;
  }

  return {
    platform,
    name,
    release: release || 'UNKNOWN',
    version: prettyVersion || 'UNKNOWN',
    arch: os.arch() || 'UNKNOWN',
  };
}

function detectCPU() {
  const cpus = os.cpus() || [];
  const logicalCores = cpus.length || 'UNKNOWN';
  const model = cpus[0]?.model?.trim() || 'UNKNOWN';
  let physicalCores = 'UNKNOWN';

  if (process.platform === 'linux') {
    try {
      const info = fs.readFileSync('/proc/cpuinfo', 'utf8');
      const pairs = new Set();
      let phys = null;
      let core = null;
      for (const line of info.split('\n')) {
        if (line.startsWith('physical id')) phys = line.split(':')[1]?.trim();
        else if (line.startsWith('core id')) core = line.split(':')[1]?.trim();
        else if (!line.trim()) {
          if (phys !== null && core !== null) pairs.add(`${phys}:${core}`);
          phys = null;
          core = null;
        }
      }
      if (pairs.size > 0) physicalCores = pairs.size;
    } catch {
      // fallback to lscpu
    }
    if (physicalCores === 'UNKNOWN') {
      const r = safeExec('lscpu', ['-p=CORE,SOCKET'], {timeout: 3000});
      if (r.ok) {
        const set = new Set(r.stdout.split('\n').filter(l => l && !l.startsWith('#')));
        if (set.size > 0) physicalCores = set.size;
      }
    }
  } else if (process.platform === 'darwin') {
    const r = safeExec('sysctl', ['-n', 'hw.physicalcpu'], {timeout: 3000});
    if (r.ok && /^\d+$/.test(r.stdout)) physicalCores = Number(r.stdout);
  } else if (process.platform === 'win32') {
    const r = safeExec('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Processor | Measure-Object -Property NumberOfCores -Sum).Sum'], {timeout: 4000});
    if (r.ok && /^\d+$/.test(r.stdout)) physicalCores = Number(r.stdout);
  }

  return {
    arch: os.arch() || 'UNKNOWN',
    model,
    logicalCores,
    physicalCores,
  };
}

function detectMemory() {
  const totalBytes = os.totalmem();
  let availableBytes = os.freemem();

  if (process.platform === 'linux') {
    try {
      const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
      const m = meminfo.match(/^MemAvailable:\s+(\d+)\s+kB/m);
      if (m) availableBytes = Number(m[1]) * 1024;
    } catch {
      // fallback to os.freemem
    }
  }

  return {
    totalBytes,
    availableBytes,
    totalGb: Number((totalBytes / (1024 ** 3)).toFixed(2)),
    availableGb: Number((availableBytes / (1024 ** 3)).toFixed(2)),
  };
}

function nearestExistingDir(targetPath) {
  let current = path.resolve(targetPath);
  for (let i = 0; i < 64; i++) {
    if (fs.existsSync(current)) {
      try {
        return fs.statSync(current).isDirectory() ? current : path.dirname(current);
      } catch {
        return path.dirname(current);
      }
    }
    const parent = path.dirname(current);
    if (parent === current) return current;
    current = parent;
  }
  return current;
}

function detectStorage(targetPath) {
  try {
    const probe = nearestExistingDir(targetPath);
    if (typeof fs.statfsSync === 'function') {
      const stat = fs.statfsSync(probe);
      const freeBytes = Number(stat.bavail) * Number(stat.bsize);
      const totalBytes = Number(stat.blocks) * Number(stat.bsize);
      return {
        path: probe,
        freeBytes,
        totalBytes,
        freeGb: Number((freeBytes / (1024 ** 3)).toFixed(2)),
        totalGb: Number((totalBytes / (1024 ** 3)).toFixed(2)),
      };
    }
  } catch {
    // ignore
  }
  return {path: targetPath, freeBytes: 'UNKNOWN', totalBytes: 'UNKNOWN', freeGb: 'UNKNOWN', totalGb: 'UNKNOWN'};
}

function checkDirectoryAccess(targetPath) {
  const resolved = path.resolve(targetPath);
  const exists = fs.existsSync(resolved);
  const probe = exists ? resolved : nearestExistingDir(resolved);
  try {
    fs.accessSync(probe, fs.constants.R_OK | fs.constants.W_OK);
    // Double-check actual write permission on Linux/macOS/Windows when not root
    const testFile = path.join(probe, `.studio-perm-${process.pid}-${Date.now()}.tmp`);
    try {
      fs.writeFileSync(testFile, 'ok');
      fs.unlinkSync(testFile);
      return {path: resolved, checkedPath: probe, exists, writable: true, reason: null};
    } catch (err) {
      return {path: resolved, checkedPath: probe, exists, writable: false, reason: err.code || err.message};
    }
  } catch (err) {
    return {path: resolved, checkedPath: probe, exists, writable: false, reason: err.code || err.message};
  }
}

function classifyGpuKind(name) {
  if (!name || name === 'UNKNOWN') return 'UNKNOWN';
  const low = name.toLowerCase();
  if (/nvidia|geforce|rtx|gtx|quadro|tesla|radeon rx|radeon pro|arc a\d|firepro/.test(low)) {
    return 'dedicated';
  }
  if (/intel.*(hd|uhd|iris|xe|integrated)|apple m\d|amd radeon\(tm\) graphics|vega \d|llvmpipe|swiftshader|basic render|microsoft basic/.test(low)) {
    return 'integrated';
  }
  return 'UNKNOWN';
}

function detectGPU() {
  const devices = [];
  if (process.platform === 'linux') {
    const r = safeExec('lspci', [], {timeout: 4000});
    if (r.ok && r.stdout) {
      for (const line of r.stdout.split('\n')) {
        if (/VGA compatible controller|3D controller|Display controller/i.test(line)) {
          const desc = line.replace(/^[0-9a-f:.]+\s+[^:]+:\s*/i, '').trim();
          devices.push({name: desc, type: classifyGpuKind(desc)});
        }
      }
    }
  } else if (process.platform === 'darwin') {
    const r = safeExec('system_profiler', ['SPDisplaysDataType', '-json'], {timeout: 5000});
    if (r.ok && r.stdout) {
      try {
        const data = JSON.parse(r.stdout);
        for (const item of data.SPDisplaysDataType || []) {
          const desc = item.sppci_model || item._name || 'UNKNOWN';
          devices.push({name: desc, type: classifyGpuKind(desc)});
        }
      } catch {
        // ignore parse errors
      }
    }
  } else if (process.platform === 'win32') {
    const r = safeExec('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name'], {timeout: 5000});
    if (r.ok && r.stdout) {
      for (const line of r.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
        devices.push({name: line, type: classifyGpuKind(line)});
      }
    }
  }

  if (!devices.length) {
    return {detected: false, primary: 'UNKNOWN', type: 'UNKNOWN', devices: []};
  }
  const preferred = devices.find(d => d.type === 'dedicated') || devices[0];
  return {
    detected: true,
    primary: preferred.name,
    type: preferred.type,
    devices,
  };
}

function detectWebGL(browserPath, env = process.env) {
  if (!browserPath) {
    return {
      available: 'UNKNOWN',
      hardwareAcceleration: 'UNKNOWN',
      renderer: 'UNKNOWN',
      backend: 'UNKNOWN',
      note: 'No browser executable available to probe WebGL.',
    };
  }
  const html = 'data:text/html,' + encodeURIComponent(
    '<script>try{var c=document.createElement("canvas");var g=c.getContext("webgl2")||c.getContext("webgl");'
    + 'if(!g){document.title="WEBGL_NONE";}else{var e=g.getExtension("WEBGL_debug_renderer_info");'
    + 'var r=e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):g.getParameter(g.RENDERER);'
    + 'document.title="WEBGL_OK|"+r;}}catch(err){document.title="WEBGL_ERR|"+err.message;}</script>'
  );
  const attempts = [
    {backend: 'angle', args: ['--headless=new', '--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist', '--dump-dom', html]},
    {backend: 'swiftshader', args: ['--headless=new', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--dump-dom', html]},
  ];
  for (const attempt of attempts) {
    const res = safeExec(browserPath, attempt.args, {timeout: 12000, env});
    const combined = `${res.stdout}\n${res.stderr}`;
    const m = combined.match(/<title>(WEBGL_OK\|[^<]*|WEBGL_NONE|WEBGL_ERR\|[^<]*)<\/title>/i);
    if (m && m[1].startsWith('WEBGL_OK|')) {
      const renderer = m[1].slice('WEBGL_OK|'.length).trim() || 'UNKNOWN';
      const isSoftware = /swiftshader|llvmpipe|software|basic render|warp/i.test(renderer);
      return {
        available: true,
        hardwareAcceleration: !isSoftware,
        renderer,
        backend: isSoftware ? 'swiftshader' : attempt.backend,
        note: isSoftware ? 'Software WebGL detected (works reliably, slower than hardware GPU).' : 'Hardware-accelerated WebGL available.',
      };
    }
  }
  return {
    available: false,
    hardwareAcceleration: false,
    renderer: 'UNKNOWN',
    backend: 'UNKNOWN',
    note: 'Headless WebGL probe did not return a valid WebGL context.',
  };
}

function detectInternet(opts = {}) {
  if (opts.offline || process.env.STUDIO_OFFLINE === '1') {
    return Promise.resolve({available: false, checked: false, reason: 'Offline mode requested'});
  }
  return new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({available: false, checked: true, reason: 'DNS timeout'});
      }
    }, opts.timeout ?? 2500);
    dns.lookup('registry.npmjs.org', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) resolve({available: false, checked: true, reason: err.code || err.message});
      else resolve({available: true, checked: true, reason: null});
    });
  });
}

function platformCandidates(dep) {
  if (process.platform === 'darwin') {
    if (dep === 'blender') return ['/Applications/Blender.app/Contents/MacOS/Blender'];
    if (dep === 'browser') return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
  } else if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    if (dep === 'blender') return [
      path.join(pf, 'Blender Foundation', 'Blender 5.0', 'blender.exe'),
      path.join(pf, 'Blender Foundation', 'Blender 4.4', 'blender.exe'),
      path.join(pf, 'Blender Foundation', 'Blender 4.3', 'blender.exe'),
      path.join(pf, 'Blender Foundation', 'Blender 4.2', 'blender.exe'),
    ];
    if (dep === 'browser') return [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
  }
  return [];
}

function evaluateVersion(depKey, rawVersion) {
  const spec = DEPENDENCY_SPECS[depKey];
  const parsed = parseSemver(rawVersion);
  if (!parsed) {
    return {version: rawVersion || 'UNKNOWN', parsed: null, compatible: 'UNKNOWN'};
  }
  if (!spec?.minVersion) {
    return {version: formatVersion(parsed), parsed, compatible: true};
  }
  const cmp = compareSemver(parsed, spec.minVersion);
  return {
    version: formatVersion(parsed),
    parsed,
    minVersion: formatVersion(spec.minVersion),
    compatible: cmp >= 0,
  };
}

function detectDependency(depKey, customPath, env = process.env) {
  const spec = DEPENDENCY_SPECS[depKey];
  const base = {
    id: depKey,
    label: spec.label,
    category: spec.category,
    installed: false,
    path: null,
    version: 'UNKNOWN',
    minVersion: spec.minVersion ? formatVersion(spec.minVersion) : null,
    compatible: false,
    status: spec.category.startsWith('optional') ? STATUS.OPTIONAL : STATUS.NOT_INSTALLED,
    details: {},
  };

  if (depKey === 'node') {
    const exe = findExecutable(['node'], customPath || (env === process.env ? process.execPath : null), env);
    if (!exe) return base;
    const r = safeExec(exe, ['-v'], {env, timeout: 4000});
    const v = evaluateVersion('node', r.stdout);
    return {
      ...base,
      installed: r.ok,
      path: exe,
      version: v.version,
      compatible: v.compatible,
      status: r.ok ? (v.compatible ? STATUS.PASS : STATUS.FAILED) : STATUS.FAILED,
    };
  }

  if (depKey === 'npm') {
    const exe = findExecutable(['npm'], customPath, env);
    if (!exe) return base;
    const r = safeExec(exe, ['-v'], {env, timeout: 5000});
    const v = evaluateVersion('npm', r.stdout);
    return {
      ...base,
      installed: r.ok,
      path: exe,
      version: v.version,
      compatible: v.compatible,
      status: r.ok ? (v.compatible ? STATUS.PASS : STATUS.WARNING) : STATUS.FAILED,
    };
  }

  if (depKey === 'python') {
    const exe = findExecutable(process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'], customPath, env);
    if (!exe) return base;
    const r = safeExec(exe, ['--version'], {env, timeout: 4000});
    const v = evaluateVersion('python', r.stdout || r.stderr);
    return {
      ...base,
      installed: r.ok,
      path: exe,
      version: v.version,
      compatible: v.compatible,
      status: r.ok ? (v.compatible ? STATUS.PASS : STATUS.FAILED) : STATUS.FAILED,
    };
  }

  if (depKey === 'uv') {
    const exe = findExecutable(['uv'], customPath, env);
    if (!exe) return base;
    const r = safeExec(exe, ['--version'], {env, timeout: 4000});
    const v = evaluateVersion('uv', r.stdout || r.stderr);
    return {
      ...base,
      installed: r.ok,
      path: exe,
      version: v.version,
      compatible: v.compatible,
      status: r.ok ? (v.compatible ? STATUS.PASS : STATUS.WARNING) : STATUS.FAILED,
    };
  }

  if (depKey === 'blender') {
    const exe = findExecutable(['blender'], customPath, env, platformCandidates('blender'));
    if (!exe) return base;
    const r = safeExec(exe, ['--version'], {env, timeout: 10000});
    const firstLine = (r.stdout || '').split('\n')[0] || '';
    const v = evaluateVersion('blender', firstLine);
    return {
      ...base,
      installed: r.ok,
      path: exe,
      version: v.version,
      compatible: v.compatible,
      status: r.ok ? (v.compatible ? STATUS.PASS : STATUS.FAILED) : STATUS.FAILED,
    };
  }

  if (depKey === 'ffmpeg' || depKey === 'ffprobe') {
    const exe = findExecutable([depKey], customPath, env);
    if (!exe) return base;
    const r = safeExec(exe, ['-version'], {env, timeout: 5000});
    const firstLine = (r.stdout || '').split('\n')[0] || '';
    const v = evaluateVersion(depKey, firstLine);
    return {
      ...base,
      installed: r.ok,
      path: exe,
      version: v.version,
      compatible: v.compatible === 'UNKNOWN' ? r.ok : v.compatible,
      status: r.ok ? (v.compatible === false ? STATUS.WARNING : STATUS.PASS) : STATUS.FAILED,
    };
  }

  if (depKey === 'browser') {
    const exe = findExecutable(
      ['google-chrome', 'chromium', 'chromium-browser', 'chrome', 'msedge', 'brave-browser'],
      customPath || env.STUDIO_BROWSER,
      env,
      platformCandidates('browser')
    );
    if (!exe) return base;
    const r = safeExec(exe, ['--version'], {env, timeout: 5000});
    const v = evaluateVersion('browser', r.stdout || r.stderr);
    return {
      ...base,
      installed: r.ok,
      path: exe,
      version: v.version,
      compatible: v.compatible === 'UNKNOWN' ? r.ok : v.compatible,
      status: r.ok ? (v.compatible === false ? STATUS.WARNING : STATUS.PASS) : STATUS.FAILED,
    };
  }

  if (depKey === 'espeakNg') {
    const py = findExecutable(process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'], customPath, env);
    if (!py) {
      return {...base, details: {note: 'Python unavailable to probe libespeak-ng'}};
    }
    const r = safeExec(py, ['-c', 'from ctypes.util import find_library; print(find_library("espeak-ng") or "")'], {env, timeout: 4000});
    const libName = r.ok ? r.stdout.trim() : '';
    if (!libName) return base;
    return {
      ...base,
      installed: true,
      path: libName,
      version: 'system',
      compatible: true,
      status: STATUS.PASS,
    };
  }

  return base;
}

function detectBlenderCapabilities(blenderPath, env = process.env) {
  if (!blenderPath) {
    return {checked: false, hasNumpy: 'UNKNOWN', hasGltfExporter: 'UNKNOWN', pythonVersion: 'UNKNOWN'};
  }
  const code = 'import json,sys,bpy; '
    + 'has_np=True\n'
    + 'try:\n import numpy\nexcept Exception:\n has_np=False\n'
    + 'has_gltf=hasattr(bpy.ops.export_scene,"gltf")\n'
    + 'print("STUDIO_BLENDER_CAP:"+json.dumps({"py":sys.version.split()[0],"numpy":has_np,"gltf":has_gltf}))';
  const r = safeExec(blenderPath, ['--background', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], {env, timeout: 20000});
  const m = (r.stdout || '').match(/STUDIO_BLENDER_CAP:(\{.*\})/);
  if (!r.ok || !m) {
    return {checked: true, ok: false, hasNumpy: 'UNKNOWN', hasGltfExporter: 'UNKNOWN', pythonVersion: 'UNKNOWN', error: r.stderr || r.error};
  }
  try {
    const parsed = JSON.parse(m[1]);
    return {
      checked: true,
      ok: true,
      hasNumpy: Boolean(parsed.numpy),
      hasGltfExporter: Boolean(parsed.gltf),
      pythonVersion: parsed.py || 'UNKNOWN',
    };
  } catch {
    return {checked: true, ok: false, hasNumpy: 'UNKNOWN', hasGltfExporter: 'UNKNOWN', pythonVersion: 'UNKNOWN'};
  }
}

async function detectSystem(options = {}) {
  const env = options.env || process.env;
  const overrides = options.paths || {};
  const installDir = options.installDir || process.cwd();
  const outputDir = options.outputDir || installDir;

  const osInfo = detectOS();
  const cpu = detectCPU();
  const memory = detectMemory();
  const gpu = detectGPU();
  const installStorage = detectStorage(installDir);
  const outputStorage = detectStorage(outputDir);
  const installAccess = checkDirectoryAccess(installDir);
  const outputAccess = checkDirectoryAccess(outputDir);

  const dependencies = {};
  for (const key of Object.keys(DEPENDENCY_SPECS)) {
    dependencies[key] = detectDependency(key, overrides[key], env);
  }

  const webgl = options.skipWebGL
    ? {available: 'NOT_TESTED', hardwareAcceleration: 'NOT_TESTED', renderer: 'UNKNOWN', backend: 'UNKNOWN'}
    : detectWebGL(dependencies.browser.path, env);

  const blenderCapabilities = options.skipBlenderProbe
    ? {checked: false, hasNumpy: 'UNKNOWN', hasGltfExporter: 'UNKNOWN', pythonVersion: 'UNKNOWN'}
    : detectBlenderCapabilities(dependencies.blender.path, env);

  const internet = options.skipInternet
    ? {available: 'UNKNOWN', checked: false, reason: 'Skipped'}
    : await detectInternet({offline: options.offline, timeout: options.internetTimeout});

  return {
    timestamp: new Date().toISOString(),
    privacyNote: 'Local detection only. No hardware serials, user identities, or telemetry are collected or transmitted.',
    os: osInfo,
    cpu,
    memory,
    storage: {
      install: installStorage,
      output: outputStorage,
    },
    permissions: {
      install: installAccess,
      output: outputAccess,
    },
    gpu,
    webgl,
    blenderCapabilities,
    internet,
    dependencies,
  };
}

module.exports = {
  safeExec,
  findExecutable,
  detectOS,
  detectCPU,
  detectMemory,
  detectStorage,
  checkDirectoryAccess,
  detectGPU,
  detectWebGL,
  detectInternet,
  detectDependency,
  detectBlenderCapabilities,
  detectSystem,
};

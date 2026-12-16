'use strict';
const os = require('node:os');
const path = require('node:path');

const VERSION = '1.7.2';
const CONFIG_SCHEMA_VERSION = 1;
const MANIFEST_SCHEMA_VERSION = 1;
const SKILL_NAME = 'ai-animation-studio';

const STATUS = Object.freeze({
  PASS: 'PASS',
  WARNING: 'WARNING',
  FAILED: 'FAILED',
  NOT_INSTALLED: 'NOT_INSTALLED',
  NOT_TESTED: 'NOT_TESTED',
  OPTIONAL: 'OPTIONAL',
  UNKNOWN: 'UNKNOWN',
  NEEDS_USER_ACTION: 'NEEDS_USER_ACTION',
});

const DEPENDENCY_SPECS = Object.freeze({
  node: {
    category: 'required_core',
    label: 'Node.js',
    minVersion: [22, 0, 0],
    requiredFor: 'Planning, validation, Smart Installer, and engine orchestration',
    officialUrl: 'https://nodejs.org/',
    license: 'MIT',
  },
  npm: {
    category: 'required_rendering',
    label: 'npm',
    minVersion: [9, 0, 0],
    requiredFor: 'Installing isolated Animation Engine packages',
    officialUrl: 'https://nodejs.org/',
    license: 'Artistic-2.0',
  },
  python: {
    category: 'required_rendering',
    label: 'Python 3',
    minVersion: [3, 10, 0],
    requiredFor: 'Audio pipeline, timeline verification, and post-render QA scan',
    officialUrl: 'https://www.python.org/downloads/',
    license: 'PSF-2.0',
  },
  blender: {
    category: 'required_rendering',
    label: 'Blender',
    minVersion: [4, 0, 0],
    recommendedVersion: [5, 0, 0],
    requiredFor: 'Procedural 3D character, prop, and environment GLB generation',
    officialUrl: 'https://www.blender.org/download/',
    license: 'GPL-3.0-or-later',
  },
  ffmpeg: {
    category: 'required_rendering',
    label: 'FFmpeg',
    minVersion: [5, 0, 0],
    requiredFor: 'Audio normalization, contact sheets, and Visual QA pixel decoding',
    officialUrl: 'https://ffmpeg.org/download.html',
    license: 'LGPL-2.1-or-later / GPL-2.0-or-later',
  },
  ffprobe: {
    category: 'required_rendering',
    label: 'FFprobe',
    minVersion: [5, 0, 0],
    requiredFor: 'Audio and MP4 stream verification',
    officialUrl: 'https://ffmpeg.org/download.html',
    license: 'LGPL-2.1-or-later / GPL-2.0-or-later',
  },
  browser: {
    category: 'required_rendering',
    label: 'Chromium / Chrome',
    minVersion: [110, 0, 0],
    requiredFor: 'Headless WebGL 3D rendering via Remotion',
    officialUrl: 'https://www.chromium.org/',
    license: 'BSD-3-Clause (Chromium) / Proprietary (Google Chrome)',
  },
  uv: {
    category: 'optional_advanced',
    label: 'uv',
    minVersion: [0, 4, 0],
    requiredFor: 'Isolated Python tool runner for Edge TTS and NumPy fallback',
    officialUrl: 'https://docs.astral.sh/uv/',
    license: 'Apache-2.0 / MIT',
  },
  espeakNg: {
    category: 'optional_voiceover',
    label: 'eSpeak NG (libespeak-ng)',
    minVersion: null,
    requiredFor: 'Offline robotic voiceover synthesis (provider: local)',
    officialUrl: 'https://github.com/espeak-ng/espeak-ng',
    license: 'GPL-3.0-or-later',
  },
});

const PROFILE_PRESETS = Object.freeze({
  low: {
    id: 'low',
    label: 'Low / Potato Mode',
    description: 'Low-spec laptops, older integrated GPUs, limited RAM, or software WebGL.',
    concurrency: 1,
    previewMaxSide: 270,
    jpegQuality: 85,
    shadows: false,
    shadowMapSize: 512,
    antialias: false,
    geometryDetail: 'low',
    particleScale: 0.4,
    gl: 'angle',
    hardwareAcceleration: 'auto',
    maxMemoryMb: 2048,
    tempCacheLimitMb: 512,
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced Mode',
    description: 'Mid-range devices balancing visual quality, speed, and stability.',
    concurrency: 2,
    previewMaxSide: 360,
    jpegQuality: 92,
    shadows: true,
    shadowMapSize: 1024,
    antialias: true,
    geometryDetail: 'medium',
    particleScale: 1.0,
    gl: 'angle',
    hardwareAcceleration: 'auto',
    maxMemoryMb: 4096,
    tempCacheLimitMb: 1536,
  },
  high: {
    id: 'high',
    label: 'High Quality Mode',
    description: 'High-performance desktops/workstations with dedicated GPUs and ample RAM.',
    concurrency: 4,
    previewMaxSide: 480,
    jpegQuality: 95,
    shadows: true,
    shadowMapSize: 2048,
    antialias: true,
    geometryDetail: 'high',
    particleScale: 1.25,
    gl: 'angle',
    hardwareAcceleration: 'gpu',
    maxMemoryMb: 8192,
    tempCacheLimitMb: 4096,
  },
});

function defaultStudioHome(platform = process.platform, env = process.env, homeDir = os.homedir()) {
  if (env.STUDIO_HOME && env.STUDIO_HOME.trim()) return path.resolve(env.STUDIO_HOME.trim());
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || env.APPDATA || path.join(homeDir, 'AppData', 'Local');
    return path.join(base, 'AI-Animation-Studio');
  }
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'ai-animation-studio');
  }
  const xdg = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(xdg, 'ai-animation-studio');
}

function defaultCacheDir(studioHome, platform = process.platform, env = process.env, homeDir = os.homedir()) {
  if (env.STUDIO_CACHE_DIR && env.STUDIO_CACHE_DIR.trim()) return path.resolve(env.STUDIO_CACHE_DIR.trim());
  if (env.STUDIO_HOME && env.STUDIO_HOME.trim()) return path.join(studioHome, 'cache');
  if (platform === 'win32') return path.join(studioHome, 'cache');
  if (platform === 'darwin') return path.join(homeDir, 'Library', 'Caches', 'ai-animation-studio');
  const xdgCache = env.XDG_CACHE_HOME || path.join(homeDir, '.cache');
  return path.join(xdgCache, 'ai-animation-studio');
}

function parseSemver(text) {
  if (!text || typeof text !== 'string') return null;
  const m = text.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
}

function compareSemver(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return null;
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function formatVersion(v) {
  return Array.isArray(v) ? v.join('.') : 'UNKNOWN';
}

module.exports = {
  VERSION,
  CONFIG_SCHEMA_VERSION,
  MANIFEST_SCHEMA_VERSION,
  SKILL_NAME,
  STATUS,
  DEPENDENCY_SPECS,
  PROFILE_PRESETS,
  defaultStudioHome,
  defaultCacheDir,
  parseSemver,
  compareSemver,
  formatVersion,
};

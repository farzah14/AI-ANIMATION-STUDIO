'use strict';
const {performance} = require('node:perf_hooks');
const {PROFILE_PRESETS} = require('./constants');
const {safeExec} = require('./detect');

function runMicroBenchmark(detection, env = process.env) {
  // 1. Lightweight deterministic CPU math loop (~20-120ms)
  const cpuStart = performance.now();
  let acc = 0;
  for (let i = 1; i <= 250000; i++) {
    acc += Math.sin(i * 0.001) * Math.cos(i * 0.002);
  }
  const cpuMs = Math.max(1, Number((performance.now() - cpuStart).toFixed(1)));

  // 2. Lightweight FFmpeg H.264 encode test (10 synthetic frames 320x180 -> null)
  let ffmpegMs = 'UNKNOWN';
  let ffmpegEncodeOk = false;
  if (detection.dependencies?.ffmpeg?.installed && detection.dependencies.ffmpeg.path) {
    const t0 = performance.now();
    const r = safeExec(
      detection.dependencies.ffmpeg.path,
      ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=0.34', '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'null', '-'],
      {env, timeout: 10000}
    );
    ffmpegEncodeOk = r.ok;
    if (r.ok) ffmpegMs = Number((performance.now() - t0).toFixed(1));
  }

  // 3. Blender startup latency (only if already detected)
  let blenderMs = 'UNKNOWN';
  let blenderReady = false;
  if (detection.dependencies?.blender?.installed && detection.dependencies.blender.path) {
    const t0 = performance.now();
    const r = safeExec(
      detection.dependencies.blender.path,
      ['--background', '--factory-startup', '--python-exit-code', '1', '--python-expr', 'import bpy; print(bpy.app.version_string)'],
      {env, timeout: 15000}
    );
    blenderReady = r.ok;
    if (r.ok) blenderMs = Number((performance.now() - t0).toFixed(1));
  }

  return {
    cpuMs,
    checksum: Number(acc.toFixed(4)),
    ffmpegMs,
    ffmpegEncodeOk,
    blenderMs,
    blenderReady,
  };
}

function scoreHardware(detection, benchmark = null, smokeResult = null) {
  const reasons = [];
  let score = 0;

  const logical = typeof detection.cpu?.logicalCores === 'number' ? detection.cpu.logicalCores : 2;
  const physical = typeof detection.cpu?.physicalCores === 'number' ? detection.cpu.physicalCores : Math.max(1, Math.floor(logical / 2));
  const totalGb = typeof detection.memory?.totalGb === 'number' ? detection.memory.totalGb : 4;
  const availGb = typeof detection.memory?.availableGb === 'number' ? detection.memory.availableGb : 2;
  const gpuType = detection.gpu?.type || 'UNKNOWN';
  const webglAvail = detection.webgl?.available;
  const hwAccel = detection.webgl?.hardwareAcceleration;

  // CPU contribution
  if (physical >= 6 || logical >= 12) {
    score += 3;
    reasons.push(`CPU has ${physical} physical / ${logical} logical cores (high parallelism).`);
  } else if (physical >= 4 || logical >= 4) {
    score += 2;
    reasons.push(`CPU has ${physical} physical / ${logical} logical cores (mid-range).`);
  } else {
    score += 1;
    reasons.push(`CPU has ${physical} physical / ${logical} logical cores (limited parallelism).`);
  }

  // RAM contribution
  if (totalGb >= 16 && availGb >= 6) {
    score += 3;
    reasons.push(`RAM ${totalGb} GiB total (${availGb} GiB available).`);
  } else if (totalGb >= 8 && availGb >= 2.5) {
    score += 2;
    reasons.push(`RAM ${totalGb} GiB total (${availGb} GiB available).`);
  } else {
    score += 0;
    reasons.push(`Limited RAM: ${totalGb} GiB total (${availGb} GiB available).`);
  }

  // GPU & actual WebGL renderer capability
  if (gpuType === 'dedicated' && hwAccel === true) {
    score += 3;
    reasons.push(`Dedicated GPU (${detection.gpu.primary}) with hardware-accelerated WebGL.`);
  } else if (webglAvail === true && hwAccel === true) {
    score += 2;
    reasons.push(`Integrated/system GPU (${detection.gpu?.primary || 'UNKNOWN'}) with hardware WebGL (${detection.webgl.renderer}).`);
  } else if (webglAvail === true && hwAccel === false) {
    score += 1;
    reasons.push(`Software WebGL detected (${detection.webgl.renderer}); lower concurrency recommended.`);
  } else {
    score += 0;
    reasons.push('WebGL hardware acceleration not confirmed; conservative defaults recommended.');
  }

  // Micro-benchmark adjustment
  if (benchmark) {
    if (typeof benchmark.cpuMs === 'number') {
      if (benchmark.cpuMs <= 30) score += 1;
      else if (benchmark.cpuMs >= 110) {
        score -= 1;
        reasons.push(`CPU micro-benchmark slower (${benchmark.cpuMs} ms).`);
      }
    }
    if (typeof benchmark.ffmpegMs === 'number') {
      if (benchmark.ffmpegMs <= 450) score += 1;
      else if (benchmark.ffmpegMs >= 1800) {
        score -= 1;
        reasons.push(`FFmpeg encode micro-benchmark slow (${benchmark.ffmpegMs} ms).`);
      }
    }
  }

  // Smoke test feedback
  if (smokeResult && smokeResult.ok === false) {
    score = Math.min(score, 4);
    reasons.push('Smoke test failed or required fallback; constraining to safe profile.');
  }

  let recommendedId = 'balanced';
  if (score <= 4 || availGb < 2.2 || hwAccel === false || (physical <= 2 && totalGb < 8)) {
    recommendedId = 'low';
  } else if (score >= 9 && gpuType === 'dedicated' && hwAccel === true && totalGb >= 16 && physical >= 6) {
    recommendedId = 'high';
  } else {
    recommendedId = 'balanced';
  }

  // Clamp concurrency safely to real CPU and RAM headroom
  const base = {...PROFILE_PRESETS[recommendedId]};
  const maxConcurrencyByCpu = Math.max(1, Math.min(physical, Math.floor(logical / 2) || 1));
  const maxConcurrencyByRam = Math.max(1, Math.floor(availGb / 2));
  base.concurrency = Math.max(1, Math.min(base.concurrency, maxConcurrencyByCpu, maxConcurrencyByRam));
  if (detection.webgl?.backend === 'swiftshader') {
    base.gl = 'swiftshader';
    base.hardwareAcceleration = 'software';
    base.concurrency = 1;
  } else if (detection.webgl?.backend === 'angle') {
    base.gl = 'angle';
  }

  return {
    recommended: recommendedId,
    score,
    reasons,
    profile: base,
    benchmark,
  };
}

function buildCustomProfile(baseProfile, custom = {}) {
  const result = {...baseProfile, id: 'custom', label: 'Custom Mode'};
  if (custom.concurrency !== undefined) {
    const n = Number(custom.concurrency);
    if (!Number.isInteger(n) || n < 1 || n > 16) throw Error('Custom concurrency must be an integer between 1 and 16.');
    result.concurrency = n;
  }
  if (custom.previewMaxSide !== undefined) {
    const n = Number(custom.previewMaxSide);
    if (!Number.isInteger(n) || n < 180 || n > 1080) throw Error('Custom previewMaxSide must be 180–1080.');
    result.previewMaxSide = n;
  }
  if (custom.jpegQuality !== undefined) {
    const n = Number(custom.jpegQuality);
    if (!Number.isInteger(n) || n < 50 || n > 100) throw Error('Custom jpegQuality must be 50–100.');
    result.jpegQuality = n;
  }
  if (custom.shadows !== undefined) result.shadows = Boolean(custom.shadows);
  if (custom.shadowMapSize !== undefined) {
    const n = Number(custom.shadowMapSize);
    if (![256, 512, 1024, 2048].includes(n)) throw Error('Custom shadowMapSize must be 256, 512, 1024, or 2048.');
    result.shadowMapSize = n;
  }
  if (custom.antialias !== undefined) result.antialias = Boolean(custom.antialias);
  if (custom.geometryDetail !== undefined) {
    if (!['low', 'medium', 'high'].includes(custom.geometryDetail)) throw Error('Custom geometryDetail must be low, medium, or high.');
    result.geometryDetail = custom.geometryDetail;
  }
  if (custom.particleScale !== undefined) {
    const n = Number(custom.particleScale);
    if (Number.isNaN(n) || n < 0 || n > 2) throw Error('Custom particleScale must be 0–2.');
    result.particleScale = n;
  }
  if (custom.gl !== undefined) {
    if (!['angle', 'swiftshader', 'egl', 'vulkan'].includes(custom.gl)) throw Error('Custom gl must be angle, swiftshader, egl, or vulkan.');
    result.gl = custom.gl;
  }
  if (custom.hardwareAcceleration !== undefined) {
    if (!['auto', 'gpu', 'software'].includes(custom.hardwareAcceleration)) throw Error('Custom hardwareAcceleration must be auto, gpu, or software.');
    result.hardwareAcceleration = custom.hardwareAcceleration;
    if (custom.hardwareAcceleration === 'software' && custom.gl === undefined) result.gl = 'swiftshader';
  }
  if (custom.maxMemoryMb !== undefined) {
    const n = Number(custom.maxMemoryMb);
    if (!Number.isInteger(n) || n < 512 || n > 65536) throw Error('Custom maxMemoryMb must be 512–65536.');
    result.maxMemoryMb = n;
  }
  if (custom.defaultResolution !== undefined) result.defaultResolution = String(custom.defaultResolution);
  if (custom.defaultFps !== undefined) {
    const fps = Number(custom.defaultFps);
    if (![24, 30, 60].includes(fps)) throw Error('Custom defaultFps must be 24, 30, or 60.');
    result.defaultFps = fps;
  }
  return result;
}

/**
 * Check whether the current machine/profile can handle an explicit user video request.
 * Never silently downgrades resolution, FPS, duration, or quality.
 */
function checkRenderFeasibility(detection, profile, videoSpec) {
  const warnings = [];
  const alternatives = [];
  const availGb = Number.isFinite(detection?.memory?.availableGb) ? detection.memory.availableGb : null;
  const totalGb = Number.isFinite(detection?.memory?.totalGb) ? detection.memory.totalGb : null;

  if (!videoSpec) return {feasible: true, warnings, alternatives};

  if (availGb === null || totalGb === null) warnings.push('RAM tidak diketahui. Periksa memori sebelum render.');
  const pixels = (videoSpec.width || 0) * (videoSpec.height || 0);
  if (pixels >= 2160 * 2160 && (profile.id === 'low' || (totalGb !== null && totalGb < 12))) {
    warnings.push(`Requested ${videoSpec.width}x${videoSpec.height} (UHD) exceeds recommended capacity for ${profile.label} (${totalGb ?? 'UNKNOWN'} GiB RAM).`);
    alternatives.push('Use quality: "full" (1080p) or "draft" (720p) for faster, stable local rendering.');
  }
  if (videoSpec.fps >= 60 && profile.id === 'low') {
    warnings.push(`Requested ${videoSpec.fps} fps will double render time on ${profile.label}.`);
    alternatives.push('Use 24 fps or 30 fps to reduce render time by ~50%.');
  }
  if (availGb !== null && availGb < 1.5) {
    warnings.push(`Low available RAM (${availGb} GiB). Rendering may run out of memory.`);
    alternatives.push('Close heavy applications before rendering or reduce duration/resolution explicitly.');
  }

  return {
    feasible: warnings.length === 0,
    warnings,
    alternatives,
  };
}

module.exports = {
  runMicroBenchmark,
  scoreHardware,
  buildCustomProfile,
  checkRenderFeasibility,
};

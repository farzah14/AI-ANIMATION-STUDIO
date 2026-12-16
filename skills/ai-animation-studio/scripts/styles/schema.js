'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {VERSION, parseSemver, compareSemver} = require('../installer/constants');

const STYLE_SCHEMA_VERSION = 1;
const ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const COMMAND_RE = /^\/[a-z][a-z0-9-]{1,31}$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;

const ALLOWED_MATERIALS = ['clay', 'satin', 'matte', 'metal', 'toon', 'paper'];
const ALLOWED_LIGHTINGS = ['soft', 'warm', 'sunset', 'day', 'cool'];
const ALLOWED_CAMERAS = ['push', 'orbit', 'isometric', 'follow', 'fixed'];
const ALLOWED_MOTIONS = ['spring', 'natural', 'stepped', 'precise'];
const ALLOWED_GEOMETRY_MODES = ['smooth', 'faceted', 'voxel'];
const VOXEL_TERRAIN_MIN_ENGINE = '1.7.2';
const ALLOWED_SHADERS = ['pbr', 'toon'];
const ALLOWED_EVIDENCE = ['demo', 'pilot', 'static'];
const ALLOWED_ACCENTS = [
  'robot-cutaway',
  'stage-cutaway-ring',
  'robot-rivets',
  'cel-ink-visor',
  'cinematic-foreground-foliage',
];

const FORBIDDEN_PACK_EXTENSIONS = new Set([
  '.js', '.cjs', '.mjs', '.ts', '.tsx', '.py', '.sh', '.bash', '.zsh',
  '.ps1', '.bat', '.cmd', '.command', '.exe', '.dll', '.so', '.dylib', '.node',
]);

const TOP_LEVEL_KEYS = new Set([
  'schemaVersion',
  'id',
  'name',
  'command',
  'version',
  'compatibleEngine',
  'description',
  'notes',
  'evidence',
  'defaults',
  'engine',
  'creativeGuidance',
  'capabilities',
  'assets',
]);

const GUIDANCE_KEYS = [
  'artDirection',
  'characterDesign',
  'geometryRules',
  'materialPreferences',
  'textureDirection',
  'colorPalette',
  'lightingPreferences',
  'environmentGuidance',
  'cameraPreferences',
  'animationBehavior',
  'motionCharacteristics',
  'performanceConsiderations',
  'visualQaGuidance',
  'examples',
  'guideFile',
];

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isNonEmptyString(v, max = 600) {
  return typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max;
}

function isEngineCompatible(compatibleEngine, engineVersion = VERSION) {
  if (!isPlainObject(compatibleEngine)) {
    return {compatible: false, reason: 'compatibleEngine must be an object with min/max.'};
  }
  const cur = parseSemver(engineVersion);
  if (!cur) return {compatible: false, reason: `Invalid engine version: ${engineVersion}`};

  const minStr = compatibleEngine.min;
  const minVer = parseSemver(minStr);
  if (!minVer) return {compatible: false, reason: `Invalid compatibleEngine.min: ${minStr}`};
  if (compareSemver(cur, minVer) < 0) {
    return {compatible: false, reason: `Engine ${engineVersion} is older than minimum ${minStr}.`};
  }

  if (compatibleEngine.max !== undefined && compatibleEngine.max !== null) {
    const maxStr = String(compatibleEngine.max);
    if (maxStr.endsWith('.x')) {
      const prefix = maxStr.slice(0, -2).split('.').map(Number);
      if (prefix.some(n => !Number.isInteger(n))) {
        return {compatible: false, reason: `Invalid compatibleEngine.max wildcard: ${maxStr}`};
      }
      if (cur[0] > prefix[0] || (prefix.length > 1 && cur[0] === prefix[0] && cur[1] > prefix[1])) {
        return {compatible: false, reason: `Engine ${engineVersion} exceeds compatible range ${maxStr}.`};
      }
    } else {
      const maxVer = parseSemver(maxStr);
      if (!maxVer) return {compatible: false, reason: `Invalid compatibleEngine.max: ${maxStr}`};
      if (compareSemver(cur, maxVer) > 0) {
        return {compatible: false, reason: `Engine ${engineVersion} exceeds maximum ${maxStr}.`};
      }
    }
  }
  return {compatible: true, reason: ''};
}

function validateTerrainGeometry(geometry, compatibleEngine, errors) {
  const {terrainStyle, terrainGrid} = geometry;
  if (terrainStyle !== undefined && !['default', 'clay-diorama', 'voxel-terraced'].includes(terrainStyle)) {
    errors.push(`Invalid engine.geometry.terrainStyle: ${terrainStyle}`);
  }
  if (terrainStyle !== 'voxel-terraced') {
    if (terrainGrid !== undefined) errors.push('engine.geometry.terrainGrid requires terrainStyle "voxel-terraced".');
    return;
  }
  if (geometry.mode !== 'voxel') errors.push('terrainStyle "voxel-terraced" requires engine.geometry.mode "voxel".');
  const min = compatibleEngine?.min;
  if (typeof min !== 'string' || !SEMVER_RE.test(min) || !isEngineCompatible({min: VOXEL_TERRAIN_MIN_ENGINE}, min).compatible) {
    errors.push(`terrainStyle "voxel-terraced" requires compatibleEngine.min >= ${VOXEL_TERRAIN_MIN_ENGINE}.`);
  }
  if (!isPlainObject(terrainGrid)) {
    errors.push('engine.geometry.terrainGrid must be an object for "voxel-terraced".');
    return;
  }
  const {cellSize, stepHeight} = terrainGrid;
  if (Object.keys(terrainGrid).some(key => key !== 'cellSize' && key !== 'stepHeight')) {
    errors.push('engine.geometry.terrainGrid only accepts cellSize and stepHeight.');
  }
  // A 48-unit terrain needs at most 384 × 384 cells at this minimum.
  if (!Number.isFinite(cellSize) || cellSize < 0.125 || cellSize > 1) {
    errors.push('engine.geometry.terrainGrid.cellSize must be between 0.125 and 1 (mesh budget).');
  }
  if (!Number.isFinite(stepHeight) || stepHeight < 0.01 || stepHeight > 1) {
    errors.push('engine.geometry.terrainGrid.stepHeight must be between 0.01 and 1.');
  }
}

function validateSafeRelativeAssetPath(packDir, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    return {ok: false, reason: 'Asset path must be a non-empty string.'};
  }
  if (path.isAbsolute(relPath) || relPath.includes('\\') || relPath.split('/').includes('..')) {
    return {ok: false, reason: `Unsafe asset path (traversal/absolute blocked): ${relPath}`};
  }
  const ext = path.extname(relPath).toLowerCase();
  if (FORBIDDEN_PACK_EXTENSIONS.has(ext)) {
    return {ok: false, reason: `Executable or script asset is forbidden inside Style Pack: ${relPath}`};
  }
  const resolvedRoot = path.resolve(packDir);
  const resolvedFile = path.resolve(resolvedRoot, ...relPath.split('/'));
  if (!resolvedFile.startsWith(resolvedRoot + path.sep)) {
    return {ok: false, reason: `Asset escapes Style Pack directory: ${relPath}`};
  }
  if (!fs.existsSync(resolvedFile)) {
    return {ok: false, reason: `Missing Style Pack asset: ${relPath}`};
  }
  const st = fs.lstatSync(resolvedFile);
  if (st.isSymbolicLink()) {
    return {ok: false, reason: `Symlink asset is forbidden inside Style Pack: ${relPath}`};
  }
  if (!st.isFile()) {
    return {ok: false, reason: `Style Pack asset must be a regular file: ${relPath}`};
  }
  const realRoot = fs.realpathSync(resolvedRoot);
  const realFile = fs.realpathSync(resolvedFile);
  if (!realFile.startsWith(realRoot + path.sep)) {
    return {ok: false, reason: `Asset realpath escapes Style Pack directory: ${relPath}`};
  }
  return {ok: true, absPath: resolvedFile};
}

function scanPackForForbiddenFiles(packDir) {
  const issues = [];
  const root = path.resolve(packDir);
  function walk(relDir) {
    const absDir = relDir ? path.join(root, relDir) : root;
    let entries;
    try {
      entries = fs.readdirSync(absDir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const ent of entries) {
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      if (ent.isSymbolicLink()) {
        issues.push(`Symlink forbidden inside Style Pack: ${rel}`);
        continue;
      }
      if (ent.isDirectory()) {
        walk(rel);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (FORBIDDEN_PACK_EXTENSIONS.has(ext)) {
          issues.push(`Executable/script file forbidden inside Style Pack: ${rel}`);
        }
      }
    }
  }
  walk('');
  return issues;
}

function validateStyleManifest(manifest, options = {}) {
  const errors = [];
  const engineVersion = options.engineVersion || VERSION;
  const packDir = options.packDir ? path.resolve(options.packDir) : null;
  const expectedDirName = options.expectedDirName || null;

  if (!isPlainObject(manifest)) {
    return {valid: false, errors: ['style.json must be a JSON object.'], compatible: false};
  }
  for (const key of Object.keys(manifest)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      errors.push(`Unknown top-level field in style.json: ${key}`);
    }
  }

  if (manifest.schemaVersion !== STYLE_SCHEMA_VERSION) {
    errors.push(`Unsupported schemaVersion: ${manifest.schemaVersion} (expected ${STYLE_SCHEMA_VERSION}).`);
  }
  if (typeof manifest.id !== 'string' || !ID_RE.test(manifest.id)) {
    errors.push(`Invalid style id "${manifest.id}" (must match ${ID_RE}).`);
  } else if (expectedDirName && manifest.id !== expectedDirName) {
    errors.push(`Style id "${manifest.id}" must match directory name "${expectedDirName}".`);
  }
  if (!isNonEmptyString(manifest.name, 80)) {
    errors.push('Style name must be a non-empty string (<= 80 chars).');
  }
  if (typeof manifest.command !== 'string' || !COMMAND_RE.test(manifest.command)) {
    errors.push(`Invalid style command "${manifest.command}" (must start with / followed by slug).`);
  }
  if (typeof manifest.version !== 'string' || !SEMVER_RE.test(manifest.version)) {
    errors.push(`Invalid style version "${manifest.version}" (expected x.y.z).`);
  }
  if (!isNonEmptyString(manifest.description, 280)) {
    errors.push('Style description must be a non-empty string (<= 280 chars).');
  }
  if (!isNonEmptyString(manifest.notes, 280)) {
    errors.push('Style notes must be a non-empty string (<= 280 chars).');
  }
  if (!ALLOWED_EVIDENCE.includes(manifest.evidence)) {
    errors.push(`Invalid evidence "${manifest.evidence}" (allowed: ${ALLOWED_EVIDENCE.join(', ')}).`);
  }

  const compat = isEngineCompatible(manifest.compatibleEngine, engineVersion);
  if (!compat.compatible) {
    errors.push(compat.reason);
  }

  // defaults (consumed by brief generator)
  const d = manifest.defaults;
  if (!isPlainObject(d)) {
    errors.push('defaults must be an object.');
  } else {
    if (!ALLOWED_MATERIALS.includes(d.material)) errors.push(`Invalid defaults.material: ${d.material}`);
    if (!ALLOWED_LIGHTINGS.includes(d.lighting)) errors.push(`Invalid defaults.lighting: ${d.lighting}`);
    if (!ALLOWED_CAMERAS.includes(d.camera)) errors.push(`Invalid defaults.camera: ${d.camera}`);
    if (!ALLOWED_MOTIONS.includes(d.motion)) errors.push(`Invalid defaults.motion: ${d.motion}`);
  }

  // engine (consumed by build_glb.py and world.tsx — strictly real parameters only)
  const e = manifest.engine;
  if (!isPlainObject(e)) {
    errors.push('engine must be an object.');
  } else {
    const g = e.geometry;
    if (!isPlainObject(g)) {
      errors.push('engine.geometry must be an object.');
    } else {
      if (!ALLOWED_GEOMETRY_MODES.includes(g.mode)) errors.push(`Invalid engine.geometry.mode: ${g.mode}`);
      if (typeof g.depthScale !== 'number' || g.depthScale < 0.05 || g.depthScale > 2) {
        errors.push(`Invalid engine.geometry.depthScale: ${g.depthScale}`);
      }
      if (typeof g.bevelRatio !== 'number' || g.bevelRatio < 0.01 || g.bevelRatio > 0.5) {
        errors.push(`Invalid engine.geometry.bevelRatio: ${g.bevelRatio}`);
      }
      if (!Number.isInteger(g.bevelSteps) || g.bevelSteps < 0 || g.bevelSteps > 8) {
        errors.push(`Invalid engine.geometry.bevelSteps: ${g.bevelSteps}`);
      }
      if (!Number.isInteger(g.rodSides) || (g.rodSides !== 0 && (g.rodSides < 4 || g.rodSides > 32))) {
        errors.push(`Invalid engine.geometry.rodSides: ${g.rodSides}`);
      }
      if (typeof g.faceForwardOffset !== 'number' || g.faceForwardOffset < -0.1 || g.faceForwardOffset > 0.2) {
        errors.push(`Invalid engine.geometry.faceForwardOffset: ${g.faceForwardOffset}`);
      }
      if (!Array.isArray(g.detailAccents) || !g.detailAccents.every(a => ALLOWED_ACCENTS.includes(a))) {
        errors.push('Invalid engine.geometry.detailAccents.');
      }
      if (g.organicSculpt !== undefined && (typeof g.organicSculpt !== 'number' || g.organicSculpt < 0 || g.organicSculpt > 0.06)) {
        errors.push(`Invalid engine.geometry.organicSculpt: ${g.organicSculpt}`);
      }
      if (g.roundTips !== undefined && typeof g.roundTips !== 'boolean') {
        errors.push(`Invalid engine.geometry.roundTips: ${g.roundTips}`);
      }
      validateTerrainGeometry(g, manifest.compatibleEngine, errors);
    }

    const r = e.rendering;
    if (!isPlainObject(r)) {
      errors.push('engine.rendering must be an object.');
    } else {
      if (!ALLOWED_SHADERS.includes(r.shader)) errors.push(`Invalid engine.rendering.shader: ${r.shader}`);
      if (r.materialRoughness !== null && r.materialRoughness !== undefined) {
        if (typeof r.materialRoughness !== 'number' || r.materialRoughness < 0 || r.materialRoughness > 1) {
          errors.push(`Invalid engine.rendering.materialRoughness: ${r.materialRoughness}`);
        }
      }
      if (r.materialMetalness !== null && r.materialMetalness !== undefined) {
        if (typeof r.materialMetalness !== 'number' || r.materialMetalness < 0 || r.materialMetalness > 1) {
          errors.push(`Invalid engine.rendering.materialMetalness: ${r.materialMetalness}`);
        }
      }
      if (r.clayMicroSurface !== undefined && r.clayMicroSurface !== null) {
        const cm = r.clayMicroSurface;
        if (!isPlainObject(cm)) {
          errors.push('engine.rendering.clayMicroSurface must be an object or null.');
        } else {
          if (typeof cm.enabled !== 'boolean') errors.push('engine.rendering.clayMicroSurface.enabled must be boolean.');
          if (cm.bumpScale !== undefined && (typeof cm.bumpScale !== 'number' || cm.bumpScale < 0 || cm.bumpScale > 1)) {
            errors.push(`Invalid clayMicroSurface.bumpScale: ${cm.bumpScale}`);
          }
          if (cm.roughnessVariation !== undefined && (typeof cm.roughnessVariation !== 'number' || cm.roughnessVariation < 0 || cm.roughnessVariation > 0.5)) {
            errors.push(`Invalid clayMicroSurface.roughnessVariation: ${cm.roughnessVariation}`);
          }
          if (cm.fingerprintScale !== undefined && (typeof cm.fingerprintScale !== 'number' || cm.fingerprintScale < 0.25 || cm.fingerprintScale > 4)) {
            errors.push(`Invalid clayMicroSurface.fingerprintScale: ${cm.fingerprintScale}`);
          }
          if (cm.subsurface !== undefined && (typeof cm.subsurface !== 'number' || cm.subsurface < 0 || cm.subsurface > 1)) {
            errors.push(`Invalid clayMicroSurface.subsurface: ${cm.subsurface}`);
          }
          if (cm.seed !== undefined && (!Number.isInteger(cm.seed) || cm.seed < 0 || cm.seed > 2147483647)) {
            errors.push(`Invalid clayMicroSurface.seed: ${cm.seed}`);
          }
        }
      }
      if (r.lightingProfile !== undefined && !['default', 'clay-diorama'].includes(r.lightingProfile)) {
        errors.push(`Invalid engine.rendering.lightingProfile: ${r.lightingProfile}`);
      }
    }

    if (e.motion !== undefined && e.motion !== null) {
      if (!isPlainObject(e.motion)) {
        errors.push('engine.motion must be an object or null.');
      } else if (e.motion.squashStretch !== undefined && e.motion.squashStretch !== null) {
        const sq = e.motion.squashStretch;
        if (!isPlainObject(sq)) {
          errors.push('engine.motion.squashStretch must be an object or null.');
        } else {
          if (typeof sq.enabled !== 'boolean') errors.push('engine.motion.squashStretch.enabled must be boolean.');
          if (sq.intensity !== undefined && (typeof sq.intensity !== 'number' || sq.intensity < 0 || sq.intensity > 0.45)) {
            errors.push(`Invalid squashStretch.intensity: ${sq.intensity}`);
          }
          if (sq.anticipation !== undefined && (typeof sq.anticipation !== 'number' || sq.anticipation < 0 || sq.anticipation > 0.25)) {
            errors.push(`Invalid squashStretch.anticipation: ${sq.anticipation}`);
          }
          if (sq.stretch !== undefined && (typeof sq.stretch !== 'number' || sq.stretch < 0 || sq.stretch > 0.35)) {
            errors.push(`Invalid squashStretch.stretch: ${sq.stretch}`);
          }
          if (sq.rebound !== undefined && (typeof sq.rebound !== 'number' || sq.rebound < 0 || sq.rebound > 0.2)) {
            errors.push(`Invalid squashStretch.rebound: ${sq.rebound}`);
          }
          if (sq.settleFraction !== undefined && (typeof sq.settleFraction !== 'number' || sq.settleFraction < 0 || sq.settleFraction > 0.45)) {
            errors.push(`Invalid squashStretch.settleFraction: ${sq.settleFraction}`);
          }
          if (sq.preserveVolume !== undefined && typeof sq.preserveVolume !== 'boolean') {
            errors.push('engine.motion.squashStretch.preserveVolume must be boolean.');
          }
        }
      }
    }
  }

  // creativeGuidance (agent art direction)
  const cg = manifest.creativeGuidance;
  if (!isPlainObject(cg)) {
    errors.push('creativeGuidance must be an object.');
  } else {
    for (const k of GUIDANCE_KEYS) {
      if (k === 'colorPalette') {
        if (!Array.isArray(cg.colorPalette) || cg.colorPalette.length < 3 || !cg.colorPalette.every(c => typeof c === 'string' && HEX_RE.test(c))) {
          errors.push('creativeGuidance.colorPalette must contain at least 3 #RRGGBB hex colors.');
        }
      } else if (k === 'examples') {
        if (!Array.isArray(cg.examples) || cg.examples.length < 1 || !cg.examples.every(ex => isNonEmptyString(ex, 260))) {
          errors.push('creativeGuidance.examples must contain at least 1 non-empty example prompt.');
        }
      } else if (!isNonEmptyString(cg[k], 600)) {
        errors.push(`creativeGuidance.${k} must be a non-empty string.`);
      }
    }
  }

  // capabilities (honest split: engineEnforced / agentGuided / plannedForV172)
  const cap = manifest.capabilities;
  if (!isPlainObject(cap)) {
    errors.push('capabilities must be an object.');
  } else {
    for (const k of ['engineEnforced', 'agentGuided', 'plannedForV172']) {
      if (!Array.isArray(cap[k]) || !cap[k].every(item => isNonEmptyString(item, 240))) {
        errors.push(`capabilities.${k} must be an array of non-empty strings.`);
      }
    }
  }

  // assets (validated on disk when packDir provided)
  if (!Array.isArray(manifest.assets)) {
    errors.push('assets must be an array of relative file paths.');
  } else if (packDir) {
    const checkList = [...manifest.assets];
    if (cg?.guideFile && !checkList.includes(cg.guideFile)) {
      checkList.push(cg.guideFile);
    }
    for (const rel of checkList) {
      const check = validateSafeRelativeAssetPath(packDir, rel);
      if (!check.ok) errors.push(check.reason);
    }
    for (const issue of scanPackForForbiddenFiles(packDir)) {
      errors.push(issue);
    }
  }

  return {
    valid: errors.length === 0,
    compatible: compat.compatible,
    errors,
  };
}

module.exports = {
  STYLE_SCHEMA_VERSION,
  ID_RE,
  COMMAND_RE,
  ALLOWED_MATERIALS,
  ALLOWED_LIGHTINGS,
  ALLOWED_CAMERAS,
  ALLOWED_MOTIONS,
  ALLOWED_GEOMETRY_MODES,
  ALLOWED_SHADERS,
  ALLOWED_EVIDENCE,
  ALLOWED_ACCENTS,
  FORBIDDEN_PACK_EXTENSIONS,
  isEngineCompatible,
  validateSafeRelativeAssetPath,
  scanPackForForbiddenFiles,
  validateStyleManifest,
};

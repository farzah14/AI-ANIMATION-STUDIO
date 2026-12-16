'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {VERSION} = require('../installer/constants');
const {getPaths, loadJsonSafe, savePreferences, loadDefaults} = require('../installer/config');
const {validateStyleManifest, validateSafeRelativeAssetPath} = require('./schema');

const DEFAULT_SKILL_ROOT = path.resolve(__dirname, '..', '..');

const LEGACY_ENGINE_FALLBACK = Object.freeze({
  clay: {
    geometry: {mode: 'smooth', depthScale: 1, bevelRatio: 0.48, bevelSteps: 0, rodSides: 0, faceForwardOffset: 0, detailAccents: []},
    rendering: {shader: 'pbr', materialRoughness: null, materialMetalness: null},
  },
  miniature: {
    geometry: {mode: 'smooth', depthScale: 1, bevelRatio: 0.48, bevelSteps: 0, rodSides: 0, faceForwardOffset: 0, detailAccents: ['robot-rivets']},
    rendering: {shader: 'pbr', materialRoughness: null, materialMetalness: null},
  },
  lowpoly: {
    geometry: {mode: 'faceted', depthScale: 1, bevelRatio: 0.48, bevelSteps: 1, rodSides: 8, faceForwardOffset: 0, detailAccents: []},
    rendering: {shader: 'pbr', materialRoughness: null, materialMetalness: null},
  },
  voxel: {
    geometry: {mode: 'voxel', depthScale: 1, bevelRatio: 0.075, bevelSteps: 1, rodSides: 4, faceForwardOffset: 0.016, detailAccents: []},
    rendering: {shader: 'pbr', materialRoughness: null, materialMetalness: null},
  },
  cutaway: {
    geometry: {mode: 'smooth', depthScale: 1, bevelRatio: 0.48, bevelSteps: 0, rodSides: 0, faceForwardOffset: 0, detailAccents: ['robot-cutaway', 'stage-cutaway-ring']},
    rendering: {shader: 'pbr', materialRoughness: null, materialMetalness: null},
  },
  cel: {
    geometry: {mode: 'smooth', depthScale: 1, bevelRatio: 0.48, bevelSteps: 0, rodSides: 0, faceForwardOffset: 0, detailAccents: ['cel-ink-visor']},
    rendering: {shader: 'toon', materialRoughness: null, materialMetalness: null},
  },
  paper: {
    geometry: {mode: 'faceted', depthScale: 0.16, bevelRatio: 0.48, bevelSteps: 1, rodSides: 8, faceForwardOffset: 0, detailAccents: []},
    rendering: {shader: 'pbr', materialRoughness: null, materialMetalness: null},
  },
  cinematic: {
    geometry: {mode: 'smooth', depthScale: 1, bevelRatio: 0.48, bevelSteps: 0, rodSides: 0, faceForwardOffset: 0, detailAccents: ['cinematic-foreground-foliage']},
    rendering: {shader: 'pbr', materialRoughness: null, materialMetalness: null},
  },
});

const OFFICIAL_STYLE_ORDER = ['clay', 'miniature', 'lowpoly', 'voxel', 'cutaway', 'cel', 'paper', 'cinematic'];

function getStyleDirs(options = {}) {
  const skillRoot = options.skillRoot ? path.resolve(options.skillRoot) : DEFAULT_SKILL_ROOT;
  const paths = getPaths({...options, skillRoot});
  const dirs = [{dir: path.join(skillRoot, 'styles'), scope: 'bundled'}];
  const userStylesDir = path.join(paths.studioHome, 'styles');
  if (fs.existsSync(userStylesDir) && path.resolve(userStylesDir) !== path.resolve(dirs[0].dir)) {
    dirs.push({dir: userStylesDir, scope: 'user'});
  }
  if (Array.isArray(options.extraStyleDirs)) {
    for (const d of options.extraStyleDirs) {
      if (d && fs.existsSync(d)) dirs.push({dir: path.resolve(d), scope: 'custom'});
    }
  }
  return {dirs, paths, skillRoot};
}

function readStylePreferences(paths) {
  const prefsRes = loadJsonSafe(paths.preferencesFile);
  const stylesPrefs = prefsRes.valid && prefsRes.data?.styles && typeof prefsRes.data.styles === 'object'
    ? prefsRes.data.styles
    : {};
  const disabled = Array.isArray(stylesPrefs.disabled)
    ? [...new Set(stylesPrefs.disabled.filter(x => typeof x === 'string'))]
    : [];
  const defaultStyle = typeof stylesPrefs.defaultStyle === 'string' && stylesPrefs.defaultStyle.trim()
    ? stylesPrefs.defaultStyle.trim()
    : 'clay';
  return {disabled, defaultStyle, prefsRes};
}

function loadRegistry(options = {}) {
  const t0 = performance.now();
  const engineVersion = options.engineVersion || VERSION;
  const {dirs, paths, skillRoot} = getStyleDirs(options);
  const {disabled, defaultStyle: configuredDefault} = readStylePreferences(paths);
  const disabledSet = new Set(disabled);

  const validMap = new Map();
  const invalid = [];
  const seenIds = new Map();

  for (const {dir: baseDir, scope} of dirs) {
    if (!fs.existsSync(baseDir)) continue;
    let entries;
    try {
      entries = fs.readdirSync(baseDir, {withFileTypes: true});
    } catch (err) {
      invalid.push({dir: baseDir, scope, id: null, errors: [`Unable to read style directory: ${err.message}`]});
      continue;
    }

    for (const ent of entries) {
      if (ent.name === 'schema.json' || ent.name.startsWith('.')) continue;
      const packDir = path.join(baseDir, ent.name);
      if (ent.isSymbolicLink()) {
        invalid.push({dir: packDir, scope, id: ent.name, errors: ['Symlinked Style Pack directory is forbidden.']});
        continue;
      }
      if (!ent.isDirectory()) continue;

      const manifestPath = path.join(packDir, 'style.json');
      if (!fs.existsSync(manifestPath)) {
        invalid.push({dir: packDir, scope, id: ent.name, errors: ['Missing style.json metadata file.']});
        continue;
      }
      const st = fs.lstatSync(manifestPath);
      if (st.isSymbolicLink() || !st.isFile()) {
        invalid.push({dir: packDir, scope, id: ent.name, errors: ['style.json must be a regular file (symlinks forbidden).']});
        continue;
      }

      const parsed = loadJsonSafe(manifestPath);
      if (!parsed.valid || !parsed.data) {
        invalid.push({dir: packDir, scope, id: ent.name, errors: [`Invalid JSON in style.json: ${parsed.error}`]});
        continue;
      }

      const check = validateStyleManifest(parsed.data, {
        packDir,
        expectedDirName: ent.name,
        engineVersion,
      });
      if (!check.valid) {
        invalid.push({
          dir: packDir,
          scope,
          id: parsed.data.id || ent.name,
          compatible: check.compatible,
          errors: check.errors,
        });
        continue;
      }

      const id = parsed.data.id;
      if (seenIds.has(id)) {
        invalid.push({
          dir: packDir,
          scope,
          id,
          duplicateOf: seenIds.get(id),
          errors: [`Duplicate Style Pack ID "${id}" (already loaded from ${seenIds.get(id)}).`],
        });
        continue;
      }

      seenIds.set(id, packDir);
      validMap.set(id, {
        ...parsed.data,
        scope,
        packDir,
        manifestPath,
        enabled: !disabledSet.has(id),
        compatible: true,
      });
    }
  }

  // Deterministic order: official styles first in canonical order, then custom packs alphabetically
  const all = [...validMap.values()].sort((a, b) => {
    const ia = OFFICIAL_STYLE_ORDER.indexOf(a.id);
    const ib = OFFICIAL_STYLE_ORDER.indexOf(b.id);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.id.localeCompare(b.id);
  });

  const enabled = all.filter(s => s.enabled);
  const defaultStyle = enabled.some(s => s.id === configuredDefault)
    ? configuredDefault
    : (enabled[0]?.id || null);

  return {
    engineVersion,
    skillRoot,
    studioHome: paths.studioHome,
    loadTimeMs: Number((performance.now() - t0).toFixed(2)),
    defaultStyle,
    styles: all,
    enabledStyles: enabled,
    disabledIds: all.filter(s => !s.enabled).map(s => s.id),
    byId: Object.fromEntries(all.map(s => [s.id, s])),
    byCommand: Object.fromEntries(all.map(s => [s.command.toLowerCase(), s])),
    invalid,
  };
}

function getStyle(styleId, options = {}) {
  const reg = options.registry || loadRegistry(options);
  return reg.byId[styleId] || null;
}

function loadStyleGuide(styleId, options = {}) {
  const pack = getStyle(styleId, options);
  if (!pack) throw Error(`Style Pack tidak ditemukan: ${styleId}`);
  const rel = pack.creativeGuidance?.guideFile || 'GUIDE.md';
  const check = validateSafeRelativeAssetPath(pack.packDir, rel);
  if (!check.ok) throw Error(check.reason);
  return {
    id: pack.id,
    name: pack.name,
    command: pack.command,
    version: pack.version,
    guidePath: check.absPath,
    content: fs.readFileSync(check.absPath, 'utf8'),
  };
}

function setStyleEnabled(styleId, enabled, options = {}) {
  const reg = loadRegistry(options);
  const pack = reg.byId[styleId];
  if (!pack) throw Error(`Style Pack "${styleId}" tidak ditemukan di Registry.`);

  const paths = getPaths(options);
  const defaults = loadDefaults(paths.skillRoot);
  const existingRes = loadJsonSafe(paths.preferencesFile);
  const current = existingRes.valid && existingRes.data
    ? structuredClone(existingRes.data)
    : {
        profile: defaults.profile,
        voiceover: defaults.voiceover,
        paths: defaults.paths,
        privacy: defaults.privacy,
      };

  const disabled = new Set(Array.isArray(current.styles?.disabled) ? current.styles.disabled : []);
  if (enabled) disabled.delete(styleId);
  else disabled.add(styleId);

  current.styles = {
    ...(current.styles || {}),
    disabled: [...disabled].sort(),
  };
  savePreferences(paths, current);
  return {
    ok: true,
    id: styleId,
    enabled: Boolean(enabled),
    disabledIds: current.styles.disabled,
  };
}

function resolveEngineStyleConfig(styleId, options = {}) {
  const reg = options.registry || loadRegistry(options);
  const pack = reg.byId[styleId];
  if (pack) {
    return {
      id: pack.id,
      version: pack.version,
      source: pack.scope,
      enabled: pack.enabled,
      geometry: pack.engine.geometry,
      rendering: pack.engine.rendering,
      motion: pack.engine.motion || null,
    };
  }
  const rejected = reg.invalid.find(entry => entry.id === styleId);
  if (rejected) throw Error(`Style Pack "${styleId}" rejected: ${rejected.errors.join('; ')}`);
  const fallback = LEGACY_ENGINE_FALLBACK[styleId];
  if (fallback) {
    return {
      id: styleId,
      version: 'legacy-fallback',
      source: 'legacy-fallback',
      enabled: true,
      geometry: fallback.geometry,
      rendering: fallback.rendering,
      motion: fallback.motion || null,
    };
  }
  return {
    id: styleId || 'clay',
    version: 'default-fallback',
    source: 'default-fallback',
    enabled: true,
    geometry: LEGACY_ENGINE_FALLBACK.clay.geometry,
    rendering: LEGACY_ENGINE_FALLBACK.clay.rendering,
    motion: LEGACY_ENGINE_FALLBACK.clay.motion || null,
  };
}

function toStudioStyleMap(registry) {
  const map = {};
  for (const s of registry.styles) {
    map[s.id] = [
      s.name,
      s.defaults.material,
      s.defaults.lighting,
      s.defaults.camera,
      s.defaults.motion,
      s.notes,
      s.evidence,
      s.enabled,
    ];
  }
  return map;
}

module.exports = {
  OFFICIAL_STYLE_ORDER,
  LEGACY_ENGINE_FALLBACK,
  getStyleDirs,
  loadRegistry,
  getStyle,
  loadStyleGuide,
  setStyleEnabled,
  resolveEngineStyleConfig,
  toStudioStyleMap,
};

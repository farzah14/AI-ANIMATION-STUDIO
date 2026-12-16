'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {loadRegistry} = require('./registry');
const {resolveRuntimeConfig} = require('../installer/config');

const CORE_COMMANDS = Object.freeze([
  {command: '/animation-studio', kind: 'core', action: 'menu', summary: 'Open AI Animation Studio main menu'},
  {command: '/animation-auto', kind: 'core', action: 'produce', mode: 'automatic', summary: 'Start automatic production from an idea'},
  {command: '/animation-guided', kind: 'core', action: 'produce', mode: 'guided', summary: 'Run guided interactive questionnaire'},
  {command: '/animation-advanced', kind: 'core', action: 'produce', mode: 'advanced', summary: 'Configure full camera, lighting, material, motion, ratio, and FPS'},
]);

const UTILITY_COMMANDS = Object.freeze([
  {command: '/animation-doctor', kind: 'utility', action: 'doctor', summary: 'Run System Doctor installation and dependency diagnostics'},
  {command: '/animation-render', kind: 'utility', action: 'render', summary: 'Continue or re-render a valid existing project'},
  {command: '/animation-settings', kind: 'utility', action: 'settings', summary: 'View or update studio settings with user permission'},
  {command: '/animation-help', kind: 'utility', action: 'help', summary: 'Show usage guide and available commands'},
]);

const STYLE_ALIASES = Object.freeze({
  clay: ['clay', 'toy diorama', 'plastisin'],
  miniature: ['miniature', 'premium miniature', 'miniatur', 'maket'],
  lowpoly: ['lowpoly', 'low-poly', 'low poly', 'cinematic low-poly'],
  voxel: ['voxel', 'voxelverse', 'kubus'],
  cutaway: ['cutaway', 'scientific cutaway', 'penampang'],
  cel: ['cel', 'cel-shaded', 'cel shaded', 'toon'],
  paper: ['paper', 'papercraft', 'paper craft', 'kertas'],
  cinematic: ['cinematic', 'cinematic stylized'],
});

function buildCommandCatalog(registry) {
  const styleCmds = registry.styles.map(s => ({
    command: s.command,
    kind: 'style',
    action: 'produce',
    styleId: s.id,
    styleName: s.name,
    enabled: s.enabled,
    version: s.version,
    summary: `Create animation in ${s.name} style`,
  }));
  return [...CORE_COMMANDS, ...styleCmds, ...UTILITY_COMMANDS];
}

function buildMainMenu(registry) {
  return {
    title: 'AI ANIMATION STUDIO',
    prompt: 'What would you like to create?',
    items: [
      {index: 1, id: 'auto', label: 'Create Animation Automatically', command: '/animation-auto'},
      {index: 2, id: 'guided', label: 'Guided Animation Studio', command: '/animation-guided'},
      {index: 3, id: 'advanced', label: 'Advanced Production', command: '/animation-advanced'},
      {index: 4, id: 'styles', label: 'Browse Animation Styles', styles: registry.enabledStyles.map((s, idx) => ({
        index: idx + 1,
        id: s.id,
        name: s.name,
        command: s.command,
        description: s.description,
      }))},
      {index: 5, id: 'render', label: 'Continue Existing Project', command: '/animation-render'},
      {index: 6, id: 'settings', label: 'Studio Settings', command: '/animation-settings'},
      {index: 7, id: 'doctor', label: 'System Doctor', command: '/animation-doctor'},
      {index: 8, id: 'help', label: 'Help', command: '/animation-help'},
    ],
  };
}

function detectPromptStyleMentions(promptText, registry) {
  if (!promptText || typeof promptText !== 'string') return [];
  const lower = promptText.toLowerCase();
  const matched = [];
  const styleIds = new Set([...Object.keys(STYLE_ALIASES), ...registry.styles.map(s => s.id)]);

  for (const id of styleIds) {
    const pack = registry.byId[id];
    const terms = new Set(STYLE_ALIASES[id] || [id]);
    if (pack?.name) terms.add(pack.name.toLowerCase());
    if (id.includes('-')) terms.add(id.replaceAll('-', ' '));

    let found = false;
    for (const term of terms) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
      if (re.test(lower)) {
        // Guard against generic words like "paper" / "kertas" unless paired with style cue or explicit "papercraft"
        if ((term === 'paper' || term === 'kertas') && !/(?:style|gaya|bergaya|pakai|dengan)\s+(?:paper|kertas)|papercraft/i.test(lower)) {
          continue;
        }
        if (term === 'clay' && !/(?:style|gaya|bergaya|pakai|dengan|animasi)\s+clay|clay\s+animation|toy diorama/i.test(lower)) {
          continue;
        }
        if (term === 'cinematic' && !/(?:style|gaya|bergaya|pakai|dengan)\s+cinematic|cinematic\s+stylized/i.test(lower)) {
          continue;
        }
        if (term === 'kubus' && !/(?:style|gaya|bergaya)\s+kubus/i.test(lower)) {
          continue;
        }
        if (term === 'penampang' && !/(?:style|gaya|bergaya)\s+penampang/i.test(lower)) {
          continue;
        }
        found = true;
        break;
      }
    }
    if (found) matched.push(id);
  }
  return [...new Set(matched)];
}

function extractParametersFromPrompt(promptText) {
  const extracted = {};
  if (!promptText || typeof promptText !== 'string') return extracted;
  const text = promptText;
  const lower = text.toLowerCase();

  // Duration: "30 detik", "15 seconds", "10s", "20 sec", "12 dtk"
  const durMatch = lower.match(/\b(\d{1,2})\s*(?:detik|dtk|seconds?|secs?|s)\b/);
  if (durMatch) {
    const secs = Number(durMatch[1]);
    if (Number.isInteger(secs) && secs >= 5 && secs <= 60) {
      extracted.seconds = secs;
    }
  }

  // FPS: "24 fps", "60fps", "30 fps"
  const fpsMatch = lower.match(/\b(24|30|60)\s*fps\b/);
  if (fpsMatch) extracted.fps = Number(fpsMatch[1]);

  // Aspect ratio: "16:9", "9:16", "1:1", "4:5"
  const ratioMatch = lower.match(/\b(16:9|9:16|1:1|4:5)\b/);
  if (ratioMatch) extracted.ratio = ratioMatch[1];
  else if (/\b(?:landscape|horizontal|widescreen)\b/.test(lower)) extracted.ratio = '16:9';
  else if (/\b(?:square|persegi)\b/.test(lower)) extracted.ratio = '1:1';

  // Quality: 720p/draft, 1080p/full hd, 2160p/4k/ultra
  if (/\b(?:2160p|4k|uhd|ultra)\b/.test(lower)) extracted.quality = 'ultra';
  else if (/\b(?:720p|draft|draf)\b/.test(lower)) extracted.quality = 'draft';
  else if (/\b(?:1080p|full\s*hd)\b/.test(lower)) extracted.quality = 'full';

  // Voice & provider
  if (/\b(?:silent|tanpa narasi|tanpa suara|mute|no voice|no narration)\b/.test(lower)) {
    extracted.voice = 'silent';
  } else if (/\b(?:english|bahasa inggris|narasi inggris|in english)\b/.test(lower)) {
    extracted.voice = 'en';
  } else if (/\b(?:indonesian|bahasa indonesia|narasi indonesia)\b/.test(lower)) {
    extracted.voice = 'id';
  }

  if (extracted.voice !== 'silent') {
    if (/\b(?:espeak|offline voice|narasi lokal|suara lokal|local voice|local tts)\b/.test(lower)) extracted.provider = 'local';
    else if (/\b(?:recorded|rekaman)\b/.test(lower)) extracted.provider = 'recorded';
    else if (/\b(?:edge tts|edge voice)\b/.test(lower)) extracted.provider = 'edge';
  }

  return extracted;
}

function findRenderableProjects(searchDir) {
  const root = path.resolve(searchDir || process.cwd());
  const candidates = [];
  if (!fs.existsSync(root)) return candidates;

  const isProjectDir = dir =>
    fs.existsSync(path.join(dir, 'storyboard.json')) ||
    (fs.existsSync(path.join(dir, 'brief.json')) && fs.existsSync(path.join(dir, 'cerita.json')));

  if (isProjectDir(root)) {
    candidates.push({
      dir: root,
      name: path.basename(root),
      hasPreview: fs.existsSync(path.join(root, 'out', 'preview.jpg')),
      hasVideo: fs.existsSync(path.join(root, 'out', 'video.mp4')),
    });
  }
  try {
    for (const ent of fs.readdirSync(root, {withFileTypes: true})) {
      if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name.startsWith('.')) continue;
      const child = path.join(root, ent.name);
      if (isProjectDir(child)) {
        candidates.push({
          dir: child,
          name: ent.name,
          hasPreview: fs.existsSync(path.join(child, 'out', 'preview.jpg')),
          hasVideo: fs.existsSync(path.join(child, 'out', 'video.mp4')),
        });
      }
    }
  } catch {
    // ignore unreadable dirs
  }
  return candidates;
}

function parseLeadingCommand(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return {command: null, args: ''};
  // Supports /animation-*, $animation-* (Codex/skill invocation), or explicit skill invocation token
  const m = trimmed.match(/^([/$])(animation-[a-z0-9-]+)(?:\s+([\s\S]*))?$/i);
  if (!m) return {command: null, args: trimmed};
  return {
    prefix: m[1],
    command: '/' + m[2].toLowerCase(),
    args: (m[3] || '').trim(),
  };
}

function routeCommand(rawInput, options = {}) {
  const studio = options.studio || require('../studio');
  const registry = options.registry || loadRegistry(options);
  const runtimeCfg = options.runtimeConfig || resolveRuntimeConfig(options);
  const overrides = options.overrides && typeof options.overrides === 'object' ? options.overrides : {};
  const catalog = buildCommandCatalog(registry);
  const parsed = parseLeadingCommand(rawInput);

  // Utility & hub commands
  if (parsed.command === '/animation-studio' && !parsed.args) {
    return {
      ok: true,
      status: 'menu',
      command: '/animation-studio',
      menu: buildMainMenu(registry),
      commands: catalog,
    };
  }
  if (parsed.command === '/animation-help') {
    return {
      ok: true,
      status: 'help',
      command: '/animation-help',
      commands: catalog,
      naturalLanguageFallback: 'You can also describe your animation directly in plain language, e.g. "Create a 30-second Voxelverse animation about life on Mars."',
    };
  }
  if (parsed.command === '/animation-doctor') {
    return {
      ok: true,
      status: 'utility',
      action: 'doctor',
      command: '/animation-doctor',
      args: parsed.args,
    };
  }
  if (parsed.command === '/animation-settings') {
    return {
      ok: true,
      status: 'utility',
      action: 'settings',
      command: '/animation-settings',
      args: parsed.args,
      requiresPermissionToModify: true,
      currentSettings: {
        profile: runtimeCfg.profile.id,
        voiceover: runtimeCfg.voiceover,
        defaultStyle: registry.defaultStyle,
        disabledStyles: registry.disabledIds,
        projectsDir: runtimeCfg.paths.projectsDir,
        outputDir: runtimeCfg.paths.outputDir,
      },
    };
  }
  if (parsed.command === '/animation-render') {
    const explicitTarget = parsed.args ? path.resolve(options.projectDir || process.cwd(), parsed.args) : null;
    if (explicitTarget && fs.existsSync(explicitTarget)) {
      const valid = fs.existsSync(path.join(explicitTarget, 'storyboard.json')) ||
        (fs.existsSync(path.join(explicitTarget, 'brief.json')) && fs.existsSync(path.join(explicitTarget, 'cerita.json')));
      if (!valid) {
        return {
          ok: false,
          status: 'invalid_project',
          command: '/animation-render',
          targetDir: explicitTarget,
          message: `Folder "${explicitTarget}" bukan proyek AI Animation Studio yang valid.`,
        };
      }
      return {
        ok: true,
        status: 'render_ready',
        action: 'render',
        command: '/animation-render',
        targetDir: explicitTarget,
      };
    }
    const candidates = findRenderableProjects(options.projectDir || process.cwd());
    if (candidates.length === 0) {
      return {
        ok: false,
        status: 'clarification_needed',
        command: '/animation-render',
        candidates: [],
        message: 'Tidak ditemukan proyek valid di direktori kerja saat ini. Sebutkan folder proyek yang ingin dirender.',
      };
    }
    if (candidates.length > 1) {
      return {
        ok: false,
        status: 'clarification_needed',
        command: '/animation-render',
        candidates,
        message: `Ditemukan ${candidates.length} proyek. Pilih proyek mana yang ingin dilanjutkan agar tidak menimpa proyek yang salah.`,
      };
    }
    return {
      ok: true,
      status: 'render_ready',
      action: 'render',
      command: '/animation-render',
      targetDir: candidates[0].dir,
      candidate: candidates[0],
    };
  }

  // Determine command intent for production commands
  let commandStyleId = null;
  let explicitMode = null;

  if (parsed.command === '/animation-auto' || parsed.command === '/animation-studio') {
    explicitMode = 'automatic';
  } else if (parsed.command === '/animation-guided') {
    explicitMode = 'guided';
  } else if (parsed.command === '/animation-advanced') {
    explicitMode = 'advanced';
  } else if (parsed.command && parsed.command.startsWith('/animation-')) {
    const byCmd = registry.byCommand[parsed.command];
    if (byCmd) {
      commandStyleId = byCmd.id;
    } else {
      const guessedId = parsed.command.slice('/animation-'.length);
      return {
        ok: false,
        status: 'style_not_installed',
        command: parsed.command,
        styleId: guessedId,
        message: `Style Pack "${guessedId}" tidak terpasang atau tidak dikenal. Gunakan /animation-help atau "styles list" untuk melihat style tersedia.`,
      };
    }
  }

  const promptText = parsed.args;
  const promptStyles = detectPromptStyleMentions(promptText, registry);
  const extracted = extractParametersFromPrompt(promptText);
  const merged = {...extracted, ...overrides};

  // Detect style conflict between command and explicit prompt text (never silently pick one!)
  if (commandStyleId && promptStyles.length > 0) {
    const conflicting = promptStyles.filter(id => id !== commandStyleId);
    if (conflicting.length > 0) {
      return {
        ok: false,
        status: 'clarification_needed',
        command: parsed.command,
        conflict: {
          type: 'style_conflict',
          commandStyle: commandStyleId,
          promptStyles: conflicting,
        },
        message: `Konflik style: command meminta "${commandStyleId}", tetapi prompt menyebut "${conflicting.join(', ')}". Pilih style mana yang ingin dipakai.`,
      };
    }
  }
  if (!commandStyleId && promptStyles.length > 1 && !overrides.style) {
    return {
      ok: false,
      status: 'clarification_needed',
      command: parsed.command || null,
      conflict: {
        type: 'multiple_prompt_styles',
        promptStyles,
      },
      message: `Prompt menyebut lebih dari satu style (${promptStyles.join(', ')}). Pilih satu style utama.`,
    };
  }

  const selectedStyleId = overrides.style || commandStyleId || promptStyles[0] || registry.defaultStyle;
  if (!selectedStyleId) {
    return {
      ok: false,
      status: 'no_active_styles',
      command: parsed.command || null,
      message: 'Belum ada Style Pack aktif yang terpasang. Pasang minimal satu style menggunakan "styles install <style-id>".',
    };
  }

  const stylePack = registry.byId[selectedStyleId];
  if (!stylePack) {
    return {
      ok: false,
      status: 'style_not_installed',
      command: parsed.command || null,
      styleId: selectedStyleId,
      message: `Style Pack "${selectedStyleId}" tidak terpasang di Registry. Pasang terlebih dahulu atau pilih style lain.`,
    };
  }
  if (!stylePack.enabled) {
    return {
      ok: false,
      status: 'style_disabled',
      command: parsed.command || null,
      styleId: selectedStyleId,
      message: `Style Pack "${selectedStyleId}" sedang dinonaktifkan. Aktifkan kembali dengan "styles enable ${selectedStyleId}" atau pilih style aktif lain.`,
    };
  }

  // Determine already-supplied vs missing info
  const hasIdea = Boolean(promptText && promptText.trim().length > 0);
  const guidedKeys = ['cast', 'seconds', 'voice', 'quality'];
  const advancedKeys = ['camera', 'material', 'lighting', 'motion', 'ratio', 'fps'];

  const hasAdvancedOverride = advancedKeys.some(k => merged[k] !== undefined);
  const hasGuidedOverride = guidedKeys.some(k => merged[k] !== undefined);

  let mode = explicitMode || (hasAdvancedOverride ? 'advanced' : hasGuidedOverride ? 'guided' : 'automatic');
  if (mode === 'automatic' && hasAdvancedOverride) mode = 'advanced';
  else if (mode === 'automatic' && hasGuidedOverride) mode = 'guided';
  else if (mode === 'guided' && hasAdvancedOverride) mode = 'advanced';

  // If no idea was supplied, ask ONLY for missing fields (never re-ask style!)
  if (!hasIdea) {
    const askOnly = ['idea'];
    if (explicitMode === 'guided') {
      if (!merged.seconds) askOnly.push('seconds');
      if (!merged.voice) askOnly.push('voice');
      if (!merged.cast) askOnly.push('cast');
    } else if (explicitMode === 'advanced') {
      askOnly.push('seconds', 'voice', 'camera', 'lighting', 'ratio', 'fps');
    }
    return {
      ok: true,
      status: 'needs_idea',
      command: parsed.command || null,
      mode,
      style: stylePack.id,
      styleName: stylePack.name,
      styleVersion: stylePack.version,
      guidePath: path.join(stylePack.packDir, stylePack.creativeGuidance.guideFile),
      supplied: {style: stylePack.id, ...merged},
      askOnly,
      skipQuestions: ['style', ...Object.keys(merged)],
      message: `Style "${stylePack.name}" dipilih. Tulis ide cerita animasi yang ingin dibuat.`,
    };
  }

  // Construct valid request object for studio.brief()
  const request = {mode, idea: promptText.trim(), style: stylePack.id};
  if (merged.provider && merged.voice !== 'silent') request.provider = merged.provider;
  if (merged.profile && merged.voice !== 'silent' && merged.provider !== 'recorded') request.profile = merged.profile;
  if (mode === 'guided' || mode === 'advanced') {
    for (const k of guidedKeys) {
      if (merged[k] !== undefined) request[k] = merged[k];
    }
  }
  if (mode === 'advanced') {
    for (const k of advancedKeys) {
      if (merged[k] !== undefined) request[k] = merged[k];
    }
  }

  const brief = studio.newBrief(request, runtimeCfg.voiceover, registry);
  return {
    ok: true,
    status: 'ready',
    command: parsed.command || null,
    naturalLanguage: !parsed.command,
    mode,
    style: stylePack.id,
    styleName: stylePack.name,
    styleVersion: stylePack.version,
    guidePath: path.join(stylePack.packDir, stylePack.creativeGuidance.guideFile),
    skipQuestions: ['style', 'idea', ...Object.keys(merged)],
    request: brief.request,
    brief,
  };
}

module.exports = {
  CORE_COMMANDS,
  UTILITY_COMMANDS,
  STYLE_ALIASES,
  buildCommandCatalog,
  buildMainMenu,
  detectPromptStyleMentions,
  extractParametersFromPrompt,
  parseLeadingCommand,
  routeCommand,
};

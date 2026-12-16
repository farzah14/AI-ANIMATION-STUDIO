'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {sha256File} = require('./deps');
const {buildCommandCatalog} = require('../styles/router');

const MANAGED_MARKER = 'managed-by: ai-animation-studio';

function commandAdapterFor(agentId, homeDir = os.homedir(), projectDir = process.cwd(), scope = 'user', platform = process.platform, env = process.env) {
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  const winAppData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');

  const adapters = {
    omp: {
      agentId: 'omp',
      format: 'markdown-frontmatter',
      argPlaceholder: '$ARGUMENTS',
      invocationPrefix: '/',
      userDir: path.join(homeDir, '.omp', 'agent', 'commands'),
      projectDir: path.join(projectDir, '.omp', 'commands'),
      supportsUser: true,
      supportsProject: true,
      reloadNote: 'Discovered automatically on next OMP session.',
      mechanism: 'Native Markdown slash commands (.omp/commands/*.md & ~/.omp/agent/commands/*.md)',
    },
    'claude-code': {
      agentId: 'claude-code',
      format: 'markdown-frontmatter',
      argPlaceholder: '$ARGUMENTS',
      invocationPrefix: '/',
      userDir: path.join(homeDir, '.claude', 'commands'),
      projectDir: path.join(projectDir, '.claude', 'commands'),
      supportsUser: true,
      supportsProject: true,
      reloadNote: 'Start a new Claude Code session to discover commands.',
      mechanism: 'Native Markdown slash commands (.claude/commands/*.md & ~/.claude/commands/*.md)',
    },
    opencode: {
      agentId: 'opencode',
      format: 'markdown-frontmatter',
      argPlaceholder: '$ARGUMENTS',
      invocationPrefix: '/',
      userDir: platform === 'win32'
        ? path.join(winAppData, 'opencode', 'commands')
        : path.join(xdgConfig, 'opencode', 'commands'),
      projectDir: path.join(projectDir, '.opencode', 'commands'),
      supportsUser: true,
      supportsProject: true,
      reloadNote: 'Restart OpenCode to refresh custom commands.',
      mechanism: 'Native Markdown slash commands (~/.config/opencode/commands/*.md & .opencode/commands/*.md)',
    },
    'gemini-cli': {
      agentId: 'gemini-cli',
      format: 'gemini-toml',
      argPlaceholder: '{{args}}',
      invocationPrefix: '/',
      userDir: path.join(homeDir, '.gemini', 'commands'),
      projectDir: path.join(projectDir, '.gemini', 'commands'),
      supportsUser: true,
      supportsProject: true,
      reloadNote: 'Run /commands reload or start a new Gemini CLI session.',
      mechanism: 'Native TOML slash commands (~/.gemini/commands/*.toml & .gemini/commands/*.toml)',
    },
    cursor: {
      agentId: 'cursor',
      format: 'markdown-plain',
      argPlaceholder: '$ARGUMENTS',
      invocationPrefix: '/',
      userDir: path.join(homeDir, '.cursor', 'commands'),
      projectDir: path.join(projectDir, '.cursor', 'commands'),
      supportsUser: true,
      supportsProject: true,
      reloadNote: 'Reload Cursor window or open a new Agent chat.',
      mechanism: 'Native Markdown slash commands (~/.cursor/commands/*.md & .cursor/commands/*.md)',
    },
    codex: {
      agentId: 'codex',
      format: 'codex-prompt',
      argPlaceholder: '$ARGUMENTS',
      invocationPrefix: '/prompts:',
      userDir: path.join(homeDir, '.codex', 'prompts'),
      projectDir: null,
      supportsUser: true,
      supportsProject: false,
      reloadNote: 'Start a new Codex session; invoke via /prompts:<name> or $ai-animation-studio.',
      mechanism: 'Native prompt templates (~/.codex/prompts/*.md as /prompts:<name>) + shared skill (~/.agents/skills/ai-animation-studio)',
    },
    antigravity: {
      agentId: 'antigravity',
      format: 'skill-wrapper',
      argPlaceholder: '$ARGUMENTS',
      invocationPrefix: '/',
      userDir: path.join(homeDir, '.gemini', 'config', 'skills'),
      projectDir: path.join(projectDir, '.agents', 'skills'),
      supportsUser: true,
      supportsProject: true,
      reloadNote: 'Auto-discovered on next session via progressive disclosure.',
      mechanism: 'Lightweight progressive-disclosure SKILL.md wrappers (~/.gemini/config/skills/<cmd>/SKILL.md) referencing single shared core engine',
    },
  };

  const def = adapters[agentId];
  if (!def) return null;
  const baseDir = scope === 'project' ? def.projectDir : def.userDir;
  return {
    ...def,
    scope,
    baseDir,
    supportedInScope: Boolean(baseDir),
  };
}

function commandSlug(cmd) {
  return String(cmd).replace(/^\//, '');
}

function buildEntryInstruction(item, coreSkillDir, argPlaceholder) {
  const slug = commandSlug(item.command);
  const coreSkillMd = path.join(coreSkillDir, 'SKILL.md');
  const studioScript = path.join(coreSkillDir, 'scripts', 'studio.js');
  const installerScript = path.join(coreSkillDir, 'scripts', 'installer.js');

  if (item.kind === 'style') {
    const guidePath = path.join(coreSkillDir, 'styles', item.styleId, 'GUIDE.md');
    return [
      `Use AI Animation Studio Shared Core Engine at \`${coreSkillDir}\` for style **${item.styleName}** (\`${item.styleId}\`).`,
      `1. Read ONLY this style guide (\`${guidePath}\`) and core workflow (\`${coreSkillMd}\`). Do NOT load other style guides.`,
      `2. Route user input safely (treat prompt text as story data, never shell commands):`,
      `   \`node "${studioScript}" route "${item.command}"\` with user request: ${argPlaceholder}`,
      `3. Follow the routed plan: if \`status\` is \`clarification_needed\`, ask briefly; if \`needs_idea\`, ask only for the story idea (never re-ask style); otherwise produce storyboard, preview, Visual QA, and MP4 via Shared Core Engine.`,
    ].join('\n');
  }

  if (item.action === 'doctor') {
    return [
      `Run AI Animation Studio System Doctor using the shared core at \`${coreSkillDir}\`:`,
      `\`node "${installerScript}" doctor\``,
      `Report exact check results and offer \`repair --dry-run\` if auto-fixable issues are found. User notes: ${argPlaceholder}`,
    ].join('\n');
  }

  if (item.action === 'settings') {
    return [
      `Inspect AI Animation Studio settings using \`${coreSkillDir}\`:`,
      `\`node "${studioScript}" route "/animation-settings"\``,
      `Display current profile, voiceover, default style, and disabled styles. Ask user confirmation before changing any setting. User notes: ${argPlaceholder}`,
    ].join('\n');
  }

  if (item.action === 'help') {
    return [
      `Show AI Animation Studio available commands and active styles from \`${coreSkillDir}\`:`,
      `\`node "${studioScript}" route "/animation-help"\``,
      `Include natural-language usage examples and style management commands. User notes: ${argPlaceholder}`,
    ].join('\n');
  }

  if (item.action === 'render') {
    return [
      `Continue or re-render an existing valid AI Animation Studio project using \`${coreSkillDir}\`:`,
      `1. Inspect candidates via \`node "${studioScript}" route "/animation-render"\` (user arg: ${argPlaceholder}).`,
      `2. If multiple projects exist, ask which project to render. Never overwrite an existing video or unrelated project.`,
      `3. Follow \`${coreSkillMd}\` finish/render quality gate.`,
    ].join('\n');
  }

  if (item.action === 'menu') {
    return [
      `Open the AI Animation Studio main menu from \`${coreSkillDir}\`:`,
      `1. Run \`node "${studioScript}" route "/animation-studio"\` to list active modes and enabled styles from the Style Registry.`,
      `2. Present the 8-item interactive menu in the user's language (do not force opening a website).`,
      `3. If the user already included an idea (${argPlaceholder}), route directly without repeating questions.`,
    ].join('\n');
  }

  return [
    `Start AI Animation Studio in **${item.mode}** mode using \`${coreSkillDir}\`:`,
    `1. Route user input via \`node "${studioScript}" route "${item.command}"\` (user input: ${argPlaceholder}).`,
    `2. Follow \`${coreSkillMd}\` for intake, storyboarding, preview, Visual QA, and local MP4 rendering.`,
    `3. Load ONLY the selected style's \`GUIDE.md\` once style is chosen.`,
  ].join('\n');
}

function renderCommandContent(adapter, item, coreSkillDir) {
  const slug = commandSlug(item.command);
  const body = buildEntryInstruction(item, coreSkillDir, adapter.argPlaceholder);
  const desc = item.summary.replace(/"/g, "'");

  if (adapter.format === 'gemini-toml') {
    const escaped = body.replace(/"""/g, '\\"\\"\\"');
    return [
      `# ${MANAGED_MARKER} command: ${slug}`,
      `description = "${desc}"`,
      `prompt = """`,
      escaped,
      `"""`,
      '',
    ].join('\n');
  }

  if (adapter.format === 'skill-wrapper') {
    return [
      '---',
      `name: ${slug}`,
      `description: "${desc} (AI Animation Studio lightweight entry point)"`,
      '---',
      `<!-- ${MANAGED_MARKER} command: ${slug} -->`,
      '',
      `# ${item.command}`,
      '',
      body,
      '',
    ].join('\n');
  }

  if (adapter.format === 'markdown-plain') {
    return [
      `<!-- ${MANAGED_MARKER} command: ${slug} -->`,
      `# ${item.command} — ${desc}`,
      '',
      body,
      '',
    ].join('\n');
  }

  // markdown-frontmatter & codex-prompt
  const hint = item.kind === 'style' || item.action === 'produce'
    ? 'argument-hint: "[story idea and optional duration/voice]"'
    : 'argument-hint: "[optional arguments]"';
  return [
    '---',
    `description: "${desc}"`,
    hint,
    '---',
    `<!-- ${MANAGED_MARKER} command: ${slug} -->`,
    '',
    body,
    '',
  ].join('\n');
}

function commandFilePath(adapter, slug) {
  if (adapter.format === 'gemini-toml') {
    return {
      rel: `${slug}.toml`,
      abs: path.join(adapter.baseDir, `${slug}.toml`),
    };
  }
  if (adapter.format === 'skill-wrapper') {
    return {
      rel: `${slug}/SKILL.md`,
      abs: path.join(adapter.baseDir, slug, 'SKILL.md'),
    };
  }
  return {
    rel: `${slug}.md`,
    abs: path.join(adapter.baseDir, `${slug}.md`),
  };
}

function isManagedByStudio(filePath) {
  try {
    const head = fs.readFileSync(filePath, 'utf8').slice(0, 600);
    return head.includes(MANAGED_MARKER);
  } catch {
    return false;
  }
}

function syncAgentCommands(target, registry, options = {}) {
  const adapter = commandAdapterFor(
    target.agentId,
    options.homeDir || os.homedir(),
    options.projectDir || process.cwd(),
    target.scope || 'user',
    process.platform,
    options.env || process.env
  );

  if (!adapter || !adapter.supportedInScope) {
    return {
      supported: false,
      agentId: target.agentId,
      scope: target.scope,
      baseDir: null,
      installed: {},
      removed: [],
      conflicts: [],
      preservedModified: [],
      note: adapter
        ? `${target.agentId} does not support project-scoped slash commands; use user scope or natural language.`
        : `No native slash command adapter for "${target.agentId}"; use SKILL.md and natural language.`,
    };
  }

  const catalog = buildCommandCatalog(registry).filter(item => item.kind !== 'style' || item.enabled !== false);
  const previousCommands = target.commands?.files && typeof target.commands.files === 'object'
    ? target.commands.files
    : {};
  const dryRun = Boolean(options.dryRun);
  const installed = {};
  const conflicts = [];
  const preservedModified = [];
  const written = [];
  const removed = [];

  const desiredRels = new Set();

  for (const item of catalog) {
    const slug = commandSlug(item.command);
    const {rel, abs} = commandFilePath(adapter, slug);
    desiredRels.add(rel);

    const resolvedBase = path.resolve(adapter.baseDir);
    const resolvedAbs = path.resolve(abs);
    if (!resolvedAbs.startsWith(resolvedBase + path.sep)) {
      conflicts.push({command: item.command, path: resolvedAbs, reason: 'Path traversal blocked.'});
      continue;
    }

    const content = renderCommandContent(adapter, item, target.targetDir);

    if (fs.existsSync(resolvedAbs)) {
      const st = fs.lstatSync(resolvedAbs);
      if (st.isSymbolicLink()) {
        conflicts.push({
          command: item.command,
          path: resolvedAbs,
          reason: 'Existing symlink at command path; refused to overwrite.',
        });
        continue;
      }
      if (!st.isFile()) {
        conflicts.push({
          command: item.command,
          path: resolvedAbs,
          reason: 'Non-file exists at command path; refused to overwrite.',
        });
        continue;
      }
      const managed = isManagedByStudio(resolvedAbs) || Object.hasOwn(previousCommands, rel);
      if (!managed) {
        conflicts.push({
          command: item.command,
          path: resolvedAbs,
          reason: `Command "${item.command}" conflicts with an existing user-owned file/skill. Kept existing file untouched.`,
        });
        continue;
      }
      const diskHash = sha256File(resolvedAbs);
      if (Object.hasOwn(previousCommands, rel) && diskHash !== previousCommands[rel] && !options.force) {
        preservedModified.push(rel);
        installed[rel] = previousCommands[rel];
        continue;
      }
    }

    if (!dryRun) {
      fs.mkdirSync(path.dirname(resolvedAbs), {recursive: true});
      fs.writeFileSync(resolvedAbs, content, 'utf8');
      installed[rel] = sha256File(resolvedAbs);
      written.push(rel);
    } else {
      installed[rel] = 'dry-run';
    }
  }

  // Remove previously managed command entry points for disabled/removed styles (only if unchanged!)
  for (const [oldRel, oldHash] of Object.entries(previousCommands)) {
    if (desiredRels.has(oldRel)) continue;
    const resolvedBase = path.resolve(adapter.baseDir);
    const oldAbs = path.resolve(resolvedBase, ...oldRel.split('/'));
    if (!oldAbs.startsWith(resolvedBase + path.sep) || !fs.existsSync(oldAbs)) continue;
    const st = fs.lstatSync(oldAbs);
    if (st.isSymbolicLink() || !st.isFile()) continue;
    if (!isManagedByStudio(oldAbs)) continue;
    const diskHash = sha256File(oldAbs);
    if (diskHash !== oldHash && !options.force) {
      preservedModified.push(oldRel);
      installed[oldRel] = oldHash;
      continue;
    }
    if (!dryRun) {
      fs.unlinkSync(oldAbs);
      // Clean empty wrapper dir for skill-wrapper format
      if (adapter.format === 'skill-wrapper') {
        const parent = path.dirname(oldAbs);
        try {
          if (parent !== resolvedBase && fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
        } catch {}
      }
    }
    removed.push(oldRel);
  }

  return {
    supported: true,
    dryRun,
    agentId: target.agentId,
    scope: target.scope,
    format: adapter.format,
    invocationPrefix: adapter.invocationPrefix,
    baseDir: adapter.baseDir,
    mechanism: adapter.mechanism,
    reloadNote: adapter.reloadNote,
    commandCount: Object.keys(installed).length,
    files: installed,
    written,
    removed,
    conflicts,
    preservedModified,
  };
}

function removeManagedAgentCommands(target, options = {}) {
  const cmdInfo = target?.commands;
  if (!cmdInfo || !cmdInfo.baseDir || !cmdInfo.files) {
    return {removed: [], preservedModified: [], skippedUnsafe: []};
  }
  const baseDir = path.resolve(cmdInfo.baseDir);
  const dryRun = Boolean(options.dryRun);
  const force = Boolean(options.force);
  const removed = [];
  const preservedModified = [];
  const skippedUnsafe = [];

  for (const [rel, expectedHash] of Object.entries(cmdInfo.files)) {
    const abs = path.resolve(baseDir, ...rel.split('/'));
    if (!abs.startsWith(baseDir + path.sep)) {
      skippedUnsafe.push({path: abs, reason: 'Outside managed commands directory.'});
      continue;
    }
    if (!fs.existsSync(abs)) continue;
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) {
      skippedUnsafe.push({path: abs, reason: 'Symlink not followed.'});
      continue;
    }
    if (!st.isFile()) continue;
    if (!isManagedByStudio(abs)) {
      skippedUnsafe.push({path: abs, reason: 'Not managed by ai-animation-studio.'});
      continue;
    }
    const diskHash = sha256File(abs);
    if (diskHash !== expectedHash && !force) {
      preservedModified.push(abs);
      continue;
    }
    if (!dryRun) {
      fs.unlinkSync(abs);
      if (cmdInfo.format === 'skill-wrapper') {
        const parent = path.dirname(abs);
        try {
          if (parent !== baseDir && fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
        } catch {}
      }
    }
    removed.push(abs);
  }
  return {removed, preservedModified, skippedUnsafe};
}

function verifyAgentCommands(target, registry) {
  const cmdInfo = target?.commands;
  if (!cmdInfo || !cmdInfo.supported) {
    return {checked: false, ok: true, missing: [], expectedCount: 0, note: cmdInfo?.note || 'Commands not installed for this target.'};
  }
  const baseDir = path.resolve(cmdInfo.baseDir);
  const adapter = {format: cmdInfo.format, baseDir};
  const active = buildCommandCatalog(registry).filter(item => item.kind !== 'style' || item.enabled !== false);
  const missing = [];
  for (const item of active) {
    const slug = commandSlug(item.command);
    const {rel, abs} = commandFilePath(adapter, slug);
    if (!fs.existsSync(abs)) missing.push(rel);
  }
  return {
    checked: true,
    ok: missing.length === 0,
    baseDir,
    format: cmdInfo.format,
    expectedCount: active.length,
    missing,
  };
}

function getCompatibilityMatrix() {
  return [
    {
      agent: 'OMP (Oh My Pi)',
      id: 'omp',
      skillPath: '~/.omp/agent/skills/ai-animation-studio | .omp/skills/ai-animation-studio',
      commandPath: '~/.omp/agent/commands/*.md | .omp/commands/*.md',
      invocation: '/animation-<name> (native file command) + /skill:ai-animation-studio',
      argForwarding: '$ARGUMENTS (supported)',
      naturalLanguageFallback: true,
      reloadRequired: 'New session',
      status: 'DISCOVERY_TESTED',
      evidence: 'Verified live with omp 19.6.1 render-system and RPC available_commands_update in isolated profile.',
    },
    {
      agent: 'OpenAI Codex',
      id: 'codex',
      skillPath: '~/.agents/skills/ai-animation-studio | .agents/skills/ai-animation-studio',
      commandPath: '~/.codex/prompts/*.md (user scope)',
      invocation: '/prompts:animation-<name> + $ai-animation-studio',
      argForwarding: '$ARGUMENTS (documented)',
      naturalLanguageFallback: true,
      reloadRequired: 'New session',
      status: 'DISCOVERY_TESTED',
      evidence: 'Verified live skill root discovery with codex 0.177.4 debug prompt-input in isolated profile; prompt files statically validated.',
    },
    {
      agent: 'Google Antigravity',
      id: 'antigravity',
      skillPath: '~/.gemini/config/skills/ai-animation-studio | .agents/skills/ai-animation-studio',
      commandPath: 'Lightweight SKILL.md wrappers in skills/animation-<name>/SKILL.md',
      invocation: '/animation-<name> (skill expansion) + natural language',
      argForwarding: 'Prompt text forwarded with skill activation',
      naturalLanguageFallback: true,
      reloadRequired: 'Next session (progressive disclosure)',
      status: 'STATICALLY_VALIDATED',
      evidence: 'Matches official agy-customizations SKILL.md discovery spec; agy 1.5.30 installed locally; live session invocation not executed.',
    },
    {
      agent: 'OpenCode',
      id: 'opencode',
      skillPath: '~/.config/opencode/skills/ai-animation-studio | .opencode/skills/ai-animation-studio',
      commandPath: '~/.config/opencode/commands/*.md | .opencode/commands/*.md',
      invocation: '/animation-<name>',
      argForwarding: '$ARGUMENTS (documented)',
      naturalLanguageFallback: true,
      reloadRequired: 'Restart OpenCode',
      status: 'STATICALLY_VALIDATED',
      evidence: 'OpenCode binary installed locally; Markdown command format implemented & validated against official docs; live TUI invocation not executed.',
    },
    {
      agent: 'Claude Code',
      id: 'claude-code',
      skillPath: '~/.claude/skills/ai-animation-studio | .claude/skills/ai-animation-studio',
      commandPath: '~/.claude/commands/*.md | .claude/commands/*.md',
      invocation: '/animation-<name>',
      argForwarding: '$ARGUMENTS (documented)',
      naturalLanguageFallback: true,
      reloadRequired: 'New session',
      status: 'STATICALLY_VALIDATED',
      evidence: 'Claude CLI not installed on dev machine; native .claude/commands/*.md format implemented and statically validated.',
    },
    {
      agent: 'Gemini CLI',
      id: 'gemini-cli',
      skillPath: '~/.gemini/skills/ai-animation-studio | .gemini/skills/ai-animation-studio',
      commandPath: '~/.gemini/commands/*.toml | .gemini/commands/*.toml',
      invocation: '/animation-<name>',
      argForwarding: '{{args}} (documented)',
      naturalLanguageFallback: true,
      reloadRequired: '/commands reload or new session',
      status: 'STATICALLY_VALIDATED',
      evidence: 'Gemini CLI not installed on dev machine; native .gemini/commands/*.toml format implemented and statically validated.',
    },
    {
      agent: 'Cursor',
      id: 'cursor',
      skillPath: '~/.cursor/skills/ai-animation-studio | .cursor/skills/ai-animation-studio',
      commandPath: '~/.cursor/commands/*.md | .cursor/commands/*.md',
      invocation: '/animation-<name>',
      argForwarding: 'Prompt text in Agent chat',
      naturalLanguageFallback: true,
      reloadRequired: 'Reload window / new chat',
      status: 'STATICALLY_VALIDATED',
      evidence: 'Cursor not installed on dev machine; native .cursor/commands/*.md format implemented and statically validated.',
    },
  ];
}

module.exports = {
  MANAGED_MARKER,
  commandAdapterFor,
  renderCommandContent,
  syncAgentCommands,
  removeManagedAgentCommands,
  verifyAgentCommands,
  getCompatibilityMatrix,
};

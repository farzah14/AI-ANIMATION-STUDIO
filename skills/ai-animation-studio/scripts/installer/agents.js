'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {SKILL_NAME} = require('./constants');
const {findExecutable} = require('./detect');
const {sha256File} = require('./deps');
const {backupUserModified} = require('./recovery');

const REQUIRED_SKILL_FILES = [
  'SKILL.md',
  'config/defaults.json',
  'scripts/studio.js',
  'scripts/render.js',
  'scripts/qa.js',
  'scripts/scene.js',
  'scripts/environment.js',
  'scripts/sequence.js',
  'scripts/build_glb.py',
  'scripts/audio.py',
  'scripts/local_voice.py',
  'scripts/verify_audio.py',
  'scripts/scan.py',
  'scripts/installer.js',
  'scripts/installer/recovery.js',
  'scripts/installer/commands.js',
  'scripts/installer/styles-manager.js',
  'scripts/styles/schema.js',
  'scripts/styles/registry.js',
  'scripts/styles/router.js',
  'engine/package.json',
  'engine/package-lock.json',
  'engine/preview.cjs',
  'engine/remotion.config.ts',
  'engine/src/render-config.json',
  'engine/src/style-config.json',
  'assets/audio/credits.txt',
];

const EXCLUDED_NAMES = new Set([
  'node_modules',
  '.git',
  '.venv',
  '__pycache__',
  '.DS_Store',
  'Thumbs.db',
]);

function agentDefinitions(homeDir = os.homedir(), projectDir = process.cwd(), platform = process.platform, env = process.env) {
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  const winAppData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');

  return {
    antigravity: {
      id: 'antigravity',
      name: 'Google Antigravity',
      cliNames: ['agy'],
      detectDirs: [path.join(homeDir, '.gemini', 'config'), path.join(homeDir, '.gemini', 'antigravity')],
      userSkillDir: path.join(homeDir, '.gemini', 'config', 'skills', SKILL_NAME),
      projectSkillDir: path.join(projectDir, '.agents', 'skills', SKILL_NAME),
      scopes: ['user', 'project'],
      reloadMethod: 'Open a new session and verify skill discovery.',
      supportsTerminal: true,
      supportsImageInspection: true,
      toolNotes: 'Requires command execution and file read permissions.',
      docsReference: 'Antigravity Customization System (~/.gemini/config/skills & .agents/skills)',
    },
    'claude-code': {
      id: 'claude-code',
      name: 'Claude Code',
      cliNames: ['claude'],
      detectDirs: [path.join(homeDir, '.claude')],
      userSkillDir: path.join(homeDir, '.claude', 'skills', SKILL_NAME),
      projectSkillDir: path.join(projectDir, '.claude', 'skills', SKILL_NAME),
      scopes: ['user', 'project'],
      reloadMethod: 'Start a new Claude Code session to pick up the installed skill.',
      supportsTerminal: true,
      supportsImageInspection: true,
      toolNotes: 'Requires Bash tool execution and Read tool for preview image review.',
      docsReference: 'Claude Code Agent Skills (~/.claude/skills & .claude/skills)',
    },
    codex: {
      id: 'codex',
      name: 'OpenAI Codex',
      cliNames: ['codex'],
      detectDirs: [path.join(homeDir, '.codex'), path.join(homeDir, '.agents')],
      userSkillDir: path.join(homeDir, '.agents', 'skills', SKILL_NAME),
      projectSkillDir: path.join(projectDir, '.agents', 'skills', SKILL_NAME),
      scopes: ['user', 'project'],
      reloadMethod: 'Start a new Codex session to discover the installed skill.',
      supportsTerminal: true,
      supportsImageInspection: true,
      toolNotes: 'Uses standard ~/.agents/skills/ discovery path; requires shell access.',
      docsReference: 'OpenAI Codex Agent Skills (~/.agents/skills & .agents/skills)',
    },
    'gemini-cli': {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      cliNames: ['gemini'],
      detectDirs: [path.join(homeDir, '.gemini', 'skills')],
      userSkillDir: path.join(homeDir, '.gemini', 'skills', SKILL_NAME),
      projectSkillDir: path.join(projectDir, '.gemini', 'skills', SKILL_NAME),
      scopes: ['user', 'project'],
      reloadMethod: 'Run /skills reload inside Gemini CLI or start a new session.',
      supportsTerminal: true,
      supportsImageInspection: true,
      toolNotes: 'Supports /skills list and /skills reload.',
      docsReference: 'Gemini CLI Agent Skills (~/.gemini/skills & .gemini/skills)',
    },
    opencode: {
      id: 'opencode',
      name: 'OpenCode',
      cliNames: ['opencode'],
      detectDirs: [
        path.join(xdgConfig, 'opencode'),
        path.join(homeDir, '.opencode'),
      ],
      userSkillDir: platform === 'win32'
        ? path.join(winAppData, 'opencode', 'skills', SKILL_NAME)
        : path.join(xdgConfig, 'opencode', 'skills', SKILL_NAME),
      projectSkillDir: path.join(projectDir, '.opencode', 'skills', SKILL_NAME),
      scopes: ['user', 'project'],
      reloadMethod: 'Restart OpenCode to refresh discovered skills.',
      supportsTerminal: true,
      supportsImageInspection: 'model-dependent',
      toolNotes: 'Image QA inspection depends on the selected multimodal model.',
      docsReference: 'OpenCode Skills (~/.config/opencode/skills & .opencode/skills)',
    },
    omp: {
      id: 'omp',
      name: 'OMP (Oh My Pi)',
      cliNames: ['omp'],
      detectDirs: [path.join(homeDir, '.omp')],
      userSkillDir: path.join(homeDir, '.omp', 'agent', 'skills', SKILL_NAME),
      projectSkillDir: path.join(projectDir, '.omp', 'skills', SKILL_NAME),
      scopes: ['user', 'project'],
      reloadMethod: 'Start a new OMP session to reload skills.',
      supportsTerminal: true,
      supportsImageInspection: 'model-dependent',
      toolNotes: 'Image QA inspection depends on the configured model provider.',
      docsReference: 'OMP Agent Skills (~/.omp/agent/skills & .omp/skills)',
    },
    cursor: {
      id: 'cursor',
      name: 'Cursor',
      cliNames: ['cursor'],
      detectDirs: [path.join(homeDir, '.cursor')],
      userSkillDir: path.join(homeDir, '.cursor', 'skills', SKILL_NAME),
      projectSkillDir: path.join(projectDir, '.cursor', 'skills', SKILL_NAME),
      scopes: ['user', 'project'],
      reloadMethod: 'Reload Cursor window or start a new Agent chat.',
      supportsTerminal: true,
      supportsImageInspection: true,
      toolNotes: 'Requires Cursor Agent terminal execution enabled.',
      docsReference: 'Cursor Skills (~/.cursor/skills & .cursor/skills)',
    },
  };
}

function detectAgents(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const projectDir = options.projectDir || process.cwd();
  const env = options.env || process.env;
  const defs = agentDefinitions(homeDir, projectDir, process.platform, env);

  return Object.values(defs).map(def => {
    const cliPath = findExecutable(def.cliNames, null, env);
    const existingDir = def.detectDirs.find(d => fs.existsSync(d)) || null;
    const detected = Boolean(cliPath || existingDir);
    const userInstalled = fs.existsSync(path.join(def.userSkillDir, 'SKILL.md'));
    const projectInstalled = fs.existsSync(path.join(def.projectSkillDir, 'SKILL.md'));

    return {
      ...def,
      detected,
      cliPath,
      configDirFound: existingDir,
      installedInUserScope: userInstalled,
      installedInProjectScope: projectInstalled,
    };
  });
}

function resolveAgentTarget(agentId, options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const projectDir = options.projectDir || process.cwd();
  const scope = options.scope || 'user';
  const env = options.env || process.env;

  if (agentId === 'custom') {
    if (!options.customDir) throw Error('Custom agent installation requires --target-dir <path>.');
    const resolved = path.resolve(options.customDir);
    return {
      agentId: 'custom',
      agentName: 'Custom SKILL.md Agent',
      scope: 'custom',
      targetDir: path.basename(resolved) === SKILL_NAME ? resolved : path.join(resolved, SKILL_NAME),
      reloadMethod: 'Follow your agent documentation to reload SKILL.md skills.',
    };
  }

  const defs = agentDefinitions(homeDir, projectDir, process.platform, env);
  const def = defs[agentId];
  if (!def) {
    throw Error(`Unsupported agent "${agentId}". Supported: ${Object.keys(defs).join(', ')}, custom.`);
  }
  if (!['user', 'project'].includes(scope)) {
    throw Error(`Invalid scope "${scope}". Use "user" or "project".`);
  }

  return {
    agentId: def.id,
    agentName: def.name,
    scope,
    targetDir: scope === 'project' ? def.projectSkillDir : def.userSkillDir,
    reloadMethod: def.reloadMethod,
  };
}

function parseSkillFrontmatter(skillMdPath) {
  if (!fs.existsSync(skillMdPath)) return {valid: false, error: 'SKILL.md not found'};
  const text = fs.readFileSync(skillMdPath, 'utf8');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {valid: false, error: 'Missing YAML frontmatter in SKILL.md'};
  const body = m[1];
  const nameMatch = body.match(/^name:\s*(.+)$/m);
  const hasDesc = /^description:/m.test(body);
  const name = nameMatch ? nameMatch[1].trim().replace(/^['"]|['"]$/g, '') : '';
  if (name !== SKILL_NAME) {
    return {valid: false, error: `Unexpected frontmatter name "${name}" (expected "${SKILL_NAME}")`};
  }
  if (!hasDesc) {
    return {valid: false, error: 'Missing description field in SKILL.md frontmatter'};
  }
  return {valid: true, name, hasDescription: true};
}

function listDistributionFiles(sourceRoot, options = {}) {
  const files = [];
  const resolvedRoot = path.resolve(sourceRoot);
  const includeStyles = options.includeStyles === undefined ? 'all' : options.includeStyles;
  const allowedStyleSet = Array.isArray(includeStyles) ? new Set(includeStyles) : null;

  function walk(relDir) {
    const absDir = relDir ? path.join(resolvedRoot, relDir) : resolvedRoot;
    const entries = fs.readdirSync(absDir, {withFileTypes: true});
    for (const ent of entries) {
      if (EXCLUDED_NAMES.has(ent.name)) continue;
      if (ent.name.endsWith('.pyc') || ent.name.endsWith('.tmp')) continue;
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      // Refuse symlinks to avoid escaping source tree or copying unexpected host files
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (relDir === 'styles' && includeStyles !== 'all') {
          if (includeStyles === 'none') continue;
          if (allowedStyleSet && !allowedStyleSet.has(ent.name)) continue;
        }
        walk(rel);
      } else if (ent.isFile()) {
        files.push(rel);
      }
    }
  }
  walk('');
  return files.sort();
}

function assertSafeTarget(targetDir) {
  const resolved = path.resolve(targetDir);
  if (resolved === path.parse(resolved).root) {
    throw Error(`Refusing to install into filesystem root: ${resolved}`);
  }
  if (fs.existsSync(resolved)) {
    const lstat = fs.lstatSync(resolved);
    if (lstat.isSymbolicLink()) {
      throw Error(`Refusing to overwrite symlink target: ${resolved}`);
    }
  }
  return resolved;
}

function verifyInstalledSkill(targetDir) {
  const resolved = path.resolve(targetDir);
  const missing = [];
  for (const rel of REQUIRED_SKILL_FILES) {
    const abs = path.join(resolved, ...rel.split('/'));
    if (!fs.existsSync(abs)) missing.push(rel);
  }
  const frontmatter = parseSkillFrontmatter(path.join(resolved, 'SKILL.md'));
  return {
    ok: missing.length === 0 && frontmatter.valid,
    targetDir: resolved,
    missing,
    frontmatter,
  };
}

function installSkillToTarget(sourceSkillRoot, targetInfo, options = {}) {
  const srcRoot = path.resolve(sourceSkillRoot);
  const targetDir = assertSafeTarget(targetInfo.targetDir);

  if (srcRoot === targetDir) {
    const verify = verifyInstalledSkill(targetDir);
    const relFiles = listDistributionFiles(srcRoot, {includeStyles: options.includeStyles});
    const manifestFiles = Object.fromEntries(
      relFiles.map(rel => [rel, sha256File(path.join(srcRoot, ...rel.split('/')))])
    );
    return {
      ok: verify.ok,
      sameDirectory: true,
      dryRun: Boolean(options.dryRun),
      agentId: targetInfo.agentId,
      agentName: targetInfo.agentName,
      scope: targetInfo.scope,
      targetDir,
      fileCount: relFiles.length,
      files: manifestFiles,
      verification: verify,
      reloadMethod: targetInfo.reloadMethod,
    };
  }

  const relFiles = listDistributionFiles(srcRoot, {includeStyles: options.includeStyles});
  if (options.dryRun) {
    return {
      ok: true,
      sameDirectory: false,
      dryRun: true,
      agentId: targetInfo.agentId,
      agentName: targetInfo.agentName,
      scope: targetInfo.scope,
      targetDir,
      fileCount: relFiles.length,
      files: {},
      reloadMethod: targetInfo.reloadMethod,
    };
  }

  // Idempotent update with user-modification protection
  fs.mkdirSync(targetDir, {recursive: true});
  const previousFiles = options.previousFiles && typeof options.previousFiles === 'object' ? options.previousFiles : null;
  const protectModified = options.protectModified !== false;
  const forceOverwriteModified = Boolean(options.forceOverwriteModified);
  const onlyMissing = Boolean(options.onlyMissing);
  const forceSet = new Set(Array.isArray(options.forceFiles) ? options.forceFiles : []);

  const manifestFiles = {};
  const preservedModified = [];
  const restoredFiles = [];
  const forcedOverwriteBackups = [];

  for (const rel of relFiles) {
    const srcFile = path.join(srcRoot, ...rel.split('/'));
    const destFile = path.join(targetDir, ...rel.split('/'));
    // Guard against path traversal
    if (!destFile.startsWith(targetDir + path.sep)) {
      throw Error(`Path traversal blocked: ${rel}`);
    }
    fs.mkdirSync(path.dirname(destFile), {recursive: true});
    const srcHash = sha256File(srcFile);
    let needCopy = true;
    let isModifiedByUser = false;

    if (fs.existsSync(destFile)) {
      const st = fs.lstatSync(destFile);
      if (st.isSymbolicLink()) {
        throw Error(`Refusing to overwrite symlink inside target: ${destFile}`);
      }
      if (st.isFile()) {
        const diskHash = sha256File(destFile);
        if (diskHash === srcHash) {
          needCopy = false;
        } else if (previousFiles && Object.hasOwn(previousFiles, rel) && diskHash !== previousFiles[rel]) {
          isModifiedByUser = true;
        } else if (onlyMissing && !forceSet.has(rel)) {
          needCopy = false;
        }
      }
    }

    if (isModifiedByUser) {
      if (protectModified && !forceOverwriteModified && !forceSet.has(rel)) {
        preservedModified.push(rel);
        // Preserve original distribution baseline hash so future updates/uninstalls keep protecting this edit
        manifestFiles[rel] = previousFiles[rel];
        continue;
      }
      forcedOverwriteBackups.push(rel);
    }

    if (needCopy) {
      if (isModifiedByUser && options.backupsDir) {
        backupUserModified(targetDir, [rel], options.backupsDir);
      }
      fs.copyFileSync(srcFile, destFile);
      restoredFiles.push(rel);
      if (process.platform !== 'win32' && (rel === 'install.sh' || rel === 'install.command')) {
        try {
          fs.chmodSync(destFile, 0o755);
        } catch {
          // ignore
        }
      }
    }
    manifestFiles[rel] = srcHash;
  }

  // Remove stale managed files from older version ONLY if unchanged by user
  if (previousFiles && !onlyMissing) {
    for (const [oldRel, oldHash] of Object.entries(previousFiles)) {
      if (Object.hasOwn(manifestFiles, oldRel)) continue;
      const stale = path.join(targetDir, ...oldRel.split('/'));
      if (stale.startsWith(targetDir + path.sep) && fs.existsSync(stale)) {
        const st = fs.lstatSync(stale);
        if (!st.isSymbolicLink() && st.isFile()) {
          const diskHash = sha256File(stale);
          if (protectModified && !forceOverwriteModified && diskHash !== oldHash) {
            preservedModified.push(oldRel);
            continue;
          }
          fs.unlinkSync(stale);
        }
      }
    }
  }

  let modifiedBackupDir = null;
  if (preservedModified.length && options.backupsDir) {
    modifiedBackupDir = backupUserModified(targetDir, preservedModified, options.backupsDir);
  }

  const verification = verifyInstalledSkill(targetDir);
  return {
    ok: verification.ok,
    sameDirectory: false,
    dryRun: false,
    agentId: targetInfo.agentId,
    agentName: targetInfo.agentName,
    scope: targetInfo.scope,
    targetDir,
    fileCount: relFiles.length,
    files: manifestFiles,
    restoredFiles,
    preservedModified: preservedModified.sort(),
    modifiedBackupDir,
    forcedOverwriteBackups,
    verification,
    reloadMethod: targetInfo.reloadMethod,
  };
}

module.exports = {
  REQUIRED_SKILL_FILES,
  agentDefinitions,
  detectAgents,
  resolveAgentTarget,
  parseSkillFrontmatter,
  listDistributionFiles,
  verifyInstalledSkill,
  installSkillToTarget,
};

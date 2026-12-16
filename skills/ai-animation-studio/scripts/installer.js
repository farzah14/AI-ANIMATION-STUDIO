#!/usr/bin/env node
'use strict';
const path = require('node:path');
const readline = require('node:readline/promises');
const {VERSION, STATUS} = require('./installer/constants');
const {getPaths, loadJsonSafe} = require('./installer/config');
const {agentDefinitions, detectAgents} = require('./installer/agents');
const {getCompatibilityMatrix} = require('./installer/commands');
const {runDoctor, formatDoctorReport} = require('./installer/doctor');
const {runRepair} = require('./installer/repair');
const {runCheck, runInstall, runUpdate, runUninstall, cleanSafeCache} = require('./installer/lifecycle');
const {loadRegistry, getStyle} = require('./styles/registry');
const {
  installStylePack,
  updateStylePack,
  removeStylePack,
  repairStylePack,
  toggleStylePack,
  runStylesDoctor,
} = require('./installer/styles-manager');

const HELP_TEXT = `
AI ANIMATION STUDIO — Smart Installer v${VERSION}

Usage:
  node scripts/installer.js <command> [options]

Commands:
  install       Install and configure AI Animation Studio (complete | select | core)
  styles        Manage Style Packs: list | info | install | enable | disable | remove | update | repair | doctor
  check         Inspect hardware, dependencies, recommended profile, and detected agents
  doctor        Diagnose installation, Blender GLB export, WebGL, FFmpeg, voiceover, styles & skill
  repair        Safely repair broken config, moved executables, cache, styles, commands, or skill
  update        Update installed skill from a newer local folder or ZIP with rollback
  uninstall     Remove only installer-managed files using installation manifest
  clean-cache   Clean safe temporary/download caches without touching user work
  matrix        Print AI Agent compatibility matrix
  version       Show Smart Installer version
  help          Show this help message

Key Options:
  --mode <automatic|guided|advanced>   Installation mode (default: automatic)
  --install-type <complete|select|core> Complete (all 8 styles), select, or core engine only
  --styles <id1,id2>                   Style IDs for --install-type select (e.g. clay,voxel)
  --no-commands                        Skip installing agent slash command entry points
  --agent <id[,id2]>                   Target AI Agent(s): antigravity, claude-code, codex,
                                       gemini-cli, opencode, omp, cursor, custom
  --scope <user|project>               Set scope for named agents, including agents from the manifest
  --target-dir <path>                  Custom skill target directory (for --agent custom)
  --profile <auto|low|balanced|high|custom>  Hardware render profile
  --voice <silent|local|edge|recorded> Default voiceover provider
  --projects-dir <path>                Preferred projects folder
  --output-dir <path>                  Preferred video output folder
  --cache-dir <path>                   Custom dependency cache directory
  --studio-home <path>                 Override config/manifest home directory
  --source <path|zip>                  Local folder or ZIP for update
  --blender <path>                     Custom Blender executable (advanced)
  --ffmpeg <path>                      Custom FFmpeg executable (advanced)
  --ffprobe <path>                     Custom FFprobe executable (advanced)
  --browser <path>                     Custom Chromium/Chrome executable (advanced)
  --python <path>                      Custom Python 3 executable (advanced)
  --uv <path>                          Custom uv executable (advanced)
  --extra-py <path>                    Custom Blender NumPy site-packages path (advanced)
  --concurrency <1-16>                 Custom render concurrency (custom profile)
  --gl <angle|swiftshader|egl|vulkan>  Custom WebGL backend (custom profile)
  --shadows <true|false>               Enable/disable 3D shadows (custom profile)
  --antialias <true|false>             Enable/disable WebGL antialiasing (custom profile)
  --dry-run                            Show planned actions without modifying anything
  --offline                            Do not access network; fail safely if cache missing
  --keep-config                        Preserve preferences on uninstall
  --allow-downgrade                    Allow older version during update
  --yes                                Skip interactive confirmation prompts
  --json                               Emit machine-readable JSON output
`.trim();

function parseArgs(argv) {
  const args = [...argv];
  let cmd = 'install';
  const positionals = [];
  if (args.length && !args[0].startsWith('-')) {
    cmd = args.shift();
  }
  const flags = {};
  const boolFlags = new Set([
    'dry-run', 'offline', 'keep-config', 'allow-downgrade', 'yes', 'json',
    'skip-engine-cache', 'help', 'version', 'force', 'no-commands',
  ]);
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('--')) {
      if (token === '-h') flags.help = true;
      else if (token === '-v') flags.version = true;
      else if (token === '-y') flags.yes = true;
      else if (cmd === 'styles') positionals.push(token);
      else throw Error(`Unexpected argument: ${token}`);
      continue;
    }
    const eq = token.indexOf('=');
    const key = (eq >= 0 ? token.slice(2, eq) : token.slice(2)).trim();
    if (!key) throw Error(`Invalid flag: ${token}`);
    if (eq >= 0) {
      flags[key] = token.slice(eq + 1);
    } else if (boolFlags.has(key)) {
      flags[key] = true;
    } else {
      const val = args[++i];
      if (val === undefined || val.startsWith('--')) throw Error(`Flag --${key} requires a value.`);
      flags[key] = val;
    }
  }
  if (flags.help) cmd = 'help';
  if (flags.version) cmd = 'version';
  return {cmd, flags, positionals};
}

function parseBool(v) {
  if (v === undefined) return undefined;
  if (v === true || v === 'true' || v === '1' || v === 'yes') return true;
  if (v === false || v === 'false' || v === '0' || v === 'no') return false;
  throw Error(`Invalid boolean value: ${v}`);
}

function buildOptionsFromFlags(flags) {
  const executables = {};
  for (const k of ['blender', 'ffmpeg', 'ffprobe', 'browser', 'python', 'uv', 'node', 'npm']) {
    if (flags[k]) executables[k] = flags[k];
  }
  const customProfile = {};
  if (flags.concurrency !== undefined) customProfile.concurrency = Number(flags.concurrency);
  if (flags.gl !== undefined) customProfile.gl = flags.gl;
  if (flags.shadows !== undefined) customProfile.shadows = parseBool(flags.shadows);
  if (flags.antialias !== undefined) customProfile.antialias = parseBool(flags.antialias);
  if (flags['preview-max-side'] !== undefined) customProfile.previewMaxSide = Number(flags['preview-max-side']);
  if (flags['jpeg-quality'] !== undefined) customProfile.jpegQuality = Number(flags['jpeg-quality']);
  if (flags['shadow-map-size'] !== undefined) customProfile.shadowMapSize = Number(flags['shadow-map-size']);
  if (flags['geometry-detail'] !== undefined) customProfile.geometryDetail = flags['geometry-detail'];
  if (flags['max-memory-mb'] !== undefined) customProfile.maxMemoryMb = Number(flags['max-memory-mb']);
  if (flags['hardware-acceleration'] !== undefined) customProfile.hardwareAcceleration = flags['hardware-acceleration'];

  const hasCustom = Object.keys(customProfile).length > 0;
  const agents = flags.agent
    ? String(flags.agent).split(',').map(s => s.trim()).filter(Boolean)
    : undefined;
  const styles = flags.styles
    ? String(flags.styles).split(',').map(s => s.trim()).filter(Boolean)
    : undefined;

  return {
    mode: flags.mode || (Object.keys(executables).length || hasCustom ? 'advanced' : 'automatic'),
    installType: flags['install-type'] || (styles ? 'select' : 'complete'),
    styles,
    installCommands: !flags['no-commands'],
    agents,
    scope: flags.scope,
    customDir: flags['target-dir'],
    profile: flags.profile || (hasCustom ? 'custom' : undefined),
    customProfile: hasCustom ? customProfile : undefined,
    voiceProvider: flags.voice,
    projectsDir: flags['projects-dir'],
    outputDir: flags['output-dir'],
    cacheDir: flags['cache-dir'],
    studioHome: flags['studio-home'],
    source: flags.source,
    extraPy: flags['extra-py'],
    seedNodeModules: flags['seed-node-modules'],
    executables: Object.keys(executables).length ? executables : undefined,
    dryRun: Boolean(flags['dry-run']),
    offline: Boolean(flags.offline),
    keepConfig: Boolean(flags['keep-config']),
    allowDowngrade: Boolean(flags['allow-downgrade']),
    skipEngineCache: Boolean(flags['skip-engine-cache']),
    force: Boolean(flags.force),
    yes: Boolean(flags.yes),
    json: Boolean(flags.json),
  };
}

async function promptGuidedOptions(opts) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return opts;
  const rl = readline.createInterface({input: process.stdin, output: process.stdout});
  try {
    console.log(`\nAI ANIMATION STUDIO — Guided Installation v${VERSION}\n`);
    console.log('Choose installation type:');
    console.log('  1. Complete Installation (Core Engine + all 8 Style Packs)');
    console.log('  2. Select Animation Styles');
    console.log('  3. Core Engine Only');
    console.log('  4. Manage Existing Installation (use "styles" commands)');
    const typeAns = (await rl.question('Installation type (1-4) [1]: ')).trim() || '1';
    if (typeAns === '4') return null;

    let installType = 'complete';
    let styles;
    if (typeAns === '2') {
      installType = 'select';
      const reg = loadRegistry();
      console.log(`Available styles: ${reg.styles.map(s => s.id).join(', ')}`);
      const styleAns = (await rl.question('Select style IDs comma-separated [clay,voxel]: ')).trim() || 'clay,voxel';
      styles = styleAns.split(',').map(s => s.trim()).filter(Boolean);
    } else if (typeAns === '3') {
      installType = 'core';
    }
    const agents = detectAgents();
    const detected = agents.filter(a => a.detected);
    console.log('Detected AI Agents:');
    for (const a of agents) {
      console.log(`  - ${a.id.padEnd(12)} (${a.name}) ${a.detected ? '[detected]' : '[not detected]'}`);
    }
    const manifest = loadJsonSafe(getPaths(opts).manifestFile);
    const hasTargets = manifest.valid && manifest.data?.targets?.length > 0;
    const defaultAgent = !hasTargets && detected.length === 1 ? detected[0].id : '';
    const agentHint = hasTargets ? 'manifest targets' : defaultAgent;
    const agentAns = opts.agents || opts.customDir ? '' : (await rl.question(`Target agent(s) comma-separated [${agentHint}]: `)).trim();
    const scopeHint = hasTargets && !opts.agents && !opts.customDir && !agentAns ? 'manifest scopes' : 'user';
    const scopeAns = opts.scope ?? ((await rl.question(`Install scope (user/project) [${scopeHint}]: `)).trim() || undefined);
    const profileAns = opts.profile ?? ((await rl.question('Render profile (auto/low/balanced/high) [keep setting]: ')).trim() || undefined);
    const voiceAns = opts.voiceProvider ?? ((await rl.question('Default voiceover (silent/local/edge/recorded) [keep setting]: ')).trim() || undefined);
    const outAns = (await rl.question('Default video output folder (Enter to keep default): ')).trim();
    return {
      ...opts,
      installType,
      styles,
      agents: opts.agents || (opts.customDir ? '' : agentAns || defaultAgent).split(',').map(s => s.trim()).filter(Boolean),
      scope: scopeAns,
      profile: profileAns,
      voiceProvider: voiceAns,
      outputDir: outAns || opts.outputDir,
    };
  } finally {
    rl.close();
  }
}

async function confirmAction(promptText, opts) {
  if (opts.yes || opts.dryRun || opts.json) return true;
  if (!process.stdin.isTTY || !process.stdout.isTTY) return true;
  const rl = readline.createInterface({input: process.stdin, output: process.stdout});
  try {
    const ans = (await rl.question(`${promptText} [Y/n]: `)).trim().toLowerCase();
    return ans === '' || ans === 'y' || ans === 'yes';
  } finally {
    rl.close();
  }
}

function printInstallSummary(res) {
  console.log('');
  if (!res.targets.length) return console.log(res.nextStepNote);
  if (res.dryRun) {
    console.log('Dry-run plan (no changes made):');
    console.log(`Mode           : ${res.mode}`);
    console.log(`Render profile : ${res.activeProfile.label} (concurrency=${res.activeProfile.concurrency}, gl=${res.activeProfile.gl})`);
    console.log(`Config home    : ${res.studioHome}`);
    console.log(`Cache dir      : ${res.cacheDir}`);
    console.log(`Est. download  : ~${res.depsPlan.estimatedDownloadMb} MB`);
    console.log(`Est. storage   : ~${res.depsPlan.estimatedStorageMb} MB`);
    console.log(`Target agents  : ${res.targets.length ? res.targets.map(t => `${t.agentName} -> ${t.targetDir}`).join('; ') : 'None selected'}`);
    for (const a of res.depsPlan.actions) {
      console.log(`  - [${a.type}] ${a.component}: ${a.reason}`);
    }
    return;
  }

  const depState = id => {
    const d = res.detection.dependencies[id];
    if (!d) return 'Unknown';
    return d.installed && d.compatible !== false ? `Ready (${d.version})` : 'Missing / Action Needed';
  };

  console.log(res.ok ? 'Installation completed.' : 'Installation finished with items needing attention.');
  console.log('');
  console.log(`Agent          : ${res.targets.length ? res.targets.map(t => t.agentName).join(', ') : 'None (core only)'}`);
  if (res.targets.length) {
    for (const t of res.targets) {
      console.log(`Skill path     : ${t.targetDir}`);
      console.log(`Activation     : ${t.reloadMethod}`);
    }
  }
  console.log(`Render profile : ${res.activeProfile.label} (concurrency=${res.activeProfile.concurrency}, gl=${res.activeProfile.gl})`);
  console.log(`Blender        : ${depState('blender')}`);
  console.log(`FFmpeg         : ${depState('ffmpeg')}`);
  console.log(`Chromium/WebGL : ${res.detection.webgl.available === true ? `Ready (${res.detection.webgl.backend})` : 'Action Needed'}`);
  console.log(`Voiceover      : ${res.voiceProvider === 'silent' ? 'Optional (Silent default)' : res.voiceProvider}`);
  console.log(`Storage used   : ${res.storageUsedMb} MB`);
  console.log(`Status         : ${res.doctorReport.overallStatus}`);
  console.log('');
  console.log(`Core installed: ${res.coreInstalled} | Targets valid: ${res.targetsValid} | Render ready: ${res.renderReady} | Agent discovery: ${res.agentDiscovery}`);
  console.log(res.nextStepNote);
  for (const f of res.doctorReport.findings.filter(f => f.severity === 'error')) console.log(f.cause, f.recommendation);
}

async function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  let {cmd, positionals} = parsed;
  let opts = buildOptionsFromFlags(parsed.flags);
  if (cmd === 'install' && opts.mode === 'guided' && !opts.yes && !opts.json) {
    const guidedOptions = await promptGuidedOptions(opts);
    if (guidedOptions) opts = guidedOptions;
    else {
      const manifest = loadJsonSafe(getPaths(opts).manifestFile);
      if (!manifest.valid || !manifest.data?.targets?.length) {
        console.error('No installed target recorded. Run install to select a target.');
        return 1;
      }
      console.log('Use styles info, styles install, styles enable, styles disable or styles doctor to manage the installation.');
      cmd = 'styles';
      positionals = ['list'];
    }
  }

  if (cmd === 'help') {
    console.log(HELP_TEXT);
    return 0;
  }
  if (cmd === 'version') {
    if (opts.json) console.log(JSON.stringify({product: 'ai-animation-studio', version: VERSION}));
    else console.log(`AI Animation Studio Smart Installer v${VERSION}`);
    return 0;
  }
  if (cmd === 'matrix') {
    const matrix = getCompatibilityMatrix();
    if (opts.json) console.log(JSON.stringify(matrix, null, 2));
    else {
      console.log(`AI ANIMATION STUDIO — AI Agent Compatibility Matrix v${VERSION}\n`);
      for (const m of matrix) {
        console.log(`- ${m.agent} [${m.status}]`);
        console.log(`  Skill   : ${m.skillPath}`);
        console.log(`  Command : ${m.commandPath} (${m.invocation})`);
      }
    }
    return 0;
  }

  if (cmd === 'styles') {
    const sub = positionals[0] || 'list';
    const arg = positionals[1];
    const paths = getPaths(opts);
    const manifestRes = loadJsonSafe(paths.manifestFile);
    const targets = manifestRes.data?.targets;
    const skillRoot = targets?.find(t => t.targetDir === paths.skillRoot)?.targetDir || targets?.[0]?.targetDir || paths.skillRoot;

    if (sub === 'list') {
      const reg = loadRegistry({skillRoot, studioHome: paths.studioHome});
      if (opts.json) console.log(JSON.stringify(reg, null, 2));
      else {
        console.log(`AI ANIMATION STUDIO — Style Packs (${reg.enabledStyles.length}/${reg.styles.length} active, ${reg.loadTimeMs} ms)`);
        for (const s of reg.styles) {
          console.log(`  - ${s.id.padEnd(11)} ${s.name.padEnd(23)} ${s.command.padEnd(21)} v${s.version} [${s.enabled ? 'enabled' : 'disabled'}]`);
        }
        if (reg.invalid.length) {
          console.log(`Invalid packs (${reg.invalid.length}): ${reg.invalid.map(i => i.id || i.dir).join(', ')}`);
        }
      }
      return 0;
    }
    if (sub === 'info') {
      if (!arg) throw Error('Usage: styles info <style-id>');
      const s = getStyle(arg, {skillRoot, studioHome: paths.studioHome});
      if (!s) throw Error(`Style Pack not found: ${arg}`);
      if (opts.json) console.log(JSON.stringify(s, null, 2));
      else {
        console.log(`${s.name} (${s.id}) v${s.version} — ${s.command}`);
        console.log(`Status   : ${s.enabled ? 'enabled' : 'disabled'} | Evidence: ${s.evidence}`);
        console.log(`Defaults : material=${s.defaults.material}, lighting=${s.defaults.lighting}, camera=${s.defaults.camera}, motion=${s.defaults.motion}`);
        console.log(`Engine   : geometry=${s.engine.geometry.mode}, depthScale=${s.engine.geometry.depthScale}, shader=${s.engine.rendering.shader}`);
        console.log(`Notes    : ${s.notes}`);
      }
      return 0;
    }
    if (sub === 'install') {
      if (!arg) throw Error('Usage: styles install <style-id|path>');
      const res = installStylePack(arg, opts);
      if (opts.json) console.log(JSON.stringify(res, null, 2));
      else console.log(`${res.dryRun ? 'Dry-run install' : 'Installed'} Style Pack ${res.id} v${res.version} (${res.name}).`);
      return 0;
    }
    if (sub === 'enable' || sub === 'disable') {
      if (!arg) throw Error(`Usage: styles ${sub} <style-id>`);
      const res = toggleStylePack(arg, sub === 'enable', opts);
      if (opts.json) console.log(JSON.stringify(res, null, 2));
      else console.log(`Style Pack "${res.id}" is now ${res.enabled ? 'enabled' : 'disabled'}.`);
      return 0;
    }
    if (sub === 'remove') {
      if (!arg) throw Error('Usage: styles remove <style-id>');
      const res = removeStylePack(arg, opts);
      if (opts.json) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`${res.dryRun ? 'Dry-run remove' : 'Removed'} Style Pack "${res.id}" (${res.removedFiles.length} files).`);
        if (res.warning) console.log(`Warning: ${res.warning}`);
        console.log(res.note);
      }
      return 0;
    }
    if (sub === 'update') {
      if (!arg) throw Error('Usage: styles update <style-id> [--source <path-or-zip>]');
      const res = updateStylePack(arg, opts);
      if (opts.json) console.log(JSON.stringify(res, null, 2));
      else console.log(res.ok ? `Updated Style Pack "${res.id}" ${res.fromVersion} -> ${res.toVersion}.` : `Update failed & rolled back: ${res.error}`);
      return res.ok ? 0 : 1;
    }
    if (sub === 'repair') {
      if (!arg) throw Error('Usage: styles repair <style-id> [--source <path-or-zip>]');
      const res = repairStylePack(arg, opts);
      if (opts.json) console.log(JSON.stringify(res, null, 2));
      else console.log(`Repaired Style Pack "${res.id}" v${res.version} from ${res.origin}.`);
      return 0;
    }
    if (sub === 'doctor') {
      const res = runStylesDoctor(opts);
      if (opts.json) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`Style Pack Doctor: ${res.status} (${res.enabledCount}/${res.installedCount} active, ${res.invalid.length} invalid, ${res.loadTimeMs} ms)`);
        if (res.recommendation) console.log(`Recommendation: ${res.recommendation}`);
      }
      return res.status === STATUS.FAILED ? 1 : 0;
    }
    throw Error(`Unknown styles subcommand "${sub}". Use: list, info, install, enable, disable, remove, update, repair, doctor.`);
  }

  if (cmd === 'check') {
    const res = await runCheck(opts);
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`AI ANIMATION STUDIO — System Check v${VERSION}`);
      console.log(`OS             : ${res.detection.os.version} (${res.detection.os.arch})`);
      console.log(`CPU            : ${res.detection.cpu.model} (${res.detection.cpu.physicalCores} cores / ${res.detection.cpu.logicalCores} threads)`);
      console.log(`Memory         : ${res.detection.memory.totalGb} GiB total (${res.detection.memory.availableGb} GiB available)`);
      console.log(`GPU            : ${res.detection.gpu.primary} (${res.detection.gpu.type})`);
      console.log(`WebGL          : ${res.detection.webgl.available} (${res.detection.webgl.renderer})`);
      console.log(`Recommended    : ${res.profiling.profile.label} (score=${res.profiling.score})`);
      console.log(`Detected agents: ${res.agents.filter(a => a.detected).map(a => a.id).join(', ') || 'none'}`);
      console.log(`Est. download  : ~${res.depsPlan.estimatedDownloadMb} MB`);
    }
    return 0;
  }

  if (cmd === 'doctor') {
    const report = await runDoctor(opts);
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else console.log(formatDoctorReport(report));
    return report.overallStatus === STATUS.FAILED ? 1 : 0;
  }

  if (cmd === 'repair') {
    const res = await runRepair(opts);
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`AI ANIMATION STUDIO — Automatic Repair v${VERSION}`);
      console.log(`Before : ${res.beforeStatus}${res.dryRun ? ' (dry-run)' : ` -> After : ${res.afterStatus}`}`);
      if (!res.planned.length) console.log('No automatic repairs needed.');
      for (const a of res.dryRun ? res.planned : res.applied) {
        console.log(`  - [${a.action}] ${a.result || a.reason}`);
      }
      for (const f of res.failed || []) {
        console.log(`  ! [${f.action}] FAILED: ${f.error}`);
      }
      for (const u of res.unfixable || []) {
        console.log(`  * [user action] ${u.name}: ${u.recommendation || u.cause}`);
      }
    }
    return res.ok ? 0 : 1;
  }

  if (cmd === 'install') {
    if (!opts.json) {
      console.log('AI ANIMATION STUDIO');
      console.log(`Smart Installer v${VERSION}\n`);
    }
    const res = await runInstall({
      ...opts,
      chooseAgents: !opts.json && process.stdin.isTTY && process.stdout.isTTY ? async ids => {
        const rl = readline.createInterface({input: process.stdin, output: process.stdout});
        try {
          console.log('Agen terdeteksi:', ids.join(', ') || 'tidak ada');
          const answer = await rl.question('Pilih ID agen (pisahkan dengan koma, kosong untuk batal): ');
          return answer.split(',').map(s => s.trim()).filter(Boolean);
        } finally { rl.close(); }
      } : null,
      onProgress: (step, total, label) => {
        if (!opts.json) console.log(`[${step}/${total}] ${label}`);
      },
    });
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else printInstallSummary(res);
    return res.ok ? 0 : 1;
  }

  if (cmd === 'update') {
    const res = await runUpdate(opts);
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else if (res.dryRun) {
      console.log(`Dry-run update: ${res.fromVersion} -> ${res.toVersion}`);
      console.log(`Targets: ${res.targets.join(', ')}`);
    } else if (res.ok) {
      console.log(`Updated AI Animation Studio ${res.fromVersion} -> ${res.toVersion}. User preferences preserved.`);
    } else {
      console.error(`Update failed (${res.error}). Rolled back to ${res.fromVersion}: ${res.rolledBack}`);
    }
    return res.ok ? 0 : 1;
  }

  if (cmd === 'uninstall') {
    const preview = runUninstall({...opts, dryRun: true});
    if (preview.nothingInstalled) {
      if (opts.json) console.log(JSON.stringify(preview, null, 2));
      else console.log(preview.note);
      return 0;
    }
    if (opts.dryRun) {
      if (opts.json) console.log(JSON.stringify(preview, null, 2));
      else {
        console.log(`Dry-run uninstall: ${preview.plannedFiles.length} managed skill files would be removed.`);
        console.log(preview.preservedNote);
      }
      return 0;
    }
    if (!opts.yes) {
      const ok = await confirmAction(`Remove ${preview.plannedFiles.length} installer-managed files?`, opts);
      if (!ok) {
        console.log('Uninstall cancelled.');
        return 0;
      }
    }
    const res = runUninstall({...opts, dryRun: false});
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else {
      console.log(`Removed ${res.removedFiles.length} managed skill files.`);
      console.log(res.preservedNote);
    }
    return res.ok ? 0 : 1;
  }

  if (cmd === 'clean-cache') {
    const paths = getPaths(opts);
    const res = cleanSafeCache(paths.cacheDir, {dryRun: opts.dryRun});
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else console.log(`${opts.dryRun ? 'Would free' : 'Freed'} ${res.freedMb} MB from safe cache directories.`);
    return 0;
  }

  throw Error(`Unknown command "${cmd}". Run with "help" to see supported commands. Supported agents: ${Object.keys(agentDefinitions()).join(', ')}.`);
}

if (require.main === module) {
  main().then(code => {
    process.exitCode = code;
  }).catch(err => {
    if (process.argv.includes('--json')) console.log(JSON.stringify({ok:false, error:err.message}));
    else console.error(`Error: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = {main, parseArgs, buildOptionsFromFlags};

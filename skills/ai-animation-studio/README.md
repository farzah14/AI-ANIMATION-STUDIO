# AI Animation Studio — v1.7.2-B Voxelverse Preview

> Portable AI Agent Skill Pack for creating original 3D animated short videos locally on your computer. **One Product. One Installation. One Shared Engine. Eight Modular Animation Styles.** Shared Core Engine **1.7.2** includes Voxelverse **1.1.0**, Clay / Toy Diorama **1.1.1**, and six additional Style Packs. No SaaS account, no cloud render farm, and no programming required.

- Detailed Style Pack & 16-Command Guide: [STYLE-PACKS.md](./STYLE-PACKS.md)
- [Installation guide](./INSTALL.md)
- [Voxelverse Orbi M8-R1 example](./example/voxelverse-orbi/README.md)
- [Mesh collision audit](./scripts/collision-audit/README.md)
- Panduan Bahasa Indonesia: [INSTALL-ID.md](./INSTALL-ID.md)

---

## 1. Quick Start

The frozen archive is `ai-animation-studio-v1.7.2-B-voxel-preview-m8-r1.zip`. Extract into a new folder and open its `ai-animation-studio/` directory. The internal candidate changes are in `skills/ai-animation-studio/` only. Use that directory for candidate testing.

Prepare Node.js 22+, npm/npx, Python 3.10+, Blender 4+ with glTF and NumPy, FFmpeg/FFprobe and sandboxed Chrome or Chromium. Local speech needs eSpeak NG. The first installation may download engine packages and NumPy. Later runs reuse matching caches. With an empty cache, arrange an approved setup download before using `--offline`.

Run `sh install.sh matrix` on Linux. Replace codex with your agent ID or use `--target-dir "/chosen folder"`. One detected agent can be selected automatically. With zero or several, choose explicitly. `--yes` never selects all agents.

~~~sh
sh install.sh install --agent codex --dry-run
sh install.sh install --agent codex --voice silent
sh install.sh doctor
~~~

Resolve missing prerequisites per Doctor, then rerun it. Confirm discovery in a new agent session and check `node scripts/studio.js styles list` in the installed skill. Installation and render checks cannot confirm discovery. Windows and macOS launchers still need live testing.

### First video without editing JSON

Ask “Make a six-second vertical Clay video without narration. A rabbit discovers a flower. Show me the preview first.” Have the agent prepare a fresh folder, brief, story, assets and cues, run `check` and `preview`, and show the images and QA. For two nearby rigid actors, request the separate [collision audit](scripts/collision-audit/README.md) on risky frames. It cannot validate all contacts or Clay deformation. Approve the preview before `finish` on the same take. Open `out/video.mp4`, `out/qa.html` and `out/credits.txt` inside that take.

`route` creates a plan. The offline `studio.html` form exports a JSON brief using the bundled catalog and defaults to silent. It cannot read machine preferences. New CLI requests use saved voice settings. Silent retains music and effects without speech or captions. Choose local speech or recordings for privacy. Edge sends text to Microsoft via uv and edge-tts. Only with explicit permission append `--allow-edge` to one `audio`, `preview` or `render` command, including for legacy voiced briefs with no provider. Installer network access and saved providers never grant this permission.

Each take carries dependencies and may generate a new build cache. `sh install.sh clean-cache --dry-run` estimates only installer `npm-cache` and `tmp`. It excludes engine dependencies and all takes.

## 2. Installation Types & Modes

The Shared Core Engine and isolated dependency cache are installed **once** and shared by all Style Packs:

1. **Complete Installation (Default):** Core Engine + all 8 Style Packs + native agent command entry points + shared dependency cache + System Doctor.
   ```sh
   ./install.sh install --agent omp --yes
   ```
2. **Select Animation Styles:** Install Core Engine + only chosen Style Packs (add more anytime with `styles install <id>`).
   ```sh
   ./install.sh install --agent omp --install-type select --styles clay,voxel --yes
   ```
3. **Core Engine Only:** Installs core engine without Style Packs (`readyForProduction: false` until a style is installed via `./install.sh styles install clay`).
   ```sh
   ./install.sh install --agent omp --install-type core --yes
   ```
4. **Guided & Advanced / Offline Modes:**
   ```sh
   ./install.sh install --mode guided
   ./install.sh install --mode advanced --agent omp,codex --profile custom --concurrency 2 --gl angle --offline
   ```

---

## 3. Eight Modular Style Packs

| ID | Style Name | Command | Engine Defaults | Verification |
|---|---|---|---|---|
| `clay` | Clay / Toy Diorama | `/animation-clay` | `clay / soft / push / spring` | Motion demo + 6s pilot MP4 (QA PASS) |
| `miniature` | Premium Miniature | `/animation-miniature` | `satin / warm / orbit / natural` | Motion demo + Blender GLB verified |
| `lowpoly` | Cinematic Low-Poly | `/animation-lowpoly` | `matte / sunset / orbit / natural` | Modular pack + faceted GLB verified |
| `voxel` | Voxelverse | `/animation-voxel` | `matte / day / isometric / stepped` | Orbi and four cross-story previews, terraced terrain, cubic effects and per-foot contact verified on Linux |
| `cutaway` | Scientific Cutaway | `/animation-cutaway` | `metal / cool / push / precise` | Modular pack + cutaway GLB verified |
| `cel` | Cel-Shaded 3D | `/animation-cel` | `toon / day / follow / spring` | Modular pack + MeshToonMaterial verified |
| `paper` | Papercraft | `/animation-paper` | `paper / warm / isometric / stepped` | Modular pack + 0.16x depth GLB verified |
| `cinematic` | Cinematic Stylized 3D | `/animation-cinematic` | `satin / sunset / follow / natural` | Modular pack + foreground GLB verified |

See [STYLE-PACKS.md](./STYLE-PACKS.md) for all 16 commands, prompt examples, custom pack rules, and links to each style guide.

Voxelverse captions use one transparent line with word-level highlighting. Check faces, feet and story props in preview. Wide props snap at their origin. Rain interacts with terrain. Character interactions are staged with poses and independently timed props.

---

## 4. AI Agent Compatibility Matrix (Evidence-Based)

Only lightweight command entry points (~10–15 lines) are installed per agent — never 16 copies of the engine or full `SKILL.md`. Pre-existing user commands/skills with conflicting names are **never overwritten**.

| AI Agent | Core Skill Path (User / Project) | Command Entry Points | Invocation | Verification Status |
|---|---|---|---|---|
| **OMP (Oh My Pi)** (`omp`) | `~/.omp/agent/skills/ai-animation-studio` / `.omp/skills/...` | `~/.omp/agent/commands/*.md` / `.omp/commands/*.md` | `/animation-<name>` + `/skill:ai-animation-studio` | **DISCOVERY_TESTED** (omp 19.6.1 live `render-system` + RPC `available_commands_update`: skill + 16/16 commands) |
| **OpenAI Codex** (`codex`) | `~/.agents/skills/ai-animation-studio` / `.agents/skills/...` | `~/.codex/prompts/*.md` (user scope) | `/prompts:animation-<name>` + `$ai-animation-studio` | **DISCOVERY_TESTED** (codex 0.177.4 live `debug prompt-input` skill discovery + 16 prompts validated) |
| **Google Antigravity** (`antigravity`) | `~/.gemini/config/skills/ai-animation-studio` / `.agents/skills/...` | Lightweight `SKILL.md` wrappers in `skills/animation-*/` | `/animation-<name>` + natural language | **STATICALLY_VALIDATED** (progressive disclosure spec verified; live session invocation not executed) |
| **OpenCode** (`opencode`) | `~/.config/opencode/skills/ai-animation-studio` / `.opencode/skills/...` | `~/.config/opencode/commands/*.md` / `.opencode/commands/*.md` | `/animation-<name>` | **STATICALLY_VALIDATED** (Markdown `$ARGUMENTS` format verified; live TUI invocation not executed) |
| **Claude Code** (`claude-code`) | `~/.claude/skills/ai-animation-studio` / `.claude/skills/...` | `~/.claude/commands/*.md` / `.claude/commands/*.md` | `/animation-<name>` | **STATICALLY_VALIDATED** (CLI not installed on dev host) |
| **Gemini CLI** (`gemini-cli`) | `~/.gemini/skills/ai-animation-studio` / `.gemini/skills/...` | `~/.gemini/commands/*.toml` / `.gemini/commands/*.toml` | `/animation-<name>` (`{{args}}`) | **STATICALLY_VALIDATED** (CLI not installed on dev host) |
| **Cursor** (`cursor`) | `~/.cursor/skills/ai-animation-studio` / `.cursor/skills/...` | `~/.cursor/commands/*.md` / `.cursor/commands/*.md` | `/animation-<name>` | **STATICALLY_VALIDATED** (not installed on dev host) |

Discovery results above refer to earlier builds. Verify the chosen agent in a fresh session. Use `--no-commands` for skill-only installation.

---

## 5. System Requirements & OS Compatibility

| Operating System | Implementation Status | Verification Status |
|---|---|---|
| **Linux (x64)** | Implemented (`install.sh` + Node installer) | **Runtime Tested** (Ubuntu 26.04 LTS x64, i5-7300U, Intel HD 620) |
| **Windows 10 / 11** | Implemented (`install.bat`, `install.ps1`, Windows paths) | **Statically Validated** (runtime testing scheduled for v1.8) |
| **macOS (Intel / Apple Silicon)** | Implemented (`install.command`, `install.sh`, macOS paths) | **Statically Validated** (runtime testing scheduled for v1.8) |

Required tools: **Node.js >= 22**, **npm/npx**, **Blender >= 4.0** (tested 5.0.1 + glTF/NumPy), **Python >= 3.10**, **FFmpeg & FFprobe**, **Chromium/Chrome**. Optional voiceover: `silent` (default), `recorded` (WAV + JSON alignment), `local` (eSpeak NG), `edge` (`uv` + `edge-tts==7.4.2`, draft only — verify commercial rights separately). No paid API keys or telemetry.

---

## 6. Style Pack Management, Durable Repair, Update & Migration

### Managing Style Packs
```sh
./install.sh styles list
./install.sh styles info clay
./install.sh styles install voxel
./install.sh styles disable paper
./install.sh styles enable paper
./install.sh styles update voxel --source /path/to/update
./install.sh styles repair voxel
./install.sh styles remove voxel
./install.sh styles doctor
```

### Updating to v1.7.2-B
```sh
./install.sh update --source /path/to/ai-animation-studio-v1.7.2-B-voxel-preview-m8-r1.zip --dry-run
./install.sh update --source /path/to/ai-animation-studio-v1.7.2-B-voxel-preview-m8-r1.zip
```
- Preserves your `preferences.json`, existing projects, rendered videos, custom Style Packs, and user-modified distribution files (user edits are backed up and never silently overwritten).
- Refreshes the checksum-verified recovery store (`<studioHome>/recovery/`) **before** temporary ZIP extraction is cleaned up, so `repair` keeps working after the ZIP is deleted.
- Creates a full pre-update snapshot (targets + manifest + recovery store) and rolls back automatically if verification fails.

### System Doctor, Durable Repair & Safe Uninstall
```sh
./install.sh doctor
./install.sh repair --dry-run
./install.sh repair
./install.sh uninstall --dry-run
./install.sh uninstall --keep-config
```
- `repair` restores missing/corrupt skill files, Style Packs, and command entry points from the verified recovery store (never from the damaged target itself; pass `--source <path-or-zip>` if the recovery store was deleted).
- `uninstall` removes **only** unchanged files tracked in `manifest.json` and managed command entry points. User-modified files, custom Style Packs, projects, rendered MP4s, and global dependencies are never deleted.

---

## 7. Troubleshooting

- **Style says disabled:** Run `./install.sh styles enable <style-id>`. Legacy 1.0 briefs using that style still render with a warning rather than silently changing style.
- **Core Engine Only warning:** Run `./install.sh styles install clay` (or any style ID) before starting production.
- **Command conflict skipped:** A user-owned file already exists at that command path. Rename/remove the conflicting file or use natural-language prompts.
- **Repair says no durable recovery source:** Re-run with `./install.sh repair --source /path/to/ai-animation-studio-v1.7.2-B-voxel-preview-m8-r1.zip`.
- **Blender NumPy / WebGL issues:** Run `./install.sh doctor` then `./install.sh repair`.

---

## 8. Third-Party Licenses & Attribution

- **Bundled Music & SFX:** See `assets/audio/credits.txt` (Kevin MacLeod CC BY 4.0 — include `out/credits.txt` when publishing; Kenney SFX CC0 1.0).
- **Remotion:** Used locally in an isolated cache; review the [Remotion License](https://www.remotion.dev/license) before commercial use.
- **Blender, FFmpeg, eSpeak NG, Node.js, Python, Three.js:** Not bundled inside the ZIP; used locally under their respective open-source licenses.

# Install AI Animation Studio v1.7.2-B Voxelverse Preview

### Agent Skills via npx

Use Node.js 22+, npm and npx with a local `ai-animation-studio/` folder containing `SKILL.md`. No official public URL is available yet. Choose one method per target. Never install over a copy managed by the other method.

For a global install, run this from the **parent directory** of `ai-animation-studio/`, select your agent and review the destination.

~~~sh
npx skills@1.11.0 add ./ai-animation-studio -g --copy
~~~

For project scope, including project-only agents such as Eve and PromptScript, run from the **destination project** without `-g`. Substitute the absolute source folder path and select your agent.

~~~sh
npx skills@1.11.0 add "/path/to/ai-animation-studio" --copy
~~~

`skills add` copies the skill and all eight packs. It does not run Smart Installer, guarantee slash commands, or set up Blender, FFmpeg or the engine cache. Start a new session and ask your agent to locate the skill. Try “Plan a Clay story about a rabbit discovering a flower” or “Plan a Voxelverse story about a robot planting a tree”. Discovery depends on the agent.

### Render prerequisites for both methods

Prepare Node.js 22+, npm/npx, Python 3.10+, Blender 4+ with glTF and NumPy, FFmpeg/FFprobe and sandboxed Chrome or Chromium. Local speech needs eSpeak NG. Initial setup may download engine packages and NumPy. Later runs reuse matching caches. With an empty cache, arrange an approved setup download before using `--offline`.

If you used npx, skip to [First video](#first-video-without-editing-json).

### Alternative installation with Smart Installer

The frozen archive is `ai-animation-studio-v1.7.2-B-voxel-preview-m8-r1.zip`. Extract into a new folder and open its `ai-animation-studio/` directory. The internal candidate changes are in `skills/ai-animation-studio/` only. Use that directory for candidate testing.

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

See [Panduan Instalasi](INSTALL-ID.md) for Indonesian instructions.

For Smart Installer installations only, use the installed launcher to update from a local ZIP. Save a copy of the previous ZIP for an intentional return to that release. The updater keeps preferences and projects and restores its pre-update snapshot if verification fails.

~~~sh
./install.sh update --source /path/to/ai-animation-studio-v1.7.2-B-voxel-preview-m8-r1.zip --dry-run
./install.sh update --source /path/to/ai-animation-studio-v1.7.2-B-voxel-preview-m8-r1.zip
~~~

Voxelverse 1.1.0 uses a single transparent caption line with word-level highlights. Review glyphs and story props in preview. Prop snap uses the height at the origin, rain follows terrain, and character interactions use scripted poses and prop cues. See the [Voxelverse guide](styles/voxel/GUIDE.md).

The Voxelverse preview is verified on Linux with isolated installations. The Windows and macOS launchers are included for platform testing.

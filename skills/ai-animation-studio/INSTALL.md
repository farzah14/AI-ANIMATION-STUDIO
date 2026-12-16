# Install AI Animation Studio v1.7.2-B Voxelverse Preview

### Agent Skills via npx

The GitHub repository provides one core skill and 16 shortcuts. Use Node.js 22+, npm and npx. Run from the destination project and replace `claude-code` with your chosen agent ID. Check destinations first. Stop if any entry conflicts with Smart Installer or another installation method.

Choose **one** command. The first installs only the core with all eight styles and natural-language access.

~~~sh
npx skills@1.11.0 add farzah14/AI-ANIMATION-STUDIO -a claude-code --copy --skill ai-animation-studio
~~~

The second installs the core and 16 shortcuts for one agent. The quoted `'*'` selects every skill in this source.

~~~sh
npx skills@1.11.0 add farzah14/AI-ANIMATION-STUDIO -a claude-code --copy --skill '*'
~~~

Both examples copy into the project. Add `-g` for global scope where supported. Replace `--copy` with `--symlink` to request links to a shared copy where supported. If you installed just a shortcut, run the core command for the same agent and scope. Shortcuts require the installed core and never download it automatically.

This installation skips Smart Installer and leaves Blender, FFmpeg and engine cache setup separate. Start a new session and ask your agent to locate the skill. Try “Plan a Clay story about a rabbit discovering a flower” or “Plan a Voxelverse story about a robot planting a tree”. The CLI lists available skills. Slash menu visibility depends on the host application.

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

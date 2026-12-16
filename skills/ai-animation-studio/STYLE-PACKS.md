# AI Animation Studio v1.7.2-B — Style Pack & Command Guide

AI Animation Studio uses a **Shared Core Engine** with **8 modular Style Packs** (`styles/<id>/`). Installing multiple styles never duplicates Blender scripts, Remotion, `node_modules`, Python, Chromium, FFmpeg, or Visual QA.

## 1. Included Style Packs (8 Official Styles)

| ID | Display Name | Command | Engine Defaults (`material / light / camera / motion`) | Engine-Enforced Behavior | Verification |
|---|---|---|---|---|---|
| `clay` (`1.1.1`) | Clay / Toy Diorama | `/animation-clay` | `clay / soft / push / spring` | Object-locked procedural thumbprint/fingerprint clay bump & roughness (selective by material role), lightweight subsurface edge-wrap & context-aware tabletop bounce, rounded clay bevels/pebbles/terrain, uneven ground contact, volume-preserving landing squash-and-stretch with rigid-prop protection | **v1.7.2-A-R2 Clay Preview:** 3-scenario verified (Orbi controlled MP4, 12s Garden Rabbit voiced MP4, Miniature Workbench interior; QA PASS) |
| `miniature` (`1.0.0`) | Premium Miniature | `/animation-miniature` | `satin / warm / orbit / natural` | Smooth beveled meshes, satin PBR (`0.36`), miniature rivet accents, orbit camera | Motion demo + GLB verified (art polish pending) |
| `lowpoly` (`1.0.0`) | Cinematic Low-Poly | `/animation-lowpoly` | `matte / sunset / orbit / natural` | Faceted icospheres, 1-step chamfers, 8-sided rods, flat-shaded terrain, sunset palette | Registry + GLB verified (art polish pending) |
| `voxel` (`1.1.0`) | Voxelverse | `/animation-voxel` | `matte / day / isometric / stepped` | Beveled cubes, 12-step motion, terraced terrain (0.35-unit cells and 0.075-unit height steps), independent authored foot pivots, aligned scatter and cubic effects | Orbi and four story previews verified on Linux |
| `cutaway` (`1.0.0`) | Scientific Cutaway | `/animation-cutaway` | `metal / cool / push / precise` | Metallic PBR (`0.29 / 0.56`) + matte backdrop separation, cutaway robot & radial stage ring, linear motion | Registry + GLB verified (art polish pending) |
| `cel` (`1.0.0`) | Cel-Shaded 3D | `/animation-cel` | `toon / day / follow / spring` | Three.js `MeshToonMaterial` shader switch, ink visor contrast accent, follow camera, spring motion | Registry + GLB verified (art polish pending) |
| `paper` (`1.0.0`) | Papercraft | `/animation-paper` | `paper / warm / isometric / stepped` | `0.16x` Z-depth actor cutout compression, faceted folds, ultra-matte paper (`0.98`), isometric stepped motion | Registry + GLB verified (art polish pending) |
| `cinematic` (`1.0.0`) | Cinematic Stylized 3D | `/animation-cinematic` | `satin / sunset / follow / natural` | Satin PBR, warm/cool sunset palette, exponential fog support, foreground framing foliage accent, follow camera | Registry + GLB verified (art polish pending) |

Shared Core Engine 1.7.2 includes Voxelverse 1.1.0, Clay 1.1.1, and the other six packs at 1.0.0.

Voxelverse captions use one transparent line with word-level highlighting. Check faces, feet and story props in preview. Wide props snap at their origin. Rain interacts with terrain. Character interactions are staged with poses and independently timed props. See the [Voxelverse guide](./styles/voxel/GUIDE.md) for setup and shot checks.

## 2. Example Prompts per Style

- **Clay:** `/animation-clay Create a 30-second animation of a cat becoming an astronaut.`
- **Miniature:** `/animation-miniature Create a 20-second animation of a tiny city inside an aquarium.`
- **Low-Poly:** `/animation-lowpoly Create a 15-second sunset journey of a fox crossing angular mountain ridges.`
- **Voxelverse:** `/animation-voxel Create a 30-second animation of life on Mars.`
- **Cutaway:** `/animation-cutaway Explain how a human heart pumps blood in 30 seconds.`
- **Cel-Shaded:** `/animation-cel Create a 15-second comic story of a courier dodging rain.`
- **Papercraft:** `/animation-paper Create a 25-second pop-up story following a drop of water.`
- **Cinematic:** `/animation-cinematic Create a 20-second atmospheric lantern journey through a misty forest.`

## 3. Command Reference (16 Target Commands)

### Core Commands (4)
- `/animation-studio` — Open the 8-item interactive main menu (or route directly if an idea is provided).
- `/animation-auto` — Start Automatic Mode (now accepts explicit style without a questionnaire).
- `/animation-guided` — Start Guided interactive questionnaire.
- `/animation-advanced` — Start Advanced production controls (camera, lighting, material, motion, ratio, FPS).

### Style Commands (8)
- `/animation-clay`, `/animation-miniature`, `/animation-lowpoly`, `/animation-voxel`, `/animation-cutaway`, `/animation-cel`, `/animation-paper`, `/animation-cinematic`

### Utility Commands (4)
- `/animation-doctor` — Run System Doctor diagnostics.
- `/animation-render` — Continue or re-render a valid existing project (asks if multiple projects are present).
- `/animation-settings` — View or change studio configuration (asks permission before modifying).
- `/animation-help` — List active commands, enabled styles, and natural-language examples.

### Using Without Slash Commands (Natural Language)
Slash commands are optional shortcuts. You can always prompt naturally in any agent:
> *"Create a 30-second 3D animation about ant life in Premium Miniature style."*
> *"Buatkan animasi 3D tentang kehidupan semut dengan style Premium Miniature selama 30 detik."*

## 4. Managing Style Packs

```sh
./install.sh styles list
./install.sh styles info voxel
./install.sh styles install paper
./install.sh styles disable cutaway
./install.sh styles enable cutaway
./install.sh styles update voxel --source /path/to/pack-or-zip
./install.sh styles repair voxel
./install.sh styles remove voxel
./install.sh styles doctor
```

- **Adding custom styles:** Place a declarative pack folder (`style.json` + `GUIDE.md`) under `<studioHome>/styles/<your-id>/` (or install via `./install.sh styles install /path/to/pack`). No executable scripts (`.js`, `.py`, `.sh`, etc.) or symlinks are permitted inside Style Packs.
- **Removing a style safely:** `styles remove <id>` deletes only files tracked for that Style Pack and removes its managed command entry point. Core Engine, shared dependencies, other styles, user-modified files, and your existing projects/videos are never deleted. If a known project references that style, a clear warning is shown without altering the project.

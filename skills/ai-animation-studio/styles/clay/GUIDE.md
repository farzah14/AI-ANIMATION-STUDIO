# Style Pack: Clay / Toy Diorama (`clay` · v1.1.1)

- **Command:** `/animation-clay`
- **Engine Defaults:** `material: clay`, `lighting: soft`, `camera: push`, `motion: spring`
- **Milestone Stage:** `v1.7.2-A-R2` Clay Quality Refinement Preview (Shared Core Engine `1.7.1`)

## Art Direction for the AI Agent
- Build characters and props from plump `ball`, generously beveled `box`, and tapered `rod` shapes.
- Use explicit `"surface": "glass"` or `"surface": "metal"` on custom recipe shapes that should stay glossy/metallic (e.g., water puddles, helmet visors, metal tool blades); `Eyes` pivots are automatically treated as glossy glass beads.
- Keep silhouettes immediately readable at vertical mobile size (1080×1920) with warm cream (`#FFF4D9`), honey gold (`#FFAC32`), coral blush (`#FF8179`), leaf green (`#82C846`), and deep ink (`#182940`) contrast—or story-authentic palettes (like cool lunar regolith).
- Stage environments like a tactile tabletop diorama: clear central action zone or gentle rolling hills (actors automatically follow actual terrain height via `terrainHeight`), framed by chunky rounded hills, clay pebbles, and soft background layers.
- Pair actions with `jump`, `wave`, `nod`, and expressive `pose` beats so the engine's landing squash-and-stretch and spring settle shine naturally.

## Engine-Enforced (v1.1.1) vs. Agent-Guided
- **Enforced by Shared Core Engine:**
  - Object-locked procedural plasticine micro-surface (`clay.ts`): soft thumb-pressure undulations, localized shallow directional fingerprint ridges, and pressed-spot roughness variation (never applied to `glass`, `metal`, `satin`, `toon`, `paper`, or `Eyes`).
  - Lightweight plasticine edge-wrap subsurface approximation, context-aware tabletop bounce light (warm outdoors/interiors without yellowing dark space scenes), soft shadows, and grounded contact occlusion discs (`world.tsx`).
  - Hand-sculpted clay geometry (`build_glb.py`): softly beveled `rod` tips, sole-guarded subtle organic contours, rounded clay pebbles, soft crater/hill rims, and seamless periodic clay terrain (`environment.ts`).
  - Deterministic, stateless, FPS-independent squash-and-stretch on jump/landing (`motion.ts`): anticipation → takeoff stretch → neutral apex → descent → volume-preserving contact squash anchored at `y=0` → elastic rebound → exact `(1,1,1)` settle, with rigid-prop protection (capsules, mugs, tools stay undeformed).
  - Respects explicit user overrides for `material`, `lighting`, `camera`, `motion`, and hardware profile (`Low` / `Balanced` / `High`).
- **Guided by AI Agent:** story structure, color palette choice, character proportions, prop placement, and comedic timing.
- **Honest Limits:** lightweight lighting approximation (not physical Monte Carlo subsurface scattering), rigid-body detection uses structural rig cues (`Head`/`Eyes` pivots or built-in kind), and custom recipe shapes remain primitive assemblies rather than free-form sculpted meshes.

## R2 — Agent-directed staging (not automatic)

- Put hard accessories on direct children of Root with `rigid: true`. Descendants inherit rigidity. Use the full R2 distribution, not the style manifest alone.
- Place reveals at the transformed footprint. Set `scaleDelay` on a scaling move (0–0.95 of the shot) to let the foot clear before growth.
- Keep the lower 17% clear for captions. Break up silhouettes with varied slats, foliage and small reflections. Prefer satin walls behind tactile props; check contours and contact shadows at phone size.

# Style Pack: Cinematic Stylized 3D (`cinematic`)

- **Command:** `/animation-cinematic`
- **Engine Defaults:** `material: satin`, `lighting: sunset`, `camera: follow`, `motion: natural`

## Art Direction for the AI Agent
- Build strong three-plane depth: subtle foreground framing silhouettes near camera edges (clear of hero faces), well-lit midground hero stage, and misty distant background landmarks (`sky.fog` 0.015–0.04).
- Separate warm key light (`#FFAB6A`) from cool twilight fill (`#182940` / `#C786B4`) with pronounced rim intensity (`light.edge` 1.8–2.5).
- Pair `satin` shading with `follow` camera movement for filmic depth parallax.

## Engine-Enforced vs. Planned (v1.7.2)
- **Enforced now:** smooth meshes, satin PBR finish, sunset warm/cool lighting palette, exponential fog, follow camera, natural motion, built-in foreground framing accent.
- **Planned for v1.7.2:** filmic bloom/vignette pass, atmospheric light shafts, camera depth-of-field presets.

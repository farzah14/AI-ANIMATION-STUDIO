# Style Pack: Cel-Shaded 3D (`cel`)

- **Command:** `/animation-cel`
- **Engine Defaults:** `material: toon`, `lighting: day`, `camera: follow`, `motion: spring`

## Art Direction for the AI Agent
- Rely on bold, saturated solid color blocks separated by crisp ink-dark accents (`#182940`).
- The Shared Core Engine switches meshes to Three.js `MeshToonMaterial` (`engine.rendering.shader = "toon"`), giving clean stepped cartoon shading under bright daylight.
- Keep backgrounds graphically simplified so characters stand out clearly while tracked by the `follow` camera.

## Engine-Enforced vs. Planned (v1.7.2)
- **Enforced now:** Three.js `MeshToonMaterial` conversion, ink visor accent, daylight lighting, follow camera, spring motion.
- **Planned for v1.7.2:** true inverted-hull/screen-space ink outlines, custom 2-band toon ramp texture, comic FX accents.

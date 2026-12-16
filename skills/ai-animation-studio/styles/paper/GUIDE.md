# Style Pack: Papercraft (`paper`)

- **Command:** `/animation-paper`
- **Engine Defaults:** `material: paper`, `lighting: warm`, `camera: isometric`, `motion: stepped`

## Art Direction for the AI Agent
- The Shared Core Engine compresses actor Z-depth to `0.16x` (`engine.geometry.depthScale = 0.16`) with faceted edges and ultra-matte paper roughness (`0.98`).
- Stage scenes like a layered pop-up book: separate foreground, midground, and background elements cleanly along Z so warm directional light casts inter-layer shadows.
- Keep actor `yaw` within roughly ±35° so thin paper cutouts stay facing the viewer instead of turning edge-on.

## Engine-Enforced vs. Planned (v1.7.2)
- **Enforced now:** `0.16x` Z-depth cutout compression, faceted edges, ultra-matte paper material, warm lighting, isometric framing, stepped motion.
- **Planned for v1.7.2:** fibrous craft-paper texture, pop-up fold transition animations, white cut-edge border accent.

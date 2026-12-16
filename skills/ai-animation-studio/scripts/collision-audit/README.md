# Mesh collision audit

Audit two rigid GLB actors from an existing Studio preview. The tools use the preview's existing Remotion and Three.js dependencies, a Chrome launcher that preserves the sandbox, and Blender. Keep the probe and output files in a new directory. The probe copies the renderer source before adding instrumentation.

```sh
export STUDIO_BROWSER=/path/to/sandboxed-chrome-launcher
node scripts/collision-audit/prepare-probe.cjs /path/to/preview-take /path/to/new-probe
node scripts/collision-audit/capture-meshes.cjs /path/to/new-probe capture.json ActorA,ActorB
blender -b --factory-startup --python-exit-code 1 \
  --python scripts/collision-audit/audit-surfaces.py -- capture.json surfaces.json
blender -b --factory-startup --python-exit-code 1 \
  --python scripts/collision-audit/audit-solids.py -- capture.json solids.json all
```

Use the actor IDs from the storyboard. Optionally append an inclusive range such as `72:119` to the capture command. For a story with multiple locations, capture each location's frame range separately. The capture checks that forward and reverse evaluation produce identical geometry transforms.

Read the surface report for intersecting triangle pairs and the solid report for intersection volumes above its recorded tolerance. The solid test requires closed, manifold shells. It includes hidden actors in `all` mode and records visibility per frame. A positive minimum bounds gap is a conservative world-space separation. Projected overlap can still occur when the meshes are separated. Skinned, instanced and morph-target meshes require a different probe.

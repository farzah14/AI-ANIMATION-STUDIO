# Voxelverse · Orbi M8-R1

The six-second Voxelverse story uses the M8-R1 staging approved for final rendering. Keep the brief, story, QA intent, environment and model recipes together. The separate astronaut example uses a ten-second Premium Miniature brief.

From the skill root, generate a preview in a new take directory:

```sh
node scripts/studio.js preview example/voxelverse-orbi/voxel-brief.json \
  example/voxelverse-orbi/pendaratan.json /path/to/new-orbi-take
```

For a geometry check of the Orbi and Luna actor pair, use the [collision audit](../../scripts/collision-audit/README.md) with the take from this preview.

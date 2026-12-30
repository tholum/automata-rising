# AutomataRising artwork

All paths below are relative to `/art/`. Use each map ID as the filename stem.
The wide backdrops are painted for a fixed view. They do not wrap around a sphere.
Use repeat sampling on both texture axes. Color maps use sRGB. Load the
OpenGL tangent-space normals as linear data (+Y up). The normals approximate
relief from image luminance. Use a modest normal scale on the arena floor.

Emblem names follow the seat colors in `web/src/palette.ts`. Display them at
24 CSS pixels and HUD icons at 32. All use straight alpha. Read the smoke
and fire strips left to right in four 128 px square frames. Play smoke once
and loop fire. Use ordinary alpha for smoke and scorch marks. Additive blending
works well for sparks, shockwaves, fire, explosions and energy ripples.

Generated originals stay outside the repository. To rebuild materials from
the original PNGs, run `python3 tools/art/materials.py SOURCE_DIR` at the repo
root with Pillow, NumPy and SciPy. Each map uses `MAP/source.png` for the floor
and `MAP-side/source.png` for the side-by-side wall and cliff atlas.

68 images occupy 5,711,697 bytes.

| File | Pixels | Bytes | Use |
|---|---:|---:|---|
| `apple-touch-icon.png` | 180×180 | 50,693 | Home screen |
| `emblems/azure.webp` | 72×72 | 2,342 | Seat 1 |
| `emblems/chartreuse.webp` | 72×72 | 2,414 | Seat 6 |
| `emblems/ember.webp` | 72×72 | 3,262 | Seat 0 |
| `emblems/gold.webp` | 72×72 | 2,208 | Seat 2 |
| `emblems/ivory.webp` | 72×72 | 598 | Seat 7 |
| `emblems/orchid.webp` | 72×72 | 2,998 | Seat 4 |
| `emblems/rose.webp` | 72×72 | 1,330 | Seat 5 |
| `emblems/verdigris.webp` | 72×72 | 1,200 | Seat 3 |
| `favicon-16.png` | 16×16 | 957 | Favicon |
| `favicon-192.png` | 192×192 | 56,078 | Favicon |
| `favicon-32.png` | 32×32 | 3,102 | Favicon |
| `favicon-48.png` | 48×48 | 6,119 | Favicon |
| `favicon.ico` | 16, 32, 48 | 10,218 | Favicon |
| `fx/explosion.webp` | 128×128 | 11,886 | Effect sprite |
| `fx/fire.webp` | 512×128 | 16,932 | Four-frame strip |
| `fx/ripple.webp` | 128×128 | 10,232 | Effect sprite |
| `fx/scorch-1.webp` | 128×128 | 5,000 | Ground decal |
| `fx/scorch-2.webp` | 128×128 | 7,128 | Ground decal |
| `fx/scorch-3.webp` | 128×128 | 8,406 | Ground decal |
| `fx/scorch-4.webp` | 128×128 | 6,974 | Ground decal |
| `fx/shockwave.webp` | 128×128 | 5,338 | Effect sprite |
| `fx/smoke.webp` | 512×128 | 23,576 | Four-frame strip |
| `fx/spark.webp` | 128×128 | 3,024 | Effect sprite |
| `hero.webp` | 2400×1350 | 298,852 | Landscape key art |
| `icons/aether.webp` | 64×64 | 3,884 | HUD |
| `icons/barracks.webp` | 64×64 | 3,690 | Building |
| `icons/boiler.webp` | 64×64 | 4,064 | Building |
| `icons/brass.webp` | 64×64 | 3,270 | HUD |
| `icons/citadel.webp` | 64×64 | 3,996 | Building |
| `icons/furnace.webp` | 64×64 | 4,238 | Unit |
| `icons/gyro.webp` | 64×64 | 4,590 | Unit |
| `icons/knockout.webp` | 64×64 | 4,100 | HUD |
| `icons/pump.webp` | 64×64 | 4,126 | Building |
| `icons/relay.webp` | 64×64 | 4,650 | HUD |
| `icons/rifleman.webp` | 64×64 | 3,700 | Unit |
| `icons/skydock.webp` | 64×64 | 4,650 | Building |
| `icons/steam.webp` | 64×64 | 4,062 | HUD |
| `icons/tank.webp` | 64×64 | 4,128 | Unit |
| `icons/tinker.webp` | 64×64 | 4,538 | Unit |
| `icons/tower.webp` | 64×64 | 3,940 | Building |
| `icons/walker.webp` | 64×64 | 4,316 | Unit |
| `icons/works.webp` | 64×64 | 4,054 | Building |
| `listing.webp` | 1376×768 | 295,662 | Website listing |
| `logo.webp` | 512×512 | 66,458 | Logo mark |
| `portrait.webp` | 1350×2400 | 299,022 | Vertical key art |
| `share.webp` | 1200×630 | 273,806 | Social preview |
| `sky/causeway.webp` | 2048×1024 | 48,178 | Arena backdrop |
| `sky/foundry.webp` | 2048×1024 | 63,836 | Arena backdrop |
| `sky/gearworks.webp` | 2048×1024 | 77,114 | Arena backdrop |
| `textures/causeway-cliff-normal.webp` | 1024×1024 | 264,852 | Cliff normal |
| `textures/causeway-cliff.webp` | 1024×1024 | 292,190 | Cliff color |
| `textures/causeway-normal.webp` | 1024×1024 | 142,830 | Floor normal |
| `textures/causeway-wall-normal.webp` | 1024×1024 | 242,294 | Wall normal |
| `textures/causeway-wall.webp` | 1024×1024 | 315,662 | Wall color |
| `textures/causeway.webp` | 1024×1024 | 224,872 | Floor color |
| `textures/foundry-cliff-normal.webp` | 1024×1024 | 167,176 | Cliff normal |
| `textures/foundry-cliff.webp` | 1024×1024 | 172,254 | Cliff color |
| `textures/foundry-normal.webp` | 1024×1024 | 158,572 | Floor normal |
| `textures/foundry-wall-normal.webp` | 1024×1024 | 188,384 | Wall normal |
| `textures/foundry-wall.webp` | 1024×1024 | 274,330 | Wall color |
| `textures/foundry.webp` | 1024×1024 | 311,388 | Floor color |
| `textures/gearworks-cliff-normal.webp` | 1024×1024 | 240,480 | Cliff normal |
| `textures/gearworks-cliff.webp` | 1024×1024 | 270,030 | Cliff color |
| `textures/gearworks-normal.webp` | 1024×1024 | 96,586 | Floor normal |
| `textures/gearworks-wall-normal.webp` | 1024×1024 | 209,688 | Wall normal |
| `textures/gearworks-wall.webp` | 1024×1024 | 258,124 | Wall color |
| `textures/gearworks.webp` | 1024×1024 | 143,046 | Floor color |

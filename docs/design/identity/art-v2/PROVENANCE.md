# art-v2 provenance and licensing

This is a factual record of how the pixel art in `art-v2/` was produced.

## Summary

- Raster sprites, covers, scenes and icons were generated with AI (OpenAI Codex image generation) for BookSmith, then reduced and processed to the pixel grid in this repository by the scripts in `art-v2/tools`.
- Some assets are not AI-generated: they are hand-written pixel grids or are derived procedurally by scripts. Each set below says which.
- Raw AI outputs (full-size sheets) are not kept in the repository.
- No third-party assets were copied. Third-party game art styles were used only as general style references.

## Pipeline

1. **Generation.** Source images were generated with Codex image generation (sheets, contact sheets, single scenes). Typical sheet layouts: 3x2 or 4x2 grids on a flat gray, white or magenta background, or on a transparent background for animation strips.
2. **Reduction to the pixel grid.** Box or nearest-neighbour/median downsampling to the target art grid, palette quantization (median cut or nearest palette colour in Lab), no dithering, binary alpha where noted, and a 1 px dark outline. Results are stored as indexed PNGs at 1x; display scaling is always an integer multiple.
3. **Masking and splitting.** Grid cells are cut from sheets and the flat background is masked out before reduction.
4. **Hand-fixed and hand-written grids.** Where automatic reduction smeared small details at 12-16 px (thin arms, merged dots, glyphs such as "i" or "Aa"), the icon was redrawn by hand as a text grid, or patched after reduction.
5. **Procedural generation.** Textures (wall, wood, leather, chrome, parchment), 9-slice frame parts, day variants of the winter scene, and the fire/lantern flicker strips are produced by deterministic scripts with no additional dependencies.

All generated sets are reproducible from the grids and scripts in `art-v2/tools`, except for the raw AI outputs.

## Sets

### Shelf props, wall decor, signs, app icon
Codex-generated sheets, masked from the flat background, downsampled (weighted box), reduced to 18 colours, outlined with 1 px. Sprite textures (wall, wood, leather, chrome, parchment) and 9-slice frame parts are procedural. The 16x16 multicolour `icon-*` sprites in `day/` and `night/` are mostly hand-written text grids; `icon-back` is procedural. The app icon comes from a 64 px Codex icon converted to a transparent background, with the 32 px variant as a box reduction of the 64 px one.

### Covers
- `covers/scenic-*`, `graphic-*`, `classicA-*`, `classicB-*`: 40x60, 28 colours, from Codex 4x2 cover sheets cut into cells and reduced with box downsampling and median-cut quantization. Cover pools: scenic and classic for books, graphic for comics, classic for text files.
- `covers/smithy-1..16.png`: 40x60, 28 colours, transparent corners, 1 px dark outline. From two Codex 4x2 contact sheets (A = 1-8, B = 9-16). Flat front covers, no text, no spine or brass corners; a runtime `cover-skin` overlay adds those.
- New sets article-1..16, graphic-10..17, scenic-13..20 reduced from Codex 4x2 sheets with the same pipeline.
- `{day,night}/cover-skin.png`: 40x60 transparent leather overlay (spine, brass corner guards, embossed lines, thin inner frame); 8 colours, binary alpha. Hand-designed rule-based grid (`tools/cover-skin.mjs`, `tools/build-cover-skin.mjs`).

### Empty states and animation strips (`common/empty`, `common/anim`)
Codex output reduced to 80x80 (empty states) and 192x48 (4 frames of 48x48) with nearest-neighbour sampling and 28-32 colour quantization. Strips: hearth, sleeping cat, lantern.

### Winter smithy scene (`scenes/`)
- `winter-smithy-night-1x.png`: 384x256, 48 colours; Codex base scene reduced with `tools/winter-smithy.py pixelize` (box downsampling, median cut, no dithering).
- `winter-smithy-day-1x.png`, `winter-smithy-fire-strip.png`, `winter-smithy-lantern-strip.png`, `winter-smithy-motion.json`: derived by script (`tools/winter-smithy.py day | strips`), not generated. The day scene shifts the palette; the fire strip is 6 frames of 60x60 and the lantern strip 6 frames of 24x22.
- `winter-smithy-plate-{night,day}-1x.png`: cat-less base plates derived deterministically by `tools/scene-catless.py` (exemplar-based infill from the scene's own palette around the cat region, no new colours or AI generation) so the sleeping cat is rendered solely from the animation strip without doubling.
- Snow is not an asset; it is drawn at runtime on a canvas.
- Cat and steam strips (`winter-smithy-cat-{night,day}-strip.png`, `winter-smithy-steam-strip.png`): Codex 8-frame transparent strips, processed by `tools/scene-strips.py`. Block size was measured as 4 source pixels, sampled at block centres with a block-median colour, quantized in Lab to the scene palette, binary alpha. The cushion is registered to a common anchor so only the cat moves between frames. Cat 80x44, steam 20x40; loop 2800 ms (8 frames).
- Welcome-scene frame (`{day,night}/welcome-frame-*.png`): Codex 408x280 wood-and-iron frame reduced by `tools/welcome-frame.mjs` (block-median sampling, Lab quantization to the scene palette, binary alpha) and cut into 9-slice parts.

### Ember grains, seal, workshop props, menu and about icons
Hand-written grids, no AI: `{day,night}/ember-{4,6,8}.png` (heat-map cells, 7-frame strips, max 10 colours; `tools/ember-sprites.mjs`, `tools/build-ember-sprites.mjs`), `seal.png` (12x12; `tools/workshop-sprites.mjs`), `icon-workshop.png`, `menu-{queue,folder,bin}.png` (`tools/menu-icons.mjs`), and the about seals `seal-{local,offline,yours}.png` (24x24, max 16 colours; `tools/seal-icons.mjs`). `common/props/*.png` (candle, hourglass, anvil, scrolls, vase, ivy, mug, bookends, owl, catsit) are earlier sprites from the shelf-prop sheets above.

### Reader and menu icons
Two Codex icon sheets were reduced by `tools/codex-icons.py` (box or majority vote, palette rounding, 1 px outline; deterministic) into `tools/codex-grids.json` and then built into `{day,night}/icon-*.png` and `menu-*.png`.

| Source | Names |
|---|---|
| Codex (reduced, `codex-grids.json`) | `icon-{back,arrowl,arrowr,search,marker,quill,panel,fullscreen,markline,toc,thumbs,spark,x,sound,timer,zoomin,zoomout,chevd,pagenote,language}`, `menu-{open,shelf,info}` |
| Hand-written grids (`reader-icons.mjs`, `menu-icons.mjs`, `seal-icons.mjs`, `workshop-sprites.mjs`) | `icon-{aa,more,keys,workshop,notebook,data,region,import,check,you,apprentice}`, `menu-{queue,folder,bin}`, seals |

`arrowr` is a horizontal mirror of `arrowl`. `zoomin`/`zoomout` have a hand-drawn `+`/`-` over the Codex lens; `panel` and `menu-info` were patched by hand; `fullscreen` was redrawn by hand from the Codex design. For `more`, `aa`, `data` and the label icons, automatic reduction was muddy at 16 px, so they are hand-drawn from the Codex designs. Day and night variants differ only in the outline colour (`#290c04` / `#1e0903`). `icon-leave-note.png` comes from a Codex 1x2 sheet reduced with `tools/codex-icons.py --leave-note` (14x14 body in the palette, 1 px outline, 11 colours).

### Minimal-theme workshop line icons (`common/mono/`)
`mono-{candle,hourglass,anvil,scrolls,vase,ivy,mug,bookends,owl,catsit}.{svg,png}`: 16x16, single colour, 1 px lines; SVG uses `currentColor`, PNG is a black mask. Hand-redrawn from AI line sheets (automatic reduction broke the lines) with `tools/mono-icons.mjs` and `tools/build-mono-icons.mjs`.

### Apprentice mascot (`mascot/`)
`mascot-{idle,thinking,speaking,reading,sleeping,waving}.png`: 64x64, binary alpha, max 32 colours, one outline, bottom-aligned shared canvas. Source: one Codex 3x2 sprite sheet (1536x1024, flat magenta background). Processed by `tools/build-mascot.py` (deterministic): cell split, magenta keyed out by channel difference, per-cell grid-phase search at 8 source pixels per art pixel with median-colour reduction, binary alpha, one shared palette (30 colours) via median cut, 1 px outline. The "Z" glyph is a hand-drawn 5x5 gold letter because the generated one did not read at 3x3 pixels.

## Licensing and copyright caveats

- No third-party assets were copied. Third-party game styles were only style references.
- AI-generated output may lack copyright protection in some jurisdictions, and the terms covering commercial use and redistribution of generated images are those of the generating service; they have not been legally reviewed. Anyone relying on these assets for commercial redistribution should do their own review.
- Hand-written grids and procedural outputs are authored in this repository and follow the repository license.

## Personal data

No personal paths, usernames or drive paths appear in the PNG files, scripts or this document. `tools/inventory.py` computes paths relative to its own location.

## Repository media

`docs/media/hero.png` and `docs/media/social-card.png` were generated with AI (Codex image generation) for BookSmith, then cropped and resized in this repository. No text is drawn on them.

# Identity package v2: map and rules

Direction: Smithy v2 (rich, cozy pixel art) and a second, first-class theme, **Minimal**. The colour/token layer of this folder is v2; the sprite/asset layer lives under `art-v2/`.

## Which file is the source of what

| File | Role | Source? |
|---|---|---|
| `tokens.css` | All tokens: base (px, typography, spacing, z, motion), raw palette (`--bs-pal-*`), 4 app themes (`[data-theme]`), 5 reading themes (`[data-reading-theme]`) | **Yes, the single source** |
| `palette.json` / `palette.gpl` | Palette export (ramps, hex, roles) | Derived from `tokens.css`; the GPL loads into Aseprite/GIMP |
| `../tools/check-contrast.mjs` | Token-set equality plus all usage pairs; the pairs are in the `APP_PAIRS` data in the file | Tool (plain Node) |
| `art-v2/` | v2 sprite, cover and scene assets | Separate pipeline; see `art-v2/PROVENANCE.md` |
| `fonts/` | Inter, Source Serif 4, Tiny5 | See `fonts.md` |

## Icon set

- **Multicolour theme icons** are under `art-v2/day/` and `art-v2/night/` (16x16, `icon-*.png`).
- **Reader icon family:** the toolbar, panel tabs and search bar use the same 16x16 multicolour language as the sidebar. Hand-written text grids in `art-v2/tools/reader-icons.mjs` are the single source; the generator `art-v2/tools/build-reader-icons.mjs` writes `art-v2/{day,night}/icon-<name>.png`. Rules: 16x16, binary alpha, at most 12 colours, one 1 px outline (day `#290c04`, night `#1e0903`; the day/night difference is the outline only), top-left light, centre within +/-1. In the Minimal theme, line SVGs with the same names are shown instead.
- **Token generators** (in the North Star prototype): `gen-reader-art.mjs` writes `--bs-art-icon-<name>` plus the stitch separators `--bs-art-stitch-h/-v`; `gen-theme-art.mjs` skips reader icons so the two generators never overwrite each other.
- **Order:** `node docs/design/identity/art-v2/tools/build-reader-icons.mjs`, then `node docs/design/north-star/tools/gen-reader-art.mjs`.

## Token usage rules

1. A component uses only `--bs-color-*`, `--bs-hl-*`, `--bs-reader-*` and the base size tokens. `--bs-pal-*` is for theme blocks only. No `#hex`, `rgb()` or literal px in components; art-pixel sizes are `calc(var(--bs-px) * n)`, lines are `var(--bs-border-width)`, text sizes are `--bs-font-size-*`. Minimal-specific exception: corner radius and the 1 px line are still tokens.
2. The app theme is `<html data-theme="smithy-day|smithy-night|minimal-light|minimal-dark">`; the reading theme is `data-reading-theme="paper|sepia|dark|eink|lantern"` on the reader element. They are chosen independently.
3. All four themes define the same token set completely; a new token is added to all four (`check-contrast` catches a mismatch).
4. A new colour goes first into the raw palette (with its source), then into a semantic token, then into the `check-contrast` pair data. If a pair fails, the colour is fixed; the threshold is never relaxed.
5. Shadow and light are flat steps (`shade-1..3`, `glow-1..3`, hard `--bs-shadow-*`); no translucent gradients and no blur. In Minimal, `--bs-font-display` is Inter; the pixel font is Smithy-only.
6. In highlights, colour alone never carries meaning: a chip or card always carries a label and an icon. No CSS `text-transform` on headings or labels (Turkish dotted/dotless I trap).
7. `--bs-px` is written at startup and on DPR change as `round(2 * dpr) / dpr`, so it always lands on a whole device pixel.

## Reading themes

Reading-theme tokens: `--bs-reader-bg/text/muted/link/selection/rule` plus `--bs-hl-*`.

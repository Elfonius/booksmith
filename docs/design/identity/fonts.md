# Pixel font selection

**Choice: Tiny5 (OFL 1.1), Regular instance, aliased "BookSmith Pixel".** Grid: **8 font pixels per em** (`--bs-pixel-font-grid: 8` is correct; no change needed in `tokens.css`).

All claims were measured from the font files: `fonts/audit-cmap.mjs` (fontkit 2.0.4, MIT; `cmap`); grid = greatest common divisor of glyph outline coordinates. Visual comparison: `fonts/candidates.png`; 16/24/32 px samples of the chosen font: `fonts/tiny5-sample-100.png`, `tiny5-sample-125.png`.

## Candidate table

Required set: `İ ı Ğ ğ Ş ş Ç ç Ö ö Ü ü â î û` (15 glyphs). Sources: google/fonts @ e7db6ca (2026-10-22), Departure Mono GitHub v1.500.

| Candidate | License (from file) | 15 glyphs | Grid (em/pixel) | Weights | Note |
|---|---|---|---|---|---|
| **Tiny5** | OFL 1.1 | **15/15** | **8, full grid** | variable (100-900); only 400 shipped | 1942 glyphs, includes the lira sign; warm, bold, legible |
| Press Start 2P | OFL 1.1 | 15/15 | 8, full grid | 1 | arcade cliche, very wide |
| Departure Mono | OFL 1.1 | 15/15 | 11, full grid | 1 | mono, technical feel; cold for Smithy |
| Micro 5 | OFL 1.1 | 15/15 | 11, full grid | 1 | accents unreadable at 16 px |
| Pixelify Sans | OFL 1.1 | 15/15 | **no grid** (outline coordinates at 1 unit) | variable | softened "pixel-looking"; breaks the whole-multiple rule |
| VT323 | OFL 1.1 | 15/15 | **no grid** | 1 | terminal feel |
| Jersey 10 / 15 | OFL 1.1 | 15/15 | 18.67 / 27 (not integers) | 1 | grid does not fit the em |
| Silkscreen (R/B) | OFL 1.1 | **9/15** (missing İ ı Ğ ğ Ş ş) | n/a | 2 | rejected |
| DotGothic16 | OFL 1.1 | **10/15** (missing İ Ğ ğ Ş ş) | n/a | 1 | rejected |

## Rationale

- Full coverage plus an **integer grid** (8) exists only in Tiny5 and Press Start 2P together; Tiny5 is warmer and reads well in proportion (capital height 5, lowercase 4, descenders 2 pixels), and carries no arcade cliche.
- No derivative font was needed ("BookSmith Pixel" is only an `@font-face` alias; the file is unmodified, and there is no OFL Reserved Font Name declaration).
- Shipped file: the default instance of variable Tiny5 (`wght=400, wdth=100, ROND=0, BLED=0, JITT=0`, pinned with fonttools 4.64.0 `instancer`; 25 KB woff2). The other axes can break the grid, so they are not used; no `font-weight` is applied for bold (`font-synthesis: none`).
- Size rule: only `--bs-font-size-pixel-1` (= 8 x `--bs-px`, 16 px at 100%) and `-2` (32 px). At 125%, 19.2 CSS px = 24 device pixels (a font pixel is 3 device pixels), so it stays integer.

## Other fonts (`fonts/`)

| File | Source | License file |
|---|---|---|
| `Tiny5-Regular.woff2` | google/fonts ofl/tiny5 (@ e7db6ca, 2026-10-22) | `Tiny5-OFL.txt` |
| `InterVariable.woff2` | rsms/inter v4.1 (2024-11-16) `web/` | `Inter-OFL.txt` |
| `SourceSerif4-Regular/It/Semibold.woff2` | adobe-fonts/source-serif 4.005R (2023-01-20) WOFF2 | `SourceSerif4-OFL.md` |

All three passed the cmap audit (15/15). Because of Source Serif's "Source" Reserved Font Name, its files are redistributed unmodified.

## Known limits (font files are unmodified)

- In Tiny5 the cedillas on `ş` and `ç` are single pixels detached from the letter (by design); the `Ğ`/`İ` accents look dense at 16 px (a font pixel is 2 art pixels).
- Rule: the smallest pixel-font size is **16 px** (`--bs-font-size-pixel-1` = 8 x `--bs-px`; it is the smallest pixel token in `tokens.css`). No smaller pixel text is used; small text is set in Inter.
- A derivative font with the cedillas joined to the letters is out of scope; it would be a separate task.

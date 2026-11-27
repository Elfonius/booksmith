# BookSmith design system
> Date: 2026-10-29.
> This document is derived from the prototype (`NS`) and the identity package (`ID`). Token values are not copied into this document; line references are given instead. Where there is no evidence, it says "unverified".
> Product code (`src/`) is written against this contract. `ID/tokens.css` is carried into `src/` verbatim.

Path abbreviations (from the repository root): `ID` = `docs/design/identity/` · `NS` = `docs/design/north-star/` · `DT` = `docs/design/tools/`.

## 0. Six rules
1. No hard-coded color, px, font, or duration in a component. Only `--bs-*` variables are used (`ID/tokens.css:6`). Exceptions are in §1.6.
2. Art-pixel measures take the form `calc(var(--bs-px) * n)`. `--bs-px` snaps to a whole device pixel at every display scale (`ID/px.js`, §3.4).
3. `--bs-pal-*` appears only in theme blocks. Components use `--bs-color-*`, `--bs-hl-*` and `--bs-reader-*` (`ID/tokens.css:6`).
4. The metaphor lives in visuals, illustration, and celebration. Action labels stay plain.
5. Every string lives in the dictionary; the EN and TR key sets are equal. Turkish search goes through `BS.fold`, sorting through `BS.cmpTr` (§5).
6. Visual work is not "done" without the screenshot matrix (themes × languages × display scales).

---

## 1. Token contract
### 1.1 Layers
| Layer | Location | Who uses it |
|---|---|---|
| Base (`:root`): px, typography, spacing, size, z, motion | `ID/tokens.css:11–63` | All themes and components |
| Raw palette `--bs-pal-*` | `ID/tokens.css:65–233` (Smithy 67–165, Minimal 167–233) | Only `[data-theme]` blocks |
| Highlight solid colors `--bs-hl-*-solid`, `--bs-hl-ink` | `ID/tokens.css:235–243` | Chip, dot, selection toolbar |
| App semantic `--bs-color-*` (71 tokens × 4 themes) | `ID/tokens.css:249–584` | Components |
| Reading `--bs-reader-*` and `--bs-hl-*` (11 tokens × 5 themes) | `ID/tokens.css:586–654` | Reader, notebook |

Token set equality (the four app themes and the five reading themes carry the same names) is checked by `DT/check-contrast.mjs`.

### 1.2 Base families (theme independent)
| Family | Name(s) | Line | Value / role | Usage (grep: CSS and JS) |
|---|---|---|---|---|
| Art pixel | `--bs-px` | 15 | Target 2 CSS px; at run time `round(2·dpr)/dpr` | `ID/px.js` (`compute`); `NS/app.js:70–72` |
| Font family | `--bs-font-ui`, `--bs-font-reading`, `--bs-font-mono` | 19–21 | Inter, Source Serif 4; mono fallback `ui-monospace` | `NS/fonts.css:2–6` loads only the Inter, Source Serif 4, and BookSmith Pixel files. `--bs-font-mono` is used in 6 places (`NS/views/misc-onboarding.css:43`, `misc-settings.css:107`, `notes.css:264`), but there is no JetBrains Mono file (0 files). **2026-11-12:** JetBrains Mono was removed; paths/shortcuts use Inter + `tabular-nums`; `--bs-font-mono` is only a code-block fallback |
| Vector font size | `--bs-font-size-ui`, `-ui-small`, `-ui-large`, `-title`, `-headline`, `-reading` | 22–27 | Free px (inside the token) | `--bs-font-size-ui` 217 uses |
| Line height, weight, tracking | `--bs-line-height-*`, `--bs-font-weight-*`, `--bs-tracking-*` | 28–35 | Values in tokens.css | line-height 96, weight 176, tracking 17 |
| Pixel font | `--bs-pixel-font-grid` (8), `--bs-font-size-pixel-1`, `-2` | 37–39 | 8 font px = 1 art px; the smallest pixel font is 16 px (`ID/fonts.md`) | `--bs-font-size-pixel-*` 22 uses |
| Spacing | `--bs-space-1`, `-2`, `-3`, `-4`, `-6`, `-8`, `-12`, `-16` | 42–45 | Multiples of the art pixel | `--bs-space-*` 34 uses |
| Size | `--bs-size-icon` (12), `--bs-size-icon-large` (16), `--bs-size-control` (16), `--bs-size-toolbar` (24), `--bs-size-sidebar` (128), `--bs-size-reading-measure` (66ch) | 48–53 | Multiples of the art pixel | `--bs-size-icon*` **0 uses**; `--bs-size-control` 4 uses |
| Layer order | `--bs-z-toolbar` 10, `-panel` 20, `-popover` 30, `-dialog` 40, `-toast` 50 | 56 | z-index | 12 uses |
| Motion | `--bs-motion-fast` 120 ms, `-base` 160 ms, `-slow` 200 ms; `--bs-ease-standard`, `--bs-ease-pixel` (`steps(3, end)`) | 59–63 | Durations only as tokens | 19 uses (skeleton: `NS/app.css:190`) |

### 1.3 Raw palette
- Smithy ramps (`--bs-pal-oak-*`, `wall-night-*`, `walnut-*`, `ember-*`, `lantern-*`, `parch-*`, `honey-*`, `steel-*`, `rug-*`, `moss-*`, `plum-*`, `nightblue-*`): `ID/tokens.css:67–165`.
- Minimal ramps (`paper-*`, `ink-*`, `charcoal-*`, `bone-*`, `clay-*`, `sade-*`): `ID/tokens.css:167–233`.
- Machine-readable palette: `ID/palette.json`; Aseprite/GIMP palette: `ID/palette.gpl`.
- Order for a new color (`ID/README.md` rule 4): raw palette first, then a semantic token, then a `DT/check-contrast.mjs` pair. For a pair that fails, the threshold is not loosened; the color is fixed.
- Example: `--bs-pal-ember-3: #F59A2C` (`ID/tokens.css:91`) is the fill source of the ember accent in both day and night.

### 1.4 Semantic tokens: the four app themes
The line ranges are in the blocks **Smithy Day / Smithy Night / Minimal Light / Minimal Dark**, in that order. The four blocks use the same internal order (`ID/tokens.css:249`, `335`, `419`, `503`). Example values are only a short illustration; the real value is in tokens.css.

| Family | Tokens | Lines (Day / Night / Minimal Light / Minimal Dark) | Example (Day / Night) | Usage count | Role |
|---|---|---|---|---|---|
| Surface | `bg`, `surface`, `surface-inset`, `surface-raised`, `surface-inverse` | 250–254 / 336–340 / 420–424 / 504–508 | bg #C28B52 / #2F180F | bg 1, surface 48, inset 41, raised 24, inverse 2 | Outer ground, panel, groove, popover, tooltip |
| Text | `text`, `text-secondary`, `text-faint`, `text-inverse` | 256–259 / 342–345 / 426–429 / 510–513 | text #2A1208 / #F7E8C4 | 150, 127, 21, 2 | Primary, secondary, faint text |
| Accent | `accent`, `accent-hover`, `accent-active`, `on-accent`, `accent-text`, `accent-soft` | 261–266 / 347–352 / 431–436 / 515–520 | accent #F59A2C / #F59A2C | 17, 1, **0**, 8, 27, 1 | Ember (Smithy) and clay (Minimal) fill; text/icon on light ground |
| Interaction state | `state-hover`, `state-selected`, `state-active`, `on-selected`, `marker` | 268–272 / 354–358 / 438–442 / 522–526 | state-hover #E5BF84 / #5A2C18 | 40, 18, 2, 23, 16 | Hover, selected, left marker |
| Border and focus | `border`, `border-strong`, `focus`, `focus-inner` | 274–277 / 360–363 / 444–447 / 528–531 | border #D6A868 / #6B2A0D | 75, 41, 3, 4 | Edge, strong edge, focus ring |
| Status | `danger`, `warning`, `success`, `info`, and their `-soft` counterparts | 279–286 / 365–372 / 449–456 / 533–540 | danger #8C2A1E / #FF9A86 | 13, 9, 10, 2 (soft: separate) | Error, warning, success, info |
| Badge and seal | `badge-bg`, `badge-text`, `seal`, `on-seal` | 288–291 / 374–377 / 458–461 / 542–545 | seal #F2B52F / #FBDE80 | 2, 3, 1, 1 | Format badge, the "Forged" brass seal |
| Progress | `progress-track`, `-start`, `-mid`, `-end`, `-done` | 293–297 / 379–383 / 463–467 / 547–551 | track #1B0D09 / #0B0401 | 7, 1, 4, 2, 1 | Heating ingot (Smithy) and flat line (Minimal) |
| Shadow and light steps | `shadow`, `shade-1..3`, `glow-1..3` | 299–305 / 385–391 / 469–475 / 553–559 | shadow #290C04 / #0B0401 | shadow 36, shade-1 14, shade-2 0, shade-3 0, glow-1..3 **0** | Flat stepped dither and hard shadow |
| Scrollbar | `scrollbar-track`, `scrollbar-thumb`, `scrollbar-thumb-hover` | 307–309 / 393–395 / 477–479 / 561–563 | — | 2, 1, 1 | `NS/app.css:193–197` |
| Decor | `wood`, `wood-dark`, `wood-light`, `brass`, `iron`, `ember`, `lantern`, `sky`, `rug` | 311–320 / 397–405 / 481–489 / 565–573 | — | wood 2, wood-dark 3, wood-light 1, brass 3, iron 0, ember 14, lantern 3, sky 0, rug 0 | Carries no information; ornament only |
| Form | `--bs-font-display`, `-weight`, `-tracking`, `--bs-radius-sm/md/lg`, `--bs-border-width`, `--bs-shadow-1/2/cover`, `--bs-focus-ring` | 322–331 / 406–415 / 490–499 / 574–583 | radius 0 (day) / 4, 6, 10 px (Minimal) | `--bs-focus-ring` 61, `--bs-border-width` 216, `--bs-font-display` 88 uses | Smithy: pixel heading, hard corner, hard shadow. Minimal: Inter, 1 px line, small corner |

Notes:
- Usage counts are the number of occurrences of the `--bs-color-<name>` form (or the relevant name) in the CSS and JS files under `NS/` (`grep -o`, when this document was written). Entries with 0 are tokens that are defined but unused in the prototype (§10, item 27).
- The hex values in the "Example" column are a short illustration of the values at the referenced lines. The only source is tokens.css. Day `bg` = `--bs-pal-honey-1` (`ID/tokens.css:118`, value #C28B52) and `--bs-color-bg` (`ID/tokens.css:250`). Night `bg` = `--bs-pal-oak-1` (`ID/tokens.css:72`, value #2F180F) and `ID/tokens.css:336`.
- Minimal examples: light ground `--bs-pal-paper-1` (`ID/tokens.css:168`, #F4F2ED), dark ground `--bs-pal-charcoal-1` (`ID/tokens.css:181`, #171614). Minimal accent: `--bs-pal-clay-light` (`ID/tokens.css:195`, #A94B23), `--bs-pal-clay-dark` (`ID/tokens.css:199`, #DA8359).

### 1.5 Reading themes and highlight
| Reading theme (TR / EN code) | Lines | Background example | Highlight alpha | Note |
|---|---|---|---|---|
| Kağıt (Paper) / `paper` (default) | 588–600 | #FAF9F6 (`:589`) | 0.40 (`:595–599`) | Neutral selection color |
| Sepya (Sepia) / `sepia` | 601–613 | #F4ECD8 (`:602`) | 0.40 (`:608–612`) | |
| Koyu (Dark) / `dark` | 614–627 | #161514 (`:615`) | 0.32 (`:622–626`) | On a dark ground 0.40 stays under the threshold |
| E-mürekkep (E-ink) / `eink` | 628–640 | #F2F2F0 (`:629`) | 0.40 (`:635–639`) | Links carry no color; they are set apart by an underline |
| Fener (Lantern) / `lantern` | 642–654 | #16100A (`:643`) | 0.32 (`:649–653`) | Amber text; the blue-light share is checked in `DT/check-contrast.mjs` (line 260) |

- The five highlight meanings: Important (yellow), Idea (green), Definition (blue), Question (pink), Quote (purple). Solid colors at `ID/tokens.css:238–242`. Color alone never carries meaning; a label and an icon are always written.
- The reading theme and the app theme are independent: "Smithy Night + Sepia" is possible.
- TR names: the `rt.*` keys in `NS/i18n.js` ("Kağıt", "Sepya", "Koyu", "E-mürekkep", "Fener"). The name "Gece" (Night) belongs only to the Smithy variant.
- **PDF page:** the PDF canvas draws white paper / black ink; the reading theme is mapped two-tone onto the canvas with a single `feColorMatrix`: `C' = ink + (paper − ink)·lum`, `lum = 0.2126R + 0.7152G + 0.0722B`; alpha is unchanged, `color-interpolation-filters="sRGB"` is required. The matrix is generated from the `--bs-reader-bg`/`--bs-reader-text` tokens (`src/readers/pdf/pageTheme.ts`); the page is not redrawn on a theme change (`src/screens/reader/PageThemeFilter.tsx`). On the `paper` theme the canvas has no filter (white paper). The text layer and highlights stay outside the canvas; alignment does not change. Color images drop to two tones (a known trade-off). In the prototype the fixed page is painted with the same tokens and carries `data-page-theme` (`NS/views/reader-fixed.js`, `views/reader.css`).

### 1.6 Hard-coded value exceptions
The audit tool is `NS/tools/check-tokens.mjs`; the allowances are in `NS/tools/token-allow.json` (data, not code) and `NS/tools/README.md`.

| Exception | Scope | Source |
|---|---|---|
| 1 px line | For `border-width`, `border-*-width`, `border`, `outline`, `outline-width`, `outline-offset`, only `1` is accepted (Minimal hairline) | `NS/tools/token-allow.json` `px_properties` |
| `@font-face` family names | `NS/fonts.css:2–6` (5 rules) | `NS/tools/token-allow.json` `file_rules` |
| `0` and `0px` | Free | `NS/tools/check-tokens.mjs` (zero value) |
| Inside the tokens file | `ID/tokens.css` is outside the audit scope; it is the definition file | `NS/tools/README.md` |
| `--ns-*` variables written from JS | Run-time value (e.g. `--ns-scrollbar-w`, whole CSS px) | `NS/app.css:3`; `NS/app.js:78` |
| `em` fixed page size | `NS/views/reader.css` `.rd-fp` (36em × 46.5em); the reason is in the comment in the file: the page must stay proportional to the reading font size | Comment (`NS/views/reader.css`); check-tokens does not audit `em` |
| Percent, `fr`, `ch`, `em`, `rem` | `check-tokens` does not audit these units. The free constants list contains only vector font sizes, the Minimal 1 px line and corner radii, `@media` breakpoints, `0`, and percentages | `NS/tools/README.md` |

The px values in `@container` preludes are closed (2026-10-29, §10 item 7): `check-tokens` now scans `@container`; the five breakpoints (560, 400, 420, 760, 640) are allowed with a reason in `NS/tools/token-allow.json` `file_rules` (rule: container). Because `var()` is invalid in this query, a token cannot be bound.

---

## 2. Theme rules
### 2.1 Four app themes
| Theme (TR / EN) | `data-theme` | Reading default (`auto`) | Form | Sprite set |
|---|---|---|---|---|
| Demirhane Gündüz / Smithy · Day | `smithy-day` (default) | `sepia` | Pixel heading (`ID/tokens.css:323`), corner 0 (`:326`), hard shadow | `day` (`NS/theme-art.css`) |
| Demirhane Gece / Smithy · Night | `smithy-night` | `lantern` | Pixel heading (`:407`), corner 0 (`:410`) | `night` |
| Sade Açık / Minimal · Light | `minimal-light` | `paper` | Inter (`:491`), corner 4/6/10 px (`:494`), line 1 px (`:495`) | None (variables empty) |
| Sade Koyu / Minimal · Dark | `minimal-dark` | `dark` | Inter (`:575`), corner 4/6/10 px (`:578`), line 1 px (`:579`) | None |

- The four variants define the same token names completely; none inherits from another (`ID/README.md` rule 3).
- Mapping table `NS/app.js:12` (`RT_AUTO`): `smithy-night`→`lantern`, `smithy-day`→`sepia`, `minimal-dark`→`dark`, `minimal-light`→`paper`.
- Default HTML: `NS/index.html:2` (`data-theme="smithy-day"`, `lang="en"`).
- In Minimal, rules with the `[data-style="minimal"]` attribute (`NS/app.css:200–244`) carry the shadow, sprite, and corner differences.

### 2.2 Theme selection source order
| Setting | Order | Evidence |
|---|---|---|
| App theme | URL `theme` → localStorage `theme` → Night if the system is dark, otherwise Day | `NS/app.js:23–24` |
| Reading theme | URL `rt` → localStorage `rt` → `auto` (follow the app theme) | `NS/app.js:29–30` |
| Explicit reading choice | Persistent, and turns following off; `auto` turns following back on | `NS/app.js:58–60` |

Gap: a change of the system theme is not listened for. The `matchMedia` call is made only once at startup (`NS/app.js:23`). There is no "Follow system" option in the personalization panel (§10, item 3).

### 2.3 Transition and layout shift
- Reading-theme change: <200 ms, layout shift 0, tested.
- There is no CLS measurement for an app-theme change in the prototype; the tools only check the function of the language and theme change: **unverified**.
- Duration tokens: `ID/tokens.css:59–61`. A theme transition should be <200 ms with no layout shift.

---

## 3. Asset and sprite rules
### 3.1 `ID/art-v2/` structure
| Folder | Content | Count |
|---|---|---|
| `day/`, `night/` | Per-theme sprites, 9-slice pieces, icons, decor | 101 + 101 PNG; names match one to one |
| `common/` | `props/`, `decor/`, `codex/`; theme independent | 16 + 8 + 5 |
| `covers/` | Text-free cover pool; `spare/` reserve | 24 used + 8 spare |
| `scenes/` | Diorama, reader strip (`-1x`) | The directory holds 8 entries; the earlier inventory recorded 5 (**mismatch, unverified**) |
| `unclassified/`, `manifest.json`, `sheet-*.png`, `PROVENANCE.md` | Audit and provenance | — |

- Inventory check: 272/272 assets have whole-number dimensions; partial alpha 0; over 500 KiB 0.
- Provenance and license: `ID/art-v2/PROVENANCE.md`, "License and legal status": the license of generative-AI output has not been legally reviewed.

### 3.2 `theme-art.css` and `@property`
- `NS/theme-art.css` is a generated file. It is not edited by hand (header at `NS/theme-art.css:1–4`). Generator: `NS/tools/gen-theme-art.mjs`. If a sprite is missing, the generator fails.
- A component uses only `var(--bs-art-<name>)`; `url()` is not written.
- Why `@property`: an unregistered `url()` variable is resolved relative to the location of the stylesheet that uses it. For CSS under `views/` the path breaks. A `@property <url>` definition pins the URL relative to the `theme-art.css` location (see the `NS/theme-art.css` header).
- Single sprite definition: `syntax:'<url> | none'`. 9-slice definition: `syntax:'<url>#'` (`NS/tools/gen-theme-art.mjs`).
- Example names: `--bs-art-board`, `--bs-art-chrome`, `--bs-art-plaque-w-active`, `--bs-art-icon-library`, `--bs-art-scene-diorama`, `--bs-art-scene-reader-strip`, `--bs-art-frame`, `--bs-art-btn`, `--bs-art-label`.
- Scene assets are 1× files only (`-1x`). There are no 2× and 3× whole-multiple sources (§10, item 12).
- Minimal: sprite variables stay empty (`initial`). The scene layer is off (`NS/app.css:55`).

### 3.3 9-slice frame and tiling
- Pieces: `tl, tr, bl, br, t, b, l, r` (+ `c` only in the button and label sets). Set names: `frame`, `stitch`, `btn`, `btn-hover`, `label`, `label-hover` (`NS/tools/gen-theme-art.mjs`).
- Drawing: `background` layers, in `::after` with `z-index:-1` (`NS/app.css:31–39`). `border-image` is not used. `image-rendering: pixelated` applies on every element (`NS/app.css:6`).
- Edge sizes are given with CSS variables: `--s`, `--e`, `--f`. The frame is 7/16/16 for `.ns-frame, .ns-panel` (`NS/app.css:44`); the primary button 4/8/14 (`:50`); the label button and plain label 3/6/6 (`:52`).
- Edge slices are tiled with `repeat-x`/`repeat-y` (`NS/app.css:31–39`). The tile size is a whole multiple of the art pixel; seams and blur were not checked by eye (**unverified**).
- The prototype draws the 9-slice with the `background` method rather than `mask-border` (§10, item 11).

### 3.4 Whole-number pixel, `--bs-px`, and Windows scales
- Formula: `--bs-px = round(2·dpr)/dpr` (`ID/px.js`, `compute`; `ID/README.md` rule 7).
- Scale examples (`ID/px.js` header): 100% → 2 px; 125% → 2.4 px (3 device pixels); 150% → 2 px (3 device pixels); 200% → 2 px (4 device pixels).
- Update: the `watch` function recomputes with `matchMedia('(resolution: …dppx)')` (`ID/px.js`). In the prototype it is loaded at `NS/index.html:44`; `NS/app.js:70–72` `fit()` reads it.
- The `.ns-app` size is rounded to a whole art pixel. The scrollbar width is a whole CSS px multiple (`NS/app.js:78`, `--ns-scrollbar-w`).
- Art measures are `calc(var(--bs-px) * n)` everywhere. A fixed px appears only in the exceptions in §1.6.
- `<img>` and `border-width` can be resampled at 125%. For this reason sprites are drawn with CSS `background` instead of `<img>`.
- Type: `--bs-font-size-pixel-*` is used only for headings, labels, and numbers (`ID/tokens.css:38–39`; `ID/fonts.md`, "Size rule"). Reading text is not pixel.
- The 125% screenshot method: a 1152×720 viewport and `deviceScaleFactor` 1.25. A real Windows 125% display is unverified.

### 3.5 Icons
- Smithy: per-theme PNG icons (`--bs-art-icon-*`, `NS/theme-art.css`). Single-color icons should use `currentColor`; in the prototype the Smithy icons are PNG. They are also marked as "hand-drawn, rough; size and tone not fully consistent".
- Minimal: a line SVG sprite (`NS/index.html`, `<symbol id="i-…">`), `currentColor`, `stroke-width 1.6` (`NS/app.css:129`).
- Size: a 12×12 grid is the target (24 px at 100%). In the prototype icon boxes vary: `.ns-btn .ns-svg` 8 art px (`NS/app.css:128`), `.ns-warnrow .ns-svg` 12 (`NS/app.css:174`). `--bs-size-icon` is defined but unused (§10, item 5).

---

## 4. Component states
State list: default, hover, focus-visible, active, disabled, loading, error, empty. The cell value is the file and line where the state is defined.
- "yok" (none): the state is not defined in the prototype (wanted, not implemented).
- "—": meaningless given the component's structure (e.g. a static surface).
- "statik" (static): there is no state; the visual is only in its default form.

| Component (class) | hover | focus-visible | active | selected | disabled | loading | error | empty |
|---|---|---|---|---|---|---|---|---|
| Button `.ns-btn`, `.ns-btn-primary`, `.ns-btn-plate`, `.ns-btn-quiet` (`NS/app.css:121–128`, `50–53`) | `app.css:51`, `53`, `127` | `app.css:122`, `51` | `app.css:136–143` (pressed; 1 art pixel shift on a pixel button) | — | none (at class level); on some buttons it exists: `library.css:47`, `notes.css:126`, `reader.css:133` | none (no spinner, `app.css:188`) | — | — |
| Icon button `.mi-iconbtn`, `.rd-icobtn`, `.rd-pclose` (`misc.css:60–62`; `reader.css:210–212`) | `misc.css:60`, `reader.css:212` | `misc.css:61`, `reader.css:210` | `app.css:136` (pressed) | none | `misc.css:62` | none | — | — |
| Chip `.ns-chip` (`app.css:130–133`) | `app.css:131` | `app.css:133` | `app.css:136`, `247` | `app.css:132` (`aria-pressed`) | none | none | — | — |
| Search field `.ns-search` (`app.css:135–147`) | `app.css:143` (clear button only) | `app.css:136` (`:focus-within`), `144` | none | — | none | none | none | per view (no results) |
| Text inputs `.mi-input`, `.mi-select`, `.nx-input`, `.nx-select`, `.nx-ta` (`misc.css:52`, `56`; `notes.css:141`) | none | `misc.css:52`, `56`; `notes.css:141` (`:focus` only) | none | — | none | none | none | — |
| Checkbox, radio, switch, slider `.nx-check`, `.nx-radio`, `.mi-tg`, `.mi-range` (`notes.css:130–131`, `144–145`; `misc.css:23–29`, `70–71`) | none | `notes.css:131`, `145`; `misc.css:23`, `70` | none | `notes.css:130`, `144`; `misc.css:26` | `misc.css:29`, `71` | none | none | — |
| Menu and popover `.ns-pop`, `.ns-menu`, `.ns-menu-i`, `.ns-opt` (`app.css:150–159`) | `app.css:154` | `app.css:155` | none | `app.css:158–159` (`aria-checked`) | none | none | none | — |
| Dialog `.ns-dialog`, `.nx-dialog` (`app.css:169–176`) | none | none (CSS); focus handling in JS: `NS/app.js:273`, `291` | none | — | none | none | `app.css:174–175` (`.ns-warnrow`, warning row) | — |
| Tooltip `.ns-tooltip` (`app.css:177–178`) | static (trigger: `app.css:104`, compact navigation only) | static | — | — | — | — | — | — |
| Tabs `.rd-tab` (`reader.css:206–210`), `.nx-tab` (`notes.css:255–258`), `.se-tab` (`misc-settings.css:8–10`) | `reader.css:206`, `notes.css:255`, `misc-settings.css:8` | `reader.css:210`, `notes.css:258`, `misc-settings.css:10` | `app.css:137–140` | `reader.css:207`, `notes.css:256`, `misc-settings.css:9` | none | none | — | — |
| Panel `.ns-panel`, `.ns-frame` (`app.css:31–50`), `.rd-panel` | static | static | — | — | — | — | — | — |
| Card `.nx-card` (`notes.css:80–83`, `305–306`), `.lq-link` (`library.css:36–37`) | `notes.css:80`, `library.css:36` | `notes.css:81`, `library.css:37` | `app.css:138–139` | `notes.css:83` (`data-sel`) | none | skeleton (see Skeleton) | `notes.css:116–118` (`data-anchor`: orphaned, check, repaired) | — |
| Shelf book / BookCard `.bk` (shelf, grid, list; `library.css:123–125`, `136–137`, `144–189`, `213–215`) | `library.css:136`, `184` | `library.css:137`, `189` | `app.css:139` (list mode) | `library.css:187` (`data-selected`), `294` (Minimal) | none | `library.css:213–215` (`.bk-skel`) | `library.css:114`, `129–132` (`data-missing`, `.bk-miss`, `.bk-warn`) | — |
| Badge `.bk-kind`, `.nx-tag`, `.mi-tag`, `.bk-seal` (`library.css:117–118`, `289–290`; `notes.css:100–102`; `misc.css:198`) | `notes.css:102` (`.nx-tag`) | `notes.css:100` (`.nx-tag`) | none | `misc.css:198` (`.mi-tag.on`) | none | — | — | — |
| Progress bar `.bk-bar` (Minimal: `library.css:83–87`), `.rd-track` (`reader.css:138`), `.mi-bar`, `.st-bar` | none | `reader.css:138` | none | done color (`--bs-color-progress-done`, `ID/tokens.css:297`) | none | none | none | — |
| Selection toolbar `.rd-sel`, `.rd-cbtn` (`reader.css:168–172`); `.nx-selbar` (`notes.css:43–50`) | `reader.css:170`; `notes.css:47`, `50` | `reader.css:171` | `app.css:137` (`.rd-cbtn`) | `reader.css:172` (`aria-checked`) | none | none | none | — |
| Reader toolbar `.rd-tb`, `.rd-hbtn` (`reader.css:88`, `98–100`, `132–134`) | `reader.css:98` | `reader.css:100` | `app.css:136–137` (`.rd-tb`, `.rd-hbtn`) | `reader.css:99` (`aria-pressed`) | `reader.css:133` (`.rd-hbtn:disabled`) | none | none | — |
| Toast `.ns-toast`, `.nx-toast` (`app.css:179–180`; `notes.css:293–294`; `NS/app.js:321`) | none | via the action button (`app.css:122`) | none | — | none | — | none | — |
| Skeleton `.ns-skel` (`app.css:189–191`), `.bk-skel`, `.st-skel`, `.mi-skel`, `.nx-sk`, `.ob-sk` | — | — | — | — | — | `app.css:189` (steps); `app.css:247–249` turns it off | — | — |
| Empty state: `.lib-empty`, `.lq-empty` (`library.css`); `.mi-empty` (`misc.css`); `.st-empty` (`misc-stats.css`); `.rd-empty` (`reader.css`); `.nx-none` (`notes.css`) | — | — | — | — | — | — | — | a separate class per view; no shared EmptyState component |
| Error state: `.nx-error` (`notes.css:281–284`), `.ns-warnrow` (`app.css:174–175`), missing file (`library.css:129–132`) | — | — | — | — | — | — | only in these three places | — |
| Scroll area `.ns-scroll` (`app.css:193–197`) | `app.css:196` (handle) | — | none | — | none | — | — | — |
| Separator `.ns-sep` (`app.css:113–118`) | static | — | — | — | — | — | — | — |

Additional notes:
- **Active (pressed) state (2026-10-29):** it exists for the button, chip, icon button, tab, selection button, reader toolbar, list row, and card (`NS/app.css:136–143`, `247–248`; §10 item 1). It still does not exist for the menu, checkbox, switch, slider, search field, and popover.
- **Loading** is only the skeleton (checkerboard pattern, `NS/app.css:189–191`). There is no spinner; there is no loading state for a button or chip.
- **Focus-visible:** `NS/app.css:28` says generally `:focus-visible { outline: none; }`. A visible focus is defined on each component class with `--bs-focus-ring` (`ID/tokens.css:331`, `415`, `499`, `583`). Therefore an interactive element with no definition shows no focus. A coverage audit was not done (**unverified**).
- **Minimal differences:** a flat line instead of shadow and light, the `[data-style="minimal"]` rules (`NS/app.css:200–244`), and the `html[data-style="minimal"]` blocks in the view files.
- Registered views: Library (`NS/views/library.*`), reader (`reader.*`), notebook (`notes.*`), collections, statistics, settings, first run (`misc*.*`). Each view defines its states in its own CSS file.

---

## 5. i18n rules
### 5.1 Dictionary files and key prefixes
Key name `<area>.<item>` (`NS/i18n.js:3`). Examples: `nav.library`, `lib.add`, `rd.hl.*`.

| Prefix | File (`NS/`) | Area |
|---|---|---|
| `brand.*`, `nav.*`, `shell.*`, `pers.*`, `theme.*`, `rt.*`, `ui.*` | `i18n.js` | Shell and common |
| `lib.*` | `views/i18n.library.js` | Library |
| `rd.*` | `views/i18n.reader.js` | Reader (`rd.hl.*` dynamic) |
| `nt.*`, `nx.*`, `hl.*`, `bm.*`, `qc.*` | `views/i18n.notes.js` | Notebook, highlight, bookmark, quote card. **`nt.` and `nx.` are two separate prefixes in the same file (§10, item 22)** |
| `col.*`, `mi.*` | `views/i18n.misc.js` | Collections and common |
| `stats.*` | `views/i18n.misc-stats.js` | Statistics |
| `set.*` | `views/i18n.misc-settings.js` | Settings |
| `onb.*` | `views/i18n.misc-onb.js` | First run |
| Book data | `views/i18n.reader.content.js`, `views/i18n.notes.content.js` | Book texts; the `i18n.` prefix falls outside the check-i18n embedded-text scan |

Plurals: `key.one` and `key.other`; `BS.t(k, {count})` selects with `Intl.PluralRules` (`NS/i18n.js`). Parameter: `{name}`. For a missing key the key name is returned and a `missing` record is kept (`NS/i18n.js`, `BS.t`).

### 5.2 Language rules
| Rule | Implementation | Evidence |
|---|---|---|
| Default language is English | `BS.i18n.default = 'en'` (`NS/i18n.js:13`); `<html lang="en">` (`NS/index.html:2`); the browser language is not chosen | Product decision (2026-10-28) |
| Turkish hint | Only in the Personalize panel: a "Switch to Türkçe" hint (if the system is Turkish) | `NS/app.js:352`; `pers.sysLang` |
| EN = TR key set | A `keys` violation in `check-i18n` exits 1 | `NS/tools/README.md` |
| No embedded text | `check-i18n` `embedded` violation; allowances `NS/tools/i18n-allow.json` (2 entries: product name, ASCII search example) | `NS/tools/README.md` |
| Action labels plain | "Kitap ekle" / "Add books" (`views/i18n.library.js:60`, `:9`). The metaphor is only in status and celebration text: "Dövüldü: bitti" / "Forged: finished" (`views/i18n.library.js:86`, `:35`) | Metaphor principle (§9) |
| Uppercase | Smithy labels are uppercased with `toLocaleUpperCase(BS.lang)`; there is no CSS `text-transform` (the İ/I trap) | `NS/views/library.js:66`, `NS/views/misc.js:99`, `NS/views/notes.js:58`; `ID/tokens.css:35` |

### 5.3 Date, number, duration (`Intl`)
- `BS.fmt.num`, `pct`, `date`, `duration`, `rel` use only `Intl` (`NS/util.js:78–93`).
- `duration` uses the short unit: TR "146 sa 34 dk", EN "146 hr 34 min". The narrow unit is not used because it is ambiguous in TR (`NS/util.js:83–86`).
- A relative date ("today") is tied to the `BS.data.today` constant (`NS/util.js`, `rel`). This is a prototype construct for deterministic screenshots.

### 5.4 Turkish search and sort
- `BS.fold` (`NS/util.js:9–14`): NFC → İ, I, ı → i → `toLowerCase` → accent removal with NFD → whitespace collapse.
- `BS.sortKey` and `BS.cmpTr` (`NS/util.js:21–36`): Turkish alphabet weight; on a tie, lowercase comes first.
- `toLowerCase` usage, by grep: inside `fold` and `trLower` (after the İ/I/ı mapping) and `NS/app.js:352` (navigator language, ASCII label). Comparisons go through `fold`. The check-i18n `case` warnings (part of the 16 warnings) belong to `toUpperCase` use for format codes; they are not violations.
- `test-fold` table test: `NS/tools/test-fold.mjs`.

### 5.5 Book content language
- The reader writes the book language to the `lang` attribute (`NS/views/reader.js:130`, `137`); the interface language is `BS.lang` (`:142`). The two are independent.
- Turkish hyphenation with `hyphens: auto` (`NS/views/reader.css:52`, `297`). Hyphenation with a Turkish dictionary is unverified.

### 5.6 Text expansion and overflow
- Translated texts must pass an overflow test; button and label widths are tried with long EN texts.
- The prototype has no general overflow rule. Multi-line clipping is done per component with `-webkit-line-clamp` (`NS/views/library.css:41`, `57`, `63`).
- There is no separate overflow measurement (**unverified**).

---

## 6. Accessibility
### 6.1 Contrast gates
| Gate | Command | Last run (2026-10-28) | Run when this document was written |
|---|---|---|---|
| Token set and usage pairs | `node docs/design/tools/check-contrast.mjs` | Passed. 345 pairs: lowest text 4.62; lowest UI 3.42 | Run: "All checks passed — exit 0" |
| Library screens (real pixel) | `NS/tools/audit-contrast.mjs` | 1740 texts, 0 < 4.5; lowest 4.82 | Not run |
| Reader (40 scenarios) | `NS/tools/audit-contrast-reader.mjs` | 1758 texts, lowest 4.59 (2026-10-29) | Not run |
| Notebook | `NS/tools/audit-contrast-notes.mjs` | 2958 texts, 0 < 4.5 (2026-10-29) | Not run |
| Collections, statistics, settings, first run | `NS/tools/audit-contrast-misc.mjs` | 3120 texts, 0 < 4.5; lowest 4.82 | Not run |

- Measurement method: the real pixel ground under the text box; to leave a margin for edge anti-aliasing, the box is shrunk by 1 CSS px.
- Highlight ground visibility: in the reading themes the ratio of the highlight fill to the ground is lowest between 1.15 and 1.70. The package criterion is defined as "≥ 1.15". This is below the 3:1 threshold of WCAG 1.4.11. Because the meaning is carried by label and icon, it is treated as a deliberate extra cue; but this decision may need an owner's approval (§10, item 14).

### 6.2 Focus, keyboard, live announcement
- Focus ring: `--bs-focus-ring` has two layers: inner `--bs-color-focus-inner`, outer `--bs-color-focus` (`ID/tokens.css:331`, `415`, `499`, `583`).
- Skip link: `a.ns-skip` (`NS/app.js:127`; `NS/app.css:26–27`); the skip-to-content label is `shell.skip`.
- Roving tabindex: the menu sets the first selected item to `tabIndex=0` (`NS/app.js:279`).
- Dialog: `<dialog>`-based `BS.ui.dialog` (`NS/app.js:291`); on close, focus returns to the `returnTo` element (`NS/app.js:273`). A focus problem with selections that open a popover is a known note.
- Live regions: the shell `div.ns-live` `aria-live=polite` (`NS/app.js:126`); toast `role=status` (`NS/app.js:321`); per-view `aria-live`: `NS/views/reader.js:510`, `misc.js:474`, `misc.js:600`, `notes.js:359`, `notes.js:505`, `notes-export-ui.js:18`, `notes-quotecard.js:104`, `reader-panels.js:257`.
- Busy state: `aria-busy` (`NS/views/library.js:144`, `156`; `notes-more.js:33`, `36`).
- Keyboard E2E: `test-ui`, `test-reader`, `test-notes`, `test-misc`. Coverage per record is not verified in this document.

### 6.3 Motion
- `prefers-reduced-motion: reduce`: all animation and transitions are turned off (`NS/app.css:247–249`, `!important`); the reader block (`NS/views/reader.css:335`); the reader JS makes page turning instant via `matchMedia` (`NS/views/reader.js:13–16`).
- The motion preference in settings writes the `data-motion` attribute (`NS/views/misc.js:30`). A theme cannot turn this preference off.
- Durations only as tokens (`ID/tokens.css:59–63`). Skeleton step `steps(2, end)` (`NS/app.css:190`).

### 6.4 High contrast (`forced-colors`)
- `@media (forced-colors: active)` blocks: `NS/app.css:250–253`, `NS/views/library.css:315`, `misc-stats.css:99`, `misc.css:265`, `notes.css:330`, `reader.css:329`.
- No visual check was done in a real high-contrast mode: **unverified**.

### 6.5 Screen reader, automated audit, scale
- NVDA and Narrator: **unverified**.
- axe-core: not run.
- Text scale 200%: a screenshot with a 720×450 CSS px viewport and `deviceScaleFactor` 2. The interface text-scale setting works.
- A real Windows 125% and 150% display: **unverified**.

---

## 7. Quality gates and running
The tools are dependency-free Node files under `NS/tools/` and `DT/` (Node 24+). All give `--help`. Output paths are written relative to the working directory. The Playwright path is given with `--pw <dir>` or `BS_PW`; Edge is absent, so chromium-headless-shell is used (`NS/tools/README.md`).

| Tool | Command (from the repo root) | What it checks | Expected output | Last run | This session |
|---|---|---|---|---|---|
| check-tokens | `node docs/design/north-star/tools/check-tokens.mjs` | Literal color, font, duration, px; `var()` and px inside `@media` and `@container`; z-index ≥ 10; external URL and source | "41 files · 0 violations · 10 allowed"; exit 0 | 41 files, 0 violations, 10 allowed (2026-10-29) | Run: same result |
| check-i18n | `node docs/design/north-star/tools/check-i18n.mjs` | Dictionary equality, empty value, `{param}`, embedded text, missing key | "tr 1081 / en 1081"; "0 violations · 16 warnings · 2 allowed"; exit 0 | 0 violations, 16 warnings | Run: same result |
| selftest | `node docs/design/north-star/tools/selftest.mjs` | Verifies the three tools with clean and violating fixtures. Writes `SELFTEST.txt` | "RESULT: all checks passed — exit 0" | 18/18 | Not run (writes a file) |
| check-contrast | `node docs/design/tools/check-contrast.mjs` | Token set equality; `APP_PAIRS` pairs | "All checks passed — exit 0" | Passed | Run: passed |
| test-fold | `node …/tools/test-fold.mjs` | `fold` and `sortKey` table test | All tests passed | Passed | Not run |
| test-ui | `node …/tools/test-ui.mjs` | 4 themes × 2 languages × 9 views; console and network 0; search, sort, keyboard | Check count, 0 failures | 379 checks, 0 failures (2026-10-29) | Not run (Playwright) |
| test-reader, test-notes, test-misc | `node …/tools/test-<name>.mjs` | Reader (selection→highlight, page, quiet reading); notebook and export (Markdown, JSON, CSV, ZIP); collections, statistics, settings, first run | — | 143 / 461 / 510 checks, 0 failures (2026-10-29) | Not run |
| audit-contrast (four tools) | `node …/tools/audit-contrast*.mjs` | Real pixel contrast, WCAG 4.5 | 0 < 4.5 | See §6.1 | Not run |
| matrix, misc-matrix, matrix-reader, shots-notes, screenshots | `node …/tools/<name>.mjs [filter]` | Screenshot matrix; `screenshots.mjs` writes a console and external request report | PNG files under `screenshots/`; external requests and console errors 0 | Not run (writes PNG) | Not run |
| measure, gen-theme-art, shoot | `node …/tools/<name>.mjs` (`measure.mjs 300`) | 300-book stress measurement; `theme-art.css` generation (missing sprite → error); single-page screenshot | Timing table; file; PNG | — | Not run (gen-theme-art writes a file) |

Additional notes:
- When this document was written only the three tools that write to stdout were run: check-tokens, check-i18n, and check-contrast. Their output lines are given in the table above. The shell exit code was not measured because of the pipeline; the output text says "exit 0".
- Personal-path scan: result 0 (north-star). One negative regex contains a personal-path pattern (`NS/tools/test-misc.mjs:105`); it is not a path.

---

## 8. Theme package rules (untrusted input)
The format example is not copied into this document.

- **Changeable fields:** `tokens` (only `--bs-*` names; every variant defines the entire token set; a missing token makes the package rejected; there is no silent inheritance); `pixel` (`artPixel`, `fontGrid`, `iconGrid`); `assets` (`fonts`, `icons`, `frames`, `sprites`, `illustrations`, `sounds`); `style` (`pixel` or `minimal`).
- **Ambiguity:** `--bs-pal-*` also starts with `--bs-`. It is not stated whether a theme package may change the raw palette. A decision is needed (§10, item 24).
- **Validation:** JSON Schema and Zod; required tokens; color format; length units; font file types; SVG sanitization; no external URL; a total size limit; zip-bomb protection.
- **Numeric limits:** not yet set; this document does not invent numbers.
- **Prohibitions:** no code execution; no CSS injection; tokens only; SVG sanitized; reduced-motion and the focus ring cannot be turned off by a theme. A warning is given if a theme's contrast is low.
- **Prototype status:** NS carries only the four built-in app themes and five reading themes. There is no theme package loader, validator, or theme editor (**not implemented**; §10, item 24).
- **Contrast tool:** `DT/check-contrast.mjs` can take another token file with the `--css <file>` parameter; but it is not tied to package validation.

---

## 9. Metaphor principle (summary)
The metaphor lives in visuals, illustration, micro-animation, and celebration; it does not live in action labels (example: "Add books" is an action, "Forged" is a celebration, §5.2). Theme names are proper nouns: Demirhane/Smithy, Sade/Minimal, Fener/Lantern.

---

## 10. Known gaps (combined list)
In the Source column "NS" refers to the north-star prototype files and "verification" to the grep or read done when this document was written.

| # | Gap | Source |
|---|---|---|
| 1 | Pressed (active) state: **closed (2026-10-29)**: added on the button, chip, icon button, tab, selection button, reader toolbar, list row, and card. Still missing on the menu, checkbox, switch, search, and popover | `NS/app.css:136–143`, `247–248`; §4 |
| 2 | No disabled and loading state for buttons and chips; disabled exists only on some classes | §4 |
| 3 | A system-theme change is not listened for; there is no "Follow system" option | `NS/app.js:23–24` |
| 4 | Smithy icons are PNG (not `currentColor`); hand-drawn and sizes inconsistent | §3.5 |
| 5 | `--bs-size-icon` and `--bs-size-icon-large` are defined but unused; icon boxes are 8 and 12 art px | `ID/tokens.css:48–49` (0 uses); `NS/app.css:128`, `174` |
| 6 | No layout token: sidebar 104, aside 196, shelf cell 58, row step 112, reader toolbar 26, panel 150, strip 84 art px; literals inside `calc` | `NS/app.css:58`, `60`; `NS/views/library.css:144` |
| 7 | **Closed (2026-10-29, check-tokens `container` rule):** `@container` px values are audited; the five breakpoints are allowed with a reason via `token-allow.json` `file_rules` (rule: container) | `NS/tools/README.md`; `NS/views/library.css:207–208`, `misc-settings.css:139`, `reader.css:95–96` |
| 8 | The `@media` breakpoint list (480, 640, 768, 900, 1024, 1280, 1440) is defined, but the prototype has no width `@media`; layout is done in JS (`fit`) | `NS/tools/token-allow.json`; `NS/app.css:247`, `250` (reduced-motion and forced-colors only); `NS/app.js:71–74` |
| 9 | No asset for an empty-library hearth (a cold hearth); the empty state is a lit hearth | §3.1 |
| 10 | The license of generative-AI output has not passed a legal review | `ID/art-v2/PROVENANCE.md` |
| 11 | The identity v2 has no `ID/frames` and `ID/icons` (`ID/README.md` describes these as v1); the prototype draws the 9-slice with the `background` method rather than `mask-border` | `ID/README.md`; `NS/app.css:31–39` |
| 12 | Scene PNGs are 1× only; 1×/2×/3× sources are wanted | `NS/theme-art.css`; `NS/tools/gen-theme-art.mjs` |
| 13 | `art-v2/scenes` file-count mismatch (earlier inventory 5, directory 8) | §3.1 |
| 14 | Highlight ground visibility is 1.15–1.70:1; WCAG 1.4.11 (3:1) is not met (the extra-cue decision may belong to the owner) | §6.1 |
| 15 | Screen reader, axe, real high contrast, real Windows 125%/150%, Turkish hyphenation, and 300+ page and 10 000 record measurements: unverified | §6.5 |
| 16 | Sound (ambience and effects): the setting exists, no sound was heard; the sound level is an open product choice | §10 |
| 17 | No virtualization; it will not suffice for 10 000 books and notes | `NS/views/` |
| 18 | File, backup, export, and update are not real in the prototype (a notification); they belong to the product | `NS/views/misc*.js` |
| 19 | Some "requests for the shell" items appear to have entered the code (e.g. the `BS.ui.toast` action: `NS/app.js:318–323`, `NS/app.css:180`). Not verified item by item | `NS/app.js` |
| 20 | There is no separate TR and EN overflow measurement | §5.6 |
| 21 | Public-domain quotations are not verified; they should be compared with the source text before the product ships | `NS/views/i18n.reader.content.js` |
| 22 | Prefix inconsistency: `nt.` and `nx.` in the same file; `col.` and `mi.` in the same area | §5.1 |
| 23 | No cover image on the quote card (canvas limit); no region-note crop (a rectangle representation) | `NS/views/notes-quotecard.js` |
| 24 | No theme package validator, theme editor, per-book theme, or decision on the scope of `--bs-pal-*` | §8 |
| 25 | No app icon and `.ico` (16, 24, 32, 48, 64 drawn separately) | `ID/art-v2/PROVENANCE.md` (64 px derivative) |
| 26 | Screen matrix coverage varies by screen; the full matrix (4 themes × 2 languages × 100%/125%/200%) was not fully produced | — |
| 27 | Unused tokens (count 0): `--bs-color-accent-active`, `shade-2`, `shade-3`, `glow-1..3`, `iron`, `sky`, `rug`, `--bs-size-icon(-large)`. `--bs-font-mono` is used in 6 places, but there is no JetBrains Mono file | §1.4 usage column; `ID/tokens.css`; §1.2 |
| 28 | Smithy day/night "Follow system" and the system-theme event listener (runtime) are missing | Same as item 3 |

---

## 11. Evidence status of this document
- Read: `ID/README.md`, `ID/tokens.css`, `ID/fonts.md`, `ID/px.js`, `ID/art-v2/PROVENANCE.md`; `NS/app.css`, `NS/views/*.css` (state classes), `NS/app.js`, `NS/util.js`, `NS/i18n.js`, `NS/index.html`, `NS/theme-art.css`, `NS/fonts.css`, `NS/tools/README.md`, `NS/tools/token-allow.json`, `NS/tools/i18n-allow.json`, `NS/tools/gen-theme-art.mjs`, `DT/check-contrast.mjs` (partial).
- Run in the writing session (stdout only): `check-tokens`, `check-i18n`, `check-contrast`.
- Verified by grep (2026-10-28): `:active` 0 matches (added 2026-10-29; §4, §10 item 1); `--bs-size-icon` 0 uses; `@media` only reduced-motion and forced-colors; `JetBrains` 0 files; `--bs-color-*` usage counts (§1.4).
- Unverified: those listed in §10 item 15 and §6.5.
- This document is not product code; only `docs/design/system.md` was written.

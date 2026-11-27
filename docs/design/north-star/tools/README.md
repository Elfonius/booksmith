# North Star audit tools

Three dependency-free Node tools (Node 24+, no external packages) and their own tests. All accept `--help` and scan another root with `--root <dir>` (default: `docs/design/north-star`). Paths in the output are relative to the working directory.

| Tool | What it checks | Exit |
|---|---|---|
| `check-tokens.mjs` | Literal colour, font, duration, px, external resources (CSS, HTML, JS strings) | 0 clean · 1 violation · 2 root/permission error |
| `check-i18n.mjs` | tr/en dictionary equality, empty values, `{param}`, embedded text, `BS.t` keys | 0 · 1 · 2 |
| `screenshots.mjs` | Screenshot matrix, external-request and console-error report | 0 · 1 · 2 |
| `selftest.mjs` | Verifies the three tools against `__fixtures__/` (clean `ok`, deliberately violating `bad`) | 0 · 1 |

Usage:

```
node docs/design/north-star/tools/check-tokens.mjs
node docs/design/north-star/tools/check-i18n.mjs
node docs/design/north-star/tools/screenshots.mjs --views library,reader --themes smithy-day --langs tr,en --scale 1,1.25
node docs/design/north-star/tools/selftest.mjs
```

If the root is missing the tools do not crash; they print `root not found` or `index.html not found` and exit 2.

## check-tokens.mjs

Scan: `*.css`, `*.html`, `*.js` under the root (excluding `tools/`, `screenshots/`, `node_modules`).

- `hex`: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`. CSS values, `style=` and JS strings only.
- `rgb`: `rgb/rgba/hsl/hsla/hwb/lab/lch/oklab/oklch/color/color-mix` functions.
- `named`: named CSS colours (common list). `transparent`, `currentColor`, `inherit` are allowed. CSS values and `style=` only.
- `font`: any name in `font-family` other than `var(--bs-font-*)` and `inherit`. `font-size` must be `var(--bs-font-size-*)` or `inherit`.
- `motion`: `ms`/`s` literals in `transition`, `animation` and duration properties; only `var(--bs-motion-*)` is allowed, `0` is allowed.
- `px`: literal px. `0px` is allowed. `calc(var(--bs-px) * n)` has no px suffix, so it raises nothing.
- `media`: `var()` is forbidden inside `@media`; `px` breakpoints must be in the list in `token-allow.json`.
- `container`: `var()` is forbidden in the `@container` prelude; a `px` breakpoint is allowed only through a `file_rules` entry with `rule: "container"` in `token-allow.json` (a reason is required).
- `z`: literal `z-index` of 10 and above is forbidden (use `var(--bs-z-*)`); 0-9 local stacking is allowed.
- `url`: a resource starting with `http:`, `https:` or `//` inside `url(...)` and `@import`.
- `ext`: external `src`/`href` in `<link>`, `<script>`, `<img>`, `<iframe>`, `<source>`, `<video>`, `<audio>`.

In JS files only string-literal content is checked (hex, rgb, px). Comments and regex literals are skipped.

### token-allow.json

```json
{
  "px_properties": { "border-width": [1], "outline": [1] },
  "media_breakpoints": [480, 640, 768, 900, 1024, 1280, 1440],
  "file_rules": [
    { "file": "app.css", "line": 120, "rule": "px", "reason": "reason" }
  ]
}
```

- `px_properties`: property name to allowed px values. Minimal's 1 px hairline is defined here.
- `media_breakpoints`: allowed breakpoints.
- `file_rules`: `file` (relative to the root, `/` separators), `rule`, optional `line`, required `reason`. Without `reason` the tool exits 2.

## check-i18n.mjs

Dictionaries: `i18n*.js` and `views/i18n*.js`. All run in one `node:vm` context, in file order (like script order in a browser). The `BS.i18n` assignment is captured and `add` calls are recorded; the core (`i18n.js`) builds its own `BS.i18n` object, which is why this is needed. If a dictionary touches the DOM or the network, that is a `load` violation.

Violations (exit 1): `lang` (only tr/en), `keys` (missing/extra key), `empty`, `param` (`{name}` placeholders must match), `dup` (two definitions in the same language), `load`, `missing-key` (`BS.t('x.y')` or `data-i18n="x.y"` not in the dictionary), `embedded` (below).

Warnings (do not affect the exit code): `tr-word` (sign of lost ASCII letters, e.g. `isik`), `dynkey` (dynamic or concatenated `BS.t` key), `intl` (`toLocale*String` instead of `Intl`), `case` (`toLowerCase`/`toUpperCase`, the Turkish dotted/dotless I trap).

Embedded-text scan: `app.js`, `views/*.js` (excluding `i18n*`) and `index.html`. Checked: HTML text nodes, `title`/`placeholder`/`aria-label`/`alt` attributes, JS string literals. Skipped: `BS.t('...')` keys, the text of a `data-i18n` element, `<title>`, comparison strings (`=== 'Escape'`), comments, CSS class lists and lowercase ASCII text.

Limits: the natural-language heuristic looks at words starting with a capital letter or containing a Turkish letter. Lowercase English phrases (`open file`) are not caught. The line number is computed from the first occurrence of the last key segment and is approximate.

### i18n-allow.json

```json
{
  "items": [
    { "file": "index.html", "rule": "embedded", "match": "BookSmith", "reason": "product name" }
  ]
}
```

`file`, `rule` and `reason` are required. `match` is a substring of the finding text; `line` targets a specific line.

## screenshots.mjs

Playwright-core is a repository devDependency (`node_modules/playwright-core`). The browser is resolved through `scripts/lib/browser.mjs` (`launchHeadless({ scrollbars: 'hide' })`): the newest `chromium_headless_shell-<n>` directory under the Playwright browsers folder. The version is not pinned and the browser is not downloaded.

Each page is opened with `file://` as `index.html?view=&theme=&lang=&rt=`. Fonts (`document.fonts.ready`) and two frames are awaited. The default is `prefers-reduced-motion: reduce`; `--motion` turns that off. For `--scale 1.25` the viewport is `size/1.25` and `deviceScaleFactor` is 1.25. File names are `<view>-<theme>-<lang>[-<rt>]-<100|125>.png`.

`<out>/matrix-report.json`: per-page console errors and warnings, external requests (other than `file:`, `data:`, `blob:`), and failed requests. If there is an external request or a console error the exit code is 1.

Warning: the violating fixture contains an external link; `screenshots.mjs` does not run it. `selftest` runs only on the clean fixture.

## selftest.mjs

The expected counts (`EXPECT`) match the hand-verified fixture. If the fixture changes, `EXPECT` in `selftest.mjs` must be updated too. Temporary output goes under `tools/__out__/` and is deleted.

## Files

- `token-allow.json`, `i18n-allow.json`: allow data (data, not code).
- `__fixtures__/ok`: clean fixture. `__fixtures__/bad`: deliberately violating fixture (for the checkers only; never opened in a browser).

## Prototype application tools

| Tool | What it does |
|---|---|
| `gen-theme-art.mjs` | Generates `theme-art.css` (per-theme sprite URLs, `@property <url>`); errors if a sprite name is missing; skips reader icons (names from `reader-icons.mjs`) |
| `gen-reader-art.mjs` | Generates `reader-art.css` (reader 16x16 icon sprites `--bs-art-icon-<name>` plus stitch separators `--bs-art-stitch-h/-v`); run `../../identity/art-v2/tools/build-reader-icons.mjs` first |
| `test-fold.mjs` | Table test of `fold()` and `sortKey()`: isik/ışık/IŞIK/İstanbul, equality with `Intl.Collator('tr')` |
| `test-ui.mjs` | Playwright: 4 themes x 2 languages x 9 views (0 console errors, 0 network requests), search, sorting, keyboard, language/theme switching |
| `matrix.mjs [filter]` | Screenshot matrix (`screenshots/`); 125% = viewport 1152x720 + dsf 1.25 |
| `measure.mjs [n]` | Stress measurement with 300 books (setup, mode, search, sorting, scroll frame time) |
| `audit-contrast.mjs` | WCAG contrast from the real pixels under text boxes; below 4.5 exits 1 |
| `shoot.mjs` | Single-page screenshot (debugging) |

## Browser resolver (scripts/lib/browser.mjs)

All headless-browser tools (`test-*`, `audit-contrast-*`, `matrix*`, `measure`, `shoot`, `screenshots.mjs`) use this module:

- Order: `BS_CHROME` (if the file exists), then the newest `chromium_headless_shell-<n>` under the Playwright browsers folder, otherwise a clear error. In CI (when `CI` is set) the `msedge` channel is used.
- Setup (once, manual): `pnpm exec playwright-core install chromium-headless-shell`. The tools never download a browser.
- Scrollbars: the North Star tools remove the `--hide-scrollbars` argument by default (scrollbar visible); `screenshots.mjs` runs with `scrollbars: 'hide'` (scrollbar hidden).
- When the version changes, no code changes: the newest installed revision is picked automatically. A pinned revision or machine-specific path is forbidden here.
- `axe.mjs` (`runAxe`, `summarizeAxe`): `axe-core` (MPL-2.0) is a development dependency only and is not shipped with the product.

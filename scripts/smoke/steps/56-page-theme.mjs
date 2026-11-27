// Step 56: on all five reading themes the PAGE PIXELS carry the theme.
// The claims are collected in the pure function `assert56(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/56-theme.html` + `u-controls.test.mjs`.
// Negative control: on the old exe the PDF page stays white -> FAIL with the `56.page-white` signature.
//
// MEASUREMENT: a screenshot of the page surface (canonical `[data-bs-page] canvas`, product
// `.bs-rd-page-host canvas`) is taken with CDP `Page.captureScreenshot`; pixels are decoded from the PNG
// BYTES (`decodePng`; `getImageData` is NOT called in the browser). For each theme `data-reading-theme`
// is temporarily set on the root (CSS state only; product JS/persistent data are untouched) and restored
// after the measurement.
//   margin: mean color of the outer band is `--bs-reader-bg` +-12
//   text: mean color of the 2% of pixels FARTHEST from the edge color is `--bs-reader-text` +-40
// "Farthest" generalizes "darkest" for light themes: in the dark/lantern themes the text is LIGHTER than
// the background, so a fixed "darkest" criterion would be wrong on three themes; the aim is to test the
// text pixels.
//
// EXPECTATION SOURCE: the expected colors are NOT read from the page's own `data-reading-theme`
// resolution but from the committed design tokens (the `[data-reading-theme="X"]` blocks in
// `docs/design/identity/tokens.css`). If the page-theme CSS breaks, the expectation cannot break with it
// and turn the claim green; a missing/unparseable token yields the `56.expectation-missing` signature
// (never PASS). Tests can mutate via `h.themeTokens` (flipping one theme's token makes that theme FAIL).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  borderBandMean,
  decodePng,
  mostDistantFraction,
  parseColor,
  pixelNear,
} from './_u-helpers.mjs';
import {
  capturePng,
  markPageRender,
  pickVisible,
  resetFitView,
  sleep,
  waitForPageCommit,
} from './_u-page.mjs';
import { PAGE_AREA, PAGE_CANVAS, ZOOM_READOUT } from './_u-selectors.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME = 'reader page theme: page margins and text pixels match the five reading themes';
const THEMES = ['paper', 'sepia', 'dark', 'eink', 'lantern'];
/** Continuous-mode page canvases; the selector in `surfaceClip` is chosen relative to the viewport. */
const CONTINUOUS_SURFACE = '.bs-rd-continuous-page canvas';
const PAGE_HOSTS = '.bs-rd-page-host, .bs-rd-continuous-page-host';
const BG_TOLERANCE = 12;
const TEXT_TOLERANCE = 40;
const RED = '56.page-white';
const TOKEN_ERROR = '56.expectation-missing';
const here = path.dirname(fileURLToPath(import.meta.url));
/** Single expectation source: the (committed) design tokens. */
export const TOKENS_PATH = path.resolve(
  here,
  '..',
  '..',
  '..',
  'docs',
  'design',
  'identity',
  'tokens.css',
);

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP56_SELECTORS = Object.freeze({ canvas: PAGE_CANVAS, area: PAGE_AREA });

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

/**
 * Pure, testable: extracts the `--bs-reader-bg`/`--bs-reader-text` values of the five themes from the
 * token CSS. If a theme block/property is missing that theme is `null` (never guessed).
 * @param {string} css
 * @param {string[]} [themes]
 * @returns {Record<string, { bg: string, text: string } | null>}
 */
export function parseThemeTokens(css, themes = THEMES) {
  const out = {};
  for (const theme of themes) {
    const marker = new RegExp(`\\[data-reading-theme=["']${theme}["']\\]`, 'i');
    const match = marker.exec(css);
    if (match === null) {
      out[theme] = null;
      continue;
    }
    const open = css.indexOf('{', match.index);
    const close = open < 0 ? -1 : css.indexOf('}', open);
    if (open < 0 || close < 0) {
      out[theme] = null;
      continue;
    }
    // Strip comments (a block may contain `/* ... */`; values are still `--x: value;`).
    const block = css
      .slice(open + 1, close)
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ');
    const bg = /--bs-reader-bg\s*:\s*([^;]+);/.exec(block)?.[1]?.trim() ?? null;
    const text = /--bs-reader-text\s*:\s*([^;]+);/.exec(block)?.[1]?.trim() ?? null;
    out[theme] = bg === null || text === null ? null : { bg, text };
  }
  return out;
}

/** Reads/parses the token file; errors and the list of missing themes go into the evidence. */
export function loadThemeTokens(file = TOKENS_PATH) {
  let css;
  try {
    css = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return {
      tokens: null,
      path: file,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const tokens = parseThemeTokens(css);
  const missing = THEMES.filter((theme) => tokens[theme] === null);
  return { tokens, path: file, missing };
}

/**
 * Resolves the expectations: injected (test) or the token file. Missing/unparseable tokens, or bg values
 * that do not differ from each other -> `{ error }` (signature `56.expectation-missing`).
 */
function resolveExpectations(override) {
  let source;
  let tokens;
  if (override !== undefined && override !== null) {
    source = 'injected:test';
    tokens = override;
  } else {
    const loaded = loadThemeTokens();
    source = loaded.path;
    if (loaded.tokens === null) return { error: loaded.error ?? 'tokens-file-unreadable', source };
    if (loaded.missing.length > 0) {
      return { error: `tokens-missing:${loaded.missing.join(',')}`, source };
    }
    tokens = loaded.tokens;
  }
  const resolved = {};
  for (const theme of THEMES) {
    const entry = tokens[theme];
    if (entry === null || entry === undefined || typeof entry !== 'object') {
      return { error: `token-missing:${theme}`, source };
    }
    try {
      resolved[theme] = {
        bg: parseColor(entry.bg),
        text: parseColor(entry.text),
        raw: { bg: entry.bg, text: entry.text },
      };
    } catch (error) {
      return {
        error: `token-unparsable:${theme}:${error instanceof Error ? error.message : String(error)}`,
        source,
      };
    }
  }
  // The expectations must differ from each other (otherwise the "five themes" measurement would be a copy
  // of a single theme). Not a threshold, just full distinctness: paper and e-ink are deliberately close
  // but not identical; the vacuity risk is all themes being pinned to the SAME token.
  const normalizeToken = (value) => String(value).trim().toLowerCase().replace(/\s+/g, ' ');
  const bgSet = new Set(THEMES.map((theme) => normalizeToken(resolved[theme].raw.bg)));
  const textSet = new Set(THEMES.map((theme) => normalizeToken(resolved[theme].raw.text)));
  if (bgSet.size !== THEMES.length || textSet.size !== THEMES.length) {
    return { error: 'tokens-not-distinct', source };
  }
  return { tokens: resolved, source };
}

/** Page surface: canvas (PDF.js / fixture) first, then the page area. */
async function pageSurface(page) {
  // In continuous mode (the default) there are several page canvases; at measurement time the one that
  // overlaps the viewport most is chosen (surfaceClip). In single-page mode and in the fixture the old
  // selectors apply.
  const continuous = await pickVisible(page, [CONTINUOUS_SURFACE]);
  if (continuous !== null) return continuous;
  return (await pickVisible(page, PAGE_CANVAS)) ?? (await pickVisible(page, PAGE_AREA));
}

/**
 * Continuous mode: waits until the visible page's canvas settles to the layout width and stays constant
 * over two polls (the sharp re-render happens 150 ms after zoom; until then the stale canvas is stretched
 * in place). Returns `null` if there is no continuous mode.
 */
async function waitContinuousSettled(page, timeoutMs = 6000) {
  // With edge cropping on, the page container can be NARROWER than the canvas (cropped region), so the
  // "canvas = container" criterion cannot be used. Layout and canvas width are considered settled if they
  // do not change over FOUR consecutive polls (~450 ms): the sharp re-render happens 150 ms after zoom and
  // finishes inside this window.
  const read = () =>
    page.evaluate(() => {
      const pages = Array.from(document.querySelectorAll('.bs-rd-continuous-page'));
      if (pages.length === 0) return null;
      let best = null;
      let bestArea = 0;
      for (const el of pages) {
        const r = el.getBoundingClientRect();
        const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
        const h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
        if (w > 0 && h > 0 && w * h > bestArea) {
          bestArea = w * h;
          best = el;
        }
      }
      if (best === null) return { key: 'none' };
      const canvas = best.querySelector('canvas');
      const box = best.getBoundingClientRect();
      const cr = canvas === null ? null : canvas.getBoundingClientRect();
      if (cr === null) return { key: 'no-canvas' };
      return {
        key: [box.width, box.height, cr.width, cr.height, box.top - cr.top]
          .map((v) => Math.round(v * 10))
          .join('/'),
        ready: true,
      };
    });
  const end = Date.now() + timeoutMs;
  let lastKey = null;
  let same = 0;
  while (Date.now() < end) {
    const now = await read();
    if (now === null) return null;
    if (now.ready === true && now.key === lastKey) {
      same += 1;
      if (same >= 3) return true;
    } else {
      same = 0;
    }
    lastKey = now.key;
    await sleep(page, 150);
  }
  return false;
}

/**
 * Resets zoom BEFORE measuring and waits for the REAL re-render. The previous step (55b) may leave 400%:
 * on a 4x canvas `borderBandMean` mistakes the desk outside the visible host for the "margin" and the
 * text-pixel measurement becomes meaningless. `Ctrl+0` is pressed with the real keyboard (a product
 * shortcut); the preview transform corrects immediately but the engine renders at the new scale only
 * after the settle (150 ms) -- so it waits for the `.bs-page` node to CHANGE (`replaceChildren`,
 * engine.ts). If there is no product container (fixture) there is no render to wait for.
 * @returns {Promise<{ zoomBefore: string | null, refreshed: boolean | null }>}
 */
async function resetZoomForMeasurement(page) {
  const zoomBefore = await page.evaluate(() => document.documentElement.dataset.bsZoom ?? null);
  const continuousMode = (await page.locator('.bs-rd-continuous-page').count()) > 0;
  if (continuousMode) {
    // Continuous mode: Ctrl+0 fits to the page, Home brings the first page into view; waits until rendering
    // settles. The previous step (55b) leaves focus on the percentage list button; plain keys (Home) do not
    // navigate while a control has focus (readerKeys.ownsNavigationKeys). Release focus, then fit + first page.
    await page.evaluate(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body) active.blur();
    });
    await page.keyboard.press('Control+0');
    await sleep(page, 120);
    await page.keyboard.press('Home');
    const refreshed = await waitContinuousSettled(page);
    const readDetail = () =>
      page.evaluate(() => ({
        focus: document.activeElement?.className ?? null,
        pages: Array.from(document.querySelectorAll('.bs-rd-continuous-page')).map((el) => {
          const r = el.getBoundingClientRect();
          const c = el.querySelector('canvas')?.getBoundingClientRect() ?? null;
          return {
            index: el.getAttribute('data-bs-page-index'),
            top: Math.round(r.top),
            w: Math.round(r.width),
            h: Math.round(r.height),
            canvasW: c === null ? null : Math.round(c.width),
          };
        }),
      }));
    const detail = refreshed ? null : await readDetail();
    return { zoomBefore, refreshed, continuous: true, detail };
  }
  if (zoomBefore !== null && zoomBefore !== '100') {
    const markedScale = await markPageRender(page);
    await page.keyboard.press('Control+0');
    // Node + `--scale-factor` change: a pending old render must not be mistaken for the "reset".
    const refreshed =
      markedScale === null ? null : await waitForPageCommit(page, markedScale, 6000);
    if (refreshed) await sleep(page, 80);
    return { zoomBefore, refreshed };
  }
  await page.keyboard.press('Control+0');
  await sleep(page, 60);
  return { zoomBefore, refreshed: null };
}

/**
 * Sets the theme and the PAGE THEME gate on the root, waits two frames, reports the previous values
 * (does NOT read tokens). The filter is gated in CSS by `.bs-rd-page-host[data-page-theme]`
 * (`reader.css`); writing only the root `data-reading-theme` does not enable the filter.
 * During the measurement the host attribute is written directly and AFTERWARDS restored to the value of
 * the React state; product code is unchanged.
 */
async function applyTheme(page, theme) {
  return page.evaluate(
    ({ wanted, hostsSelector }) => {
      const root = document.documentElement;
      // A single container in single-page mode; in continuous mode each page has its own container; the filter
      // is gated on `[data-page-theme]` in all of them (reader.css).
      const hosts = Array.from(document.querySelectorAll(hostsSelector));
      const previous = {
        readingTheme: root.getAttribute('data-reading-theme'),
        readingPreference: root.getAttribute('data-reading-preference'),
        hasHost: hosts.length > 0,
        hosts: hosts.map((host) => host.getAttribute('data-page-theme')),
      };
      root.setAttribute('data-reading-theme', wanted);
      for (const host of hosts) host.setAttribute('data-page-theme', wanted);
      return new Promise((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve({ theme: wanted, previous }));
        });
      });
    },
    { wanted: theme, hostsSelector: PAGE_HOSTS },
  );
}

/** Restores the previous theme attributes (the measurement was CSS state only). */
async function restoreTheme(page, previous) {
  await page.evaluate(
    ({ saved, hostsSelector }) => {
      const root = document.documentElement;
      const put = (name, value) => {
        if (value === null) root.removeAttribute(name);
        else root.setAttribute(name, value);
      };
      put('data-reading-theme', saved.readingTheme);
      put('data-reading-preference', saved.readingPreference);
      // Write back only if the container EXISTED at the start of the measurement and its count did not change
      // (if it re-bound in between, React already writes the right value).
      const hosts = Array.from(document.querySelectorAll(hostsSelector));
      if (saved.hasHost === true && hosts.length === saved.hosts.length) {
        hosts.forEach((host, index) => {
          const value = saved.hosts[index];
          if (value === null) host.removeAttribute('data-page-theme');
          else host.setAttribute('data-page-theme', value);
        });
      }
    },
    { saved: previous, hostsSelector: PAGE_HOSTS },
  );
}

/**
 * VISIBLE box of the surface (document coordinates; the CDP clip wants a scroll offset). The canvas may
 * be taller than the page container (`.bs-rd-page-host`): only the intersection is sampled, so the desk
 * in the outer band is not mistaken for the "margin". In the fixture the container is `[data-bs-page]`
 * itself.
 */
async function surfaceClip(page, selector) {
  const clip = await page.evaluate(
    ({ sel, continuousSel, hostsSelector }) => {
      let el;
      if (sel === continuousSel) {
        // The page canvas with the largest visible area.
        let bestArea = 0;
        el = null;
        for (const candidate of document.querySelectorAll(sel)) {
          const r = candidate.getBoundingClientRect();
          const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
          const h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
          if (w > 0 && h > 0 && w * h > bestArea) {
            bestArea = w * h;
            el = candidate;
          }
        }
      } else {
        el = document.querySelector(sel);
      }
      if (el === null) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      let x = rect.x;
      let y = rect.y;
      let width = rect.width;
      let height = rect.height;
      const host = el.closest(hostsSelector) ?? el.closest('[data-bs-page]:not(html)') ?? null;
      if (host !== null) {
        const hr = host.getBoundingClientRect();
        // Scrollbars are painted inside the host, ABOVE the canvas. A light scrollbar on dark themes becomes the
        // "pixel farthest from the edge" and pulled the text measurement to white (dark [252,252,252] observed).
        // `clientWidth/Height` exclude the scrollbars; the intersection narrows accordingly.
        const trimX = Math.max(0, host.offsetWidth - host.clientWidth);
        const trimY = Math.max(0, host.offsetHeight - host.clientHeight);
        const left = Math.max(x, hr.x);
        const top = Math.max(y, hr.y);
        const right = Math.min(x + width, hr.x + hr.width - trimX);
        const bottom = Math.min(y + height, hr.y + hr.height - trimY);
        if (right - left <= 0 || bottom - top <= 0) return null;
        x = left;
        y = top;
        width = right - left;
        height = bottom - top;
      }
      // Clip to the viewport (an off-screen part cannot be captured; in continuous mode a page can be taller
      // than the window).
      let minX = 0;
      let minY = 0;
      let maxX = window.innerWidth;
      let maxY = window.innerHeight;
      if (sel === continuousSel) {
        // With edge cropping on, the visible region is the page container (the canvas may be wider than it).
        const pageBox = el.closest('.bs-rd-continuous-page');
        if (pageBox !== null) {
          const pr = pageBox.getBoundingClientRect();
          minX = Math.max(minX, pr.x);
          minY = Math.max(minY, pr.y);
          maxX = Math.min(maxX, pr.x + pr.width);
          maxY = Math.min(maxY, pr.y + pr.height);
        }
        // In continuous mode the page overflows the reading region (`.bs-rd-view`): so that the toolbar and the
        // scrollbars are not mistaken for the page "margin", only the region's client area without scrollbars is
        // sampled.
        const view = el.closest('.bs-rd-view');
        if (view !== null) {
          const vr0 = view.getBoundingClientRect();
          minX = Math.max(minX, vr0.x);
          minY = Math.max(minY, vr0.y);
          maxX = Math.min(maxX, vr0.x + view.clientWidth);
          maxY = Math.min(maxY, vr0.y + view.clientHeight);
        }
      }
      // In continuous mode the page edge has a paper shadow/edge gradient (the shadow moved onto the page);
      // this is not the "margin color". The sample area is inset 8 CSS px from the page's own edges (the
      // threshold stays the same).
      const inset = sel === continuousSel ? 8 : 0;
      const vx = Math.max(x + inset, minX);
      const vy = Math.max(y + inset, minY);
      const vr = Math.min(x + width - inset, maxX);
      const vb = Math.min(y + height - inset, maxY);
      if (vr - vx <= 0 || vb - vy <= 0) return null;
      return { x: vx + window.scrollX, y: vy + window.scrollY, width: vr - vx, height: vb - vy };
    },
    { sel: selector, continuousSel: CONTINUOUS_SURFACE, hostsSelector: PAGE_HOSTS },
  );
  if (clip === null || clip.width < 24 || clip.height < 24) return null;
  return clip;
}

/** Fraction of pixels farthest from the edge (text sample). */
const TEXT_FRACTION = 0.02;

/**
 * Captures ONE image on a single theme. `measureMargin` measures the outer band, `measureText` the 2% of
 * pixels farthest from the edge. If `referenceMargin` is given the text measurement uses that edge color:
 * in the product the edge is measured in the fit view and the text in the zoomed view.
 */
async function captureTheme(page, surface, theme, expected, options = {}) {
  const { referenceMargin = null, measureMargin = true, measureText = true } = options;
  const applied = await applyTheme(page, theme);
  try {
    const clip = await surfaceClip(page, surface.selector);
    if (clip === null) {
      return { theme, ok: false, reason: 'surface-too-small', expected };
    }
    const bytes = await capturePng(page, clip);
    const image = decodePng(bytes);
    if (image.width < 24 || image.height < 24) {
      return { theme, ok: false, reason: 'image-too-small', size: [image.width, image.height] };
    }
    let margin = null;
    let marginOk = null;
    if (measureMargin) {
      margin = borderBandMean(image, 0.02);
      if (margin === null) return { theme, ok: false, reason: 'no-margin-pixels' };
      marginOk = pixelNear(margin, expected.bg, BG_TOLERANCE);
    }
    let text = null;
    let textOk = null;
    if (measureText) {
      const reference = referenceMargin ?? margin;
      if (!Array.isArray(reference)) return { theme, ok: false, reason: 'no-margin-reference' };
      text = mostDistantFraction(image, reference, TEXT_FRACTION);
      if (text === null) return { theme, ok: false, reason: 'no-text-pixels' };
      textOk = pixelNear(text, expected.text, TEXT_TOLERANCE);
    }
    const ok = (marginOk === null || marginOk === true) && (textOk === null || textOk === true);
    return {
      theme,
      ok,
      marginOk,
      textOk,
      expectedBg: expected.bg,
      expectedText: expected.text,
      expectedRaw: expected.raw,
      margin: margin === null ? null : margin.map(round1),
      text: text === null ? null : text.map(round1),
      imageSize: [image.width, image.height],
    };
  } finally {
    await restoreTheme(page, applied.previous);
  }
}

const round1 = (value) => Math.round(value * 10) / 10;

/**
 * The text pixel is measured on a 2x render: at 100% the body text is ~10.7 device px and, because of
 * anti-aliasing, even the "2% farthest from the edge" blends with the background (observed on paper:
 * [111,91,103] vs ink [26,26,26]). When the glyph stroke grows, fully inked pixels appear and the sample
 * settles on the token color. `Ctrl+=` is a product shortcut; a real render replaces the `.bs-page` node
 * (engine.ts `replaceChildren`), so it waits until the node changes.
 */
async function zoomForTextMeasurement(page, timeoutMs = 6000) {
  if ((await page.locator('.bs-rd-continuous-page').count()) > 0) {
    // Continuous mode: percentage steps are 25..800; Ctrl+= is pressed until the percentage indicator passes
    // 150% (body text becomes ~16 device px; the share of fully inked pixels rises), then rendering settles.
    let percent = null;
    for (let press = 0; press < 14; press += 1) {
      percent = await page.evaluate((selectors) => {
        for (const selector of selectors) {
          const el = document.querySelector(selector);
          const match = el === null ? null : /(\d+(?:[.,]\d+)?)\s*%/.exec(el.textContent ?? '');
          if (match !== null) return Number(match[1].replace(',', '.'));
        }
        return null;
      }, ZOOM_READOUT);
      if (percent !== null && percent >= 150) break;
      await page.keyboard.press('Control+=');
      await sleep(page, 150);
    }
    // The body text is brought to the middle of the viewport: keyboard zoom preserves the center of the view
    // and that spot may be blank paper; the "2% of pixels farthest from the edge" would then be edge
    // smoothing rather than text.
    await page.evaluate(() => {
      const spans = Array.from(
        document.querySelectorAll('.bs-rd-continuous-page .bs-text-layer span'),
      );
      const body = spans.find((span) => (span.textContent ?? '').trim().length >= 40);
      if (body) body.scrollIntoView({ block: 'center', inline: 'center' });
    });
    const committed = await waitContinuousSettled(page, timeoutMs);
    await sleep(page, 80);
    return { ok: committed === true && percent !== null && percent >= 150, zoom: percent };
  }
  const markedScale = await markPageRender(page);
  if (markedScale === null) return { ok: false, reason: 'no-page-node', zoom: null };
  // 1.0 -> 1.25 -> 1.5 -> 2.0 (ZOOM_STEPS): at 2x the body text is ~21 device px and the share of fully
  // inked pixels rises (at 1.5x the paper measurement was borderline at [62,9,44,4,64,4]).
  for (let press = 0; press < 3; press += 1) {
    await page.keyboard.press('Control+=');
    await sleep(page, 120);
  }
  // New node + changed `--scale-factor`: a pending previous render is not accepted.
  const committed = await waitForPageCommit(page, markedScale, timeoutMs);
  if (committed) await sleep(page, 80);
  const zoom = await page.evaluate(() => document.documentElement.dataset.bsZoom ?? null);
  return { ok: committed, zoom };
}

/** Single claim: all five themes must pass; otherwise `56.page-white` (the old-exe signature). */
async function claimPageTheme(page, tokens, source) {
  // Reset zoom first: on a 4x canvas the edge band would be the desk, not the page.
  const reset = await resetZoomForMeasurement(page);
  const surface = await pageSurface(page);
  if (surface === null) {
    return fail('error:selector', { reason: 'no-page-surface', selectors: PAGE_CANVAS, reset });
  }
  if (reset.refreshed === false) {
    return fail(RED, { reason: 'zoom-reset-stalled', reset, surface: surface.selector });
  }
  const product = await page.evaluate(
    (hostsSelector) => document.querySelector(hostsSelector) !== null,
    PAGE_HOSTS,
  );
  const themes = [];
  let textZoom = null;
  if (!product) {
    // Fixture: a single pass (the CSS text is large; native browser zoom is not touched).
    for (const theme of THEMES) {
      themes.push(await captureTheme(page, surface, theme, tokens[theme]));
    }
  } else {
    // 1) Edge: in the fit view, the page's own margin (visible intersection).
    const margins = [];
    for (const theme of THEMES) {
      margins.push(await captureTheme(page, surface, theme, tokens[theme], { measureText: false }));
    }
    // 2) Text: fully inked pixels in the 1.5x render.
    textZoom = await zoomForTextMeasurement(page);
    if (!textZoom.ok) {
      return fail(RED, {
        reason: 'text-zoom-stalled',
        reset,
        surface: surface.selector,
        textZoom,
      });
    }
    for (const [index, theme] of THEMES.entries()) {
      const marginEntry = margins[index];
      if (marginEntry.ok !== true || !Array.isArray(marginEntry.margin)) {
        themes.push({ ...marginEntry, textOk: null, text: null });
        continue;
      }
      const textEntry = await captureTheme(page, surface, theme, tokens[theme], {
        measureMargin: false,
        referenceMargin: marginEntry.margin,
      });
      themes.push({
        theme,
        ok: marginEntry.ok === true && textEntry.ok === true,
        marginOk: marginEntry.marginOk,
        textOk: textEntry.textOk,
        margin: marginEntry.margin,
        text: textEntry.text,
        imageSizeMargin: marginEntry.imageSize,
        imageSizeText: textEntry.imageSize,
        expectedBg: marginEntry.expectedBg,
        expectedText: marginEntry.expectedText,
        expectedRaw: marginEntry.expectedRaw,
        reason: textEntry.reason ?? null,
      });
    }
  }
  const failures = themes.filter((entry) => entry.ok !== true);
  const ok = failures.length === 0;
  return {
    ok,
    signature: ok ? '56.page-theme' : RED,
    examined: {
      surface: surface.selector,
      reset,
      textZoom,
      expectationSource: source,
      themes,
      failures: failures.map((entry) => entry.theme),
      thresholds: { margin: BG_TOLERANCE, text: TEXT_TOLERANCE, textFraction: TEXT_FRACTION },
    },
  };
}

/**
 * All step 56 claims (single claim). `h.themeTokens` is only for test mutation
 * (flipping one theme's expected token must make that theme FAIL).
 * @param {import('playwright-core').Page} page
 * @param {{ themeTokens?: object, sleep?: Function } | undefined} h
 */
export async function assert56(page, h) {
  const expectations = resolveExpectations(
    h === null || h === undefined ? undefined : h.themeTokens,
  );
  const claims = [];
  if (expectations.error !== undefined) {
    claims.push(fail(TOKEN_ERROR, { reason: expectations.error, source: expectations.source }));
  } else {
    try {
      claims.push(await claimPageTheme(page, expectations.tokens, expectations.source));
    } catch (error) {
      claims.push(errorClaim(error));
    }
  }
  const failed = claims.find((claim) => claim.ok !== true);
  return {
    ok: failed === undefined,
    signature: failed === undefined ? null : failed.signature,
    examined: {
      claims: claims.length,
      failing: failed === undefined ? null : failed.signature,
      expectationSource: expectations.source,
      details: claims.map((claim) => ({ signature: claim.signature, ok: claim.ok })),
    },
    claims,
  };
}

export default defineStep({
  id: '56',
  name: NAME,
  requires: { data: 'seeded', screen: 'reader' },
  leaves: { screen: 'reader' },
  needs: 'exe',
  phase: 'U',
  since: 'U2',
  fixture: 'fixtures/u/56-theme.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert56(page, h);
      await resetFitView(page);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot = h && typeof h.shot === 'function' ? await h.shot(page, '56-page-theme') : null;
    return stepResult('56', NAME, result.ok, {
      signature: result.signature,
      examined: result.examined,
      claims: result.claims.map((claim) => ({
        signature: claim.signature,
        ok: claim.ok,
        examined: claim.examined,
      })),
      screenshot: shot === null ? null : h.mask(shot),
    });
  },
});

// Shared screenshot helpers: matrix scales, theme list, cell name, deterministic settling, and
// side-by-side composition. scripts/ui-shot.mjs and the real-mode matrix take these from here (no copy).
// The npm package is not statically imported (dependency-free rule); browser objects come only from the caller.
import { readFileSync } from 'node:fs';

/** The four themes: Smithy day/night and Minimal light/dark. */
export const THEMES = Object.freeze([
  'smithy-night',
  'smithy-day',
  'minimal-light',
  'minimal-dark',
]);

/** Text scale matrix: viewport (CSS px) and device pixel ratio for 100% / 125% / 200%. */
export const SCALES = Object.freeze([
  Object.freeze({ pct: 100, width: 1440, height: 900, dsf: 1 }),
  Object.freeze({ pct: 125, width: 1152, height: 720, dsf: 1.25 }),
  Object.freeze({ pct: 200, width: 720, height: 450, dsf: 2 }),
]);

/**
 * Geometry axis: real user window sizes, independent of the scales. The first is the app's own initial window
 * size (src-tauri/src/lib.rs inner_size 1200x800) at 125%: art 500x333 (compact/mid).
 * Cell name: `<view>-<theme>-<lang>-<id>.png`. Screenshot size = width/height x dsf.
 */
export const GEOMETRIES = Object.freeze(
  [
    { id: 'win1200', width: 1200, height: 800, dsf: 1.25 }, // first launch on a typical machine: art 500x333 (compact/mid)
    { id: 'fhd125', width: 1536, height: 864, dsf: 1.25 }, // full screen 1080p@125%: art 360
    { id: 'fhd100', width: 1920, height: 1080, dsf: 1 },
    { id: 'mid768', width: 1366, height: 768, dsf: 1 }, // art ≈ 384 (mid)
    { id: 'mid720', width: 1280, height: 720, dsf: 1 }, // art = 360, measurement point
    { id: 'edge800', width: 1280, height: 800, dsf: 1 }, // art = 400: tall/mid threshold (heightFor >= 400)
    { id: 'mid800', width: 1536, height: 800, dsf: 1.25 }, // art = 333: near the lower mid threshold (330)
  ].map((geometry) => Object.freeze(geometry)),
);

/**
 * Art pixel (CSS px) = `round(2*dpr)/dpr`, at least 1 device pixel. Twin of `pxFor` in src/styles/theme.ts
 * (the script cannot import TS; shots.test.mjs checks for drift against the source).
 * @param {number} dsf
 */
export function artPx(dsf) {
  const ratio = Number.isFinite(dsf) && dsf > 0 ? dsf : 1;
  return Math.max(1, Math.round(2 * ratio)) / ratio;
}

/** Height tier (art pixels): twin of `heightFor` in src/shell/layout.ts. */
export function heightTier(artHeight) {
  if (artHeight >= 400) return 'tall';
  if (artHeight >= 330) return 'mid';
  return 'short';
}

/** Width tier (art pixels): twin of `layoutFor` in src/shell/layout.ts. */
export function layoutTier(artWidth) {
  if (artWidth >= 700) return 'full';
  if (artWidth >= 580) return 'mid';
  return 'compact';
}

/**
 * File name of a matrix cell: `<view>-<theme>-<lang>-<pct>.png`; for a geometry cell the last part is the
 * geometry id (`<view>-<theme>-<lang>-<geomId>.png`).
 * @param {{ view: string; theme: string; lang: string; pct?: number; geom?: string }} c
 * @returns {string}
 */
export function cellName({ view, theme, lang, pct, geom }) {
  return `${view}-${theme}-${lang}-${geom ?? pct}.png`;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Width and height from the PNG file's IHDR chunk (bytes 16-23, big-endian).
 * @param {Buffer} buffer
 * @returns {{ width: number; height: number }}
 */
export function pngSize(buffer) {
  if (
    buffer.length < 24 ||
    !buffer.subarray(0, 8).equals(PNG_SIGNATURE) ||
    buffer.toString('ascii', 12, 16) !== 'IHDR'
  ) {
    throw new Error('PNG değil: IHDR bölümü okunamadı');
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/**
 * Deterministic settling before taking a screenshot.
 *
 * Conditional waiting instead of a fixed delay:
 *  1. Until DOM mutations are quiet for `QUIET_MS`; capped at `MAX_MS`. Initial data, incremental list
 *     filling (North Star `setTimeout(0)` chunks), theme/language switches and React re-renders settle here.
 *  2. `document.fonts.ready` (if present).
 *  3. `decode()` for all `<img>` elements; errors are swallowed, skipped if there is no `<img>`.
 *  4. CSS background images (`background-image`): URLs are collected from the computed style of all elements
 *     on the page, preloaded with `new Image()` and `decode()`d; errors are swallowed. Product code is
 *     unchanged; this is only a measurement wait (covers are the background of classes like `.bs-bk-cover`).
 *  5. Two `requestAnimationFrame`s: so the decoded images are painted.
 *
 * @param {import('playwright-core').Page} page
 * @returns {Promise<void>}
 */
export async function settle(page) {
  await page.evaluate(async () => {
    const swallow = (promise) => promise.catch(() => undefined);
    const QUIET_MS = 150;
    const MAX_MS = 4000;

    // 1. Let content settle: until DOM mutations are quiet for QUIET_MS.
    await new Promise((done) => {
      let quiet = setTimeout(finish, QUIET_MS);
      const cap = setTimeout(finish, MAX_MS);
      const observer = new MutationObserver(() => {
        clearTimeout(quiet);
        quiet = setTimeout(finish, QUIET_MS);
      });
      observer.observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
      function finish() {
        clearTimeout(quiet);
        clearTimeout(cap);
        observer.disconnect();
        requestAnimationFrame(() => requestAnimationFrame(done));
      }
    });

    // 2. Let fonts be ready.
    if (document.fonts && document.fonts.ready) {
      await swallow(document.fonts.ready);
    }

    // 3. Decode <img> images (nothing is done if there are none).
    await Promise.all(Array.from(document.images, (image) => swallow(image.decode())));

    // 4. Preload and decode CSS background images.
    const pattern = /url\(\s*(['"]?)(.*?)\1\s*\)/g;
    const urls = new Set();
    for (const element of document.querySelectorAll('*')) {
      const value = getComputedStyle(element).backgroundImage;
      if (!value || value === 'none') continue;
      for (const match of value.matchAll(pattern)) {
        if (match[2] !== '') urls.add(match[2]);
      }
    }
    await Promise.all(
      Array.from(urls, (url) => {
        const image = new Image();
        image.src = url;
        return swallow(image.decode());
      }),
    );

    // 5. Let the decoded images paint: two frames.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
}

/**
 * Combines two PNGs side by side into one labeled PNG (browser canvas; no extra dependency).
 *
 * `left`, `right`, `out` are full paths. `display` is optional: the display size (CSS px) of both images.
 * If omitted, the left image's own PNG size is used.
 *
 * @param {import('playwright-core').Browser} browser
 * @param {string} left
 * @param {string} right
 * @param {string} out
 * @param {[string, string]} labels
 * @param {{ width: number; height: number }} [display]
 * @returns {Promise<void>}
 */
export async function compose(browser, left, right, out, labels, display) {
  const { width, height } = display ?? pngSize(readFileSync(left));
  const toData = (file) => `data:image/png;base64,${readFileSync(file).toString('base64')}`;
  const [leftLabel, rightLabel] = labels;
  const context = await browser.newContext({
    viewport: { width: width * 2 + 12, height: height + 28 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.setContent(
    `<!doctype html><html><body style="margin:0;background:#111;color:#eee;font:12px system-ui">
      <div style="display:flex;gap:12px">
        <figure style="margin:0"><figcaption style="padding:2px 4px">${leftLabel}</figcaption>
          <img src="${toData(left)}" width="${width}" height="${height}" style="display:block"></figure>
        <figure style="margin:0"><figcaption style="padding:2px 4px">${rightLabel}</figcaption>
          <img src="${toData(right)}" width="${width}" height="${height}" style="display:block"></figure>
      </div></body></html>`,
  );
  await settle(page);
  await page.screenshot({ path: out });
  await context.close();
}

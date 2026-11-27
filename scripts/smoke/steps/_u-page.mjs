// PAGE helpers for the smoke steps: real input (`page.mouse`, `page.keyboard`), no DOM `.click()`.
// Because the file starts with `_` it is not registered as a step (registry.loadSteps).
// Pure calculations are in `_u-helpers.mjs`; only browser-bound operations are here.
import { centerOf, normalizeRect, visibleFraction } from './_u-helpers.mjs';

/** Wait inside a step/claim; uses `page.waitForTimeout` (Playwright). */
export const sleep = (page, ms) => page.waitForTimeout(ms);

/**
 * End-of-step cleanup: returns zoom to fit-to-page (Ctrl+0). The scale is stored PER BOOK
 * (`book_preferences`); a step that leaves zoomed in makes later steps open the same book at a high scale
 * (slow render, delayed progress write). Best effort: errors are swallowed, this is not a claim.
 */
export async function resetFitView(page) {
  try {
    await page.evaluate(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body) active.blur();
    });
    await page.keyboard.press('Control+0');
    await page.waitForTimeout(400);
  } catch {
    /* no session/page: cleanup skipped */
  }
}

/**
 * State of the first EXISTING element from an ordered selector list (canonical name first). Visibility is
 * reported separately; the "is it open" measurement is done on the first existing element (an old form
 * does not produce a false green).
 * @returns {Promise<{ selector: string, visible: boolean, box: object | null, text: string } | null>}
 */
export async function pickExisting(page, selectors) {
  return page.evaluate((sels) => {
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') return false;
      return Number(style.opacity) > 0.05;
    };
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (el === null) continue;
      const rect = el.getBoundingClientRect();
      return {
        selector: sel,
        visible: visible(el),
        box:
          rect.width > 0 && rect.height > 0
            ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
            : null,
        text: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 120),
      };
    }
    return null;
  }, selectors);
}

/**
 * First VISIBLE element from an ordered selector list (equivalent fallbacks: page surface, trigger).
 * @returns {Promise<{ selector: string, box: { x: number, y: number, width: number, height: number } } | null>}
 */
export async function pickVisible(page, selectors) {
  return page.evaluate((sels) => {
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (el === null) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      if (Number(style.opacity) <= 0.05) continue;
      return {
        selector: sel,
        box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    }
    return null;
  }, selectors);
}

/**
 * Region PNG via CDP `Page.captureScreenshot` (CSS px clip). Pixels are decoded from the PNG in step 56;
 * `getImageData` is not called in the browser. `clip` is in DOCUMENT coordinates, not viewport:
 * `scrollX/scrollY` must be added (the caller adds them).
 * @param {import('playwright-core').Page} page
 * @param {{ x: number, y: number, width: number, height: number }} clip
 * @returns {Promise<Buffer>}
 */
export async function capturePng(page, clip) {
  const session = await page.context().newCDPSession(page);
  try {
    const shot = await session.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: false,
      clip: {
        x: Math.max(0, clip.x),
        y: Math.max(0, clip.y),
        width: Math.max(1, clip.width),
        height: Math.max(1, clip.height),
        scale: 1,
      },
    });
    return Buffer.from(shot.data, 'base64');
  } finally {
    await session.detach().catch(() => undefined);
  }
}

/** Box of the selector's first element (viewport CSS px); null if absent/invisible. */
export async function boxOf(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el === null) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') return null;
    if (Number(style.opacity) <= 0.05) return null;
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  }, selector);
}

/**
 * Wakes the quiet toolbar. While the toolbar is `opacity: 0; pointer-events: none`,
 * `elementFromPoint` does not show the target and a real click does not reach the product; the product's
 * hook (`useQuietChrome`) wakes on a REAL pointer movement of >= 4 px. To pass the threshold regardless
 * of the unknown previous cursor position, TWO movements 10 px apart are made (the second is >= 4 px in
 * every case). Then it waits until `data-quiet` is removed and the opacity transition
 * (`--bs-motion-base`, 160 ms) finishes. It is harmless if the toolbar is already open: only the timer is
 * refreshed, no click is made. No DOM event is fabricated; the input is the real mouse.
 * @returns {Promise<boolean>} whether a wake wait occurred (immediately `true` if the toolbar is open)
 */
export async function wakePointer(page, { settleMs = 160 } = {}) {
  await page.mouse.move(6, 6);
  await page.mouse.move(16, 6);
  const woke = await page
    .waitForFunction(() => document.querySelector('.bs-rd[data-quiet="1"]') === null, null, {
      timeout: 1200,
      polling: 'raf',
    })
    .then(() => true)
    .catch(() => false);
  if (woke) await sleep(page, settleMs);
  return woke;
}

/**
 * Marks the `.bs-page` node; returns the current render scale (null if none). The scale is the product's
 * `--scale-factor` value (written by engine.ts): in the preview phase the page carries only a CSS
 * `transform`, `--scale-factor` does NOT change. This distinguishes a "real re-render" from a "transform
 * preview" (otherwise a pending old render was mistaken for the new one and the selection was made
 * during the preview, so the highlight was shifted by the full zoom factor, 1.197x).
 */
export async function markPageRender(page) {
  return page.evaluate(() => {
    // In continuous mode (the default) the page container is `.bs-rd-continuous-page-host` and there are
    // several; the page that overlaps the viewport most is marked (data-bs-smoke-mark remembers which page it is).
    const pageEl = (() => {
      const continuousHosts = Array.from(document.querySelectorAll('.bs-rd-continuous-page-host'));
      if (continuousHosts.length > 0) {
        let best = null;
        let bestArea = -1;
        for (const el of continuousHosts) {
          const r = el.getBoundingClientRect();
          const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
          const h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
          const area = w > 0 && h > 0 ? w * h : 0;
          if (area > bestArea) {
            best = el;
            bestArea = area;
          }
        }
        const index =
          best?.closest('[data-bs-page-index]')?.getAttribute('data-bs-page-index') ?? null;
        window.__bsSmokeMarkIndex = index;
        return best === null ? null : best.querySelector('.bs-page');
      }
      window.__bsSmokeMarkIndex = null;
      const host = document.querySelector('.bs-rd-page-host');
      return host === null ? null : host.querySelector('.bs-page');
    })();
    if (pageEl === null) return null;
    pageEl.__bsSmokeRenderMark = true;
    const scale = getComputedStyle(pageEl).getPropertyValue('--scale-factor').trim();
    return scale === '' ? null : scale;
  });
}

/**
 * Waits until a NEW node + a CHANGED `--scale-factor` arrive: even if an old render scheduled before the
 * mark (e.g. the settle of the previous `Ctrl+0`) produces a new node, the scale stays the same and the
 * wait continues; only a real zoom render is accepted. If there is no `.bs-page` (fixture) there is no wait.
 * @returns {Promise<boolean>}
 */
export async function waitForPageCommit(page, previousScale, timeoutMs = 5000) {
  return waitTrue(
    page,
    () =>
      page
        .evaluate((previous) => {
          const index = window.__bsSmokeMarkIndex ?? null;
          const host =
            index === null
              ? document.querySelector('.bs-rd-page-host')
              : document.querySelector(
                  `.bs-rd-continuous-page[data-bs-page-index="${index}"] .bs-rd-continuous-page-host`,
                );
          const pageEl = host === null ? null : host.querySelector('.bs-page');
          if (pageEl === null || pageEl.__bsSmokeRenderMark === true) return false;
          const scale = getComputedStyle(pageEl).getPropertyValue('--scale-factor').trim();
          return scale !== '' && scale !== previous;
        }, previousScale)
        .catch(() => false),
    timeoutMs,
  );
}

/** Probes the topmost element at a point against the target (with diagnostic fields); used by `realClick`. */
function probeHit(page, point, selector) {
  return page.evaluate(
    ({ x, y, sel }) => {
      const describe = (el) => ({
        tag: el.tagName ? el.tagName.toLowerCase() : '',
        cls: Array.from(el.classList ?? [])
          .slice(0, 3)
          .join(' ')
          .slice(0, 120),
        id: el.id ?? '',
      });
      const el = document.elementFromPoint(x, y);
      const target = el ? el.closest(sel) : null;
      if (target) return { hit: target.tagName.toLowerCase() };
      const stack = (document.elementsFromPoint(x, y) ?? []).slice(0, 6).map(describe);
      const targetChain = [];
      let cursor = document.querySelector(sel);
      for (let level = 0; level < 5 && cursor; level += 1) {
        const style = getComputedStyle(cursor);
        targetChain.push({
          ...describe(cursor),
          zIndex: style.zIndex,
          position: style.position,
          pointerEvents: style.pointerEvents,
        });
        cursor = cursor.parentElement;
      }
      return { hit: null, stack, targetChain };
    },
    { ...point, sel: selector },
  );
}

/**
 * Real mouse click at the center of an element. First it is verified with `elementFromPoint` that the
 * center point lands on the target (or a child of the target); if it does not, NO CLICK. A miss can come
 * from the quiet toolbar: it is woken once with the real mouse and probed again; if it still does not
 * land, `ok:false` is returned. On a miss (`reason:'center-not-in-target'`) only DIAGNOSTIC fields are
 * added: `stack` = the first 6 elements of `document.elementsFromPoint(x,y)` (paint order, topmost
 * first), each `{ tag, cls, id }` (`cls` the first 3 classes, truncated to 120 characters);
 * `targetChain` = the target element itself + its parent chain (at most 5 levels), each level with a
 * computed-style summary `{ tag, cls, id, zIndex, position, pointerEvents }`. The `hit` semantics do NOT
 * CHANGE: the lowercase tag of the target if the topmost element lands on the target (or a descendant),
 * otherwise `null`.
 * @returns {Promise<{ ok: boolean, reason?: string, box?: object, point?: { x: number, y: number }, hit?: string | null, stack?: Array<{ tag: string, cls: string, id: string }>, targetChain?: Array<{ tag: string, cls: string, id: string, zIndex: string, position: string, pointerEvents: string }> }>}
 */
export async function realClick(page, selector, o = {}) {
  const box = await boxOf(page, selector);
  if (box === null) return { ok: false, reason: 'not-visible', box: null };
  const point = centerOf(box);
  let probe = await probeHit(page, point, selector);
  let woke = false;
  if (probe.hit === null) {
    // The quiet toolbar may be covering the target; wake it with the real mouse and probe once more.
    woke = await wakePointer(page);
    probe = await probeHit(page, point, selector);
  }
  if (probe.hit === null) {
    return {
      ok: false,
      reason: 'center-not-in-target',
      box,
      point,
      hit: null,
      stack: probe.stack,
      targetChain: probe.targetChain,
      ...(woke ? { woke } : {}),
    };
  }
  await page.mouse.click(point.x, point.y, o);
  return { ok: true, box, point, hit: probe.hit, ...(woke ? { woke } : {}) };
}

/** Real triple click (paragraph selection): `clickCount: 3` at the same point. */
export async function realTripleClick(page, selector) {
  const box = await boxOf(page, selector);
  if (box === null) return { ok: false, reason: 'not-visible' };
  const point = centerOf(box);
  await page.mouse.click(point.x, point.y, { clickCount: 3 });
  return { ok: true, box, point };
}

/** Real click on the element and type the text with the real keyboard (default: select the content first). */
export async function typeInto(page, selector, text, o = {}) {
  const click = await realClick(page, selector);
  if (!click.ok) return { ok: false, reason: click.reason };
  if (o.replace !== false) await page.keyboard.press('Control+a');
  await page.keyboard.type(text);
  return { ok: true, point: click.point };
}

/** Polls until the condition is met; returns the last value. `fn` may be async. */
export async function waitForValue(page, fn, predicate, timeoutMs = 1500, pollMs = 80) {
  const end = Date.now() + timeoutMs;
  let value;
  for (;;) {
    value = await fn();
    if (predicate(value)) return value;
    if (Date.now() >= end) return value;
    await sleep(page, pollMs);
  }
}

/** Was the condition met? (boolean shortcut) */
export async function waitTrue(page, fn, timeoutMs = 1500, pollMs = 80) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return true;
    if (Date.now() >= end) return false;
    await sleep(page, pollMs);
  }
}

/**
 * Measures the "painted" fraction of a screenshot region: the fraction of pixels that differ from the
 * most common color (mode) by more than 24 per channel. An empty/single-color button interior gives ~ 0;
 * a glyph/icon gives > 0. PNG decoding is done in the page with `createImageBitmap` + `OffscreenCanvas`
 * (no network, no dependencies).
 * @returns {Promise<{ painted: number, total: number, width: number, height: number } | null>}
 */
export async function paintedFraction(page, rect) {
  const r = normalizeRect(rect);
  if (r.w < 1 || r.h < 1) return null;
  const clip = {
    x: Math.max(0, Math.round(r.x)),
    y: Math.max(0, Math.round(r.y)),
    width: Math.max(1, Math.round(r.w)),
    height: Math.max(1, Math.round(r.h)),
  };
  const buffer = await page.screenshot({ clip });
  const base64 = buffer.toString('base64');
  return page.evaluate(async (data) => {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const buckets = new Map();
    for (let index = 0; index < pixels.length; index += 4) {
      const key =
        (((pixels[index] >> 4) & 15) << 8) |
        (((pixels[index + 1] >> 4) & 15) << 4) |
        ((pixels[index + 2] >> 4) & 15);
      buckets.set(key, (buckets.get(key) ?? 0) + 1);
    }
    let mode = 0;
    let best = -1;
    for (const [key, count] of buckets) {
      if (count > best) {
        best = count;
        mode = key;
      }
    }
    const mr = ((mode >> 8) & 15) * 17;
    const mg = ((mode >> 4) & 15) * 17;
    const mb = (mode & 15) * 17;
    let painted = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      const distance =
        Math.abs(pixels[index] - mr) +
        Math.abs(pixels[index + 1] - mg) +
        Math.abs(pixels[index + 2] - mb);
      if (distance > 72) painted += 1;
    }
    const total = bitmap.width * bitmap.height;
    return {
      painted: total === 0 ? 0 : painted / total,
      total,
      width: bitmap.width,
      height: bitmap.height,
    };
  }, base64);
}

/**
 * Verifies that the topmost element at the point lands on `selector` (or a descendant). Step 58 uses it
 * before clicking an arbitrary x point on the progress bar, step 59 before clicking sidebar items.
 * @returns {Promise<boolean>}
 */
export async function hitAt(page, point, selector) {
  return page.evaluate(
    ({ x, y, sel }) => {
      const el = document.elementFromPoint(x, y);
      return !!(el && el.closest(sel));
    },
    { x: point.x, y: point.y, sel: selector },
  );
}

/**
 * REAL mouse click at the given CSS point; first it is verified that the point lands on the target
 * (`elementFromPoint`). Step 58 clicks the ratio point on the progress bar and step 59 the sidebar item
 * this way (no DOM `.click()`).
 * @returns {Promise<{ ok: boolean, reason?: string, point: { x: number, y: number } }>}
 */
export async function realClickPoint(page, point, selector, options = {}) {
  let hit = await hitAt(page, point, selector);
  let woke = false;
  if (!hit) {
    // The quiet toolbar may be covering the point; wake it and probe once more.
    woke = await wakePointer(page);
    hit = await hitAt(page, point, selector);
  }
  if (!hit) {
    return { ok: false, reason: 'center-not-in-target', point, ...(woke ? { woke } : {}) };
  }
  await page.mouse.click(point.x, point.y, options);
  return { ok: true, point, ...(woke ? { woke } : {}) };
}

/**
 * TEMPORARILY sets the viewport with CDP `Emulation.setDeviceMetricsOverride`, runs the measurement and
 * restores the OLD state. This is NOT A WINDOW RESIZE: the real window and the Windows display scale do not
 * change; the CSS viewport + `deviceScaleFactor` are emulated (same path as the real matrix in
 * `real-matrix.mjs`). The app's layout tiers depend on the CSS size (`src/shell/layout.ts`:
 * `innerWidth / --bs-px`), so this triggers the same tier computation as a resize event. Restore:
 * `clearDeviceMetricsOverride`; if the environment (Playwright) did not restore its own viewport, the
 * previous dimensions are set again. Cleanup runs in EVERY case.
 *
 * If the restore FAILS, `restoreError` is returned filled (no silent leak); the caller must count it as a
 * setup error. An error raised inside `measure()` carries `emulated: true` and `phase: 'measure'` (the
 * emulation had been set up; `emulated:false` was a wrong label).
 * @param {import('playwright-core').Page} page
 * @param {{ id?: string, width: number, height: number, dsf?: number }} viewport
 * @param {() => Promise<any>} measure
 * @returns {Promise<{ ok: boolean, emulated: boolean, phase?: 'emulate'|'measure', viewport: object, before?: object, result?: any, error?: string, restoreError?: string | null }>}
 */
export async function withViewport(page, viewport, measure) {
  const readMetrics = () =>
    page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      dpr: window.devicePixelRatio,
    }));
  const before = await readMetrics();
  const drifted = (metrics) =>
    metrics === null ||
    metrics === undefined ||
    Math.abs(metrics.width - before.width) > 1 ||
    Math.abs(metrics.height - before.height) > 1 ||
    Math.abs(metrics.dpr - before.dpr) > 0.01;
  let session = null;
  let applied = false;
  let outcome;
  try {
    session = await page.context().newCDPSession(page);
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: viewport.dsf ?? 1,
      mobile: false,
    });
    applied = true;
    await sleep(page, 180);
    const result = await measure();
    outcome = { ok: true, emulated: true, viewport, before, result };
  } catch (error) {
    outcome = {
      ok: false,
      emulated: applied,
      phase: applied ? 'measure' : 'emulate',
      viewport,
      before,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    let restoreError = null;
    if (session !== null) {
      try {
        await session.send('Emulation.clearDeviceMetricsOverride');
      } catch (error) {
        restoreError = `clear failed: ${error instanceof Error ? error.message : String(error)}`;
      }
      await sleep(page, 80);
      const after = await readMetrics().catch(() => null);
      if (drifted(after)) {
        try {
          await session.send('Emulation.setDeviceMetricsOverride', {
            width: before.width,
            height: before.height,
            deviceScaleFactor: before.dpr > 0 ? before.dpr : 1,
            mobile: false,
          });
          await sleep(page, 60);
          const restored = await readMetrics().catch(() => null);
          if (drifted(restored)) {
            restoreError = `restore drifted: ${JSON.stringify(restored)}`;
          }
        } catch (error) {
          restoreError = `restore failed: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      await session.detach().catch(() => undefined);
    }
    outcome = { ...outcome, restoreError };
  }
  return outcome;
}

/**
 * Measures a button's inner glyph: is the glyph box >= 6x6, is it inside the button (>= 90%), is it
 * painted (screen pixels >= 2%), center hit and accessible name. The shared "inner region visible"
 * measurement of steps 51/53.
 * @param {import('playwright-core').Page} page
 * @param {string} selector button selector
 * @param {string} [glyphSelector] glyph selector (default: `svg, .bs-ic, img`)
 */
export async function innerArea(page, selector, glyphSelector = 'svg, .bs-ic, img') {
  const geom = await page.evaluate(
    ({ sel, glyphSel }) => {
      const visible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const button = document.querySelector(sel);
      if (!button) return { found: false };
      if (!visible(button)) return { found: true, visible: false };
      const br = button.getBoundingClientRect();
      const glyph = button.querySelector(glyphSel);
      const box = { x: br.x, y: br.y, width: br.width, height: br.height };
      if (!glyph) return { found: true, visible: true, glyph: false, button: box };
      const gr = glyph.getBoundingClientRect();
      const style = getComputedStyle(glyph);
      return {
        found: true,
        visible: true,
        glyph: true,
        button: box,
        glyphBox: { x: gr.x, y: gr.y, width: gr.width, height: gr.height },
        glyphStyle: {
          visibility: style.visibility,
          display: style.display,
          opacity: Number(style.opacity),
        },
        name: (
          button.getAttribute('aria-label') ||
          button.getAttribute('title') ||
          button.textContent ||
          ''
        ).trim(),
      };
    },
    { sel: selector, glyphSel: glyphSelector },
  );
  if (!geom.found) return { ok: false, selector, reason: 'missing' };
  if (geom.visible !== true) return { ok: false, selector, reason: 'button-not-visible' };
  if (geom.glyph !== true) return { ok: false, selector, reason: 'no-glyph' };
  const box = geom.glyphBox;
  const sizeOk = box.width >= 6 && box.height >= 6;
  const inside = visibleFraction([box], geom.button);
  const paint = sizeOk ? await paintedFraction(page, box) : null;
  const center = centerOf(box);
  const hit = await page.evaluate(
    ({ x, y, sel }) => {
      const el = document.elementFromPoint(x, y);
      return !!(el && el.closest(sel));
    },
    { ...center, sel: selector },
  );
  const styleOk =
    geom.glyphStyle.visibility !== 'hidden' &&
    geom.glyphStyle.display !== 'none' &&
    geom.glyphStyle.opacity > 0.1;
  return {
    ok: sizeOk && inside >= 0.9 && styleOk && hit && paint !== null && paint.painted >= 0.02,
    selector,
    name: geom.name,
    glyph: box,
    inside,
    painted: paint === null ? null : paint.painted,
    hit,
    styleOk,
  };
}

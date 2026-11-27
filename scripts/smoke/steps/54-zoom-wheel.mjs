// Step 54: reader zoom works with REAL input.
// The claims are collected in the pure function `assert54(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/54-wheel.html` + `u-controls.test.mjs` (ONLY `54.cdp-wheel` and
// the key/button paths; OS input is specific to the exe). Negative control: on the old exe there is no
// zoom -> the first claim FAILs with the `54.no-zoom` signature.
//
// INPUT IS REAL: `page.mouse.wheel` + a REAL `Control` key (CDP variant) and, for `54.os-wheel`, Win32
// `SendInput` (PowerShell; see `_u-os.mjs` -- real cursor + Ctrl-held wheel). No DOM event is
// fabricated; no `dispatchEvent`.
//
// CRITERION: the rendered scale = inverse of CSS pixels per page unit (via `renderedScale` if the
// canonical `data-bs-page-width` exists; otherwise the canvas CSS width) AND the user-visible zoom
// indicator percentage. Both must grow by at least 10%. There is NO native browser zoom:
// `devicePixelRatio`, `innerWidth`, `--bs-px` and `--bs-px × dpr` do not change (`visualViewport.scale`
// is not a criterion).
// After zoom, a real triple-click selection + the Highlight button; the new highlight rects must
// cover each selection rect by >= 80% (zoom must not break the text-layer alignment).
// `54.anchor` measures the same character position, not merely the same text element
// (caretRangeFromPoint node text + offset +-2, character box within +-8 px of the point).
import { growthRatio, intersectionArea, percentOf, renderedScale } from './_u-helpers.mjs';
import {
  markPageRender,
  pickVisible,
  realClick,
  resetFitView,
  sleep,
  waitForPageCommit,
  waitForValue,
} from './_u-page.mjs';
import {
  HIGHLIGHT_BUTTON,
  HIGHLIGHT_RECTS,
  LISTBOX,
  LISTBOX_OPTION,
  PAGE_AREA,
  PAGE_CANVAS,
  ZOOM_IN_BUTTON,
  ZOOM_OUT_BUTTON,
  ZOOM_READOUT,
  ZOOM_SELECT_TRIGGER,
} from './_u-selectors.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME = 'reader zoom: Ctrl+wheel (OS and CDP), keys and buttons grow the rendered page';
const ZOOM_STEP = 1.1; // at least 10% growth
// Page width of the generated corpus PDF (scripts/corpus/generate-pdf.mjs PAGE_W, pt); the consistency
// of the indicator with the real scale is derived from it.
const CORPUS_PAGE_WIDTH_PT = 595;

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP54_SELECTORS = Object.freeze({
  canvas: PAGE_CANVAS,
  area: PAGE_AREA,
  readout: ZOOM_READOUT,
  zoomIn: ZOOM_IN_BUTTON,
  zoomOut: ZOOM_OUT_BUTTON,
});

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

/** Current measurement of the page/zoom indicator (single `evaluate`).

 * `box` is the visible box of the page surface; `intrinsicWidth` is the canonical `data-bs-page-width`
 * attribute (if absent, the scale is derived from the CSS width). */
async function readZoom(page) {
  const state = await page.evaluate(
    ({ canvases, areas, readouts }) => {
      const visible = (el) => {
        if (el === null) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      // In continuous mode (the default) there are several page canvases and the first may be off-screen.
      // The visible match that overlaps the viewport most is chosen (a single page has a single match).
      const overlap = (el) => {
        const r = el.getBoundingClientRect();
        const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
        const h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
        return w > 0 && h > 0 ? w * h : 0;
      };
      const pick = (selectors) => {
        for (const selector of selectors) {
          let best = null;
          let bestArea = 0;
          let firstVisible = null;
          for (const el of document.querySelectorAll(selector)) {
            if (!visible(el)) continue;
            if (firstVisible === null) firstVisible = el;
            const area = overlap(el);
            if (area > bestArea) {
              best = el;
              bestArea = area;
            }
          }
          if (best !== null || firstVisible !== null) return best ?? firstVisible;
        }
        return null;
      };
      const canvas = pick(canvases);

      // In continuous mode the measurement source is the page container (layout width): the canvas CSS box may
      // stay at the old scale until the sharp re-render finishes (the stale canvas is stretched in place, the
      // render comes 150 ms later).
      const continuousPage = pick(['.bs-rd-continuous-page']);
      const area = continuousPage ?? canvas ?? pick(areas);
      const readout = pick(readouts);
      const root = document.documentElement;
      const px = Number.parseFloat(getComputedStyle(root).getPropertyValue('--bs-px')) || 0;
      const rect = area === null ? null : area.getBoundingClientRect();
      // Box clipped to the viewport for click/wheel points (the page may overflow the screen).
      const clipped =
        rect === null
          ? null
          : (() => {
              const left = Math.max(rect.left, 0);
              const top = Math.max(rect.top, 0);
              const right = Math.min(rect.right, window.innerWidth);
              const bottom = Math.min(rect.bottom, window.innerHeight);
              return right > left && bottom > top
                ? { x: left, y: top, width: right - left, height: bottom - top }
                : { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
            })();
      // Canonical page container: for a canvas, the nearest `[data-bs-page]`; the scale comes from its natural width.
      const container = area === null ? null : (area.closest('[data-bs-page]') ?? area);
      const intrinsicWidth =
        container === null ? null : Number(container.getAttribute('data-bs-page-width'));
      const intrinsicHeight =
        container === null ? null : Number(container.getAttribute('data-bs-page-height'));
      return {
        hasPage: rect !== null,
        hasCanvas: canvas !== null,
        hasReadout: readout !== null,
        box: clipped,
        cssWidth: rect === null ? null : rect.width,
        cssHeight: rect === null ? null : rect.height,
        intrinsicWidth:
          Number.isFinite(intrinsicWidth) && intrinsicWidth > 0 ? intrinsicWidth : null,
        intrinsicHeight:
          Number.isFinite(intrinsicHeight) && intrinsicHeight > 0 ? intrinsicHeight : null,
        readoutText: readout === null ? null : readout.textContent.trim().slice(0, 40),
        dpr: window.devicePixelRatio,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        px,
        pxDevice: Math.round(px * window.devicePixelRatio),
        scrollX: window.scrollX,
        scrollY: window.scrollY,
        visualScale: window.visualViewport === null ? null : window.visualViewport.scale,
      };
    },
    { canvases: PAGE_CANVAS, areas: PAGE_AREA, readouts: ZOOM_READOUT },
  );
  // Indicator: in the fit modes the mode name is shown instead of a percentage ("Fit width",
  // useZoom.zoomLabel); in that case the percentage is derived from the real scale. At a custom scale the
  // displayed percentage must be consistent with the real scale (a PDF point is 72 dpi -> CSS 96 dpi; the
  // percentage label reports the real scale).
  const shown = percentOf(state.readoutText);
  // The canonical `data-bs-page-width` is in CSS pixels, while the corpus PDF is in points (72 dpi).
  const intrinsicCssWidth = state.intrinsicWidth ?? CORPUS_PAGE_WIDTH_PT * (96 / 72);
  state.impliedPercent =
    state.cssWidth === null ? null : Math.round((state.cssWidth / intrinsicCssWidth) * 100);
  state.readoutShown = shown;
  state.readoutTruthful =
    shown === null ||
    (state.impliedPercent !== null && Math.abs(shown - state.impliedPercent) <= 3);
  state.readoutPercent = shown ?? state.impliedPercent;
  return state;
}

/** Rendered scale (zoom factor): `1 / renderedScale.x` if the canonical page width exists, otherwise the
 *  CSS width. `null` = no page. */
function zoomOf(state) {
  if (state === null || state.cssWidth === null || state.cssWidth <= 0) return null;
  if (state.intrinsicWidth !== null) {
    const intrinsicHeight = state.intrinsicHeight ?? state.intrinsicWidth;
    const scale = renderedScale(
      { width: state.cssWidth, height: state.cssHeight ?? 1 },
      { width: state.intrinsicWidth, height: intrinsicHeight },
    );
    return scale.x > 0 ? 1 / scale.x : null;
  }
  return state.cssWidth;
}

/** Real wheel with Ctrl held (CDP). `deltaY < 0` = forward = zoom in. */
async function ctrlWheelAt(page, point, deltaY = -120) {
  await page.mouse.move(point.x, point.y);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, deltaY);
  await page.keyboard.up('Control');
}

/** Ctrl+0 (real keyboard) and a short wait. */
async function resetZoom(page) {
  await page.keyboard.press('Control+0');
  await sleep(page, 120);
  return settleZoom(page);
}

/**
 * Waits until the sharp re-render/layout of the previous zoom (150 ms settle) is done and the scale is
 * stable across two consecutive reads: an early read would take a half-finished scale as the "baseline".
 */
async function settleZoom(page) {
  let last = await readZoom(page);
  for (let i = 0; i < 12; i += 1) {
    await sleep(page, 150);
    const next = await readZoom(page);
    const stable =
      last.cssWidth !== null &&
      next.cssWidth !== null &&
      Math.abs(next.cssWidth - last.cssWidth) < 0.5 &&
      next.readoutTruthful === true;
    last = next;
    if (stable) break;
  }
  return last;
}

/**
 * Polls until both the scale AND the indicator change (if both are measurable); returns the final state.
 * React writes the percentage label one frame after the scale changes; returning on the scale alone
 * read the indicator at its old value and produced a false `54.no-zoom` (readoutRatio 1.0).
 */
async function waitForChange(page, before, timeoutMs = 2000) {
  return waitForValue(
    page,
    () => readZoom(page),
    (state) => {
      const zoom = zoomOf(state);
      const changedZoom = zoom !== null && before.zoom !== null && zoom !== before.zoom;
      const changedReadout =
        state.readoutPercent !== null &&
        before.state.readoutPercent !== null &&
        state.readoutPercent !== before.state.readoutPercent;
      const bothKnown = before.zoom !== null && before.state.readoutPercent !== null;
      // The indicator is written one frame after the scale: wait until the label reports the real scale.
      if (state.readoutTruthful === false) return false;
      return bothKnown ? changedZoom && changedReadout : changedZoom || changedReadout;
    },
    timeoutMs,
  );
}

/** Comparison bundle: scale + indicator. */
function metrics(state) {
  return { zoom: zoomOf(state), state };
}

/**
 * `54.cdp-wheel` -- Ctrl+CDP wheel grows the rendered scale AND the zoom indicator by at least 10%.
 * The red signature `54.no-zoom` on the old exe comes from this claim (the first claim).
 */
async function claimCdpWheel(page) {
  const beforeState = await readZoom(page);
  const before = metrics(beforeState);
  const missing = !beforeState.hasPage
    ? 'no-page'
    : !beforeState.hasReadout
      ? 'no-zoom-readout'
      : before.zoom === null
        ? 'no-scale'
        : null;
  if (missing !== null) {
    return fail('54.no-zoom', { reason: missing, before: beforeState });
  }
  const point = {
    x: beforeState.box.x + beforeState.box.width / 2,
    y: beforeState.box.y + beforeState.box.height / 2,
  };
  await ctrlWheelAt(page, point);
  const afterState = await waitForChange(page, before);
  const after = metrics(afterState);
  const scaleRatio =
    before.zoom !== null && after.zoom !== null && before.zoom > 0
      ? growthRatio(before.zoom, after.zoom)
      : null;
  const readoutRatio =
    beforeState.readoutPercent !== null &&
    afterState.readoutPercent !== null &&
    beforeState.readoutPercent > 0
      ? growthRatio(beforeState.readoutPercent, afterState.readoutPercent)
      : null;
  const ok =
    scaleRatio !== null &&
    scaleRatio >= ZOOM_STEP &&
    readoutRatio !== null &&
    readoutRatio >= ZOOM_STEP &&
    afterState.readoutTruthful === true;
  return {
    ok,
    signature: ok ? '54.cdp-wheel' : '54.no-zoom',
    examined: {
      point,
      before: describe(beforeState),
      after: describe(afterState),
      scaleRatio,
      readoutRatio,
    },
  };
}

/** Short measurement summary as claim evidence. */
function describe(state) {
  return {
    hasPage: state.hasPage,
    hasReadout: state.hasReadout,
    cssWidth: state.cssWidth,
    readoutPercent: state.readoutPercent,
    readoutShown: state.readoutShown,
    readoutTruthful: state.readoutTruthful,
    dpr: state.dpr,
    innerWidth: state.innerWidth,
    px: state.px,
    pxDevice: state.pxDevice,
  };
}

/**
 * `54.os-wheel` -- the same criterion via Win32 `SendInput` (real window in the foreground, real cursor
 * over the page, OS wheel with Ctrl held). If OS input cannot be set up the claim SKIPs (the reason is
 * recorded); the step is reported as SKIP only in that case and when the other claims PASS.
 */
async function claimOsWheel(page, osWheel, unavailableReason) {
  if (typeof osWheel !== 'function') {
    return {
      ok: true,
      skipped: true,
      signature: '54.os-wheel',
      reason: unavailableReason,
      examined: { exeOnly: true, reason: unavailableReason },
    };
  }
  const beforeState = await resetZoom(page);
  const before = metrics(beforeState);
  if (!beforeState.hasPage || !beforeState.hasReadout || before.zoom === null) {
    return fail('54.os-wheel', { reason: 'no-page-or-readout', before: describe(beforeState) });
  }
  const point = {
    x: beforeState.box.x + beforeState.box.width / 2,
    y: beforeState.box.y + beforeState.box.height / 2,
  };
  // Window client-area ratio: mapping independent of DPI/title-bar differences.
  const fx = Math.min(0.95, Math.max(0.05, point.x / Math.max(1, beforeState.innerWidth)));
  const fy = Math.min(0.95, Math.max(0.05, point.y / Math.max(1, beforeState.innerHeight)));
  const sent = await osWheel({ fx, fy, notches: 1 });
  if (sent === null || sent.ok !== true) {
    return {
      ok: false,
      skipped: true,
      signature: '54.os-wheel',
      reason: `OS input unavailable: ${sent === null ? 'no driver' : (sent.reason ?? 'unknown')}`,
      examined: { sent },
    };
  }
  const afterState = await waitForChange(page, before, 2500);
  const after = metrics(afterState);
  const scaleRatio =
    before.zoom !== null && after.zoom !== null && before.zoom > 0
      ? growthRatio(before.zoom, after.zoom)
      : null;
  const readoutRatio =
    beforeState.readoutPercent !== null &&
    afterState.readoutPercent !== null &&
    beforeState.readoutPercent > 0
      ? growthRatio(beforeState.readoutPercent, afterState.readoutPercent)
      : null;
  const ok =
    scaleRatio !== null &&
    scaleRatio >= ZOOM_STEP &&
    readoutRatio !== null &&
    readoutRatio >= ZOOM_STEP &&
    afterState.readoutTruthful === true;
  return {
    ok,
    signature: '54.os-wheel',
    examined: {
      fx,
      fy,
      sent,
      before: describe(beforeState),
      after: describe(afterState),
      scaleRatio,
      readoutRatio,
    },
  };
}

/** `54.local-zoom` -- Ctrl+wheel DOES zoom but there is NO native browser zoom. */
async function claimLocalZoom(page) {
  const baseState = await resetZoom(page);
  const base = metrics(baseState);
  if (!baseState.hasPage || !baseState.hasReadout || base.zoom === null) {
    return fail('54.local-zoom', { reason: 'no-page-or-readout', base: describe(baseState) });
  }
  const point = {
    x: baseState.box.x + baseState.box.width / 2,
    y: baseState.box.y + baseState.box.height / 2,
  };
  await ctrlWheelAt(page, point);
  const afterState = await waitForChange(page, base);
  const zoomed =
    base.zoom !== null &&
    zoomOf(afterState) !== null &&
    growthRatio(base.zoom, zoomOf(afterState)) >= 1.05;
  const stable =
    afterState.dpr === baseState.dpr &&
    afterState.innerWidth === baseState.innerWidth &&
    afterState.px === baseState.px &&
    afterState.pxDevice === baseState.pxDevice;
  const ok = zoomed && stable;
  return {
    ok,
    signature: '54.local-zoom',
    examined: {
      zoomed,
      stable,
      baseZoom: describe(baseState),
      afterZoom: describe(afterState),
      point,
      before: { dpr: baseState.dpr, innerWidth: baseState.innerWidth, px: baseState.px },
      after: { dpr: afterState.dpr, innerWidth: afterState.innerWidth, px: afterState.px },
      visualScaleNotUsed: true,
    },
  };
}

/** First visible element on the page surface that carries text and whose center is INSIDE the VIEWPORT. */
async function findTextPoint(page) {
  return page.evaluate((areas) => {
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 6 || rect.height < 6) return false;
      const style = getComputedStyle(el);
      return (
        style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.1
      );
    };
    const inViewport = (rect) => {
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      return x >= 4 && y >= 4 && x <= window.innerWidth - 4 && y <= window.innerHeight - 4;
    };
    // In continuous mode there are several page containers and the first may be outside the viewport; all
    // containers are scanned. The point must not lie UNDER a layer such as the toolbar (the topmost element
    // must be the text itself).
    const areaEls = Array.from(document.querySelectorAll('.bs-rd-continuous-page'));
    if (areaEls.length === 0) {
      for (const selector of areas) {
        const el = document.querySelector(selector);
        if (el !== null && visible(el)) {
          areaEls.push(el);
          break;
        }
      }
    }
    if (areaEls.length === 0) return null;
    const exposed = (el, rect) => {
      const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return top !== null && (el === top || el.contains(top) || top.contains(el));
    };
    const nodes = areaEls.flatMap((area) =>
      Array.from(area.querySelectorAll('[data-bs-paragraph], p, span')),
    );
    const node = nodes.find(
      (el) =>
        visible(el) &&
        inViewport(el.getBoundingClientRect()) &&
        (el.textContent ?? '').trim() !== '' &&
        exposed(el, el.getBoundingClientRect()),
    );
    if (node === undefined) return null;
    const rect = node.getBoundingClientRect();
    return {
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
      text: (node.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 120),
    };
  }, PAGE_AREA);
}

/**
 * The CHARACTER position at the point (`caretRangeFromPoint`): text-node text, offset and the
 * character's screen box. It is not enough for the same large paragraph to contain the point; the
 * same character must be within +-8 px.
 */
async function caretAt(page, point) {
  return page.evaluate(({ x, y }) => {
    const range =
      typeof document.caretRangeFromPoint === 'function'
        ? document.caretRangeFromPoint(x, y)
        : null;
    if (range === null || range.startContainer === null) return null;
    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE) return null;
    const text = node.nodeValue ?? '';
    if (text.trim() === '') return null;
    const offset = Math.min(range.startOffset, text.length);
    const char = document.createRange();
    char.setStart(node, Math.min(offset, Math.max(0, text.length - 1)));
    char.setEnd(node, Math.min(offset + 1, text.length));
    const rect = char.getBoundingClientRect();
    const dx = Math.max(rect.x - x, 0, x - (rect.x + rect.width));
    const dy = Math.max(rect.y - y, 0, y - (rect.y + rect.height));
    return {
      nodeText: text.trim().replace(/\s+/g, ' ').slice(0, 150),
      offset,
      charRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      distance: Math.hypot(dx, dy),
    };
  }, point);
}

/**
 * `54.anchor` -- while zooming, the CHARACTER under the cursor stays in place within +-8 px.
 * The focus anchor can be preserved only while the content is larger than the window (if the page is
 * narrower than the window it is centered horizontally, and scrolling is clamped at the top/left). So
 * first go to the 200% preset (the page overflows on both axes), pick a text point, then zoom in with
 * Ctrl+wheel.
 */
async function claimAnchor(page) {
  await resetZoom(page);
  // If there is no percentage list (fixture) the baseline is the Ctrl+0 state; the product has the list
  // and goes to 200%.
  if ((await pickVisible(page, ZOOM_SELECT_TRIGGER)) !== null) {
    const preset = await chooseZoomPreset(page, 200);
    if (!preset.ok) return fail('54.anchor', { reason: 'zoom-preset-200-unavailable', preset });
  }
  const baseState = await settleZoom(page);
  const base = metrics(baseState);
  if (!baseState.hasPage || base.zoom === null) {
    return fail('54.anchor', { reason: 'no-page', base: describe(baseState) });
  }
  const point = await findTextPoint(page);
  if (point === null) {
    return fail('54.anchor', { reason: 'no-text-on-page', base: describe(baseState) });
  }
  await page.mouse.move(point.x, point.y);
  const before = await caretAt(page, point);
  if (before === null) {
    return fail('54.anchor', { reason: 'no-caret-under-pointer', point });
  }
  await ctrlWheelAt(page, point);
  const afterState = await waitForChange(page, base);
  const zoomed =
    base.zoom !== null &&
    zoomOf(afterState) !== null &&
    growthRatio(base.zoom, zoomOf(afterState)) >= 1.05;
  // On sharp re-render the text layer is refreshed (150 ms settle); until the layer returns there is no
  // text node under the cursor. The wait only covers this refresh; the position check is not loosened.
  let after = null;
  for (let i = 0; i < 30 && after === null; i += 1) {
    after = await caretAt(page, point);
    if (after === null) await sleep(page, 100);
  }
  const sameText = after !== null && after.nodeText === before.nodeText;
  const offsetDelta = after === null ? null : Math.abs(after.offset - before.offset);
  const ok = zoomed && sameText && offsetDelta !== null && offsetDelta <= 2 && after.distance <= 8;
  return {
    ok,
    signature: '54.anchor',
    examined: { zoomed, point, before, after, sameText, offsetDelta, base: describe(baseState) },
  };
}

/** `54.plain-wheel` -- a wheel without Ctrl does not change the scale (setting `scroll`). First prove
 *  that zoom really works (no vacuous pass). */
async function claimPlainWheel(page) {
  const baseState = await resetZoom(page);
  const base = metrics(baseState);
  if (!baseState.hasPage || !baseState.hasReadout || base.zoom === null) {
    return fail('54.plain-wheel', { reason: 'no-page-or-readout', base: describe(baseState) });
  }
  const point = {
    x: baseState.box.x + baseState.box.width / 2,
    y: baseState.box.y + baseState.box.height / 2,
  };
  // Precondition: Ctrl+wheel zooms (otherwise the "unchanged" claim would be vacuous).
  await ctrlWheelAt(page, point);
  const zoomedState = await waitForChange(page, base);
  const zoomed =
    base.zoom !== null &&
    zoomOf(zoomedState) !== null &&
    growthRatio(base.zoom, zoomOf(zoomedState)) >= 1.05;
  if (!zoomed) {
    return fail('54.plain-wheel', { reason: 'zoom-does-not-work', base: describe(baseState) });
  }
  const reset = await resetZoom(page);
  const before = metrics(reset);
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, -120); // NO Ctrl
  await sleep(page, 350);
  const afterState = await readZoom(page);
  const after = metrics(afterState);
  const scaleRatio =
    before.zoom !== null && after.zoom !== null && before.zoom > 0
      ? growthRatio(before.zoom, after.zoom)
      : null;
  const readoutSame = before.state.readoutPercent === afterState.readoutPercent;
  const ok = scaleRatio !== null && Math.abs(scaleRatio - 1) <= 0.01 && readoutSame;
  return {
    ok,
    signature: '54.plain-wheel',
    examined: {
      preconditionZoomed: true,
      before: describe(reset),
      after: describe(afterState),
      scaleRatio,
      readoutSame,
    },
  };
}

/** Real-clicks the first visible match (ordered fallback). */
async function clickFirst(page, selectors) {
  const found = await pickVisible(page, selectors);
  if (found === null) return { ok: false, reason: 'not-visible', selector: null };
  const click = await realClick(page, found.selector);
  return { ...click, selector: found.selector };
}

/**
 * Selects a zoom preset with the REAL mouse (the product's only percentage control:
 * `ThemedSelect`). The old `+`/`-` buttons were removed; the keyboard/Ctrl+wheel
 * paths are tested as-is in the claims above.
 */
async function chooseZoomPreset(page, percent) {
  const trigger = await pickVisible(page, ZOOM_SELECT_TRIGGER);
  if (trigger === null) return { ok: false, reason: 'zoom-select-missing' };
  const click = await realClick(page, trigger.selector);
  if (!click.ok) return { ok: false, reason: 'zoom-select-not-clickable', click };
  const opened = await waitForValue(
    page,
    () =>
      page.evaluate(
        ({ listboxSel, optionSel }) =>
          Array.from(document.querySelectorAll(listboxSel)).some((box) => {
            const rect = box.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          }) && document.querySelectorAll(optionSel).length > 0,
        { listboxSel: LISTBOX, optionSel: LISTBOX_OPTION },
      ),
    (value) => value === true,
    1500,
  );
  if (!opened) return { ok: false, reason: 'zoom-list-not-open', click };
  const option = await page.evaluate(
    ({ optionSel, wanted }) => {
      const pattern = new RegExp(`(^|\\D)${wanted}(\\D|$)`);
      for (const el of document.querySelectorAll(optionSel)) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (!pattern.test((el.textContent ?? '').trim())) continue;
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      }
      return null;
    },
    { optionSel: LISTBOX_OPTION, wanted: percent },
  );
  if (option === null) return { ok: false, reason: 'zoom-preset-not-found', percent, click };
  await page.mouse.click(option.x, option.y);
  await sleep(page, 180);
  return { ok: true, click, option, percent };
}

/** `54.keys-buttons` -- the `+`/`-` keys and zoom buttons change the scale step by step. */
async function claimKeysButtons(page) {
  const reset = await resetZoom(page);
  const start = metrics(reset);
  if (!reset.hasPage || !reset.hasReadout || start.zoom === null) {
    return fail('54.keys', { reason: 'no-page-or-readout', start: describe(reset) });
  }
  const point = { x: reset.box.x + reset.box.width / 2, y: reset.box.y + reset.box.height / 2 };
  await page.mouse.move(point.x, point.y);
  // Plain +/- keys do not go to the page while a control has focus (e.g. the percentage list button)
  // (readerKeys.ownsNavigationKeys); if the previous claim selected a preset, focus stays on the button.
  // Focus is released before the key is tested.
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) active.blur();
  });

  // '+' (Shift+Equal on a US layout) and, if needed, '=' (same browser shortcut).
  await page.keyboard.press('+');
  let afterPlus = await waitForChange(page, start, 1200);
  if (zoomOf(afterPlus) === start.zoom) {
    await page.keyboard.press('=');
    afterPlus = await waitForChange(page, start, 1200);
  }
  const plusRatio =
    start.zoom !== null && zoomOf(afterPlus) !== null
      ? growthRatio(start.zoom, zoomOf(afterPlus))
      : null;
  const plusOk = plusRatio !== null && plusRatio >= 1.05;

  const plusMetrics = metrics(afterPlus);
  await page.keyboard.press('-');
  let afterMinus = await waitForChange(page, plusMetrics, 1200);
  const minusZoom = zoomOf(afterMinus);
  const minusOk =
    plusMetrics.zoom !== null && minusZoom !== null && minusZoom < plusMetrics.zoom * 0.995;

  // The old `zin`/`zout` buttons do NOT exist in the product. If the fixture has them that path is tested;
  // in the product the percentage preset (ThemedSelect) is selected with the real mouse.
  const hasButtons = await page.evaluate(
    ({ zin, zout }) => {
      const visible = (el) => {
        if (el === null) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      return visible(document.querySelector(zin)) || visible(document.querySelector(zout));
    },
    { zin: ZOOM_IN_BUTTON[0], zout: ZOOM_OUT_BUTTON[0] },
  );

  let highOk = false;
  let lowOk = false;
  let zoomIn = null;
  let zoomOut = null;
  if (hasButtons) {
    const zinMetrics = metrics(await readZoom(page)); // BEFORE the click
    const zin = await clickFirst(page, ZOOM_IN_BUTTON);
    const zinState = zin.ok ? await waitForChange(page, zinMetrics, 1200) : await readZoom(page);
    const zinRatio =
      zinMetrics.zoom !== null && zoomOf(zinState) !== null
        ? growthRatio(zinMetrics.zoom, zoomOf(zinState))
        : null;
    highOk = zin.ok && zinRatio !== null && zinRatio >= 1.05;
    const zinAfter = metrics(zinState);
    const zout = await clickFirst(page, ZOOM_OUT_BUTTON);
    const zoutState = zout.ok ? await waitForChange(page, zinAfter, 1200) : await readZoom(page);
    const zoutZoom = zoomOf(zoutState);
    lowOk =
      zout.ok && zinAfter.zoom !== null && zoutZoom !== null && zoutZoom < zinAfter.zoom * 0.995;
    zoomIn = { click: zin, ratio: zinRatio, ok: highOk };
    zoomOut = { click: zout, ok: lowOk };
  } else {
    const highBefore = metrics(await readZoom(page));
    const high = await chooseZoomPreset(page, 150);
    const highState = await readZoom(page);
    const highRatio =
      highBefore.zoom !== null && zoomOf(highState) !== null
        ? growthRatio(highBefore.zoom, zoomOf(highState))
        : null;
    highOk = high.ok && highRatio !== null && highRatio >= 1.05;
    const lowBefore = metrics(highState);
    const low = await chooseZoomPreset(page, 75);
    const lowState = await readZoom(page);
    const lowZoom = zoomOf(lowState);
    lowOk =
      low.ok && lowBefore.zoom !== null && lowZoom !== null && lowZoom < lowBefore.zoom * 0.995;
    zoomIn = { preset: high, ratio: highRatio, ok: highOk };
    zoomOut = { preset: low, ok: lowOk };
  }

  const ok = plusOk && minusOk && highOk && lowOk;
  return {
    ok,
    signature: ok ? (hasButtons ? '54.keys-buttons' : '54.keys-presets') : '54.keys',
    examined: {
      plus: { key: '+/=', ratio: plusRatio, ok: plusOk },
      minus: { key: '-', ok: minusOk },
      zoomIn,
      zoomOut,
      usedButtons: hasButtons,
      start: describe(reset),
    },
  };
}

/** `54.ctrl-zero` -- `Ctrl+0` returns zoom to its initial value (scale + indicator). */
async function claimCtrlZero(page) {
  const baseState = await resetZoom(page);
  const base = metrics(baseState);
  if (!baseState.hasPage || !baseState.hasReadout || base.zoom === null) {
    return fail('54.ctrl-zero', { reason: 'no-page-or-readout', base: describe(baseState) });
  }
  const point = {
    x: baseState.box.x + baseState.box.width / 2,
    y: baseState.box.y + baseState.box.height / 2,
  };
  await ctrlWheelAt(page, point);
  const zoomedState = await waitForChange(page, base);
  const zoomed =
    base.zoom !== null &&
    zoomOf(zoomedState) !== null &&
    growthRatio(base.zoom, zoomOf(zoomedState)) >= 1.05;
  if (!zoomed) {
    return fail('54.ctrl-zero', { reason: 'zoom-does-not-work', base: describe(baseState) });
  }
  await page.keyboard.press('Control+0');
  const afterState = await waitForValue(
    page,
    () => readZoom(page),
    (state) => {
      const zoom = zoomOf(state);
      return (
        zoom !== null &&
        base.zoom !== null &&
        Math.abs(zoom - base.zoom) <= base.zoom * 0.01 &&
        state.readoutPercent !== null &&
        baseState.readoutPercent !== null &&
        Math.abs(state.readoutPercent - baseState.readoutPercent) <= 1
      );
    },
    2000,
  );
  const afterZoom = zoomOf(afterState);
  const ok =
    afterZoom !== null &&
    base.zoom !== null &&
    Math.abs(afterZoom - base.zoom) <= base.zoom * 0.01 &&
    afterState.readoutPercent !== null &&
    baseState.readoutPercent !== null &&
    Math.abs(afterState.readoutPercent - baseState.readoutPercent) <= 1;
  return {
    ok,
    signature: '54.ctrl-zero',
    examined: { before: describe(baseState), after: describe(afterState), ok },
  };
}

/** Text and screen rects of the real selection. */
async function selectionState(page) {
  return page.evaluate(() => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return { text: '', rects: [] };
    const range = selection.getRangeAt(0);
    const rects = Array.from(range.getClientRects())
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => ({ x: rect.x, y: rect.y, w: rect.width, h: rect.height }));
    return { text: selection.toString(), rects };
  });
}

/** Painted highlight rects (screen boxes). */
async function paintedHighlights(page) {
  return page.evaluate(
    (selector) =>
      Array.from(document.querySelectorAll(selector)).map((el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
      }),
    HIGHLIGHT_RECTS,
  );
}

/** Fraction (0..1) of a selection rect covered by the highlight rects. */
function coverageOf(rect, highlights) {
  const area = rect.w * rect.h;
  if (area <= 0) return 1;
  let covered = 0;
  for (const highlight of highlights) covered += intersectionArea(rect, highlight);
  return Math.min(1, covered / area);
}

const round3 = (value) => Math.round(value * 1000) / 1000;

/**
 * `54.highlight` -- after zoom, a real triple-click selection works with Highlight and the new highlight
 * rects cover EACH selection rect by >= 80% (text-layer alignment is not broken).
 * First prove that zoom really works (no vacuous pass).
 *
 * SELECTION TIMING: in the preview phase the page is stretched with a CSS `transform` and the engine has
 * not yet rendered at the new scale; a selection made at that moment is divided by the OLD
 * `context.scale` in `selectionToLocator` and the highlight box shifts by the full zoom factor
 * (1.197x observed). So the order is `markPageRender` (BEFORE the wheel) -> wheel ->
 * `waitForPageCommit(markedScale)`. The commit is measured by a node CHANGE + a `--scale-factor` CHANGE:
 * an older render scheduled before the mark (e.g. the settle of the previous `Ctrl+0`) changes only the
 * node, not the scale. If there is no product page (fixture) the mark returns null and no wait is done.
 */
async function claimZoomHighlight(page) {
  const baseState = await resetZoom(page);
  const base = metrics(baseState);
  if (!baseState.hasPage || base.zoom === null) {
    return fail('54.highlight', { reason: 'no-page', base: describe(baseState) });
  }
  const center = {
    x: baseState.box.x + baseState.box.width / 2,
    y: baseState.box.y + baseState.box.height / 2,
  };
  const markedScale = await markPageRender(page);
  await ctrlWheelAt(page, center);
  const zoomedState = await waitForChange(page, base);
  const zoomed =
    base.zoom !== null &&
    zoomOf(zoomedState) !== null &&
    growthRatio(base.zoom, zoomOf(zoomedState)) >= 1.05;
  if (!zoomed) {
    return fail('54.highlight', { reason: 'zoom-does-not-work', base: describe(baseState) });
  }
  if (markedScale !== null && !(await waitForPageCommit(page, markedScale, 5000))) {
    return fail('54.highlight', {
      reason: 'zoom-commit-stalled',
      base: describe(baseState),
      zoomedState: describe(zoomedState),
      markedScale,
    });
  }
  const target = await findTextPoint(page);
  if (target === null) {
    return fail('54.highlight', { reason: 'no-text-on-page', base: describe(baseState) });
  }
  await page.mouse.click(target.x, target.y, { clickCount: 3 });
  const selection = await waitForValue(
    page,
    () => selectionState(page),
    (state) => state.text.length > 0 && state.rects.length > 0,
    1500,
  );
  if (selection.text.length === 0 || selection.rects.length === 0) {
    return fail('54.highlight', { reason: 'selection-missing', target, selection });
  }
  const enabled = await waitForValue(
    page,
    () =>
      page.evaluate((selector) => {
        const button = document.querySelector(selector);
        return button !== null && !button.disabled;
      }, HIGHLIGHT_BUTTON),
    (value) => value === true,
    1500,
  );
  if (!enabled) {
    return fail('54.highlight', { reason: 'highlight-disabled', selection });
  }
  // The browser (DOM) selection becomes visible before the app's selection state: once the tool takes the
  // selection from the engine it draws the `.bs-rd-sel` bubble. If clicked immediately, Highlight falls
  // into the 'no selection' hint (click ok, 0 rects; same race as in step 52). Waited only on the product
  // page (`markedScale !== null`); the fixture does not draw this bubble.
  if (markedScale !== null) {
    const appSelection = await waitForValue(
      page,
      () => page.evaluate(() => document.querySelector('.bs-rd-sel') !== null),
      (value) => value === true,
      3000,
    );
    if (!appSelection) {
      return fail('54.highlight', { reason: 'app-selection-missing', selection });
    }
  }
  const before = await paintedHighlights(page);
  const click = await realClick(page, HIGHLIGHT_BUTTON);
  if (!click.ok) {
    return fail('54.highlight', { reason: 'highlight-not-clickable', click, selection });
  }
  const after = await waitForValue(
    page,
    () => paintedHighlights(page),
    (list) => list.length > before.length,
    3500,
  );
  const added = after.length - before.length;
  const newRects = after.slice(before.length);
  const coverage = selection.rects.map((rect) => coverageOf(rect, newRects));
  const ok = added >= 1 && coverage.length > 0 && coverage.every((value) => value >= 0.8);
  const zoomNow = await page.evaluate(() => document.documentElement.dataset.bsZoom ?? null);
  const box = (rect) => ({
    x: round3(rect.x),
    y: round3(rect.y),
    w: round3(rect.w),
    h: round3(rect.h),
  });
  return {
    ok,
    signature: '54.highlight',
    examined: {
      zoomed,
      zoomNow,
      target,
      selection: { text: selection.text.slice(0, 80), rects: selection.rects.map(box) },
      before: before.length,
      after: after.length,
      added,
      newRects: newRects.map(box),
      coverage: coverage.map(round3),
    },
  };
}

/**
 * All step 54 claims. The order preserves the red signature targeted on the old exe: the first claim
 * yields `54.no-zoom`; the OS claim is second and is marked SKIP if it cannot be set up.
 * @param {import('playwright-core').Page} page
 * @param {{ osWheel?: Function, osWheelUnavailableReason?: string, shot?: Function, mask?: Function } | undefined} h
 */
export async function assert54(page, h) {
  const osWheel = h && typeof h.osWheel === 'function' ? h.osWheel : null;
  const osReason =
    h && typeof h.osWheelUnavailableReason === 'string'
      ? h.osWheelUnavailableReason
      : 'OS input is exe-only (fixture/mock); the fixture exercises 54.cdp-wheel';
  const claims = [];
  const capture = async (fn) => {
    try {
      claims.push(await fn());
    } catch (error) {
      claims.push(errorClaim(error));
    }
  };
  await capture(() => claimCdpWheel(page));
  await capture(() => claimOsWheel(page, osWheel, osReason));
  await capture(() => claimLocalZoom(page));
  await capture(() => claimAnchor(page));
  await capture(() => claimPlainWheel(page));
  await capture(() => claimKeysButtons(page));
  await capture(() => claimCtrlZero(page));
  await capture(() => claimZoomHighlight(page));
  const failed = claims.find((claim) => claim.ok !== true && claim.skipped !== true);
  const skipped = claims.find((claim) => claim.skipped === true);
  return {
    ok: failed === undefined,
    skipped: failed === undefined && skipped !== undefined,
    skipReason: failed === undefined && skipped !== undefined ? skipped.reason : null,
    signature: failed === undefined ? null : failed.signature,
    examined: {
      claims: claims.length,
      failing: failed === undefined ? null : failed.signature,
      skippedClaim: skipped === undefined ? null : skipped.signature,
      details: claims.map((claim) => ({
        signature: claim.signature,
        ok: claim.ok,
        skipped: claim.skipped === true,
      })),
    },
    claims,
  };
}

export default defineStep({
  id: '54',
  name: NAME,
  requires: { data: 'seeded', screen: 'reader' },
  leaves: { screen: 'reader' },
  needs: 'exe',
  phase: 'U',
  since: 'U2',
  fixture: 'fixtures/u/54-wheel.html',
  async run(ctx) {
    const { page, h } = ctx;
    // OS input only on a real exe run: the process id comes from the live session.
    const pid = typeof ctx.session?.pid === 'number' ? ctx.session.pid : null;
    const osWheel =
      pid === null
        ? null
        : async ({ fx, fy, notches }) => {
            const { sendCtrlWheel } = await import('./_u-os.mjs');
            return sendCtrlWheel({ pid, fx, fy, notches, timeoutSec: 8 });
          };
    // The reasons "no driver" differ between the fixture and the real exe.
    const osWheelUnavailableReason =
      pid === null ? 'no session pid: OS wheel driver unavailable' : undefined;
    let result;
    try {
      result = await assert54(page, { ...h, osWheel, osWheelUnavailableReason });
      await resetFitView(page);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot = h && typeof h.shot === 'function' ? await h.shot(page, '54-zoom-wheel') : null;
    const step = stepResult('54', NAME, result.ok, {
      signature: result.signature,
      examined: result.examined,
      claims: result.claims.map((claim) => ({
        signature: claim.signature,
        ok: claim.ok,
        skipped: claim.skipped === true,
        examined: claim.examined,
      })),
      screenshot: shot === null ? null : h.mask(shot),
    });
    if (result.ok === true && result.skipped === true) {
      step.skipped = true;
      step.reason = String(result.skipReason ?? 'OS input unavailable');
    }
    return step;
  },
});

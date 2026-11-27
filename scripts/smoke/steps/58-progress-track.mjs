// Step 58: the reader progress bar REALLY works.
// The claims are collected in the pure function `assert58(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/58-track.html` + `u-controls.test.mjs`.
// Expected red signature on the old exe: `58.track-inert` -- the product's old indicator is
// `role=progressbar`; click/drag/keyboard do nothing. If the slider contract is missing there is also
// `58.aria` (no role=slider or no aria-valuemin/max/now/valuetext).
//
// CONTRACT (North Star `views/reader.js` `wireSlider`):
//   `role=slider`, `tabindex=0`, `aria-valuemin/max/now` (page number); `aria-valuetext` is EXTRA
//   information (not required); a visible page indicator is REQUIRED (the page change is also measured
//   from it); a real click maps the ratio to a page; dragging goes to the page on release; keyboard
//   ArrowLeft/Right +-1, Home/End to the ends; the target (hit area) is >= 24x24 css px.
// INPUT IS REAL: page.mouse (click/down/move/up) and page.keyboard; no DOM `.click()`.
// The target is measured with an `elementFromPoint` ray probe: `getBoundingClientRect` does not see a hit
// area that grows through a pseudo-element (`::after`); the WCAG 2.5.8 target is the real hit area.
import { pageFromTrackClick, percentOf, signature } from './_u-helpers.mjs';
import { hitAt, waitForValue } from './_u-page.mjs';
import { PAGE_READOUT, PROGRESS_TRACK } from './_u-selectors.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME =
  'reader progress track: real click/drag/keyboard change the page; slider aria; 24x24 hit target';

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP58_SELECTORS = Object.freeze({ track: PROGRESS_TRACK, readout: PAGE_READOUT });

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

const numeric = (value) => {
  const parsed = Number.parseFloat(String(value ?? '').replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
};
const round = (value) => (value === null ? null : Math.round(value * 100) / 100);

/**
 * Snapshot of the progress bar: the first VISIBLE matching element (canonical name first), box, role,
 * aria values, page indicator and focus. If there is no value, `now = null` (the claim reports this).
 */
async function readTrack(page) {
  return page.evaluate(
    ({ trackSelectors, readoutSelectors }) => {
      const visible = (el) => {
        if (el === null) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const numeric = (value) => {
        const parsed = Number.parseFloat(String(value ?? '').replace(',', '.'));
        return Number.isFinite(parsed) ? parsed : null;
      };
      let track = null;
      let selector = null;
      for (const sel of trackSelectors) {
        const candidate = document.querySelector(sel);
        if (visible(candidate)) {
          track = candidate;
          selector = sel;
          break;
        }
      }
      if (track === null) return { found: false, selectors: trackSelectors };
      const rect = track.getBoundingClientRect();
      let readout = null;
      let readoutSelector = null;
      for (const sel of readoutSelectors) {
        const candidate = document.querySelector(sel);
        if (visible(candidate)) {
          readout = (candidate.textContent ?? '').trim().replace(/\s+/g, ' ');
          readoutSelector = sel;
          break;
        }
      }
      return {
        found: true,
        selector,
        readoutSelector,
        box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        role: track.getAttribute('role'),
        tabIndex: track.tabIndex,
        min: numeric(track.getAttribute('aria-valuemin')),
        max: numeric(track.getAttribute('aria-valuemax')),
        now: numeric(track.getAttribute('aria-valuenow')),
        valueText: (track.getAttribute('aria-valuetext') ?? '').trim(),
        readout,
        focused:
          document.activeElement === track ||
          (document.activeElement !== null && track.contains(document.activeElement)),
      };
    },
    { trackSelectors: PROGRESS_TRACK, readoutSelectors: PAGE_READOUT },
  );
}

/** Measured value: `aria-valuenow`; otherwise (fallback) the first number in the page indicator. */
const valueOf = (state) => state.now ?? percentOf(state.readout);

/** Polls until the value reaches the expected page (or at least one change). */
async function waitValue(page, predicate, timeoutMs = 1600) {
  return waitForValue(page, () => readTrack(page), predicate, timeoutMs);
}

/** Click -> ratio -> page; the value must change and settle on the expected page (+-1). */
async function claimInteraction(page) {
  const start = await readTrack(page);
  if (start.found !== true) {
    return fail('error:selector', { reason: 'no-progress-track', selectors: PROGRESS_TRACK });
  }
  if (start.min === null || start.max === null || start.max <= start.min) {
    // No range: the "click changes the page" claim cannot be measured; it does not count as green.
    return fail('58.track-inert', { reason: 'no-range', state: start });
  }
  const before = valueOf(start);
  if (before === null) {
    return fail('58.track-inert', { reason: 'no-value', state: start });
  }
  // If there is NO page indicator, "the page changed" cannot be measured; the aria value alone is not enough.
  if (start.readout === null) {
    return fail('error:selector', {
      reason: 'no-page-readout',
      selectors: PAGE_READOUT,
      state: start,
    });
  }
  const box = start.box;
  const y = box.y + box.height / 2;
  const clickX = box.x + box.width * 0.25;
  const clickHit = await hitAt(page, { x: clickX, y }, start.selector);
  if (!clickHit) {
    return fail('58.track-inert', { reason: 'track-not-hit-testable', point: { x: clickX, y } });
  }
  await page.mouse.click(clickX, y);
  const expectedClick = pageFromTrackClick(clickX, box, start.min, start.max);
  const afterClick = await waitValue(page, (state) => {
    const value = valueOf(state);
    return value !== null && (value !== before || Math.abs(value - expectedClick) <= 1);
  });
  const clickValue = valueOf(afterClick);
  // The page INDICATOR must change too: a "percentage bar" whose only change is the aria value does not
  // count as having changed the page.
  const clickReadoutPage = percentOf(afterClick.readout);
  const clickReadoutOk = clickReadoutPage === clickValue;
  const clickOk =
    clickValue !== null &&
    clickValue !== before &&
    Math.abs(clickValue - expectedClick) <= 1 &&
    clickReadoutOk;
  const clicked = {
    point: { x: clickX, y },
    before,
    expected: expectedClick,
    value: clickValue,
    readout: afterClick.readout,
    readoutPage: clickReadoutPage,
    readoutOk: clickReadoutOk,
    ok: clickOk,
    focused: afterClick.focused === true,
  };
  if (!clickOk) {
    return fail('58.track-inert', { reason: 'click-inert', clicked, state: afterClick });
  }

  // Drag: 15% -> 75%; on release, the target page.
  const fromX = box.x + box.width * 0.15;
  const toX = box.x + box.width * 0.75;
  const fromHit = await hitAt(page, { x: fromX, y }, start.selector);
  if (!fromHit) {
    return fail('58.track-inert', { reason: 'track-not-hit-testable', point: { x: fromX, y } });
  }
  await page.mouse.move(fromX, y);
  await page.mouse.down();
  await page.mouse.move(toX, y, { steps: 8 });
  await page.mouse.up();
  const expectedDrag = pageFromTrackClick(toX, box, start.min, start.max);
  const afterDrag = await waitValue(page, (state) => {
    const value = valueOf(state);
    return value !== null && Math.abs(value - expectedDrag) <= 1;
  });
  const dragValue = valueOf(afterDrag);
  const dragReadoutPage = percentOf(afterDrag.readout);
  const dragReadoutOk = dragReadoutPage === dragValue;
  const dragOk = dragValue !== null && Math.abs(dragValue - expectedDrag) <= 1 && dragReadoutOk;
  const dragged = {
    from: { x: fromX, y },
    to: { x: toX, y },
    expected: expectedDrag,
    value: dragValue,
    readout: afterDrag.readout,
    readoutPage: dragReadoutPage,
    readoutOk: dragReadoutOk,
    ok: dragOk,
    focused: afterDrag.focused === true,
  };
  if (!dragOk) {
    return fail('58.track-inert', { reason: 'drag-inert', clicked, dragged, state: afterDrag });
  }

  // On the keyboard-focused bar: ArrowRight +1, ArrowLeft -1, Home min, End max.
  if (afterDrag.focused !== true) {
    const center = { x: box.x + box.width / 2, y };
    const centerHit = await hitAt(page, center, start.selector);
    if (centerHit) await page.mouse.click(center.x, center.y);
    const focusedState = await readTrack(page);
    if (focusedState.focused !== true) {
      return fail('58.track-inert', { reason: 'keyboard-not-focused', state: focusedState });
    }
  }
  const keys = [];
  const press = async (key, expectedOf) => {
    const current = valueOf(await readTrack(page));
    await page.keyboard.press(key);
    const expected = expectedOf(current);
    const state = await waitValue(
      page,
      (next) => {
        const value = valueOf(next);
        return value !== null && expected !== null && Math.abs(value - expected) < 0.001;
      },
      900,
    );
    const value = valueOf(state);
    const readoutPage = percentOf(state.readout);
    const readoutOk = readoutPage === expected;
    keys.push({
      key,
      from: current,
      expected,
      value,
      readout: state.readout,
      readoutPage,
      readoutOk,
      ok: expected !== null && value === expected && readoutOk,
    });
    return keys[keys.length - 1].ok;
  };
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const rightOk = await press('ArrowRight', (value) =>
    value === null ? null : clamp(value + 1, start.min, start.max),
  );
  const leftOk = await press('ArrowLeft', (value) =>
    value === null ? null : clamp(value - 1, start.min, start.max),
  );
  const homeOk = await press('Home', () => start.min);
  const endOk = await press('End', () => start.max);
  const keyboardOk = rightOk && leftOk && homeOk && endOk;
  if (!keyboardOk) {
    return fail('58.track-inert', { reason: 'keyboard-inert', clicked, dragged, keys });
  }

  return {
    ok: true,
    signature: '58.track-interactive',
    examined: {
      selector: start.selector,
      range: { min: start.min, max: start.max },
      clicked,
      dragged,
      keys,
      focused: true,
    },
  };
}

/** `role=slider` + finite `aria-valuemin/max/now` (+ within range) + non-empty `aria-valuetext`. */
async function claimAria(page) {
  const state = await readTrack(page);
  if (state.found !== true) {
    return fail('error:selector', { reason: 'no-progress-track', selectors: PROGRESS_TRACK });
  }
  const valuesOk =
    state.min !== null &&
    state.max !== null &&
    state.now !== null &&
    state.max > state.min &&
    state.now >= state.min &&
    state.now <= state.max;
  // `aria-valuetext` is EXTRA information (only role + aria-valuenow are required); it is not mandatory.
  const ok = state.role === 'slider' && valuesOk;
  return {
    ok,
    signature: ok ? '58.aria' : signature('58', 'aria'),
    examined: {
      selector: state.selector,
      role: state.role,
      tabIndex: state.tabIndex,
      min: state.min,
      max: state.max,
      now: state.now,
      valueText: state.valueText,
      valuesOk,
    },
  };
}

/**
 * Hit area >= 24x24 css px: an `elementFromPoint` probe in four directions from the center; an area
 * grown by a pseudo-element also counts (the WCAG 2.5.8 real hit area). An edge that abuts the viewport
 * boundary cannot be measured (the probe stops); this case is recorded as `bounded` in the evidence.
 */
async function claimTarget(page) {
  const state = await readTrack(page);
  if (state.found !== true) {
    return fail('error:selector', { reason: 'no-progress-track', selectors: PROGRESS_TRACK });
  }
  const probe = await page.evaluate(
    ({ selector, box }) => {
      const track = document.querySelector(selector);
      if (track === null) return null;
      const at = (x, y) => {
        const el = document.elementFromPoint(x, y);
        return !!(el && (el === track || track.contains(el)));
      };
      const limit = 80;
      let up = 0;
      while (
        up < limit &&
        box.y + box.height / 2 - (up + 1) >= 0 &&
        at(box.x + box.width / 2, box.y + box.height / 2 - (up + 1))
      )
        up += 1;
      let down = 0;
      while (
        down < limit &&
        box.y + box.height / 2 + (down + 1) <= window.innerHeight &&
        at(box.x + box.width / 2, box.y + box.height / 2 + (down + 1))
      )
        down += 1;
      let left = 0;
      while (
        left < limit &&
        box.x + box.width / 2 - (left + 1) >= 0 &&
        at(box.x + box.width / 2 - (left + 1), box.y + box.height / 2)
      )
        left += 1;
      let right = 0;
      while (
        right < limit &&
        box.x + box.width / 2 + (right + 1) <= window.innerWidth &&
        at(box.x + box.width / 2 + (right + 1), box.y + box.height / 2)
      )
        right += 1;
      return {
        width: left + right + 1,
        height: up + down + 1,
        bounded: {
          up: up === limit,
          down: down === limit,
          left: left === limit,
          right: right === limit,
        },
      };
    },
    { selector: state.selector, box: state.box },
  );
  if (probe === null) {
    return fail('error:selector', {
      reason: 'track-not-found-for-probe',
      selector: state.selector,
    });
  }
  const ok = probe.width >= 24 && probe.height >= 24;
  return {
    ok,
    signature: ok ? '58.target' : signature('58', 'target'),
    examined: {
      selector: state.selector,
      trackBox: state.box,
      hitWidth: probe.width,
      hitHeight: probe.height,
      bounded: probe.bounded,
      minimum: 24,
    },
  };
}

/**
 * All step 58 claims. The order preserves the target signature on the old exe: interaction first
 * (`58.track-inert`), then aria, then the target.
 * @param {import('playwright-core').Page} page
 * @param {object | undefined} h
 */
export async function assert58(page, h) {
  void h;
  const claims = [];
  const capture = async (fn) => {
    try {
      claims.push(await fn());
    } catch (error) {
      claims.push(errorClaim(error));
    }
  };
  await capture(() => claimInteraction(page));
  await capture(() => claimAria(page));
  await capture(() => claimTarget(page));
  const failed = claims.find((claim) => claim.ok !== true);
  return {
    ok: failed === undefined,
    signature: failed === undefined ? null : failed.signature,
    examined: {
      claims: claims.length,
      failing: failed === undefined ? null : failed.signature,
      details: claims.map((claim) => ({ signature: claim.signature, ok: claim.ok })),
    },
    claims,
  };
}

export default defineStep({
  id: '58',
  name: NAME,
  requires: { data: 'seeded', screen: 'reader' },
  leaves: { screen: 'reader' },
  needs: 'exe',
  phase: 'U',
  since: 'U2',
  fixture: 'fixtures/u/58-track.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert58(page, h);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot = h && typeof h.shot === 'function' ? await h.shot(page, '58-progress-track') : null;
    return stepResult('58', NAME, result.ok, {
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

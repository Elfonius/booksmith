// Step 65: focus timer -- 15/25/45/open-ended presets, remaining time that is visible and DECREASES on
// start, cancel, `aria-live`, the end path.
// The claims are collected in the pure function `assert65(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/65-focus.html` + `u-controls.test.mjs` (separate browser context:
// `page.clock` is context-wide and must not pollute the other fixtures).
// Expected red signature on the old exe: `65.no-focus-control` -- the old toolbar has no `focus`.
//
// CONTRACT: presets are 15/25/45/open-ended; on start the remaining time is visible (m:ss) and
// decreases; it can be cancelled; chips are `aria-live`. A real 15 minutes is not awaited: the end path
// is tested with `page.clock.install()` + `fastForward`. If `page.clock` does NOT work over the CDP
// connection, the fallback is: only the first-tick claim (remaining time decreases by >= 1 s) is tested
// in REAL time and the end path is written in the evidence as "unverified: end on the exe" (no silent
// PASS; the gate requires an explicit exemption in this case). The `page.clock` setup is context-wide:
// the fake clock stays active after the step until the app is restarted (the runner relaunches at 9/10).
// INPUT IS REAL: page.mouse / page.keyboard; no DOM `.click()`.
import { secondsRemaining, signature } from './_u-helpers.mjs';
import { realClick, sleep, waitTrue } from './_u-page.mjs';
import {
  FOCUS_BUTTON,
  FOCUS_CANCEL,
  FOCUS_MENU_ITEM,
  FOCUS_PANEL,
  FOCUS_PRESET,
  FOCUS_REMAINING,
  FOCUS_START,
  FOCUS_SUMMARY,
  LIVE_REGION,
  join,
} from './_u-selectors.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME =
  'focus timer: 15/25/45/open presets, visible decreasing countdown, cancel, aria-live and the clock-driven end';

const FOCUS_CONTROL = `${FOCUS_BUTTON}, ${FOCUS_MENU_ITEM}`;
const FOCUS_PRESET_SELECTOR = join(FOCUS_PRESET);
const START_PATTERN = /start|başlat|baslat/i;
const CANCEL_PATTERN = /cancel|iptal|bitir|end|stop|sonlandır|sonlandir/i;
const SUMMARY_PATTERN = /page|sayfa|note|not\b/i;
const CLOCK_END_UNVERIFIED = "doğrulanamadı: exe'de bitiş (page.clock CDP üzerinden çalışmadı)";

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP65_SELECTORS = Object.freeze({
  button: FOCUS_BUTTON,
  panel: FOCUS_PANEL,
  preset: FOCUS_PRESET,
  start: FOCUS_START,
  cancel: FOCUS_CANCEL,
  remaining: FOCUS_REMAINING,
  summary: FOCUS_SUMMARY,
  live: LIVE_REGION,
});

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

/** Is the control visible? (Product: the focus timer is in the More menu.) */
async function controlVisible(page, selector) {
  return page.evaluate((sel) => {
    const visible = (el) => {
      if (el === null) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return (
        style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05
      );
    };
    return Array.from(document.querySelectorAll(sel)).some(visible);
  }, selector);
}

/** Opens the More menu with a real click (not needed in the fixture). */
async function revealFocus(page) {
  if (await controlVisible(page, FOCUS_CONTROL)) return { ok: true, openedMenu: false };
  const more = await realClick(page, '[data-act="more"]');
  const opened =
    more.ok &&
    (await waitTrue(page, () => controlVisible(page, FOCUS_CONTROL).catch(() => false), 1500));
  return { ok: opened, openedMenu: true, more };
}

/** Focus button state (visibility, box, hit-test, aria-pressed). */
async function focusButton(page) {
  await revealFocus(page);
  return page.evaluate((selector) => {
    const el = document.querySelector(selector);
    if (el === null) return { found: false, selector };
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const visible =
      rect.width > 0 &&
      rect.height > 0 &&
      style.visibility !== 'hidden' &&
      style.display !== 'none' &&
      Number(style.opacity) > 0.05;
    const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const hit = document.elementFromPoint(point.x, point.y);
    return {
      found: true,
      visible,
      box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      point,
      pressed: el.getAttribute('aria-pressed'),
      name: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 120),
      hitSelf: hit !== null && (hit === el || el.contains(hit)),
    };
  }, FOCUS_CONTROL);
}

/**
 * Reads the preset value: `data-bs-focus-preset` / `data-min` / `data-k` (d15, d0) or text
 * (15 min, 25 dk, Open / Süresiz). Number -> minutes; open-ended -> `'open'`; null if not understood.
 */
function presetValueOf(rawValue, text) {
  const raw = String(rawValue ?? '').trim();
  if (raw !== '') {
    if (/^(open|none|off|0|inf|∞)$/i.test(raw)) return 'open';
    if (/süresiz|sınırsız|limitsiz|no\s*limit/i.test(raw)) return 'open';
    const digits = /^d?(\d+)$/i.exec(raw);
    if (digits !== null) {
      const value = Number(digits[1]);
      return value === 0 ? 'open' : String(value);
    }
  }
  const value = String(text ?? '');
  if (/open|süresiz|sınırsız|limitsiz|no\s*limit/i.test(value)) return 'open';
  const minutes = /(\d+)\s*(?:min|dk|dakika|minute)/i.exec(value);
  if (minutes !== null) return String(Number(minutes[1]));
  return null;
}

/** Focus panel: open?, presets (value + name + box), start/cancel buttons. */
async function focusPanel(page) {
  return page.evaluate(
    ({
      panelSelectors,
      presetSelector,
      startSelectors,
      cancelSelectors,
      startSource,
      startFlags,
      cancelSource,
      cancelFlags,
    }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const boxOf = (el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      };
      const pointOf = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
      const nameOf = (el) =>
        (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ');
      const hitSelf = (el, point) => {
        const hit = document.elementFromPoint(point.x, point.y);
        return hit !== null && (hit === el || el.contains(hit));
      };
      let panel = null;
      let panelSelector = null;
      for (const sel of panelSelectors) {
        const el = document.querySelector(sel);
        if (visible(el)) {
          panel = el;
          panelSelector = sel;
          break;
        }
      }
      if (panel === null) return { open: false, presets: [], start: null, cancel: null };
      const presets = [];
      for (const el of panel.querySelectorAll(presetSelector)) {
        if (!visible(el)) continue;
        const box = boxOf(el);
        const point = pointOf(box);
        presets.push({
          raw:
            el.getAttribute('data-bs-focus-preset') ??
            el.getAttribute('data-min') ??
            el.getAttribute('data-k'),
          text: nameOf(el).slice(0, 120),
          checked:
            el.getAttribute('aria-checked') === 'true' ||
            el.getAttribute('aria-pressed') === 'true',
          box,
          point,
          hitSelf: hitSelf(el, point),
        });
      }
      const findButton = (selectors, source, flags) => {
        for (const sel of selectors) {
          const el = panel.querySelector(sel);
          if (visible(el)) {
            const box = boxOf(el);
            const point = pointOf(box);
            return {
              name: nameOf(el).slice(0, 120),
              box,
              point,
              hitSelf: hitSelf(el, point),
              selector: sel,
            };
          }
        }
        const pattern = new RegExp(source, flags);
        const el = Array.from(panel.querySelectorAll('button, [role="button"]')).find(
          (node) => visible(node) && pattern.test(nameOf(node)),
        );
        if (el === undefined) return null;
        const box = boxOf(el);
        const point = pointOf(box);
        return {
          name: nameOf(el).slice(0, 120),
          box,
          point,
          hitSelf: hitSelf(el, point),
          selector: 'name',
        };
      };
      return {
        open: true,
        panelSelector,
        presets,
        start: findButton(startSelectors, startSource, startFlags),
        cancel: findButton(cancelSelectors, cancelSource, cancelFlags),
      };
    },
    {
      panelSelectors: FOCUS_PANEL,
      presetSelector: FOCUS_PRESET_SELECTOR,
      startSelectors: FOCUS_START,
      cancelSelectors: FOCUS_CANCEL,
      startSource: START_PATTERN.source,
      startFlags: START_PATTERN.flags,
      cancelSource: CANCEL_PATTERN.source,
      cancelFlags: CANCEL_PATTERN.flags,
    },
  );
}

/** Remaining-time indicator: canonical name; otherwise a visible `aria-live` region containing m:ss. */
async function focusRemaining(page) {
  return page.evaluate(
    ({ remainingSelectors, liveSelector }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const describe = (el, selector) => {
        const live = el.closest('[aria-live]');
        const rect = el.getBoundingClientRect();
        return {
          selector,
          text: (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 160),
          ariaLive: live === null ? el.getAttribute('aria-live') : live.getAttribute('aria-live'),
          box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        };
      };
      for (const sel of remainingSelectors) {
        for (const el of document.querySelectorAll(sel)) {
          if (visible(el)) return { found: true, ...describe(el, sel) };
        }
      }
      for (const el of document.querySelectorAll(liveSelector)) {
        if (!visible(el)) continue;
        const text = (el.textContent ?? '').trim();
        if (!/\d{1,3}:[0-5]\d/.test(text)) continue;
        return { found: true, ...describe(el, 'aria-live') };
      }
      return { found: false };
    },
    { remainingSelectors: FOCUS_REMAINING, liveSelector: LIVE_REGION },
  );
}

/** End summary: canonical name; otherwise a visible `role="status"` (text containing page/note). */
async function focusSummary(page) {
  return page.evaluate(
    ({ summarySelectors, summarySource, summaryFlags }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const pattern = new RegExp(summarySource, summaryFlags);
      for (const sel of summarySelectors) {
        for (const el of document.querySelectorAll(sel)) {
          if (visible(el)) {
            return {
              found: true,
              selector: sel,
              text: (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 240),
              role: el.getAttribute('role'),
            };
          }
        }
      }
      for (const el of document.querySelectorAll('[role="status"]')) {
        if (!visible(el)) continue;
        const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ');
        if (!pattern.test(text)) continue;
        return { found: true, selector: 'role=status', text: text.slice(0, 240), role: 'status' };
      }
      return { found: false };
    },
    {
      summarySelectors: FOCUS_SUMMARY,
      summarySource: SUMMARY_PATTERN.source,
      summaryFlags: SUMMARY_PATTERN.flags,
    },
  );
}

/** Visible cancel button (inside the chip/panel); null if none. */
async function focusCancelControl(page) {
  return page.evaluate(
    ({ cancelSelectors, cancelSource, cancelFlags }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const nameOf = (el) =>
        (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ');
      const boxOf = (el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      };
      let candidate = null;
      for (const sel of cancelSelectors) {
        for (const el of document.querySelectorAll(sel)) {
          if (visible(el)) {
            candidate = el;
            break;
          }
        }
        if (candidate !== null) break;
      }
      if (candidate === null) {
        const pattern = new RegExp(cancelSource, cancelFlags);
        candidate =
          Array.from(document.querySelectorAll('button, [role="button"]')).find(
            (el) => visible(el) && pattern.test(nameOf(el)),
          ) ?? null;
      }
      if (candidate === null) return { found: false };
      const box = boxOf(candidate);
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const hit = document.elementFromPoint(point.x, point.y);
      return {
        found: true,
        name: nameOf(candidate).slice(0, 120),
        box,
        point,
        hitSelf: hit !== null && (hit === candidate || candidate.contains(hit)),
      };
    },
    {
      cancelSelectors: FOCUS_CANCEL,
      cancelSource: CANCEL_PATTERN.source,
      cancelFlags: CANCEL_PATTERN.flags,
    },
  );
}

/** Refresh the focus button; if the quiet toolbar has retracted, bring it back with a real mouse movement. */
async function refreshFocusButton(page) {
  let state = await focusButton(page);
  if (state.visible === true && state.hitSelf === true) return state;
  await page.mouse.move(32, 32);
  await page.mouse.move(72, 40);
  await waitTrue(
    page,
    async () => {
      const next = await focusButton(page);
      return next.visible === true && next.hitSelf === true;
    },
    800,
    20,
  );
  state = await focusButton(page);
  return state;
}

/** Open the panel (if needed) and select the preset (e.g. 15) with a real click. */
async function openPanelAndSelect(page, preset) {
  // If the window is already open the more menu is NOT opened: `refreshFocusButton` would open the menu and
  // cover the window's presets (the hit-test would fail). The menu is opened only when the window is closed
  // and the button is needed.
  let panel = await focusPanel(page);
  const button = panel.open ? null : await refreshFocusButton(page);
  if (!panel.open) {
    if (button === null || button.hitSelf !== true)
      return { ok: false, reason: 'focus-button-not-clickable', button };
    await page.mouse.click(button.point.x, button.point.y);
    const opened = await waitTrue(page, async () => (await focusPanel(page)).open === true, 1500);
    if (!opened) return { ok: false, reason: 'focus-panel-not-open' };
    panel = await focusPanel(page);
  }
  const target = panel.presets.find((entry) => presetValueOf(entry.raw, entry.text) === preset);
  if (target === undefined) return { ok: false, reason: 'preset-missing', preset, panel };
  if (target.hitSelf !== true) return { ok: false, reason: 'preset-not-clickable', target };
  await page.mouse.click(target.point.x, target.point.y);
  await sleep(page, 100);
  const after = await focusPanel(page);
  return { ok: true, panel: after, target };
}

/**
 * All step 65 claims. First the focus control (`65.no-focus-control`), then presets, start + decreasing
 * timer, aria-live, cancel and the end path (fastForward if the clock is available; otherwise written as
 * "unverified").
 * @param {import('playwright-core').Page} page
 * @param {object | undefined} h
 */
export async function assert65(page, h) {
  void h;
  const claims = [];
  // If the clock was installed, `run` MUST restart the session (a fake rAF locks the inline step 9).
  let clockInstalled = false;
  const done = (list) => ({ ...finish(list), clockInstalled });
  try {
    let button = await focusButton(page);
    // If the quiet toolbar has retracted, first bring it back with a real mouse movement (no false red).
    if (button.found === true && button.visible !== true) {
      button = await refreshFocusButton(page);
    }
    const controlOk = button.found === true && button.visible === true;
    claims.push({
      ok: controlOk,
      signature: controlOk ? signature('65', 'focus-control') : '65.no-focus-control',
      examined: { button },
    });
    if (!controlOk) return done(claims);

    let panel = await focusPanel(page);
    if (!panel.open) {
      const fresh = await refreshFocusButton(page);
      if (fresh.hitSelf === true) await page.mouse.click(fresh.point.x, fresh.point.y);
      await waitTrue(page, async () => (await focusPanel(page)).open === true, 1500);
      panel = await focusPanel(page);
    }
    const presets = panel.presets.map((entry) => ({
      value: presetValueOf(entry.raw, entry.text),
      text: entry.text,
      checked: entry.checked,
    }));
    const values = new Set(presets.map((entry) => entry.value));
    const presetsOk = ['15', '25', '45', 'open'].every((value) => values.has(value));
    claims.push({
      ok: presetsOk,
      signature: presetsOk ? signature('65', 'focus-presets') : signature('65', 'focus-presets'),
      examined: { panelOpen: panel.open, presets, required: ['15', '25', '45', 'open'] },
    });
    if (!presetsOk) return done(claims);

    // Clock: installed AFTER the preset is selected, BEFORE the start click (so the timer is born with the
    // fake `setInterval`). If the setup fails the fallback path is used.
    let clockUsable = false;
    let clockError = null;
    const selected = await openPanelAndSelect(page, '15');
    if (!selected.ok) {
      claims.push(fail(signature('65', 'precondition'), { stage: 'select-15', selected }));
      return done(claims);
    }
    try {
      await page.clock.install();
      clockInstalled = true;
      clockUsable = true;
    } catch (error) {
      clockError = error instanceof Error ? error.message : String(error);
    }
    const startPanel = selected.panel.open ? selected.panel : await focusPanel(page);
    const start = startPanel.start;
    if (start === null || start.hitSelf !== true) {
      claims.push(fail(signature('65', 'precondition'), { stage: 'start-missing', startPanel }));
      return done(claims);
    }
    await page.mouse.click(start.point.x, start.point.y);
    const visibleRemaining = await waitTrue(
      page,
      async () => (await focusRemaining(page)).found === true,
      3000,
    );

    // The 15-minute preset must REALLY start 15 minutes (first remaining ~ 900 s; clock allowance +-5 s).
    const initial = visibleRemaining ? await focusRemaining(page) : { found: false };
    const initialSeconds = initial.found === true ? secondsRemaining(initial.text) : null;
    const presetDurationOk = initialSeconds !== null && Math.abs(initialSeconds - 900) <= 5;
    claims.push({
      ok: presetDurationOk,
      signature: signature('65', 'focus-preset-duration'),
      examined: {
        preset: '15',
        expectedSeconds: 900,
        initialSeconds,
        initial,
        toleranceSeconds: 5,
      },
    });

    // First tick: fastForward if there is a clock; otherwise real time (>= 1 s decrease).
    let first = null;
    let second = null;
    let clockFastForwardError = null;
    if (clockUsable) {
      try {
        await page.clock.fastForward(1200);
        first = await focusRemaining(page);
        await page.clock.fastForward(2500);
        second = await focusRemaining(page);
      } catch (error) {
        clockFastForwardError = error instanceof Error ? error.message : String(error);
        clockUsable = false;
      }
    }
    if (!clockUsable) {
      first = await focusRemaining(page);
      await sleep(page, 2300);
      second = await focusRemaining(page);
    }
    const firstSeconds = first?.found === true ? secondsRemaining(first.text) : null;
    const secondSeconds = second?.found === true ? secondsRemaining(second.text) : null;
    const decreased =
      firstSeconds !== null && secondSeconds !== null && firstSeconds - secondSeconds >= 1;
    const countdownOk = visibleRemaining && decreased;
    claims.push({
      ok: countdownOk,
      signature: countdownOk
        ? signature('65', 'focus-countdown')
        : signature('65', 'focus-countdown'),
      examined: {
        visibleRemaining,
        clock: { usable: clockUsable, error: clockError, fastForwardError: clockFastForwardError },
        first,
        second,
        firstSeconds,
        secondSeconds,
        decreased,
      },
    });

    // aria-live: the remaining-time region (or its ancestor) is polite/assertive.
    const live = second?.ariaLive ?? first?.ariaLive ?? null;
    const liveOk = live === 'polite' || live === 'assertive';
    claims.push({
      ok: liveOk,
      signature: liveOk ? signature('65', 'focus-live') : signature('65', 'focus-live'),
      examined: { ariaLive: live, remaining: second ?? first },
    });

    // Cancel: chip/panel button; the remaining time disappears and the timer STOPS.
    let cancel = await focusCancelControl(page);
    let cancelMethod = cancel.found === true ? 'control' : null;
    if (cancel.found !== true) {
      const opened = await openPanelAndSelect(page, '15');
      if (opened.ok) {
        const runningPanel = await focusPanel(page);
        cancel = runningPanel.cancel ?? { found: false };
        if (cancel.found === true) cancelMethod = 'running-panel';
      }
    }
    let cancelOk = false;
    let cancelEvidence = { cancel };
    if (cancel.found === true && cancel.hitSelf === true) {
      await page.mouse.click(cancel.point.x, cancel.point.y);
      const gone = await waitTrue(
        page,
        async () => (await focusRemaining(page)).found !== true,
        2500,
      );
      let staysGone = gone;
      if (gone) {
        if (clockUsable) {
          try {
            await page.clock.fastForward(5000);
          } catch {
            /* fallback: real wait */
          }
        }
        if (!clockUsable) await sleep(page, 1500);
        staysGone = (await focusRemaining(page)).found !== true;
      }
      cancelOk = gone && staysGone;
      cancelEvidence = { cancel, cancelMethod, gone, staysGone };
    } else {
      cancelEvidence = { cancel, cancelMethod, reason: 'cancel-missing' };
    }
    claims.push({
      ok: cancelOk,
      signature: cancelOk ? signature('65', 'focus-cancel') : signature('65', 'focus-cancel'),
      examined: cancelEvidence,
    });

    // End path: second session; fast-forward 16 min with the clock. Without a clock the end is UNVERIFIED:
    // the claim is RED (`65.focus-end-unverified`) -- the gate lets it through only with an explicit
    // exemption.
    if (!clockUsable) {
      claims.push({
        ok: false,
        signature: signature('65', 'focus-end-unverified'),
        examined: {
          verified: false,
          status: CLOCK_END_UNVERIFIED,
          clockError,
          fastForwardError: clockFastForwardError,
        },
      });
      return done(claims);
    }
    const secondStart = await openPanelAndSelect(page, '15');
    if (!secondStart.ok) {
      claims.push(fail(signature('65', 'precondition'), { stage: 'end-select', secondStart }));
      return done(claims);
    }
    const endPanel = secondStart.panel.open ? secondStart.panel : await focusPanel(page);
    if (endPanel.start === null || endPanel.start.hitSelf !== true) {
      claims.push(fail(signature('65', 'precondition'), { stage: 'end-start', endPanel }));
      return done(claims);
    }
    await page.mouse.click(endPanel.start.point.x, endPanel.start.point.y);
    let endError = null;
    try {
      await page.clock.fastForward(16 * 60 * 1000);
    } catch (error) {
      endError = error instanceof Error ? error.message : String(error);
    }
    const appeared = await waitTrue(
      page,
      async () => (await focusSummary(page)).found === true,
      3000,
    );
    const summary = appeared ? await focusSummary(page) : { found: false };
    const ended = summary.found === true && (summary.text ?? '').trim() !== '';
    const endOk = endError === null && ended;
    claims.push({
      ok: endOk,
      signature: endOk ? signature('65', 'focus-end') : signature('65', 'focus-end'),
      examined: { verified: endOk, summary, endError, clockError },
    });
    if (ended) {
      // Close the summary (cleanup; not a claim): visible button -> center of the summary.
      const dismissed = await page.evaluate((summarySelectors) => {
        const visible = (el) => {
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return false;
          const style = getComputedStyle(el);
          return style.visibility !== 'hidden' && style.display !== 'none';
        };
        const nameOf = (el) => (el.getAttribute('aria-label') || el.textContent || '').trim();
        const pattern = /done|tamam|keep|devam|close|kapat/i;
        for (const sel of summarySelectors) {
          for (const el of document.querySelectorAll(sel)) {
            if (!visible(el)) continue;
            const target = Array.from(el.querySelectorAll('button, [role="button"]')).find(
              (node) => visible(node) && pattern.test(nameOf(node)),
            );
            if (target === undefined) continue;
            const rect = target.getBoundingClientRect();
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
          }
        }
        return null;
      }, FOCUS_SUMMARY);
      if (dismissed !== null) await page.mouse.click(dismissed.x, dismissed.y);
    }
    return done(claims);
  } catch (error) {
    claims.push(errorClaim(error));
    return done(claims);
  }
}

function finish(claims) {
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
  id: '65',
  name: NAME,
  requires: { data: 'seeded', screen: 'reader' },
  leaves: { screen: 'reader' },
  needs: 'exe',
  phase: 'U',
  since: 'U2',
  fixture: 'fixtures/u/65-focus.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert65(page, h);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot = h && typeof h.shot === 'function' ? await h.shot(page, '65-focus-timer') : null;
    const screenshot = shot === null ? null : h.mask(shot);
    const claims = result.claims.map((claim) => ({
      signature: claim.signature,
      ok: claim.ok,
      examined: claim.examined,
    }));
    // `page.clock` is CONTEXT-wide and the public API has no uninstall; a fake rAF locks the PDF render of
    // the inline step 9. If the clock was installed, restart the session (the documented "leave the live
    // session" pattern); if there is no relaunch or it fails, the step is RED `65.relaunch-required` -- it
    // does not continue.
    if (result.clockInstalled === true) {
      const failRelaunch = (detail) =>
        stepResult('65', NAME, false, {
          signature: '65.relaunch-required',
          examined: { ...result.examined, relaunch: { ok: false, ...detail } },
          claims,
          screenshot,
        });
      if (typeof ctx.relaunch !== 'function') {
        return failRelaunch({ reason: 'relaunch-unavailable' });
      }
      try {
        await ctx.relaunch({ label: 'R-65-clock' });
        const screen =
          typeof ctx.detectScreen === 'function' ? await ctx.detectScreen() : 'unknown';
        if (ctx.state) ctx.state.screen = screen;
        if (screen === 'library' && typeof ctx.openFirst === 'function') {
          await ctx.openFirst();
        } else if (screen !== 'reader') {
          throw new Error(`unexpected screen after relaunch: ${screen}`);
        }
      } catch (error) {
        return failRelaunch({
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return stepResult('65', NAME, result.ok, {
      signature: result.signature,
      examined: {
        ...result.examined,
        relaunch:
          result.clockInstalled === true
            ? { ok: true }
            : { ok: null, reason: 'clock-not-installed' },
      },
      claims,
      screenshot,
    });
  },
});

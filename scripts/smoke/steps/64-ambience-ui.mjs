// Step 64: ambience UI -- if there is no setting, the default requested is ON and it is quiet (0.18); it
// plays from `ready` on the first user gesture, and a saved `false` stays off. When on, the more (...)
// button carries `data-has="1"` + the window has a `role="switch"` toggle (`aria-checked`) and a volume
// slider; turning it off STOPS the sound. Ambience is a single APP-LEVEL controller: leaving the reader
// does NOT cut the sound (the Room's sound continues).
// 0 external requests throughout the step; if `AudioContext` is not `running` the step reports
// `SKIP: no audio output` (never PASS; the gate passes only with an explicit exemption). The Web Audio
// observer is installed at document start (hooks.mjs `AUDIO_TRACKER_SCRIPT`): the context may be created
// on a card click that happens before the step.
// The claims are collected in the pure function `assert64(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/64-amb.html` + `u-controls.test.mjs` (fake AudioContext `running`).
// Expected red signature on the old exe: `64.no-amb-control` -- the old toolbar has no `amb`.
//
// CONTRACT: ambience is synthesized (NO network); if there is no setting, ON is requested and it waits
// for `ready` -- it does not start by itself, the first user gesture calls `AudioContext.resume()`; a
// saved `false` stays off; turning off stops the sources; leaving the reader calls `dispose()` (the
// context closes). The sound evidence is collected from REAL Web Audio objects: the step wraps the
// `AudioContext` constructor and counts the `start`/`stop` calls of `createBufferSource`/
// `createOscillator` nodes. If the browser has no `AudioContext`, or no context is `running` (no output
// device / CI), the step is SKIP -- not a product red, and not a PASS.
// INPUT IS REAL: page.mouse; no DOM `.click()`.
import { countExternalRequests, signature } from './_u-helpers.mjs';
import { pickVisible, realClick, sleep, waitTrue } from './_u-page.mjs';
import {
  AMB_BUTTON,
  AMB_CHIP,
  AMB_MENU_ITEM,
  AMB_OFF,
  AMB_OFF_PATTERN,
  AMB_PANEL,
  AMB_SOUND,
  AMB_VOLUME,
  BACK_CONTROL,
  join,
} from './_u-selectors.mjs';
import { StepSkipError } from '../helpers.mjs';
import { INTERNAL_ORIGINS } from '../pure.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME =
  'ambience: on (quiet) by default as ready, visible state and slider when on, stops on off, keeps playing app-wide after leaving the reader, no network';

/** The SKIP reason the step reports when audio is not `running` ("SKIP: no audio output"). */
export const NO_AUDIO_REASON = 'no audio output';
const AUDIO_RUNNING_MS = 3000;
const AUDIO_STOP_MS = 2500;
/** The product keeps the ambience control in the More menu; the fixture has a direct button. */
const AMB_CONTROL = `${AMB_BUTTON}, ${AMB_MENU_ITEM}`;
const AMB_PANEL_SELECTOR = join(AMB_PANEL);
const AMB_SOUND_SELECTOR = join(AMB_SOUND);

/** Is the control visible? (Product: the More menu must be opened first.) */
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
async function revealControl(page, selector) {
  if (await controlVisible(page, selector)) return { ok: true, openedMenu: false };
  const more = await realClick(page, '[data-act="more"]');
  const opened =
    more.ok &&
    (await waitTrue(page, () => controlVisible(page, selector).catch(() => false), 1500));
  return { ok: opened, openedMenu: true, more };
}

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP64_SELECTORS = Object.freeze({
  button: AMB_BUTTON,
  panel: AMB_PANEL,
  chip: AMB_CHIP,
  volume: AMB_VOLUME,
  sound: AMB_SOUND,
  off: AMB_OFF,
  offPattern: AMB_OFF_PATTERN,
});

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

/** Button state: visibility, box, `aria-pressed`, accessible name, hit-test. */
async function ambButton(page) {
  await revealControl(page, AMB_CONTROL);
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
  }, AMB_CONTROL);
}

/** Ambience panel + the volume slider inside it (role/label/box). */
async function ambPanel(page) {
  return page.evaluate(
    ({ panelSelectors, volumeSelectors }) => {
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
      const findVolume = (root) => {
        for (const sel of volumeSelectors) {
          for (const el of root.querySelectorAll(sel)) {
            if (!visible(el)) continue;
            const rect = el.getBoundingClientRect();
            const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
            const hit = document.elementFromPoint(point.x, point.y);
            return {
              selector: sel,
              tag: el.tagName.toLowerCase(),
              type: el.getAttribute('type'),
              role: el.getAttribute('role'),
              name: (el.getAttribute('aria-label') || el.getAttribute('title') || '')
                .trim()
                .slice(0, 120),
              min: el.getAttribute('min'),
              max: el.getAttribute('max'),
              value: 'value' in el ? el.value : null,
              box: boxOf(el),
              point,
              hitSelf: hit !== null && (hit === el || el.contains(hit)),
            };
          }
        }
        return null;
      };
      // The slider is searched ONLY inside the ambience panel (another range input does not satisfy the claim).
      const volume = panel !== null ? findVolume(panel) : null;
      return {
        open: panel !== null,
        panelSelector,
        box: panel === null ? null : boxOf(panel),
        volume,
      };
    },
    { panelSelectors: AMB_PANEL, volumeSelectors: AMB_VOLUME },
  );
}

/** The first sound option in the panel that is NOT "off" (data-bs-amb-kind / data-k / radio). */
async function ambSoundOption(page) {
  return page.evaluate(
    ({ panelSelectors, soundSelector, offPatternSource, offPatternFlags, offSelectors }) => {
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
      const offPattern = new RegExp(offPatternSource, offPatternFlags);
      let panel = null;
      for (const sel of panelSelectors) {
        const el = document.querySelector(sel);
        if (visible(el)) {
          panel = el;
          break;
        }
      }
      if (panel === null) return { found: false, reason: 'panel-missing' };
      const offElements = new Set();
      for (const sel of offSelectors) {
        for (const el of panel.querySelectorAll(sel)) offElements.add(el);
      }
      const candidates = Array.from(panel.querySelectorAll(soundSelector)).filter(visible);
      for (const el of candidates) {
        if (offElements.has(el)) continue;
        const kind = (
          el.getAttribute('data-bs-amb-kind') ||
          el.getAttribute('data-k') ||
          ''
        ).trim();
        if (/^off$/i.test(kind)) continue;
        if (kind === '' && offPattern.test(nameOf(el))) continue;
        const box = boxOf(el);
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        const hit = document.elementFromPoint(point.x, point.y);
        return {
          found: true,
          kind: kind || null,
          name: nameOf(el).slice(0, 120),
          box,
          point,
          hitSelf: hit !== null && (hit === el || el.contains(hit)),
        };
      }
      return { found: false, reason: 'no-sound-option', candidates: candidates.length };
    },
    {
      panelSelectors: AMB_PANEL,
      soundSelector: AMB_SOUND_SELECTOR,
      offPatternSource: AMB_OFF_PATTERN.source,
      offPatternFlags: AMB_OFF_PATTERN.flags,
      offSelectors: AMB_OFF,
    },
  );
}

/** Visible off control: canonical name -> text pattern inside the panel (NOT the amb button itself). */
async function ambOffControl(page) {
  return page.evaluate(
    ({ panelSelectors, offSelectors, offPatternSource, offPatternFlags }) => {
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
      const pattern = new RegExp(offPatternSource, offPatternFlags);
      let panel = null;
      for (const sel of panelSelectors) {
        const el = document.querySelector(sel);
        if (visible(el)) {
          panel = el;
          break;
        }
      }
      const scope = panel ?? document;
      let candidate = null;
      for (const sel of offSelectors) {
        const el = scope.querySelector(sel);
        if (visible(el)) {
          candidate = el;
          break;
        }
      }
      if (candidate === null) {
        candidate =
          Array.from(scope.querySelectorAll('button, [role="radio"], [role="button"]')).find(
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
      panelSelectors: AMB_PANEL,
      offSelectors: AMB_OFF,
      offPatternSource: AMB_OFF_PATTERN.source,
      offPatternFlags: AMB_OFF_PATTERN.flags,
    },
  );
}

/**
 * Current product: the persistent "playing/ready" chip was REMOVED. Status indicators:
 * (a) `data-has="1"` on the reader more (...) button (ambience on/starting/suspended), (b) the
 * `role="switch"` toggle in the Ambience window that opens (`data-bs-amb-toggle`, `aria-checked`),
 * (c) a 3 s confirmation line inside the window while it opens (`.bs-amb-confirm`), (d) only when
 * suspended, an outside "Sound paused" chip with an action (`data-bs-amb-chip`).
 * This function only reads the DOM (it does not click). `visible`: one of the status indicators exists.
 */
async function ambChip(page) {
  return page.evaluate((selectors) => {
    const visible = (el) => {
      if (el === null || el === undefined) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };
    const more = document.querySelector('[data-act="more"]');
    const moreHas = more !== null && more.getAttribute('data-has') === '1' && visible(more);
    const confirm = document.querySelector('.bs-amb-confirm');
    const confirmVisible = confirm !== null && visible(confirm);
    let paused = null;
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el !== null && visible(el)) {
        paused = { selector: sel, text: (el.textContent ?? '').trim().slice(0, 160) };
        break;
      }
    }
    return {
      visible: moreHas || confirmVisible || paused !== null,
      moreHas,
      confirmVisible,
      confirmText: confirmVisible ? (confirm.textContent ?? '').trim().slice(0, 160) : null,
      paused,
    };
  }, AMB_CHIP);
}

/**
 * Is ambience on? If the window is open, the toggle's `aria-checked`; otherwise the more button's
 * `data-has`. 'true' | 'false' (the counterpart of the old `aria-pressed` contract; the product menu
 * item has no `aria-pressed`).
 */
async function ambPressed(page) {
  return page.evaluate(() => {
    const toggle = document.querySelector('[data-bs-amb-toggle]');
    if (toggle !== null) return toggle.getAttribute('aria-checked') === 'true' ? 'true' : 'false';
    const more = document.querySelector('[data-act="more"]');
    return more !== null && more.getAttribute('data-has') === '1' ? 'true' : 'false';
  });
}

/** The Ambience toggle in the window: visible?, state, real click point. */
async function ambToggle(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-bs-amb-toggle]');
    if (el === null) return { found: false };
    const rect = el.getBoundingClientRect();
    const visible = rect.width > 0 && rect.height > 0;
    const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const hit = document.elementFromPoint(point.x, point.y);
    return {
      found: true,
      visible,
      role: el.getAttribute('role'),
      checked: el.getAttribute('aria-checked'),
      name: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 120),
      point,
      hitSelf: hit !== null && (hit === el || el.contains(hit)),
    };
  });
}

/**
 * Web Audio observer: wraps the `AudioContext` constructor, records the `start`/`stop` calls of the audio
 * nodes and the context's `close`/`suspend` state. If the page has no `AudioContext`, `available:false`
 * (the caller turns it into a SKIP). A second call reuses the same observer.
 */
async function instrumentAudio(page) {
  return page.evaluate(() => {
    if (window.__u64Audio)
      return { ...window.__u64Audio, reused: true, available: window.__u64Audio.available };
    const Orig = window.AudioContext || window.webkitAudioContext || null;
    if (Orig === null || typeof Orig !== 'function') {
      window.__u64Audio = { available: false, tracked: [] };
      return { available: false, reused: false, tracked: [] };
    }
    const tracked = [];
    class Tracked extends Orig {
      constructor(...args) {
        super(...args);
        Object.defineProperty(this, '__u64', {
          value: { starts: 0, stops: 0, closed: false, suspended: false },
        });
        tracked.push(this);
      }
      close(...args) {
        this.__u64.closed = true;
        return super.close(...args);
      }
      suspend(...args) {
        this.__u64.suspended = true;
        return super.suspend(...args);
      }
    }
    for (const name of ['createBufferSource', 'createOscillator']) {
      const original = Orig.prototype[name];
      if (typeof original !== 'function') continue;
      Tracked.prototype[name] = function (...args) {
        const node = original.apply(this, args);
        const record = this.__u64;
        const start = typeof node.start === 'function' ? node.start.bind(node) : null;
        const stop = typeof node.stop === 'function' ? node.stop.bind(node) : null;
        if (start !== null) {
          node.start = (...callArgs) => {
            if (record) record.starts += 1;
            return start(...callArgs);
          };
        }
        if (stop !== null) {
          node.stop = (...callArgs) => {
            if (record) record.stops += 1;
            return stop(...callArgs);
          };
        }
        return node;
      };
    }
    window.AudioContext = Tracked;
    if (window.webkitAudioContext) window.webkitAudioContext = Tracked;
    window.__u64Audio = { available: true, tracked };
    return { available: true, reused: false, tracked };
  });
}

/** State of the recorded contexts (state + counters). */
async function audioState(page) {
  return page.evaluate(() =>
    (window.__u64Audio?.tracked ?? []).map((ctx, index) => ({
      index,
      state: ctx.state,
      ...(ctx.__u64 ?? { starts: 0, stops: 0, closed: false, suspended: false }),
    })),
  );
}

const audioRunning = (contexts) => contexts.some((entry) => entry.state === 'running');

/**
 * All step 64 claims. If `AudioContext` is not `running` it returns `skipped`; the caller produces a SKIP
 * record with `StepSkipError` (never a PASS).
 * @param {import('playwright-core').Page} page
 * @param {object | undefined} h
 */
export async function assert64(page, h) {
  void h;
  const claims = [];
  const requests = [];
  const onRequest = (request) => {
    try {
      requests.push(request.url());
    } catch {
      /* request object closed */
    }
  };
  page.on('request', onRequest);
  let screenshot = null;
  try {
    // The observer is installed on every entry path (the step body and the positive control use the same path).
    await instrumentAudio(page);
    let button = await ambButton(page);
    // The quiet toolbar may have retracted from the previous step's quiet: bring it back with a real mouse
    // movement, THEN measure the "is there a button" claim (a hidden toolbar must not give a false red).
    if (button.found === true && button.visible !== true) {
      await page.mouse.move(40, 40);
      await page.mouse.move(96, 48);
      await waitTrue(
        page,
        async () => {
          const next = await ambButton(page);
          return next.visible === true && next.hitSelf === true;
        },
        900,
        20,
      );
      button = await ambButton(page);
    }
    const controlOk = button.found === true && button.visible === true;
    claims.push({
      ok: controlOk,
      signature: controlOk ? signature('64', 'amb-control') : '64.no-amb-control',
      examined: { button },
    });
    if (!controlOk) return finish(claims, requests, null);

    // New default: if there is no setting, ambience is requested ON (`ready`) and the volume is LOW; the first
    // real user gesture starts the sound by itself. If earlier steps made a gesture the sound may already be
    // playing; in both cases the quiet default level is measured.
    const contextsBefore = await audioState(page);
    const chipBefore = await ambChip(page);
    // Earlier real gestures such as a card click may already have started the sound (the more button's `data-has`).
    const alreadyPlaying = audioRunning(contextsBefore) || chipBefore.moreHas === true;
    // It does not play by itself before the click; there is NO visible chip in the `ready` state.
    const readyBefore =
      alreadyPlaying || (button.pressed !== 'true' && chipBefore.visible !== true);

    // Panel: the first real click opens it (popover) and the first gesture starts the sound. The volume
    // slider is measured in the panel.
    if (button.hitSelf === true) await page.mouse.click(button.point.x, button.point.y);
    await sleep(page, 250);
    const panel = await ambPanel(page);
    const defaultStarted = audioRunning(await audioState(page));
    const defaultVolume =
      panel.volume === null || panel.volume === undefined ? null : Number(panel.volume.value);
    const quietDefault =
      defaultVolume !== null && Number.isFinite(defaultVolume) && defaultVolume <= 0.2;
    // `startedOnFirstGesture` is written to the evidence; it does not make the claim red on its own so the
    // step can still SKIP if there is no audio device (the absence of running is turned into a SKIP at the
    // audio gate below).
    const defaultReady = readyBefore && panel.open === true && quietDefault;
    claims.push({
      ok: defaultReady,
      signature: signature('64', 'amb-default-ready'),
      examined: {
        alreadyPlaying,
        pressedBefore: button.pressed,
        chipBefore,
        panelOpen: panel.open,
        startedOnFirstGesture: defaultStarted,
        volume: panel.volume,
        quietDefault,
      },
    });
    const pressedNow = await ambPressed(page);
    const volume = panel.volume;
    const sliderOk =
      panel.open === true &&
      volume !== null &&
      volume !== undefined &&
      (volume.role === 'slider' || (volume.tag === 'input' && volume.type === 'range'));
    claims.push({
      ok: sliderOk,
      signature: sliderOk ? signature('64', 'amb-slider') : signature('64', 'amb-slider'),
      examined: {
        panelOpen: panel.open,
        panelSelector: panel.panelSelector,
        volume,
        roleExplicit: volume === null || volume === undefined ? null : volume.role,
        nativeRange:
          volume !== null &&
          volume !== undefined &&
          volume.tag === 'input' &&
          volume.type === 'range',
      },
    });

    // Turning on: the first real gesture may already have started the sound (the toggle is on). If not, the
    // window's Ambience toggle (`role="switch"`) is turned on with a real click.
    let method = pressedNow === 'true' ? 'toggle' : null;
    if (method === null && panel.open) {
      const toggle = await ambToggle(page);
      if (toggle.found === true && toggle.hitSelf === true) {
        await page.mouse.click(toggle.point.x, toggle.point.y);
        method = 'switch';
      }
    }
    if (method === null && button.hitSelf === true) {
      await page.mouse.click(button.point.x, button.point.y);
      method = 'second-click';
    }
    const enabled = await waitTrue(page, async () => (await ambPressed(page)) === 'true', 2500);
    const afterEnable = { pressed: await ambPressed(page) };
    const chipAfter = await ambChip(page);
    const onOk = enabled && afterEnable.pressed === 'true' && chipAfter.visible === true;
    claims.push({
      ok: onOk,
      signature: onOk ? signature('64', 'amb-on') : signature('64', 'amb-on'),
      examined: { method, enabled, pressed: afterEnable.pressed, chip: chipAfter },
    });

    // External requests: must be 0 so far (measured while on; counted again after close/exit).
    const earlyExternal = externalCount(page, requests);
    const earlyOk = earlyExternal.count === 0;
    if (!earlyOk) {
      claims.push({
        ok: false,
        signature: signature('64', 'no-external'),
        examined: { stage: 'after-enable', ...earlyExternal },
      });
      return finish(claims, requests, screenshot);
    }

    // Is the sound really playing? (if not running, SKIP -- not a PASS.)
    let contexts = [];
    const running = await waitTrue(
      page,
      async () => {
        contexts = await audioState(page);
        return audioRunning(contexts);
      },
      AUDIO_RUNNING_MS,
      100,
    );
    if (!running) {
      const instrumentation = await audioInstrumentation(page);
      const base = finish(claims, requests, screenshot);
      // SKIP only if the PREVIOUS claims are green: a product bug is not hidden behind "no audio device".
      const earlierOk = claims.every((claim) => claim.ok === true);
      return {
        ...base,
        ok: false,
        skipped: earlierOk,
        signature: earlierOk ? null : base.signature,
        reason: earlierOk ? NO_AUDIO_REASON : 'audio not running and earlier claims failed',
        examined: {
          ...base.examined,
          audio: { running: false, contexts, instrumentation, earlierOk },
        },
      };
    }
    claims.push({
      ok: true,
      signature: signature('64', 'audio-running'),
      examined: { contexts },
    });
    if (h && typeof h.shot === 'function') {
      screenshot = await h.shot(page, '64-ambience-on');
    }

    // Turning off: the off control (or the button) -> aria-pressed false + chip hidden + sound stopped.
    const beforeStops = totalStops(contexts);
    const beforeOff = await ambButton(page);
    let off = await ambOffControl(page);
    let offMethod = null;
    if (off.found === true && off.hitSelf === true) {
      await page.mouse.click(off.point.x, off.point.y);
      offMethod = 'off-control';
    } else if (beforeOff.hitSelf === true) {
      await page.mouse.click(beforeOff.point.x, beforeOff.point.y);
      offMethod = 'toggle';
      await sleep(page, 250);
      if ((await ambPressed(page)) === 'true') {
        off = await ambOffControl(page);
        if (off.found === true && off.hitSelf === true) {
          await page.mouse.click(off.point.x, off.point.y);
          offMethod = 'off-control-after-toggle';
        }
      }
    }
    const pressedOff = await waitTrue(page, async () => (await ambPressed(page)) === 'false', 2500);
    const chipOff = await waitTrue(page, async () => (await ambChip(page)).visible !== true, 2500);
    let stopped = false;
    let offContexts = [];
    const offDeadline = Date.now() + AUDIO_STOP_MS;
    do {
      offContexts = await audioState(page).catch(() => []);
      stopped =
        offContexts.length > 0 &&
        (offContexts.some(
          (entry) => entry.closed || entry.suspended || entry.state !== 'running',
        ) ||
          totalStops(offContexts) > beforeStops);
      if (stopped) break;
      await sleep(page, 100);
    } while (Date.now() < offDeadline);
    const offOk = pressedOff && chipOff && stopped;
    claims.push({
      ok: offOk,
      signature: offOk ? signature('64', 'amb-off') : signature('64', 'amb-off'),
      examined: {
        offMethod,
        off,
        pressed: await ambPressed(page),
        pressedOff,
        chipOff,
        stopped,
        contexts: offContexts,
      },
    });

    // It must NOT stop when leaving the reader; this is measured while ambience is ON. Turn it on a second
    // time and verify `running`; the case "Off had already stopped it" does not count as evidence.
    // If the window is still open the more menu is NOT opened (ambButton would open the menu and cover the
    // top of the window; the toggle could not be clicked).
    let secondPanel = await ambPanel(page);
    let secondButton = { found: false, visible: false, hitSelf: false };
    if (!secondPanel.open) {
      secondButton = await ambButton(page);
      if (secondButton.found === true && secondButton.visible !== true) {
        // The quiet toolbar may have retracted while waiting for Off: bring it back with a real mouse movement.
        await page.mouse.move(40, 40);
        await page.mouse.move(96, 48);
        await waitTrue(
          page,
          async () => {
            const next = await ambButton(page);
            return next.visible === true && next.hitSelf === true;
          },
          900,
          20,
        );
        secondButton = await ambButton(page);
      }
    }
    let secondMethod = null;
    if (!secondPanel.open && secondButton.hitSelf === true) {
      await page.mouse.click(secondButton.point.x, secondButton.point.y);
      await sleep(page, 250);
      secondPanel = await ambPanel(page);
    }
    if (secondPanel.open) {
      const toggle = await ambToggle(page);
      if (toggle.found === true && toggle.checked === 'true') {
        secondMethod = 'already-on';
      } else if (toggle.found === true && toggle.hitSelf === true) {
        await page.mouse.click(toggle.point.x, toggle.point.y);
        secondMethod = 'switch';
      }
    }
    const secondOn = await waitTrue(page, async () => (await ambPressed(page)) === 'true', 2500);
    let onContexts = [];
    const secondRunning = await waitTrue(
      page,
      async () => {
        onContexts = await audioState(page);
        return audioRunning(onContexts);
      },
      AUDIO_RUNNING_MS,
      100,
    );
    const beforeLeaveStops = totalStops(onContexts);
    if ((await pickVisible(page, [BACK_CONTROL])) === null) {
      await page.mouse.move(40, 40);
      await page.mouse.move(96, 48);
      await waitTrue(page, async () => (await pickVisible(page, [BACK_CONTROL])) !== null, 900, 20);
    }
    const back = await realClick(page, BACK_CONTROL);
    const left = await waitTrue(
      page,
      () =>
        page
          .evaluate(() => {
            const view = new URLSearchParams(window.location.search).get('view');
            const amb = document.querySelector('[data-act="amb"]');
            const visible =
              amb !== null &&
              amb.getBoundingClientRect().width > 0 &&
              amb.getBoundingClientRect().height > 0 &&
              getComputedStyle(amb).visibility !== 'hidden' &&
              getComputedStyle(amb).display !== 'none' &&
              Number(getComputedStyle(amb).opacity) > 0.05;
            return view !== 'reader' && !visible;
          })
          .catch(() => false),
      8000,
    );
    // Ambience is a single APP-LEVEL controller (Reader uses `getAppAmbience()` and does not stop it on exit;
    // the Room > Workshop sound bar controls the same sound). Leaving the reader does NOT cut the sound: the
    // context is still `running`, there is no new stop call and no second context has been created. (The old
    // contract was "stops on exit"; it dates from when the reader built its own engine.)
    await sleep(page, 600);
    const leaveContexts = await audioState(page).catch(() => []);
    const leaveKeepsPlaying =
      leaveContexts.length === onContexts.length &&
      leaveContexts.length > 0 &&
      audioRunning(leaveContexts) &&
      totalStops(leaveContexts) === beforeLeaveStops;
    const leaveStopped = leaveKeepsPlaying;
    const leaveOk = secondOn && secondRunning && back.ok && left && leaveStopped;
    claims.push({
      ok: leaveOk,
      signature: signature('64', 'amb-leave'),
      examined: {
        secondMethod,
        secondPanelOpen: secondPanel.open,
        secondButton: {
          found: secondButton.found,
          visible: secondButton.visible,
          hitSelf: secondButton.hitSelf,
        },
        secondOn,
        secondRunning,
        back,
        left,
        leaveKeepsPlaying,
        contexts: leaveContexts,
        beforeLeaveStops,
      },
    });

    // 0 external requests: all URLs accumulated during the step.
    const external = externalCount(page, requests);
    const externalOk = external.count === 0;
    claims.push({
      ok: externalOk,
      signature: externalOk ? signature('64', 'no-external') : signature('64', 'no-external'),
      examined: { ...external, requests: requests.length },
    });
    return finish(claims, requests, screenshot);
  } catch (error) {
    claims.push(errorClaim(error));
    return finish(claims, requests, screenshot);
  } finally {
    page.off('request', onRequest);
  }
}

const totalStops = (contexts) =>
  contexts.reduce((sum, entry) => sum + (Number.isFinite(entry.stops) ? entry.stops : 0), 0);

async function audioInstrumentation(page) {
  return page.evaluate(() => ({
    available: window.__u64Audio?.available === true,
    tracked: (window.__u64Audio?.tracked ?? []).length,
  }));
}

/**
 * External request count: `INTERNAL_ORIGINS` in `pure.mjs` (tauri/ipc/bsasset.localhost) and the page's
 * own origin are allowed; NOT bare `localhost` (PDF transport uses `http://bsasset.localhost`).
 */
function externalCount(page, urls) {
  let origin = null;
  try {
    origin = new URL(page.url()).origin;
  } catch {
    origin = null;
  }
  const allowedOrigins = new Set(INTERNAL_ORIGINS);
  if (origin !== null && origin !== 'null' && /^https?:/i.test(origin)) allowedOrigins.add(origin);
  return countExternalRequests(urls, { allowedOrigins: [...allowedOrigins] });
}

function finish(claims, requests, screenshot) {
  const failed = claims.find((claim) => claim.ok !== true);
  return {
    ok: failed === undefined,
    signature: failed === undefined ? null : failed.signature,
    examined: {
      claims: claims.length,
      failing: failed === undefined ? null : failed.signature,
      requests: requests.length,
      details: claims.map((claim) => ({ signature: claim.signature, ok: claim.ok })),
      screenshot,
    },
    claims,
    screenshot,
  };
}

export default defineStep({
  id: '64',
  name: NAME,
  requires: { data: 'seeded', screen: 'reader' },
  leaves: { screen: 'library' },
  needs: 'exe',
  phase: 'U',
  since: 'U2',
  fixture: 'fixtures/u/64-amb.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      // The observer is installed BEFORE the click: so that all contexts the product creates are counted.
      const instrument = await instrumentAudio(page);
      result = await assert64(page, h);
      result.examined = {
        ...result.examined,
        instrument: {
          available: instrument.available === true,
          reused: instrument.reused === true,
          contexts: Array.isArray(instrument.tracked) ? instrument.tracked.length : 0,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    if (result.skipped === true) {
      throw new StepSkipError(NO_AUDIO_REASON);
    }
    const shot =
      typeof result.screenshot === 'string'
        ? result.screenshot
        : h && typeof h.shot === 'function'
          ? await h.shot(page, '64-ambience-ui')
          : null;
    return stepResult('64', NAME, result.ok, {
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

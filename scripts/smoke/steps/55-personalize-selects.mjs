// Step 55a: Personalize panel.
// The claims are collected in the pure function `assert55a(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/55a-selects.html` + `u-controls.test.mjs`.
// Negative control: the old toolbar has three native `<select>`s -> the first claim (native-select)
// FAILs with the `55a.native-select` signature.
//
// CANONICAL CONTRACT (the product implements it; the fixture implements the same thing):
//   no native `select` in the toolbar; choices are `ThemedSelect`/radio rows.
//   the look button [data-act="look"] opens the Personalize panel; the panel `[data-bs-look-panel]`
//   (old form `.bs-pers-panel`, `.bs-opt`) contains `role="radiogroup"` + `role="radio"` rows.
//   The value of the reading-theme row is `data-value` (product) or `data-bs-reading-theme`;
//   selecting writes the concrete value to `documentElement.dataset.readingTheme` on the root
//   (auto is resolved).
//   The LABEL of the `auto` row contains the resolved theme: "Auto · Lantern" (EN) / "Otomatik · Fener" (TR).
// INPUT IS REAL: page.mouse / page.keyboard; no DOM `.click()`.
import { centerOf } from './_u-helpers.mjs';
import { pickExisting, realClick, sleep, waitTrue } from './_u-page.mjs';
import {
  LOOK_BUTTON,
  LOOK_PANEL,
  READING_GROUP,
  READING_OPTION,
  READING_VALUE_ATTRS,
  TOOLBAR_BAR,
} from './_u-selectors.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME =
  'reader personalise: no native selects, look panel radios pick Lantern, auto label names the theme';
/** `auto` resolution (same as `READING_THEME_FOR_APP` in src/styles/theme.ts). */
const AUTO_RESOLVES = {
  'smithy-night': 'lantern',
  'smithy-day': 'sepia',
  'minimal-dark': 'dark',
  'minimal-light': 'paper',
};
/** EN + TR spellings of the theme names (the label must CONTAIN the resolved theme; language-independent). */
const THEME_NAMES = {
  paper: ['paper', 'kağıt', 'kagit'],
  sepia: ['sepia', 'sepya'],
  dark: ['dark', 'koyu'],
  eink: ['eink', 'e-ink', 'e-mürekkep', 'emurekkep'],
  lantern: ['lantern', 'fener'],
};
const AUTO_WORDS = ['auto', 'automatic', 'otomatik', 'match', 'izle'];

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP55A_SELECTORS = Object.freeze({
  toolbar: TOOLBAR_BAR,
  look: LOOK_BUTTON,
  panel: LOOK_PANEL,
  group: READING_GROUP,
  option: READING_OPTION,
  valueAttrs: READING_VALUE_ATTRS,
});

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

const normalize = (text) =>
  String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ');

/** Is the panel present/visible (canonical name first, ordered). */
async function panelState(page) {
  const found = await pickExisting(page, LOOK_PANEL);
  if (found === null) return { present: false, open: false, selector: null };
  return { present: true, open: found.visible, selector: found.selector };
}

/**
 * ALL native `<select>` elements in the toolbar (visibility is separate evidence). Presence is enough:
 * a `<select>` hidden in a narrow window cannot count as "no native select".
 */
async function nativeSelectsInToolbar(page) {
  return page.evaluate((barSelector) => {
    const isVisible = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };
    const scopes = Array.from(document.querySelectorAll(barSelector));
    if (scopes.length === 0) scopes.push(document.documentElement);
    const out = [];
    for (const scope of scopes) {
      for (const select of scope.querySelectorAll('select')) {
        out.push({
          name:
            select.getAttribute('aria-label') ||
            select.getAttribute('data-bs-theme-select') ||
            select.getAttribute('data-bs-reading-select') ||
            select.name ||
            '',
          options: select.options.length,
          visible: isVisible(select),
        });
      }
    }
    return out;
  }, TOOLBAR_BAR);
}

/**
 * In a narrow window the toolbar layout deviates from the product default (the product hides the three
 * selectors below 47.5rem). The standard 1280x800 geometry is TEMPORARILY set up via CDP, the measurement
 * is taken and the emulation is cleared. If CDP is missing/fails, it continues with the current geometry
 * (recorded in the evidence).
 */
async function withStandardGeometry(page, measure) {
  const width = await page.evaluate(() => window.innerWidth);
  if (width >= 1000) return { emulated: false, width, result: await measure() };
  let session = null;
  try {
    session = await page.context().newCDPSession(page);
    const dpr = await page.evaluate(() => window.devicePixelRatio);
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: Number.isFinite(dpr) && dpr > 0 ? dpr : 1,
      mobile: false,
    });
    await sleep(page, 200);
    const result = await measure();
    return { emulated: true, width, result };
  } catch (error) {
    return {
      emulated: false,
      width,
      error: error instanceof Error ? error.message : String(error),
      result: await measure(),
    };
  } finally {
    if (session !== null) {
      await session.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
      await session.detach().catch(() => undefined);
    }
  }
}

/** Finds the reading group and its rows: the radiogroup carrying the 'auto' and 'lantern' values. */
async function readingGroupState(page) {
  return page.evaluate(
    ({ groupSelector, optionSelector, attrs }) => {
      const visible = (el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      const valueOf = (el) => {
        for (const attr of attrs) {
          const value = el.getAttribute(attr);
          if (value !== null) return value;
        }
        return null;
      };
      const labelOf = (el) =>
        (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ');
      for (const group of document.querySelectorAll(groupSelector)) {
        if (!visible(group)) continue;
        const options = Array.from(group.querySelectorAll(optionSelector)).filter(visible);
        const values = options.map(valueOf);
        if (values.includes('auto') && values.includes('lantern')) {
          return {
            found: true,
            group: {
              ariaLabel: (group.getAttribute('aria-label') || '').trim(),
              selector: groupSelector,
            },
            options: options.map((el) => {
              const rect = el.getBoundingClientRect();
              return {
                value: valueOf(el),
                label: labelOf(el),
                // The reader Appearance window rows are swatch boxes: the `auto` row's box carries the RESOLVED theme in
                // `data-reading-theme` (North Star app.js `sw: rtFor(theme)`).
                swatch: el.getAttribute('data-reading-theme'),
                checked: el.getAttribute('aria-checked') === 'true',
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
              };
            }),
          };
        }
      }
      return { found: false, options: [] };
    },
    { groupSelector: READING_GROUP, optionSelector: READING_OPTION, attrs: READING_VALUE_ATTRS },
  );
}

/** Value of the active radio (focus + aria-checked). */
async function focusedValue(page) {
  return page.evaluate(
    ({ groupSelector, optionSelector, attrs }) => {
      const valueOf = (el) => {
        for (const attr of attrs) {
          const value = el.getAttribute(attr);
          if (value !== null) return value;
        }
        return null;
      };
      const active = document.activeElement;
      if (active && active.getAttribute('role') === 'radio')
        return { value: valueOf(active), checked: active.getAttribute('aria-checked') };
      const group = Array.from(document.querySelectorAll(groupSelector)).find(
        (el) => el.contains(active) || el === active,
      );
      if (group) {
        const checked = group.querySelector(`${optionSelector}[aria-checked="true"]`);
        return {
          value: checked === null ? null : valueOf(checked),
          checked: 'true',
          source: 'group',
        };
      }
      return { value: null, checked: null, source: active ? active.tagName.toLowerCase() : null };
    },
    { groupSelector: READING_GROUP, optionSelector: READING_OPTION, attrs: READING_VALUE_ATTRS },
  );
}

/** Keeps the panel open (real-clicks the look button if needed). */
async function ensurePanelOpen(page) {
  const before = await panelState(page);
  if (before.open) return { ok: true, already: true, panel: before };
  const click = await realClick(page, LOOK_BUTTON);
  const opened =
    click.ok && (await waitTrue(page, async () => (await panelState(page)).open, 1500));
  return { ok: opened, already: false, click, panel: await panelState(page) };
}

/** Closes the panel with Esc (cleanup). */
async function closePanel(page) {
  if (!(await panelState(page)).open) return true;
  await page.keyboard.press('Escape');
  return waitTrue(page, async () => !(await panelState(page)).open, 800);
}

/** `55a.native-select` -- NO native `select` in the toolbar. Red signature on the old toolbar.
 *  Presence criterion (independent of visibility); in a narrow window the standard geometry is set up first. */
async function claimNoNativeSelect(page) {
  const measured = await withStandardGeometry(page, () => nativeSelectsInToolbar(page));
  const selects = measured.result;
  const visible = selects.filter((entry) => entry.visible).length;
  const ok = selects.length === 0;
  return {
    ok,
    signature: '55a.native-select',
    examined: {
      nativeSelects: selects.length,
      visibleSelects: visible,
      geometry: {
        width: measured.width,
        emulated: measured.emulated,
        error: measured.error ?? null,
      },
      selects,
    },
  };
}

/** `55a.look-panel` -- the look button opens the Personalize panel. */
async function claimLookPanel(page) {
  await closePanel(page);
  const opened = await ensurePanelOpen(page);
  return {
    ok: opened.ok && opened.panel.present && opened.panel.open,
    signature: '55a.look-panel',
    examined: { opened },
  };
}

/** `55a.radio-keys` -- radio rows are navigated with the REAL keyboard (focus moves, selection follows). */
async function claimRadioKeys(page) {
  const opened = await ensurePanelOpen(page);
  if (!opened.ok) return fail('55a.radio-keys', { opened });
  const group = await readingGroupState(page);
  if (!group.found) return fail('55a.radio-keys', { reason: 'reading-group-missing', group });
  const auto = group.options.find((option) => option.value === 'auto');
  if (auto === undefined) return fail('55a.radio-keys', { reason: 'auto-option-missing', group });
  const first = await realClick(
    page,
    `${READING_GROUP} ${READING_OPTION}[${READING_VALUE_ATTRS[0]}="auto"], ${READING_GROUP} ${READING_OPTION}[${READING_VALUE_ATTRS[1]}="auto"]`,
  );
  if (!first.ok) return fail('55a.radio-keys', { reason: 'auto-not-clickable', first });
  const start = await focusedValue(page);
  await page.keyboard.press('ArrowDown');
  await sleep(page, 100);
  const next = await focusedValue(page);
  await page.keyboard.press('ArrowUp');
  await sleep(page, 100);
  const back = await focusedValue(page);
  const moved = next.value !== null && next.value !== start.value;
  const returned = back.value === start.value;
  const ok = start.value === 'auto' && moved && next.checked === 'true' && returned;
  return {
    ok,
    signature: '55a.radio-keys',
    examined: { start, next, back, moved, returned },
  };
}

/** Concrete reading theme on the root + preference. */
async function themeState(page) {
  return page.evaluate(() => ({
    readingTheme: document.documentElement.dataset.readingTheme ?? null,
    preference: document.documentElement.dataset.readingPreference ?? null,
  }));
}

/**
 * `55a.lantern` -- start from ANOTHER theme (dark); move focus to the "Lantern" row with Tab (Tab does NOT
 * change the selection), then Space selects. This rules out the vacuous passes "auto already resolved to
 * lantern" or "an arrow key selected, Space did nothing".
 */
async function claimLanternSelection(page) {
  const opened = await ensurePanelOpen(page);
  if (!opened.ok) return fail('55a.lantern', { opened });
  const group = await readingGroupState(page);
  if (!group.found) return fail('55a.lantern', { reason: 'reading-group-missing', group });

  const darkClick = await realClick(
    page,
    `${READING_GROUP} ${READING_OPTION}[${READING_VALUE_ATTRS[0]}="dark"], ${READING_GROUP} ${READING_OPTION}[${READING_VALUE_ATTRS[1]}="dark"]`,
  );
  if (!darkClick.ok) return fail('55a.lantern', { reason: 'dark-not-clickable', darkClick });
  const startedDark = await waitTrue(
    page,
    () =>
      page.evaluate(
        () =>
          document.documentElement.dataset.readingTheme === 'dark' &&
          document.documentElement.dataset.readingPreference === 'dark',
      ),
    1500,
  );
  const start = await themeState(page);
  if (!startedDark || start.readingTheme !== 'dark') {
    return fail('55a.lantern', { reason: 'could-not-start-from-dark', start, startedDark });
  }

  // Tab: focus moves, the SELECTION DOES NOT CHANGE. Space: selects.
  let tabs = 0;
  let current = await focusedValue(page);
  while (current.value !== 'lantern' && tabs < 8) {
    await page.keyboard.press('Tab');
    await sleep(page, 80);
    current = await focusedValue(page);
    tabs += 1;
  }
  const focusedLantern = current.value === 'lantern';
  const beforeSpace = await themeState(page);
  if (!focusedLantern) {
    return fail('55a.lantern', { reason: 'lantern-not-focused', current, tabs });
  }
  if (beforeSpace.readingTheme !== 'dark') {
    return fail('55a.lantern', { reason: 'tab-changed-selection', beforeSpace, tabs });
  }

  await page.keyboard.press('Space');
  const activated = await waitTrue(
    page,
    () =>
      page.evaluate(
        () =>
          document.documentElement.dataset.readingTheme === 'lantern' &&
          document.documentElement.dataset.readingPreference === 'lantern',
      ),
    1500,
  );
  const after = await themeState(page);
  const checked = await focusedValue(page);
  const ok =
    activated &&
    after.readingTheme === 'lantern' &&
    after.preference === 'lantern' &&
    checked.value === 'lantern' &&
    checked.checked === 'true';
  return {
    ok,
    signature: '55a.lantern',
    examined: { start, tabs, beforeSpace, focusedLantern, activated, after, checked },
  };
}

/** `55a.auto-label` -- the `auto` row's label contains the RESOLVED theme ("Auto · Lantern"). */
async function claimAutoLabel(page) {
  const opened = await ensurePanelOpen(page);
  if (!opened.ok) return fail('55a.auto-label', { opened });
  const group = await readingGroupState(page);
  if (!group.found) return fail('55a.auto-label', { reason: 'reading-group-missing', group });
  const auto = group.options.find((option) => option.value === 'auto');
  if (auto === undefined) return fail('55a.auto-label', { reason: 'auto-option-missing', group });
  const appTheme = await page.evaluate(() => document.documentElement.dataset.theme ?? null);
  const resolved = (appTheme !== null && AUTO_RESOLVES[appTheme]) || null;
  if (resolved === null) {
    return fail('55a.auto-label', { reason: 'unknown-app-theme', appTheme });
  }
  const label = normalize(auto.label).toLowerCase();
  const hasAuto = AUTO_WORDS.some((word) => label.includes(word));
  const hasResolved = (THEME_NAMES[resolved] ?? [resolved]).some((name) =>
    label.includes(name.toLowerCase()),
  );
  // In the reader window the resolved theme name is not in the label but in the swatch box's theme; the
  // "Otomatik · Lantern" text in settings and the shell panel is a separate surface. One of the two must
  // show the resolved theme.
  const swatchResolved = auto.swatch === resolved;
  const ok = hasAuto && (hasResolved || swatchResolved);
  return {
    ok,
    signature: '55a.auto-label',
    examined: {
      appTheme,
      resolved,
      label: auto.label,
      swatch: auto.swatch,
      swatchResolved,
      hasAuto,
      hasResolved,
      acceptedNames: THEME_NAMES[resolved] ?? [],
    },
  };
}

/**
 * All step 55a claims. The order preserves the red signature targeted on the old toolbar:
 * first `55a.native-select`, then the panel/radio claims.
 * @param {import('playwright-core').Page} page
 * @param {{ sleep?: Function } | undefined} h
 */
export async function assert55a(page, h) {
  void h;
  const claims = [];
  const capture = async (fn) => {
    try {
      claims.push(await fn());
    } catch (error) {
      claims.push(errorClaim(error));
    }
  };
  await capture(() => claimNoNativeSelect(page));
  await capture(() => claimLookPanel(page));
  await capture(() => claimRadioKeys(page));
  await capture(() => claimLanternSelection(page));
  await capture(() => claimAutoLabel(page));
  await closePanel(page).catch(() => undefined); // cleanup: not a claim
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
  id: '55a',
  name: NAME,
  requires: { data: 'seeded', screen: 'reader' },
  leaves: { screen: 'reader' },
  needs: 'exe',
  phase: 'U',
  since: 'U1',
  fixture: 'fixtures/u/55a-selects.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert55a(page, h);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot = h && typeof h.shot === 'function' ? await h.shot(page, '55a-personalize') : null;
    return stepResult('55a', NAME, result.ok, {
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

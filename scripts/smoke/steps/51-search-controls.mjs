// Step 51: the reader search bar controls.
// The claims are collected in the pure `assert51(page, h)` function; each claim returns `{ ok, signature, examined }`.
// Positive control: `scripts/smoke/fixtures/u/51-search.html` + `u-controls.test.mjs`.
// Negative control: on an older exe FAIL with the signature `51.close-blank` or `51.covers-header`.
// Input is real: page.mouse / page.keyboard; no DOM .click().
import { centerOf, visibleFraction } from './_u-helpers.mjs';
import { innerArea, realClick, sleep, typeInto, waitTrue } from './_u-page.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME = 'reader search bar: prev/next/close act and it never covers the page heading';
const BAR = '[data-bs-search-bar]';
const INPUT = '[data-bs-search-input]';
const COUNT = '[data-bs-search-count]';
const MAGNIFIER = '[data-act="search"]';
const CLOSE = '[data-bs-search-close]';
const CONTROLS = ['[data-bs-search-prev]', '[data-bs-search-next]', CLOSE];

async function isSearchOpen(page) {
  return page.evaluate((sel) => {
    const bar = document.querySelector(sel);
    if (!bar) return false;
    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(bar);
    return style.visibility !== 'hidden' && style.display !== 'none';
  }, BAR);
}

async function openSearch(page) {
  if (await isSearchOpen(page)) return { ok: true, already: true };
  const click = await realClick(page, MAGNIFIER);
  const ok = click.ok && (await waitTrue(page, () => isSearchOpen(page), 2000));
  return { ok, already: false, click };
}

async function closeSearch(page) {
  if (!(await isSearchOpen(page))) return true;
  const click = await realClick(page, CLOSE);
  return click.ok && (await waitTrue(page, async () => !(await isSearchOpen(page)), 1500));
}

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });

/** Magnifier -> "the" -> Enter: the search bar opens, the query is typed and the result counter appears.
 *  A match count > 0 is not required: the smoke corpus is Turkish and "the" may not occur at all;
 *  the claim measures that the search path works (the counter text is produced). */
async function claimSearchOpens(page) {
  if (!(await closeSearch(page))) {
    // If it cannot be closed the open path is not reliable either; try anyway.
  }
  const opened = await openSearch(page);
  if (!opened.ok) return fail('51.search-open', { opened });
  const typed = await typeInto(page, INPUT, 'the');
  await page.keyboard.press('Enter');
  const state = await (async () => {
    const end = Date.now() + 2500;
    let last = { open: false, value: '', text: '', hits: null };
    while (Date.now() < end) {
      last = await page.evaluate(
        ({ barSel, inputSel, countSel }) => {
          const bar = document.querySelector(barSel);
          const input = document.querySelector(inputSel);
          const count = document.querySelector(countSel);
          const text = count ? count.textContent.trim() : '';
          const numbers = (text.match(/\d+/g) ?? []).map(Number);
          const open = !!bar && bar.getBoundingClientRect().width > 0;
          return {
            open,
            value: input ? input.value : null,
            text,
            hits: numbers.length >= 2 ? numbers[1] : (numbers[0] ?? null),
          };
        },
        { barSel: BAR, inputSel: INPUT, countSel: COUNT },
      );
      if (last.open && last.text !== '') break;
      await sleep(page, 100);
    }
    return last;
  })();
  const ok = typed.ok && state.open && state.value === 'the' && state.text !== '';
  return { ok, signature: '51.search-open', examined: { typed, ...state } };
}

/** The INNER region of the back/forward/close buttons is visible in screen pixels (glyph + paint + hit). */
async function claimInnerAreasVisible(page) {
  const opened = await openSearch(page);
  if (!opened.ok) return fail('51.close-blank', { opened });
  const controls = [];
  for (const selector of CONTROLS) controls.push(await innerArea(page, selector));
  const ok = controls.length === CONTROLS.length && controls.every((entry) => entry.ok === true);
  return {
    ok,
    signature: '51.close-blank',
    examined: {
      controls: controls.map((entry) => ({
        selector: entry.selector,
        ok: entry.ok,
        reason: entry.reason ?? null,
        name: entry.name ?? null,
        inside: entry.inside ?? null,
        painted: entry.painted ?? null,
        hit: entry.hit ?? null,
      })),
    },
  };
}

/** The bar does not cover the page's header (<= 2% of the header area is under the bar). */
async function claimDoesNotCoverHeading(page) {
  const opened = await openSearch(page);
  if (!opened.ok) return fail('51.covers-header', { opened });
  const measured = await page.evaluate((barSel) => {
    const bar = document.querySelector(barSel);
    if (!bar) return { bar: null };
    const br = bar.getBoundingClientRect();
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };
    const view = document.querySelector('.bs-rd-view');
    let heading = view
      ? Array.from(view.querySelectorAll('h1, h2, h3, [data-bs-page-heading]')).find(
          (el) => visible(el) && el.textContent.trim() !== '',
        )
      : undefined;
    let source = 'heading';
    if (!heading) {
      heading = Array.from(document.querySelectorAll('.bs-text-layer span')).find(
        (el) => visible(el) && el.textContent.trim() !== '',
      );
      source = 'text-layer';
    }
    if (!heading)
      return { bar: { x: br.x, y: br.y, width: br.width, height: br.height }, heading: null };
    const hr = heading.getBoundingClientRect();
    const cx = hr.x + hr.width / 2;
    const cy = hr.y + hr.height / 2;
    const top = document.elementFromPoint(cx, cy);
    return {
      bar: { x: br.x, y: br.y, width: br.width, height: br.height },
      heading: { x: hr.x, y: hr.y, width: hr.width, height: hr.height },
      source,
      coveredByBarAtCenter: !!(top && (top === bar || bar.contains(top))),
      headingText: heading.textContent.trim().slice(0, 60),
    };
  }, BAR);
  if (measured.heading === undefined || measured.heading === null) {
    return fail('51.covers-header', { reason: 'no page heading found', measured });
  }
  const coveredFraction = visibleFraction([measured.heading], measured.bar);
  const ok = coveredFraction <= 0.02 && measured.coveredByBarAtCenter !== true;
  return {
    ok,
    signature: '51.covers-header',
    examined: { ...measured, coveredFraction, coveredCenter: centerOf(measured.heading) },
  };
}

/** A real click on close closes the search (Esc is not used). */
async function claimRealClickCloses(page) {
  const opened = await openSearch(page);
  if (!opened.ok) return fail('51.close-real', { opened });
  const click = await realClick(page, CLOSE);
  const closed = click.ok && (await waitTrue(page, async () => !(await isSearchOpen(page)), 1500));
  return { ok: closed, signature: '51.close-real', examined: { click, closed } };
}

/** The magnifier closes it with a second click (toggle). */
async function claimMagnifierToggles(page) {
  const closedFirst = await closeSearch(page);
  if (!closedFirst) return fail('51.magnifier-toggle', { reason: 'could not start closed' });
  const first = await realClick(page, MAGNIFIER);
  const opened = first.ok && (await waitTrue(page, () => isSearchOpen(page), 1500));
  if (!opened) return fail('51.magnifier-toggle', { first, opened });
  const second = await realClick(page, MAGNIFIER);
  const closed = second.ok && (await waitTrue(page, async () => !(await isSearchOpen(page)), 1500));
  return {
    ok: closed,
    signature: '51.magnifier-toggle',
    examined: { first, second, opened, closed },
  };
}

const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

/**
 * All the claims of step 51. The order preserves the targeted red signature on an older exe:
 * first open, then `51.close-blank`, then `51.covers-header`.
 * @param {import('playwright-core').Page} page
 * @param {{ sleep?: Function } | undefined} h runner helpers (the claims do not use them; for signature compatibility)
 */
export async function assert51(page, h) {
  void h;
  const claims = [];
  const capture = async (fn) => {
    try {
      claims.push(await fn());
    } catch (error) {
      claims.push(errorClaim(error));
    }
  };
  await capture(() => claimSearchOpens(page));
  await capture(() => claimInnerAreasVisible(page));
  await capture(() => claimDoesNotCoverHeading(page));
  await capture(() => claimRealClickCloses(page));
  await capture(() => claimMagnifierToggles(page));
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
  id: '51',
  name: NAME,
  requires: { data: 'seeded', screen: 'reader' },
  leaves: { screen: 'reader' },
  needs: 'exe',
  phase: 'U',
  since: 'U1',
  fixture: 'fixtures/u/51-search.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert51(page, h);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot =
      h && typeof h.shot === 'function' ? await h.shot(page, '51-search-controls') : null;
    return stepResult('51', NAME, result.ok, {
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

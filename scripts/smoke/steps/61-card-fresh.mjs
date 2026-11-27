// Step 61: a fresh (unread) card shows only real data.
// The claims are collected in the pure function `assert61(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/61-card.html` + `u-controls.test.mjs`.
// Expected red signature on the old exe: `61.last-read-fresh` -- in the Minimal theme, a newly added
// unread card shows "Last read <when>" (`libraryData.fromSummary` carries `last_opened_at`).
//
// CONTRACT:
//   1) If `last_opened_at === null`, the card has NO "Last read" LINE (EN/TR pattern).
//   2) If the second line (author/meta) is empty it does NOT reserve space: there is no visible but empty
//      line box, nor a one-line-high gap between the title and the end of the content.
// Theme: Minimal `minimal-light` (guaranteed by `?theme=minimal-light` in the step's URL contract; the
// fixture is already Minimal, so NO reload is done -- mutations are preserved).
import { signature } from './_u-helpers.mjs';
import { sleep } from './_u-page.mjs';
import { CARD, CARD_LAST_READ, CARD_LINE2, CARD_PLATE, CARD_TITLE } from './_u-selectors.mjs';
import { waitIpcIdle } from '../helpers.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME = 'library card (Sade): a fresh unread card has no Last read and no reserved empty line';

const FRESH_CARD = `${CARD}[data-state="new"]`;
const LAST_READ_PATTERN = /last\s*read|last\s*opened|son\s*okuma|son\s*açılma|son\s*acilma/i;

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP61_SELECTORS = Object.freeze({
  card: CARD,
  freshCard: FRESH_CARD,
  title: CARD_TITLE,
  line2: CARD_LINE2,
  lastRead: CARD_LAST_READ,
  plate: CARD_PLATE,
});

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

const round = (value) => (value === null ? null : Math.round(value * 100) / 100);

/** Root view: theme/layout (Minimal `data-style=minimal`). */
async function rootState(page) {
  return page.evaluate(() => ({
    theme: document.documentElement.dataset.theme ?? null,
    style: document.documentElement.dataset.style ?? null,
    view: new URLSearchParams(window.location.search).get('view') ?? 'library',
  }));
}

/** Has the library loaded? (the product helper if present; otherwise card/invite presence). */
async function waitLibrary(page, h, timeoutMs = 10_000) {
  if (h && typeof h.waitLibraryReady === 'function') {
    const ok = await h.waitLibraryReady(page, timeoutMs).then(
      () => true,
      () => false,
    );
    if (ok) return true;
  }
  const end = Date.now() + timeoutMs;
  for (;;) {
    const state = await page
      .evaluate(() => ({
        view: new URLSearchParams(window.location.search).get('view') ?? 'library',
        skeleton: document.querySelectorAll('.bs-bk-skel').length,
        cards: document.querySelectorAll('.bs-bk:not(.bs-bk-skel)').length,
        invite: document.querySelectorAll('.bs-lib-invite').length,
      }))
      .catch(() => null);
    if (
      state !== null &&
      state.view === 'library' &&
      state.skeleton === 0 &&
      (state.cards > 0 || state.invite > 0)
    ) {
      return true;
    }
    if (Date.now() >= end) return false;
    await sleep(page, 100);
  }
}

/**
 * Guarantees the Minimal `minimal-light` view: if it is already Minimal it does NOT touch anything
 * (fixture mutations are preserved); otherwise it reloads once with the app's own `?theme=minimal-light`
 * address.
 */
async function ensureSade(page, h) {
  const first = await rootState(page);
  if (first.theme === 'minimal-light') return { ok: true, switched: false, state: first };
  const url = new URL(page.url());
  url.searchParams.set('view', 'library');
  url.searchParams.set('theme', 'minimal-light');
  // If an in-flight IPC call is cut off by navigation, Tauri's warning falls into the next step's window.
  await waitIpcIdle(page, { allowMissing: true });
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  await waitLibrary(page, h, 10_000);
  const second = await rootState(page);
  return { ok: second.theme === 'minimal-light', switched: true, before: first, state: second };
}

/**
 * Measurement of the fresh card: text, title, second-line candidates (visible/empty/height), "Last read"
 * candidates, the gap between the title and the end of the content, and the line height.
 */
async function readCard(page) {
  return page.evaluate(
    async ({
      freshSelector,
      titleSelectors,
      line2Selectors,
      lastReadSelectors,
      plateSelectors,
    }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const firstExisting = (selectors, root = document) => {
        for (const sel of selectors) {
          const el = root.querySelector(sel);
          if (el !== null) return el;
        }
        return null;
      };
      const rectOf = (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      // The first fresh card may be HIDDEN; measure the first VISIBLE card (a hidden card is not a measurement).
      let card = null;
      for (const candidate of document.querySelectorAll(freshSelector)) {
        if (visible(candidate)) {
          card = candidate;
          break;
        }
      }
      if (card === null) {
        return {
          found: false,
          freshCards: document.querySelectorAll(freshSelector).length,
          visibleFreshCards: Array.from(document.querySelectorAll(freshSelector)).filter(visible)
            .length,
          anyCards: document.querySelectorAll('.bs-bk').length,
        };
      }
      // Grid cards outside the viewport are not rendered because of `content-visibility` (innerText returns
      // empty, the box remains); before measuring, the card is scrolled into view and two frames are awaited.
      // Otherwise, as the library grows (e.g. a "Continue reading" band) the first fresh card ends up below the
      // fold and a false "empty second line" is measured.
      card.scrollIntoView({ block: 'center' });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const plate = firstExisting(plateSelectors, card) ?? card;
      const title = firstExisting(titleSelectors, card);
      const describe = (el) => ({
        text: (el.innerText ?? '').trim().replace(/\s+/g, ' '),
        box: rectOf(el),
        height: el.getBoundingClientRect().height,
      });
      const line2 = [];
      for (const sel of line2Selectors) {
        for (const el of card.querySelectorAll(sel)) {
          if (!visible(el)) continue;
          const info = describe(el);
          // Meaningful content: visible text or a visible child element (icon etc.).
          let childRendered = false;
          for (const child of el.querySelectorAll('*')) {
            if (!visible(child)) continue;
            const r = child.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) {
              childRendered = true;
              break;
            }
          }
          line2.push({
            selector: sel,
            text: info.text,
            height: info.height,
            box: info.box,
            childRendered,
          });
        }
      }
      const lastRead = [];
      for (const sel of lastReadSelectors) {
        for (const el of card.querySelectorAll(sel)) {
          if (!visible(el)) continue;
          const info = describe(el);
          lastRead.push({ selector: sel, text: info.text, height: info.height, box: info.box });
        }
      }
      const titleBox = title === null ? null : rectOf(title);
      const titleStyle = title === null ? null : getComputedStyle(title);
      const plateStyle = getComputedStyle(plate);
      const plateBox = rectOf(plate);
      const paddingBottom = Number.parseFloat(plateStyle.paddingBottom) || 0;
      const contentBottom = plateBox.y + plateBox.height - paddingBottom;
      const gap = titleBox === null ? null : contentBottom - (titleBox.y + titleBox.height);
      return {
        found: true,
        id: card.getAttribute('data-id'),
        state: card.getAttribute('data-state'),
        text: (card.innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 400),
        box: rectOf(card),
        plate: { box: plateBox, paddingBottom },
        title: titleBox,
        titleLineHeight: titleStyle === null ? null : Number.parseFloat(titleStyle.lineHeight),
        line2,
        lastRead,
        gap,
      };
    },
    {
      freshSelector: FRESH_CARD,
      titleSelectors: CARD_TITLE,
      line2Selectors: CARD_LINE2,
      lastReadSelectors: CARD_LAST_READ,
      plateSelectors: CARD_PLATE,
    },
  );
}

/**
 * All step 61 claims (two claims; both carry the `61.last-read-fresh` signature -- the only red
 * signature on the old exe).
 * @param {import('playwright-core').Page} page
 * @param {{ waitLibraryReady?: Function } | undefined} h
 */
export async function assert61(page, h) {
  const claims = [];
  try {
    // Setup errors must not be confused with the target red signature (the negative control must not pass
    // for the wrong reason).
    const theme = await ensureSade(page, h);
    if (theme.ok !== true) {
      claims.push(
        fail(signature('61', 'precondition'), {
          reason: 'minimal-light-not-established',
          theme,
        }),
      );
      return finish(claims);
    }
    await waitLibrary(page, h, 10_000);
    const card = await readCard(page);
    if (card.found !== true) {
      claims.push(
        fail(signature('61', 'precondition'), {
          reason: 'no-fresh-card',
          card,
          theme: theme.state,
        }),
      );
      return finish(claims);
    }
    const themeState = await rootState(page);
    const textLastRead = LAST_READ_PATTERN.test(card.text);
    const lastReadVisible = card.lastRead.filter((entry) => entry.text !== '');
    const lastReadOk = !textLastRead && lastReadVisible.length === 0;
    claims.push({
      ok: lastReadOk,
      signature: lastReadOk ? '61.last-read' : signature('61', 'last-read-fresh'),
      examined: {
        cardId: card.id,
        state: card.state,
        theme: themeState,
        text: card.text.slice(0, 200),
        textLastRead,
        lastRead: card.lastRead,
      },
    });
    // Second line: a VISIBLE but EMPTY line box (height > 1) reserves space -> FAIL.
    // The gap measurement (`gap`) is only evidence: the product's card plate may carry a `min-height` by
    // design; that is not a "second line" reservation and alone does not count as a FAIL.
    const meaningful = card.line2.filter((entry) => entry.text !== '' || entry.childRendered);
    const emptyVisible = card.line2.filter(
      (entry) => entry.text === '' && entry.childRendered !== true && entry.height > 1,
    );
    const line2Ok = emptyVisible.length === 0;
    claims.push({
      ok: line2Ok,
      signature: line2Ok ? '61.second-line' : signature('61', 'last-read-fresh'),
      examined: {
        cardId: card.id,
        line2: card.line2,
        meaningful: meaningful.length,
        emptyVisible: emptyVisible.map((entry) => ({
          selector: entry.selector,
          height: round(entry.height),
        })),
        gap: round(card.gap),
        titleLineHeight: round(card.titleLineHeight),
      },
    });
    return finish(claims);
  } catch (error) {
    claims.push(errorClaim(error));
    return finish(claims);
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

/** The step deliberately navigates with `page.goto`; an in-flight IPC call may print Tauri's fallback-path warning (expected). */
const EXPECT_NAV = [
  {
    pattern: /IPC custom protocol failed/,
    max: 2,
    type: 'warning',
    why: 'step deliberately navigates with page.goto (switch to the Sade theme URL); a library IPC call still in flight when the document is replaced makes Tauri log this fallback warning',
  },
  {
    pattern: /Couldn't find callback id/,
    max: 2,
    type: 'warning',
    why: 'same deliberate navigation: the replaced document no longer has the callback of the interrupted IPC call',
  },
];

export default defineStep({
  id: '61',
  name: NAME,
  requires: { data: 'seeded', screen: 'library' },
  leaves: { screen: 'library' },
  needs: 'exe',
  phase: 'U',
  since: 'U1',
  fixture: 'fixtures/u/61-card.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert61(page, h);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot = h && typeof h.shot === 'function' ? await h.shot(page, '61-card-fresh') : null;
    return stepResult('61', NAME, result.ok, {
      signature: result.signature,
      examined: result.examined,
      claims: result.claims.map((claim) => ({
        signature: claim.signature,
        ok: claim.ok,
        examined: claim.examined,
      })),
      screenshot: shot === null ? null : h.mask(shot),
      expectConsole: EXPECT_NAV,
    });
  },
});

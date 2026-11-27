// Step 59: the sidebar is complete and honest.
// The claims are collected in the pure function `assert59(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/59-sidebar.html` + `u-controls.test.mjs`.
// Target red signatures: `59.placeholder-reachable` (an old address not in the menu stays on a
// placeholder if it is not redirected), `59.decor-overlap-clones` (lamp/overflow at 8 items) and
// `59.dev-wording`.
//
// CONTRACT (product after the placeholder screens were replaced):
//   1) EVERY real item in the sidebar is clickable and opens its own screen; there is no placeholder
//      (`.bs-todo`). An old view address not in the menu (`?view=highlights`) redirects to a real
//      screen; if it does not redirect, a placeholder/empty screen is a FAIL.
//   2) No development wording (`dev-wording.json`) in the visible text.
//   3) With 8 VISIBLE items (the product menu has 8; a shorter fixture is CLONED up to the target --
//      the harness clones the DOM, it is NOT a product hook) the HTML does NOT overflow
//      (`documentElement.scrollHeight <= innerHeight + 1` and `body.scrollWidth <= innerWidth + 1`),
//      a list that does not fit scrolls INSIDE itself (`overflow-y: auto|scroll`; the last item is
//      reachable by scrolling) and the lamp neither covers nor hides any item.
//      Gate decision: a list that does not fit scrolls inside itself; the real invariants are that the
//      html does not overflow and that the decoration does not overlap (matrix unreachable-overflow).
//      Geometry: win1200, fhd125, mid720 (CDP viewport emulation; NOT window resizing).
// INPUT IS REAL: item click with page.mouse; URL navigation IS the address contract itself (hidden view
// address), so `page.goto` is used. No DOM `.click()`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { intersectionArea, signature } from './_u-helpers.mjs';
import { pickVisible, realClick, realClickPoint, sleep, withViewport } from './_u-page.mjs';
import {
  NAV_DECOR,
  NAV_ITEM_LINK,
  NAV_LIST,
  PLACEHOLDER,
  SCREEN_CONTENT,
  SIDEBAR,
} from './_u-selectors.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';
import { devWording } from '../matrix-rules.mjs';

const NAME =
  'sidebar: every real item opens its screen, legacy view URLs redirect, no dev wording, 8 visible items scroll in place without html overflow or decor overlap';

const here = path.dirname(fileURLToPath(import.meta.url));
/** Wording dictionary: single source `scripts/smoke/dev-wording.json` (same as the matrix rule). */
const PHRASES = JSON.parse(fs.readFileSync(path.join(here, '..', 'dev-wording.json'), 'utf8'));
/**
 * Old addresses not in the menu. The product now has real screens for collections/notes/bookmarks/stats;
 * `highlights` is a legacy alias that redirects to Notes. The menu has only Room and Notebook;
 * stats/workshop (Room) and notes/bookmarks/notebook (Notebook) are tab addresses and open their own
 * screen as before. Passes if the address opens its own screen or redirects to ANOTHER real screen;
 * FAILs if it stays on a placeholder.
 */
const HIDDEN_VIEWS = [
  'collections',
  'notes',
  'bookmarks',
  'highlights',
  'stats',
  'workshop',
  'notebook',
];
/** Geometry set (EMULATED via CDP; the real window/scale does not change). */
const GEOMETRIES = [
  { id: 'win1200', width: 1200, height: 800, dsf: 1.25 },
  { id: 'fhd125', width: 1536, height: 864, dsf: 1.25 },
  { id: 'mid720', width: 1280, height: 720, dsf: 1 },
];
/** Maximum number of items to clone (the future full menu). */
const CLONE_TARGET = 8;

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP59_SELECTORS = Object.freeze({
  sidebar: SIDEBAR,
  list: NAV_LIST,
  item: NAV_ITEM_LINK,
  decor: NAV_DECOR,
  placeholder: PLACEHOLDER,
  screen: SCREEN_CONTENT,
});

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

/** Current `view` query parameter ('library' if absent). */
async function currentView(page) {
  return page.evaluate(() => new URLSearchParams(window.location.search).get('view') ?? 'library');
}

/** Sidebar: container, list, visible items (box + center + hit). */
async function navState(page) {
  return page.evaluate(
    ({ sidebarSelectors, listSelectors, decorSelectors }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const firstExisting = (selectors) => {
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (el !== null) return { el, sel };
        }
        return { el: null, sel: null };
      };
      const rectOf = (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      const sidebar = firstExisting(sidebarSelectors);
      const list = firstExisting(listSelectors);
      if (list.el === null) return { found: false, selectors: listSelectors };
      const items = Array.from(list.el.querySelectorAll(':scope > li > a')).filter(visible);
      const decor = firstExisting(decorSelectors);
      const sidebarBox = sidebar.el !== null && visible(sidebar.el) ? rectOf(sidebar.el) : null;
      return {
        found: true,
        listSelector: list.sel,
        list: {
          box: rectOf(list.el),
          scrollHeight: list.el.scrollHeight,
          clientHeight: list.el.clientHeight,
        },
        sidebar:
          sidebarBox === null
            ? null
            : {
                box: sidebarBox,
                dataDecor: sidebar.el.getAttribute('data-decor'),
                selector: sidebar.sel,
              },
        decor:
          decor.el === null || !visible(decor.el)
            ? null
            : { box: rectOf(decor.el), selector: decor.sel },
        items: items.map((anchor, index) => {
          const box = rectOf(anchor);
          const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          const hit = document.elementFromPoint(point.x, point.y);
          const href = anchor.getAttribute('href');
          let view = null;
          try {
            view = new URL(href ?? '', window.location.href).searchParams.get('view');
          } catch {
            view = null;
          }
          return {
            index,
            dataNav: anchor.getAttribute('data-nav'),
            view,
            label: (anchor.getAttribute('aria-label') || anchor.textContent || '')
              .trim()
              .replace(/\s+/g, ' '),
            box,
            point,
            hitSelf: hit !== null && (hit === anchor || anchor.contains(hit)),
          };
        }),
      };
    },
    { sidebarSelectors: SIDEBAR, listSelectors: NAV_LIST, decorSelectors: NAV_DECOR },
  );
}

/** Screen state: URL view, placeholder marker, visible content length. */
async function screenState(page) {
  return page.evaluate(
    ({ placeholderSelectors, screenSelectors }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const placeholder = placeholderSelectors.some((sel) =>
        Array.from(document.querySelectorAll(sel)).some(visible),
      );
      let root = null;
      for (const sel of screenSelectors) {
        const el = document.querySelector(sel);
        if (visible(el)) {
          root = el;
          break;
        }
      }
      const text = root === null ? '' : (root.innerText ?? '').trim();
      return {
        view: new URLSearchParams(window.location.search).get('view') ?? 'library',
        placeholder,
        textLen: text.length,
        text: text.slice(0, 160),
      };
    },
    { placeholderSelectors: PLACEHOLDER, screenSelectors: SCREEN_CONTENT },
  );
}

/**
 * Visible text nodes + title/placeholder/aria-label of visible controls (same scope as the
 * `dev-wording` collector; hidden elements do not count).
 */
async function collectTexts(page) {
  return page.evaluate(() => {
    const hiddenOf = (el) => {
      let node = el;
      while (node !== null && node.nodeType === 1) {
        const style = getComputedStyle(node);
        if (style.visibility === 'hidden' || style.display === 'none') return true;
        node = node.parentElement;
      }
      return false;
    };
    const labelOf = (el) => {
      if (el === null) return 'node';
      const tag = el.tagName.toLowerCase();
      const cls =
        typeof el.className === 'string' && el.className !== ''
          ? `.${el.className.split(/\s+/)[0]}`
          : '';
      const nav = el.getAttribute('data-nav');
      return nav === null ? `${tag}${cls}` : `${tag}[data-nav="${nav}"]`;
    };
    const texts = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (
      let node = walker.nextNode();
      node !== null && texts.length < 2000;
      node = walker.nextNode()
    ) {
      const text = (node.nodeValue ?? '').trim();
      const parent = node.parentElement;
      if (text === '' || parent === null) continue;
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(parent.tagName)) continue;
      if (parent.getClientRects().length === 0 || hiddenOf(parent)) continue;
      texts.push({ selector: labelOf(parent), text: text.slice(0, 160) });
    }
    for (const el of document.querySelectorAll('[title], [placeholder], [aria-label]')) {
      if (hiddenOf(el) || el.getClientRects().length === 0) continue;
      for (const attr of ['title', 'placeholder', 'aria-label']) {
        const value = el.getAttribute(attr);
        if (value !== null && value.trim() !== '' && texts.length < 2200) {
          texts.push({ selector: `${labelOf(el)}@${attr}`, text: value.slice(0, 160) });
        }
      }
    }
    return texts;
  });
}

/** Polls until the screen content is visible (or the placeholder marker appears). */
async function waitScreen(page, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs;
  let last = null;
  for (;;) {
    last = await screenState(page).catch(() => null);
    if (last !== null && (last.placeholder === true || last.textLen >= 3)) return last;
    if (Date.now() >= end) return last;
    await sleep(page, 100);
  }
}

/** Polls until the `view` parameter reaches the target. */
async function waitView(page, view, timeoutMs = 1600) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if ((await currentView(page).catch(() => null)) === view) return true;
    if (Date.now() >= end) return false;
    await sleep(page, 80);
  }
}

/** Returns to the Library screen with REAL input (Back link -> menu item -> address fallback). */
async function ensureLibrary(page, h) {
  if ((await currentView(page).catch(() => null)) === 'library') return true;
  const back = await pickVisible(page, ['[data-bs-library]']);
  if (back !== null) {
    const clicked = await realClick(page, back.selector);
    if (clicked.ok && (await waitView(page, 'library'))) return true;
  }
  const nav = await navState(page);
  const libraryItem = nav.found ? nav.items.find((item) => item.view === 'library') : undefined;
  if (libraryItem !== undefined) {
    const clicked = await realClickPoint(page, libraryItem.point, NAV_ITEM_LINK);
    if (clicked.ok && (await waitView(page, 'library'))) return true;
  }
  const placeholderBack = await pickVisible(page, [
    '.bs-todo a[href*="view=library"]',
    'a[href*="view=library"]',
  ]);
  if (placeholderBack !== null) {
    const clicked = await realClick(page, placeholderBack.selector);
    if (clicked.ok && (await waitView(page, 'library'))) return true;
  }
  // Last resort: address fallback (cleanup only; the clickability claim was measured above).
  try {
    const url = new URL(page.url());
    url.searchParams.set('view', 'library');
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    await sleep(page, 200);
    if (h && typeof h.waitLibraryReady === 'function') {
      await h.waitLibraryReady(page, 8000).catch(() => undefined);
    }
  } catch {
    return false;
  }
  return (await currentView(page).catch(() => null)) === 'library';
}

/** Has the library loaded? (the product helper if present; otherwise view + screen text). */
async function waitLibrary(page, h, timeoutMs = 8000) {
  if (h && typeof h.waitLibraryReady === 'function') {
    const ok = await h.waitLibraryReady(page, timeoutMs).then(
      () => true,
      () => false,
    );
    if (ok) return true;
  }
  const end = Date.now() + timeoutMs;
  for (;;) {
    const view = await currentView(page).catch(() => null);
    const screen = await screenState(page).catch(() => null);
    if (view === 'library' && screen !== null && screen.textLen > 0) return true;
    if (Date.now() >= end) return false;
    await sleep(page, 100);
  }
}

/**
 * Claim 1: every real menu item is clickable and opens its own screen; no placeholder screen.
 * On the old exe, Notes/Collections etc. open `.bs-todo` -> `59.placeholder-reachable`.
 */
async function claimItems(page, h, texts) {
  const nav = await navState(page);
  if (nav.found !== true || nav.items.length === 0) {
    // A setup failure must not be confused with the target red signature (the negative control must not
    // pass for the wrong reason).
    return fail('error:selector', {
      reason: 'no-sidebar-items',
      nav,
    });
  }
  const clicks = [];
  for (const item of nav.items) {
    if (!(await ensureLibrary(page, h))) {
      return fail('error:claim', {
        reason: 'cannot-return-to-library',
        item,
        clicks,
      });
    }
    const fresh = await navState(page);
    const target =
      fresh.found === true
        ? (fresh.items.find((entry) => item.dataNav !== null && entry.dataNav === item.dataNav) ??
          fresh.items[item.index])
        : undefined;
    if (target === undefined || target.hitSelf !== true || target.view === null) {
      return fail(signature('59', 'item-unreachable'), {
        reason: 'item-not-clickable',
        item,
        target: target ?? null,
        clicks,
      });
    }
    const clicked = await realClickPoint(page, target.point, NAV_ITEM_LINK);
    if (!clicked.ok) {
      return fail(signature('59', 'item-unreachable'), {
        reason: 'click-rejected',
        item,
        clicked,
        clicks,
      });
    }
    const reached = await waitView(page, target.view);
    const screen = reached ? await waitScreen(page) : await screenState(page).catch(() => null);
    texts.push(...(await collectTexts(page).catch(() => [])));
    const entry = {
      dataNav: target.dataNav,
      label: target.label,
      view: target.view,
      reached,
      screen,
      ok:
        reached &&
        screen !== null &&
        screen.view === target.view &&
        !screen.placeholder &&
        screen.textLen >= 3,
    };
    clicks.push(entry);
    if (!entry.ok) {
      // If the screen did not open: "item unreachable"; if it opened but is a placeholder/empty: the target
      // signature.
      return fail(
        reached ? signature('59', 'placeholder-reachable') : signature('59', 'item-unreachable'),
        {
          reason: reached ? 'placeholder-or-empty-screen' : 'view-not-reached',
          item: entry,
          clicks,
        },
      );
    }
  }
  return {
    ok: true,
    signature: '59.items',
    examined: { items: nav.items.length, clicks },
  };
}

/**
 * Claim 2: old addresses not in the menu are honest. The product now has REAL screens for
 * Notes/Bookmarks/Collections/Stats; the `highlights` legacy alias redirects to Notes. So the
 * acceptance is: passes if the address opens ITS OWN screen or redirects to ANOTHER real screen (not a
 * placeholder, has text). Because the address contract itself is under test, navigation is done with
 * `page.goto`.
 */
async function claimHiddenUrls(page, h, texts) {
  const results = [];
  for (const view of HIDDEN_VIEWS) {
    const url = new URL(page.url());
    url.searchParams.set('view', view);
    let navigationError = null;
    try {
      await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 15_000 });
      // The screen may be its own view or a redirect to the library: both count as "has content"; a
      // placeholder/empty screen stays a FAIL.
      await sleep(page, 500);
      await waitScreen(page, 4000);
    } catch (error) {
      navigationError = error instanceof Error ? error.message : String(error);
    }
    const current = await currentView(page).catch(() => null);
    const screen = await screenState(page).catch(() => null);
    texts.push(...(await collectTexts(page).catch(() => [])));
    const reachedOwn =
      current === view && screen !== null && screen.placeholder !== true && screen.textLen >= 3;
    const redirected =
      current !== view && screen !== null && screen.placeholder !== true && screen.textLen >= 3;
    const ok = navigationError === null && (reachedOwn || redirected);
    results.push({
      hiddenView: view,
      current,
      ok,
      reachedOwn,
      redirected,
      screen,
      navigationError,
    });
    if (!ok) {
      return fail(signature('59', 'placeholder-reachable'), {
        reason: 'view-neither-opened-nor-redirected',
        result: results[results.length - 1],
        results,
      });
    }
  }
  return { ok: true, signature: '59.hidden-urls', examined: { results } };
}

/** Claim 3: no development wording in the visible text (0 findings); 0 texts is NEVER a PASS. */
async function claimDevWording(texts) {
  const seen = new Set();
  const unique = [];
  for (const entry of texts) {
    const key = `${entry.selector}\u0000${entry.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }
  const out = devWording(unique, PHRASES);
  const ok = out.examined > 0 && out.findings.length === 0;
  return {
    ok,
    signature: ok ? '59.dev-wording' : signature('59', 'dev-wording'),
    examined: {
      texts: out.examined,
      findings: out.findings.map((finding) => ({
        selector: finding.selector,
        detail: finding.detail,
      })),
      reason: ok ? null : out.examined === 0 ? 'no-visible-text' : 'development-phrase',
    },
  };
}

/** Pads the clone up to 8 items (harness technique; clones are marked `data-bs-clone`). */
async function cloneNavList(page) {
  return page.evaluate(
    ({ listSelectors, target }) => {
      const visible = (el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      let list = null;
      for (const sel of listSelectors) {
        const candidate = document.querySelector(sel);
        if (candidate !== null) {
          list = candidate;
          break;
        }
      }
      if (list === null) return { ok: false, reason: 'no-navlist' };
      let items = Array.from(list.querySelectorAll(':scope > li'));
      if (items.length === 0) return { ok: false, reason: 'no-items' };
      const last = items[items.length - 1];
      let added = 0;
      while (items.length < target) {
        const clone = last.cloneNode(true);
        clone.setAttribute('data-bs-clone', '1');
        list.appendChild(clone);
        items = Array.from(list.querySelectorAll(':scope > li'));
        added += 1;
      }
      return { ok: true, added, count: items.length, itemCount: items.filter(visible).length };
    },
    { listSelectors: NAV_LIST, target: CLONE_TARGET },
  );
}

/** Removes the clones (the product DOM stays clean). */
async function removeClones(page) {
  await page.evaluate((listSelectors) => {
    for (const sel of listSelectors) {
      const list = document.querySelector(sel);
      if (list === null) continue;
      for (const clone of list.querySelectorAll(':scope > li[data-bs-clone="1"]')) {
        clone.remove();
      }
      return;
    }
  }, NAV_LIST);
}

/** Measurement: list fit, item boxes, lamp box and center hits. */
async function measureSidebar(page) {
  return page.evaluate(
    ({ listSelectors, decorSelectors, sidebarSelectors }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const firstExisting = (selectors) => {
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (el !== null) return { el, sel };
        }
        return { el: null, sel: null };
      };
      const rectOf = (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      const list = firstExisting(listSelectors);
      if (list.el === null) return { found: false };
      const items = Array.from(list.el.querySelectorAll(':scope > li > a')).filter(visible);
      const decor = firstExisting(decorSelectors);
      const sidebar = firstExisting(sidebarSelectors);
      // Gate decision: the real invariant is that the HTML does not overflow. A list that does not fit scrolls
      // inside itself (this is NOT overflow); decoration overlap is measured separately (matrix
      // unreachable-overflow).
      const doc = document.documentElement;
      const htmlOverflow =
        doc.scrollHeight > window.innerHeight + 1 ||
        document.body.scrollWidth > window.innerWidth + 1;
      return {
        found: true,
        htmlOverflow,
        list: {
          scrollHeight: list.el.scrollHeight,
          clientHeight: list.el.clientHeight,
          overflowY: getComputedStyle(list.el).overflowY,
        },
        sidebar: sidebar.el === null ? null : { dataDecor: sidebar.el.getAttribute('data-decor') },
        decor:
          decor.el === null
            ? null
            : {
                visible: visible(decor.el),
                box: rectOf(decor.el),
                pointerEvents: getComputedStyle(decor.el).pointerEvents,
              },
        items: items.map((anchor) => {
          const box = rectOf(anchor);
          const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          const hit = document.elementFromPoint(point.x, point.y);
          return {
            label: (anchor.getAttribute('aria-label') || anchor.textContent || '')
              .trim()
              .replace(/\s+/g, ' '),
            clone: anchor.closest('li')?.getAttribute('data-bs-clone') === '1',
            box,
            hitSelf: hit !== null && (hit === anchor || anchor.contains(hit)),
          };
        }),
      };
    },
    { listSelectors: NAV_LIST, decorSelectors: NAV_DECOR, sidebarSelectors: SIDEBAR },
  );
}

/**
 * Can a list that does not fit REALLY scroll? The list is scrolled to its end (DOM `scrollTop`;
 * measurement, not input), then it checks whether the last item is fully visible and its center is
 * hit; the scroll is undone. Since `overflow-y: hidden` boxes can be scrolled programmatically, this
 * measurement is NOT enough on its own; scrollability is also checked via `overflowY: auto|scroll`
 * (`navlistScrollable`).
 */
async function probeNavlistReach(page) {
  return page.evaluate((listSelectors) => {
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };
    let list = null;
    for (const sel of listSelectors) {
      const candidate = document.querySelector(sel);
      if (candidate !== null) {
        list = candidate;
        break;
      }
    }
    if (list === null) return { ok: false, reason: 'no-navlist' };
    const anchors = Array.from(list.querySelectorAll(':scope > li > a')).filter(visible);
    if (anchors.length === 0) return { ok: false, reason: 'no-items' };
    const last = anchors[anchors.length - 1];
    const before = list.scrollTop;
    try {
      list.scrollTop = list.scrollHeight;
      const listRect = list.getBoundingClientRect();
      const box = last.getBoundingClientRect();
      const fullyVisible =
        box.width > 0 &&
        box.height > 0 &&
        box.top >= listRect.top - 1 &&
        box.bottom <= listRect.bottom + 1;
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const hit = document.elementFromPoint(point.x, point.y);
      const hitSelf = hit !== null && (hit === last || last.contains(hit));
      return {
        ok: fullyVisible && hitSelf,
        label: (last.getAttribute('aria-label') || last.textContent || '')
          .trim()
          .replace(/\s+/g, ' '),
        scrollTop: list.scrollTop,
        maxScrollTop: Math.max(0, list.scrollHeight - list.clientHeight),
        fullyVisible,
        hitSelf,
        reason: fullyVisible ? (hitSelf ? null : 'last-item-not-hit') : 'last-item-clipped',
      };
    } finally {
      list.scrollTop = before;
    }
  }, NAV_LIST);
}

/**
 * Claim 4: when cloned to 8 items the HTML does not overflow, a list that does not fit scrolls INSIDE
 * itself (the last item is reached) and the lamp neither covers nor hides any item. Geometries are
 * EMULATED via CDP (not window resizing); in each sub-case the clones are added, measured, removed and
 * the viewport is restored.
 */
async function claimClones(page, h) {
  const cases = [];
  for (const geometry of GEOMETRIES) {
    const run = await withViewport(page, geometry, async () => {
      // SETUP errors do NOT turn into a product red: they carry a separate `setup` tag.
      if (!(await ensureLibrary(page, h))) {
        return { ok: false, setup: true, reason: 'not-on-library' };
      }
      const clone = await cloneNavList(page);
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done(null))),
          ),
      );
      await sleep(page, 180);
      let measured = null;
      let navlistReach = null;
      try {
        measured = await measureSidebar(page);
        if (measured !== null && measured.found === true) {
          const overflows = measured.list.scrollHeight > measured.list.clientHeight + 1;
          // If the list fits there is no scrolling: reachability is already measured by the center hit.
          navlistReach = overflows
            ? await probeNavlistReach(page)
            : { ok: true, skipped: 'no-overflow' };
        }
      } finally {
        await removeClones(page);
        await page.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done(null))),
            ),
        );
      }
      if (clone.ok !== true || measured === null || measured.found !== true) {
        return { ok: false, setup: true, reason: 'clone-or-measure-failed', clone, measured };
      }
      // Gate decision: a list that does not fit scrolls inside itself; the real invariants are that html does
      // not overflow and that decoration does not overlap (matrix unreachable-overflow). `overflow-y: hidden`
      // clips the content and makes it unreachable by keyboard -> the scrollability requirement.
      const overflows = measured.list.scrollHeight > measured.list.clientHeight + 1;
      const scrollable = measured.list.overflowY === 'auto' || measured.list.overflowY === 'scroll';
      const navlistScrollable = overflows !== true || scrollable;
      const navlistScrolls = {
        scrollHeight: measured.list.scrollHeight,
        clientHeight: measured.list.clientHeight,
      };
      const htmlOverflow = measured.htmlOverflow === true;
      const decor =
        measured.decor === null || measured.decor.visible !== true
          ? { hidden: true, overlaps: [], box: null }
          : {
              hidden: false,
              box: measured.decor.box,
              overlaps: measured.items
                .filter((item) => intersectionArea(item.box, measured.decor.box) > 1)
                .map((item) => item.label),
            };
      const hitFailures = measured.items
        .filter((item) => item.hitSelf !== true)
        .map((item) => item.label);
      const cloned = measured.items.filter((item) => item.clone === true);
      const clonedHitFailures = cloned
        .filter((item) => item.hitSelf !== true)
        .map((item) => item.label);
      const dataDecor = measured.sidebar?.dataDecor ?? null;
      // 8 `li` are not enough -- 8 VISIBLE items are required. The product menu is now 8; on a fixture below
      // the target, clones are added and the clones must be clickable (0 clones is a valid state).
      const initialItems = clone.count - clone.added;
      const expectedAdded = Math.max(0, CLONE_TARGET - initialItems);
      const itemsOk =
        measured.items.length === CLONE_TARGET &&
        clone.itemCount === CLONE_TARGET &&
        clone.added === expectedAdded &&
        clonedHitFailures.length === 0;
      // Even when the lamp is hidden no item may be covered by anything else; when the lamp is on, there must
      // also be no geometric overlap. (8 usable items.)
      const ok =
        itemsOk &&
        htmlOverflow !== true &&
        navlistScrollable === true &&
        navlistReach !== null &&
        navlistReach.ok === true &&
        hitFailures.length === 0 &&
        (decor.hidden || decor.overlaps.length === 0);
      return {
        ok,
        clone,
        itemsOk,
        navlistScrolls,
        htmlOverflow,
        navlistScrollable,
        navlistReach,
        overflowY: measured.list.overflowY,
        dataDecor,
        decor,
        hitFailures,
        cloned: cloned.length,
        clonedHitFailures,
        items: measured.items.length,
      };
    });
    const entry =
      run.ok !== true
        ? {
            geometry: geometry.id,
            emulated: run.emulated === true,
            phase: run.phase ?? 'emulate',
            setup: true,
            ok: false,
            reason: run.error ?? 'viewport-emulation-failed',
            restoreError: run.restoreError ?? null,
          }
        : run.result?.setup === true || typeof run.restoreError === 'string'
          ? {
              geometry: geometry.id,
              emulated: run.emulated === true,
              phase: run.phase ?? 'measure',
              setup: true,
              ok: false,
              reason: run.result?.reason ?? 'restore-failed',
              result: run.result,
              restoreError: run.restoreError ?? null,
            }
          : { geometry: geometry.id, emulated: true, ...run.result };
    cases.push(entry);
    if (entry.setup === true) break;
    if (entry.ok !== true) break;
  }
  const setupFailure = cases.find((entry) => entry.setup === true || entry.emulated !== true);
  if (setupFailure !== undefined) {
    // If the measurement could not be taken: the setup signature, NOT the target signature.
    return fail(signature('59', 'precondition'), {
      reason: 'setup-or-emulation-failed',
      failure: setupFailure,
      geometries: cases.length,
      cases,
    });
  }
  const failed = cases.find((entry) => entry.ok !== true);
  const ok = failed === undefined && cases.length === GEOMETRIES.length;
  return {
    ok,
    signature: ok ? '59.decor-clones' : signature('59', 'decor-overlap-clones'),
    examined: { geometries: cases.length, cases },
  };
}

/**
 * Clone-only claim (negative test): a setup failure yields `59.precondition`, NEVER the product red
 * `59.decor-overlap-clones`. Not a product hook; `u-controls.test.mjs` calls it directly.
 * @param {import('playwright-core').Page} page
 * @param {{ waitLibraryReady?: Function } | undefined} h
 */
export async function assert59Clones(page, h) {
  const claim = await claimClones(page, h).catch(errorClaim);
  return {
    ok: claim.ok === true,
    signature: claim.ok === true ? null : claim.signature,
    examined: claim.examined,
    claims: [claim],
  };
}

function finish(claims, failed) {
  return {
    ok: failed.ok === true,
    signature: failed.ok === true ? null : failed.signature,
    examined: {
      claims: claims.length,
      failing: failed.ok === true ? null : failed.signature,
      details: claims.map((claim) => ({ signature: claim.signature, ok: claim.ok })),
    },
    claims,
  };
}

/**
 * All step 59 claims. The order preserves the target signature on the old exe: item/placeholder first,
 * then the hidden address, then dev-wording, then the cloned lamp/overflow. Stops at the first failure
 * (the evidence is enough).
 * @param {import('playwright-core').Page} page
 * @param {{ waitLibraryReady?: Function } | undefined} h
 */
export async function assert59(page, h) {
  const texts = [];
  const claims = [];
  const run = async (fn) => {
    try {
      return await fn();
    } catch (error) {
      return errorClaim(error);
    }
  };
  // After a failed claim TRY to return to the library: so later steps do not stay on a placeholder screen
  // (if cleanup fails the result is still FAIL; this is not a pass).
  const bail = async (claim) => {
    await ensureLibrary(page, h).catch(() => undefined);
    return finish(claims, claim);
  };
  const items = await run(() => claimItems(page, h, texts));
  claims.push(items);
  if (items.ok !== true) return bail(items);
  const hidden = await run(() => claimHiddenUrls(page, h, texts));
  claims.push(hidden);
  if (hidden.ok !== true) return bail(hidden);
  texts.push(...(await collectTexts(page).catch(() => [])));
  const wording = await run(() => claimDevWording(texts));
  claims.push(wording);
  if (wording.ok !== true) return bail(wording);
  const clones = await run(() => claimClones(page, h));
  claims.push(clones);
  return finish(claims, clones);
}

/** The step deliberately navigates with `page.goto`; an in-flight IPC call may print Tauri's fallback-path warning (expected). */
const EXPECT_NAV = [
  {
    pattern: /IPC custom protocol failed/,
    max: 10,
    type: 'warning',
    why: 'step deliberately navigates with page.goto (legacy view URL redirects); a library IPC call still in flight when the document is replaced makes Tauri log this fallback warning',
  },
  {
    pattern: /Couldn't find callback id/,
    max: 10,
    type: 'warning',
    why: 'same deliberate navigation: the replaced document no longer has the callback of the interrupted IPC call',
  },
];

export default defineStep({
  id: '59',
  name: NAME,
  requires: { data: 'seeded', screen: 'library' },
  leaves: { screen: 'library' },
  needs: 'exe',
  phase: 'U',
  since: 'U1',
  fixture: 'fixtures/u/59-sidebar.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert59(page, h);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot = h && typeof h.shot === 'function' ? await h.shot(page, '59-sidebar') : null;
    return stepResult('59', NAME, result.ok, {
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

// Step 53: reader toolbar parity (current product).
//
// The product toolbar is: Search · Highlight · Note · Panel · Appearance ·
// Fullscreen · More. The old `rt` (reading theme) and `zin`/`zout`
// (+/- zoom) buttons were REMOVED; the zoom percentage is driven by `ZoomControl` (ThemedSelect)
// and by keyboard/Ctrl+wheel. So the old `ns-reader-controls.json`
// inventory (rt/zin/zout/amb/focus) is NOT used in this step; the parity set is the current
// product controls. The More menu is an overflow container: when present, its menu must not be empty.
//
// The step runs only on the real exe (`needs: 'exe'`); it has no fixture (the old
// fixture was removed together with the old inventory).
import { signature } from './_u-helpers.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME =
  'reader toolbar parity: current controls present, no legacy/unknown acts, icon names and back title';

const EXPECTED = Object.freeze(['search', 'highlight', 'note', 'panel', 'look', 'full']);
const MORE = 'more';

const fail = (signature, examined) => ({ ok: false, signature, examined });

/** `data-act` ids of the visible toolbar controls and the More button. */
async function readToolbar(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!(el instanceof HTMLElement)) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };
    const bar = document.querySelector('.bs-rd-bar');
    if (bar === null) return { bar: false, acts: [], more: false, iconOnly: [], back: null };
    const items = Array.from(bar.querySelectorAll('[data-act], [data-bs-library]')).filter(visible);
    const acts = [
      ...new Set(
        items.map((el) => el.getAttribute('data-act')).filter((id) => typeof id === 'string'),
      ),
    ];
    const hasVisibleText = (el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if ((node.nodeValue ?? '').trim() === '') continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if (Array.from(range.getClientRects()).some((r) => r.width > 0 && r.height > 0)) {
          return true;
        }
      }
      return false;
    };
    const iconOnly = items
      .filter((el) => !hasVisibleText(el))
      .map((el) => ({
        act: el.getAttribute('data-act'),
        name: (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim(),
      }));
    const back = bar.querySelector('[data-bs-library]');
    return {
      bar: true,
      acts,
      more: items.some((el) => el.getAttribute('data-act') === 'more'),
      iconOnly,
      back:
        back === null
          ? null
          : {
              name: (back.getAttribute('aria-label') || '').trim(),
              title: (back.getAttribute('title') || '').trim(),
            },
    };
  });
}

/** Opens the More menu with a real click; visible item count and the `data-id` set. */
async function moreMenuCount(page) {
  const more = page.locator('[data-act="more"]').first();
  if ((await more.count()) === 0) return null;
  try {
    await more.click({ timeout: 4000 });
  } catch {
    return { opened: false, items: 0, ids: [] };
  }
  const opened = await page
    .waitForFunction(
      () => {
        const button = document.querySelector('[data-act="more"]');
        const id = button?.getAttribute('aria-controls') ?? null;
        const menu = id === null ? null : document.getElementById(id);
        return menu !== null && !menu.hidden;
      },
      null,
      { timeout: 1500 },
    )
    .then(
      () => true,
      () => false,
    );
  const state = opened
    ? await page.evaluate(() => {
        const button = document.querySelector('[data-act="more"]');
        const id = button?.getAttribute('aria-controls') ?? null;
        const menu = id === null ? null : document.getElementById(id);
        if (menu === null) return { items: 0, ids: [] };
        const nodes = Array.from(menu.querySelectorAll('[role="menuitem"], button')).filter(
          (el) => {
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          },
        );
        return {
          items: nodes.length,
          ids: nodes
            .map((el) => el.getAttribute('data-id') ?? el.getAttribute('data-act'))
            .filter((value) => typeof value === 'string' && value !== ''),
        };
      })
    : { items: 0, ids: [] };
  await page.keyboard.press('Escape').catch(() => undefined);
  return { opened, ...state };
}

/**
 * Step 53 claims. The current product PASSes; an old inventory/missing control is red with
 * `53.parity-missing:<id>`.
 * @param {import('playwright-core').Page} page
 */
export async function assert53(page) {
  const state = await readToolbar(page);
  if (state.bar !== true) return fail('error:selector', { reason: 'no-toolbar', state });
  const more = state.more ? await moreMenuCount(page) : null;
  if (more !== null && more.opened === false) {
    return fail('53.more-not-openable', { state, more });
  }
  if (more !== null && more.items === 0) {
    return fail('53.empty-more', { state, more });
  }
  // In a narrow layout a product control moves into the More menu: parity set = bar ∪ menu.
  const menuActs = (more?.ids ?? []).filter((id) => EXPECTED.includes(id));
  const acts = [...new Set([...state.acts, ...menuActs])];
  const missing = EXPECTED.filter((id) => !acts.includes(id));
  const allowed = new Set([...EXPECTED, MORE]);
  const extra = state.acts.filter((id) => !allowed.has(id));
  if (missing.length > 0) {
    return fail(signature('53', 'parity-missing', missing), { state, more, acts, missing, extra });
  }
  if (extra.length > 0) {
    return fail(signature('53', 'parity-extra', extra), { state, more, acts, missing, extra });
  }
  const unnamed = state.iconOnly.filter((entry) => entry.name === '');
  if (unnamed.length > 0) {
    return fail('53.icon-inner:unnamed', { state, unnamed });
  }
  if (state.back === null) return fail('error:selector', { reason: 'no-back', state });
  if (state.back.name === '' && state.back.title === '') {
    return fail(signature('53', 'icon-only-title', ['back']), { state });
  }
  return { ok: true, signature: null, examined: { acts, more, back: state.back } };
}

export default defineStep({
  id: '53',
  name: NAME,
  requires: { data: 'seeded', screen: 'reader' },
  leaves: { screen: 'reader' },
  needs: 'exe',
  phase: 'U',
  since: 'U1',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert53(page);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message } };
    }
    const shot = h && typeof h.shot === 'function' ? await h.shot(page, '53-toolbar-parity') : null;
    return stepResult('53', NAME, result.ok, {
      signature: result.signature,
      examined: result.examined,
      screenshot: shot === null ? null : h.mask(shot),
    });
  },
});

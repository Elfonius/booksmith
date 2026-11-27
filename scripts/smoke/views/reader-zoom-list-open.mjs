// Matrix view: the zoom preset list (ThemedSelect) open, the selected item identifiable.
// Rules: selected-distinct, native-select, rect-overlap. `since` the second package: unmeasured in the first package, not a finding.
// The product has no zoom control/list today: the state cannot be established, the run does not FAIL.
import { defineView } from '../view-registry.mjs';
import {
  clickAt,
  notEstablished,
  openReader,
  settleHover,
  waitFor,
  waitVisible,
} from './_state.mjs';

export default defineView({
  id: 'reader-zoom-list-open',
  nsQuery: 'view=reader',
  data: 'seeded',
  geometries: 'all',
  async prepare(ctx) {
    if (!(await openReader(ctx))) {
      notEstablished(ctx, 'reader did not reach a readable first page');
      return;
    }
    const trigger = await ctx.page.evaluate(() => {
      const bar = document.querySelector('.bs-rd-bar');
      return bar !== null && bar.querySelector('[aria-haspopup="listbox"]') !== null;
    });
    if (!trigger) {
      notEstablished(
        ctx,
        'the reader has no zoom preset (ThemedSelect) trigger yet (UR4/US6, since U2)',
      );
      return;
    }
    // Is there a listbox on the page BEFORE the click? (it is verified that the portaled ThemedSelect was "opened by the trigger")
    const before = await ctx.page.evaluate(
      () => document.querySelectorAll('[role="listbox"]').length,
    );
    await clickAt(ctx.page, '.bs-rd-bar [aria-haspopup="listbox"]');
    // First the trigger's aria-controls target. If absent it may be a portaled ThemedSelect: a page-wide
    // listbox is accepted only if it did not exist BEFORE the click (i.e. the trigger opened it), is visible and is the ONLY one;
    // an unrelated list does not match. The list may be portaled late: polled for 3 s.
    const controls = await ctx.page.evaluate(() => {
      const trigger = document.querySelector('.bs-rd-bar [aria-haspopup="listbox"]');
      if (trigger === null) return null;
      const value = trigger.getAttribute('aria-controls');
      return value !== null && value !== '' ? `#${CSS.escape(value)}` : '';
    });
    let listSelector = null;
    if (controls !== null && controls !== '') {
      if (await waitVisible(ctx.page, controls, 3000)) listSelector = controls;
    } else if (before === 0) {
      listSelector = await waitFor(
        ctx.page,
        () => {
          const lists = Array.from(document.querySelectorAll('[role="listbox"]')).filter((el) => {
            const rect = el.getBoundingClientRect();
            return (
              rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden'
            );
          });
          return lists.length === 1 ? '[role="listbox"]' : null;
        },
        { timeoutMs: 3000, label: 'zoom listbox' },
      );
    }
    if (listSelector === null) {
      notEstablished(ctx, 'the zoom preset trigger opened no listbox');
      return;
    }
    const option = ctx.page.locator(`${listSelector} [role="option"]`).nth(2);
    await option.scrollIntoViewIfNeeded().catch(() => undefined);
    const box = await option.boundingBox().catch(() => null);
    if (box === null) {
      // If there is no third item the state "list open, mouse on the third item" cannot be established; it does not continue silently.
      notEstablished(ctx, 'the zoom preset listbox has fewer than three options');
      return;
    }
    const px = box.x + box.width / 2;
    const py = box.y + box.height / 2;
    await ctx.page.mouse.move(px, py);
    await settleHover(ctx.page, { x: px, y: py });
    await ctx.page
      .evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      )
      .catch(() => undefined);
    ctx.keepPointer = true;
  },
});

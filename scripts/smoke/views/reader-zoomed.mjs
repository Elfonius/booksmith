// Matrix view: zoom 200%, the page scrolled. Rules: rect-overlap, blank-control.
// Zoom is selected from the preset list in the toolbar.
import { defineView } from '../view-registry.mjs';
import {
  clickAt,
  markProgressDirty,
  notEstablished,
  openReader,
  sleep,
  waitFor,
  waitVisible,
} from './_state.mjs';

export default defineView({
  id: 'reader-zoomed',
  nsQuery: 'view=reader',
  data: 'seeded',
  async prepare(ctx) {
    if (!(await openReader(ctx))) {
      notEstablished(ctx, 'reader did not reach a readable first page');
      return;
    }
    // The zoom control is the preset list in the toolbar (`#bs-rd-zoom-preset`, ThemedSelect): opened with a real
    // click, the "200%" option is selected and the product's `data-bs-zoom` marker is verified (the old `data-act="zin"`
    // buttons are now only in the View dialog; a stale expectation counted 24 cells as unmeasurable with "no zoom control").
    const hasZoom = await ctx.page.evaluate(
      () => document.querySelector('.bs-rd-bar #bs-rd-zoom-preset') !== null,
    );
    if (!hasZoom) {
      notEstablished(ctx, 'the reader toolbar has no zoom preset control (#bs-rd-zoom-preset)');
      return;
    }
    let zoomed = false;
    if (await clickAt(ctx.page, '.bs-rd-bar #bs-rd-zoom-preset')) {
      if (await waitVisible(ctx.page, '[role="listbox"] [role="option"]', 3000)) {
        const picked = await ctx.page.evaluate(() => {
          const option = Array.from(
            document.querySelectorAll('[role="listbox"] [role="option"]'),
          ).find((node) => (node.textContent ?? '').replace(/\s+/g, '').match(/^(%200|200%)$/));
          if (option === undefined) return false;
          // At 200% on screen (720 css px) the list is taller than the window: the option is scrolled into the visible area.
          option.scrollIntoView({ block: 'nearest' });
          const rect = option.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        });
        if (picked) {
          await ctx.page.mouse.move(picked.x, picked.y);
          await ctx.page.mouse.click(picked.x, picked.y);
          zoomed =
            (await waitFor(
              ctx.page,
              () => {
                // The preset percent is relative to actual size (the 200% option may correspond to a ~157% multiplier on a small screen): the state
                // counts as established when the page zooms to at least 1.5x its "fit" scale (`data-bs-zoom` = multiplier x 100) or when the readout
                // says 200%.
                const factor = Number(document.documentElement.dataset.bsZoom);
                const label = (
                  document.querySelector('#bs-rd-zoom-preset')?.textContent ?? ''
                ).replace(/\s+/g, '');
                return (Number.isFinite(factor) && factor >= 150) || /^(%200|200%)$/.test(label);
              },
              {
                timeoutMs: 4000,
                label: 'zoom 200',
              },
            )) !== null;
        }
      }
    }
    if (!zoomed) {
      notEstablished(ctx, 'the zoom preset exists but a 200% state could not be confirmed');
      return;
    }
    // The scroll is recorded to the product as reading progress: the next reader open first resets the position.
    markProgressDirty();
    await ctx.page.mouse.wheel(0, 240);
    await sleep(200);
  },
});

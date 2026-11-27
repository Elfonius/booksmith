// Matrix view: no selection, the bar visible; a real click probe (probeClicks).
// Rules: click-has-effect, inert-hint, icon-size, icon-only-has-title, toolbar-parity.
import { defineView } from '../view-registry.mjs';
import { notEstablished, openReader } from './_state.mjs';

export default defineView({
  id: 'reader-no-selection',
  nsQuery: 'view=reader',
  data: 'seeded',
  geometries: 'all',
  probeClicks: true,
  async prepare(ctx) {
    if (!(await openReader(ctx))) {
      notEstablished(ctx, 'reader did not reach a readable first page');
      return;
    }
    // State: no selection. A new page is already without a selection; if a leftover selection exists it is collapsed with a REAL click
    // (a single click in the middle of the page instead of deleting it with the DOM API) and the result is verified.
    const selected = await ctx.page.evaluate(() => {
      const selection = window.getSelection();
      return selection !== null && !selection.isCollapsed;
    });
    if (selected) {
      const size = ctx.page.viewportSize() ?? { width: 1280, height: 720 };
      await ctx.page.mouse.click(Math.round(size.width / 2), Math.round(size.height / 2));
      const collapsed = await ctx.page.evaluate(() => {
        const selection = window.getSelection();
        return selection === null || selection.isCollapsed;
      });
      if (!collapsed) {
        notEstablished(
          ctx,
          'a text selection is still active (a real click could not collapse it)',
        );
      }
    }
  },
});

// Matrix view: the sidebar is COMPLETED to 8 items (harness DOM cloning; not a product hook).
// The future maximum menu: since the lamp decision depends on the measured height, cloning triggers the ResizeObserver
// and the product mechanism is really tested. Rules: unreachable-overflow, rect-overlap, art-squash.
import { defineView } from '../view-registry.mjs';
import { notEstablished } from './_state.mjs';

export default defineView({
  id: 'sidebar-all-8',
  nsQuery: 'view=library',
  data: 'seeded',
  geometries: 'all',
  async prepare(ctx) {
    await ctx.goto('view=library');
    await ctx.h.waitLibraryReady(ctx.page);
    const count = await ctx.page
      .evaluate(async () => {
        const list = document.querySelector('.bs-navlist');
        if (list === null) return 0;
        // With ':scope > li' only direct menu items (sub lists are not cloned).
        let items = Array.from(list.querySelectorAll(':scope > li'));
        if (items.length === 0) return 0;
        const last = items[items.length - 1];
        while (items.length < 8) {
          list.appendChild(last.cloneNode(true));
          items = Array.from(list.querySelectorAll(':scope > li'));
        }
        // One animation frame: so that the ResizeObserver/RO-based lamp decision really runs.
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        return list.querySelectorAll(':scope > li').length;
      })
      .catch(() => 0);
    if (count < 8) {
      notEstablished(ctx, `the sidebar list could not be completed to 8 items (${count})`);
    }
  },
});

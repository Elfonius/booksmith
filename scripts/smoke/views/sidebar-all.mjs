// Matrix view: the real sidebar items. Rules: unreachable-overflow, rect-overlap.
import { defineView } from '../view-registry.mjs';
import { notEstablished } from './_state.mjs';

export default defineView({
  id: 'sidebar-all',
  nsQuery: 'view=library',
  data: 'seeded',
  geometries: 'all',
  async prepare(ctx) {
    await ctx.goto('view=library');
    await ctx.h.waitLibraryReady(ctx.page);
    try {
      await ctx.page.locator('.bs-navlist').first().waitFor({ state: 'attached', timeout: 5000 });
    } catch {
      notEstablished(ctx, 'the sidebar navigation list (.bs-navlist) is not rendered');
    }
  },
});

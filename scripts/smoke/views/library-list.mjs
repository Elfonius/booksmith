// The library `list` view (12 synthetic books). The mode is established with `?mode=list` (it does not write to the persistent preference).
import { defineView } from '../view-registry.mjs';

export default defineView({
  id: 'library-list',
  nsQuery: 'view=library',
  data: 'seeded',
  async prepare(ctx) {
    await ctx.goto('view=library&mode=list');
    await ctx.h.waitLibraryReady(ctx.page);
    await ctx.page
      .locator('.bs-lib[data-mode="list"]')
      .first()
      .waitFor({ state: 'attached', timeout: 10_000 });
  },
});

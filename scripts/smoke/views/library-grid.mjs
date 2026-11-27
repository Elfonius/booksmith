// The library `grid` view (12 synthetic books). The mode is established with `?mode=grid` (it does not write to the persistent preference).
import { defineView } from '../view-registry.mjs';

export default defineView({
  id: 'library-grid',
  nsQuery: 'view=library',
  data: 'seeded',
  async prepare(ctx) {
    await ctx.goto('view=library&mode=grid');
    await ctx.h.waitLibraryReady(ctx.page);
    await ctx.page
      .locator('.bs-lib[data-mode="grid"]')
      .first()
      .waitFor({ state: 'attached', timeout: 10_000 });
  },
});

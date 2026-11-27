// Collections are no longer a separate screen; they are the "Shelves" picker + shelf strip in the library.
// The view id stays `collections` (so that the required-views list and known-failure records do not break); preparation uses the old address
// (`?view=collections`): it redirects to the first shelf in the library (library data with synthetic books + seeded shelves).
import { defineView } from '../view-registry.mjs';

export default defineView({
  id: 'collections',
  nsQuery: 'view=library&collection=sea',
  data: 'seeded',
  async prepare(ctx) {
    await ctx.goto('view=collections');
    await ctx.h.waitLibraryReady(ctx.page);
    await ctx.page
      .locator('[data-bs-shelf-strip]')
      .first()
      .waitFor({ state: 'attached', timeout: 15_000 });
    await ctx.page
      .waitForFunction(
        () =>
          document.querySelector('[aria-busy="true"]') === null &&
          document.querySelector('.bs-skel') === null,
        null,
        { timeout: 15_000 },
      )
      .catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 700));
  },
});

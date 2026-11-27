// Matrix view: a library full of synthetic books (12 PDFs).
import { defineView } from '../view-registry.mjs';

export default defineView({
  id: 'library',
  nsQuery: 'view=library',
  data: 'seeded',
  async prepare(ctx) {
    await ctx.goto('view=library');
    await ctx.h.waitLibraryReady(ctx.page);
  },
});

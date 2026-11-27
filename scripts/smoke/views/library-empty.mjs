// Matrix view: an empty library (first pass, before any book is added).
import { defineView } from '../view-registry.mjs';

export default defineView({
  id: 'library-empty',
  nsQuery: 'view=library&state=empty',
  data: 'empty',
  async prepare(ctx) {
    await ctx.goto('view=library');
    await ctx.h.waitLibraryReady(ctx.page);
  },
});

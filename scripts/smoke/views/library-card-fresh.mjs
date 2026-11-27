// Matrix view: a newly added unread book card (Minimal theme cells `minimal-*`).
// Rule: truth-text — "Last read" must not appear when there is no data.
import { defineView } from '../view-registry.mjs';
import { notEstablished } from './_state.mjs';

export default defineView({
  id: 'library-card-fresh',
  nsQuery: 'view=library',
  data: 'seeded',
  geometries: 'all',
  async prepare(ctx) {
    await ctx.goto('view=library');
    await ctx.h.waitLibraryReady(ctx.page);
    // A fresh card = a book that was never opened (data-state="new"). It is already in the library's default order;
    // no extra setup is done (mock: b19/b22; real run: all the seeded books are unread).
    const fresh = await ctx.page.evaluate(
      () => document.querySelector('.bs-bk[data-state="new"]') !== null,
    );
    if (!fresh) {
      notEstablished(ctx, 'no fresh (never opened) book card is present in the library');
    }
  },
});

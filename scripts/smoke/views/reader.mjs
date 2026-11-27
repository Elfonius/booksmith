// Matrix view: the reader, the first book, page 1.
import { defineView } from '../view-registry.mjs';

export default defineView({
  id: 'reader',
  nsQuery: 'view=reader&book=b00',
  data: 'seeded',
  async prepare(ctx) {
    const first = ctx.books[0];
    if (first === undefined) throw new Error('reader view needs a seeded library (no books)');
    await ctx.goto(`view=reader&book=${first.id}&page=1`);
    await ctx.h.waitState(
      ctx.page,
      (s) => s.bsBook === first.id && s.bsPage !== null,
      20_000,
      'reader first page',
    );
  },
});

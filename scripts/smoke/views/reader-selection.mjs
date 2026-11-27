// Matrix view: a line selected with a triple click, the selection bar visible. Rule: rect-overlap.
import { defineView } from '../view-registry.mjs';
import { notEstablished, openReader, selectLine } from './_state.mjs';

export default defineView({
  id: 'reader-selection',
  nsQuery: 'view=reader&sel=1',
  data: 'seeded',
  async prepare(ctx) {
    if (!(await openReader(ctx))) {
      notEstablished(ctx, 'reader did not reach a readable first page');
      return;
    }
    if (ctx.target === 'mock') {
      notEstablished(ctx, 'the mock reader has no PDF text layer (no reading session)');
      return;
    }
    if (!(await selectLine(ctx.page))) {
      notEstablished(ctx, 'triple click did not produce a text selection');
    }
  },
});

// Matrix view: selection -> Note -> the note box open. Rule: the presence of Save/Cancel.
import { defineView } from '../view-registry.mjs';
import { clickNth, notEstablished, openReader, selectLine, waitVisible } from './_state.mjs';

export default defineView({
  id: 'reader-note-box',
  nsQuery: 'view=reader&sel=1&note=1',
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
      return;
    }
    // The second button in the selection bar is "Note" (the first is "Highlight").
    if (!(await clickNth(ctx.page, '.bs-rd-sel button', 1))) {
      notEstablished(ctx, 'the selection popover shows no Note button');
      return;
    }
    if (!(await waitVisible(ctx.page, '.bs-rd-note', 4000))) {
      notEstablished(ctx, 'the note box did not open after clicking Note on a selection');
    }
  },
});

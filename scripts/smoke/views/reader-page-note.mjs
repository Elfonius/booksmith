// Matrix view: Note clicked with no selection, the page note box open.
// Rules: blank-control (Save/Cancel), click-has-effect. click-has-effect is fed only from the real
// click probe: probeClicks true; the probe runs AFTER the screenshot.
// The product opens the page note box on Note with no selection; with empty text Save is disabled and
// the reason is a visible hint.
import { defineView } from '../view-registry.mjs';
import { clickAt, notEstablished, openReader, waitVisibleAny } from './_state.mjs';

export default defineView({
  id: 'reader-page-note',
  nsQuery: 'view=reader&note=1',
  data: 'seeded',
  geometries: 'all',
  probeClicks: true,
  async prepare(ctx) {
    if (!(await openReader(ctx))) {
      notEstablished(ctx, 'reader did not reach a readable first page');
      return;
    }
    if (!(await clickAt(ctx.page, '[data-act="note"]'))) {
      notEstablished(ctx, 'the Note control is missing from the reader toolbar');
      return;
    }
    // So that any [role="dialog"] on the page is not mistaken for the page note: the note box is drawn as a
    // SIBLING of .bs-rd (Reader.tsx), so the selectors are not scoped; reader state counts only while the reader root ('.bs-rd') exists.
    const readerRoot = await ctx.page.evaluate(() => document.querySelector('.bs-rd') !== null);
    const boxOpen =
      readerRoot &&
      (await waitVisibleAny(
        ctx.page,
        // The canonical contract first; the older forms afterwards for backward compatibility.
        ['[data-bs-page-note-box]', '[data-bs-page-note]', '.bs-rd-pagenote', '.bs-rd-note'],
        3000,
      ));
    if (!boxOpen) {
      notEstablished(
        ctx,
        'clicking Note without a selection opened no page-note box (UR2 regression)',
      );
    }
  },
});

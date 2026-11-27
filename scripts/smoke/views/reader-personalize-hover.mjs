// Matrix view: the Personalize panel open, the mouse over an option.
// Rules: selected-distinct, native-select, axe.
import { defineView } from '../view-registry.mjs';
import { notEstablished, openPersonalize, openReader, settleHover } from './_state.mjs';

export default defineView({
  id: 'reader-personalize-hover',
  nsQuery: 'view=reader&panel=look',
  data: 'seeded',
  async prepare(ctx) {
    if (!(await openReader(ctx))) {
      notEstablished(ctx, 'reader did not reach a readable first page');
      return;
    }
    if (!(await openPersonalize(ctx.page))) {
      notEstablished(ctx, 'the personalization panel did not open from the reader toolbar');
      return;
    }
    const box = await ctx.page
      .locator('.bs-rd-viewpop .bs-rd-look-theme[data-value="lantern"]')
      .first()
      .boundingBox()
      .catch(() => null);
    if (box === null) {
      notEstablished(ctx, 'the reading-theme options are missing from the personalization panel');
      return;
    }
    await ctx.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    // Constraint: the harness must not reset the pointer; the hover will be measured (real-matrix reads ctx.keepPointer).
    await settleHover(ctx.page, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    ctx.keepPointer = true;
  },
});

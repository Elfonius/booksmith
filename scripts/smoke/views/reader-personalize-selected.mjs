// Matrix view: the reading theme "Lantern" selected in the panel. Rule: selected-distinct.
import { defineView } from '../view-registry.mjs';
import {
  notEstablished,
  openPersonalize,
  openReader,
  pickPersonalize,
  waitReadingTheme,
} from './_state.mjs';

export default defineView({
  id: 'reader-personalize-selected',
  nsQuery: 'view=reader&rt=lantern',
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
    if (!(await pickPersonalize(ctx.page, 'lantern'))) {
      notEstablished(ctx, 'the "Lantern" reading-theme option is missing from the panel');
      return;
    }
    if (!(await waitReadingTheme(ctx.page, 'lantern'))) {
      notEstablished(ctx, 'picking "Lantern" did not resolve the reading theme to lantern');
    }
  },
});

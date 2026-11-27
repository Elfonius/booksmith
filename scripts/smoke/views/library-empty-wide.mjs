// Matrix view: an empty library, full/medium/narrow layout. Rules: art-visible, art-squash.
// In the wide layout the diorama scene is measured, in the narrow/medium layouts the invitation card art (both are subjects of the same rules).
import { defineView } from '../view-registry.mjs';
import { notEstablished } from './_state.mjs';

export default defineView({
  id: 'library-empty-wide',
  nsQuery: 'view=library&state=empty',
  data: 'empty',
  geometries: 'all',
  async prepare(ctx) {
    await ctx.goto('view=library');
    await ctx.h.waitLibraryReady(ctx.page);
    const empty = await ctx.page.evaluate(() => {
      const cards = document.querySelectorAll('.bs-bk:not(.bs-bk-skel)').length;
      const invite = document.querySelector('.bs-lib-invite') !== null;
      return cards === 0 && invite;
    });
    if (!empty) {
      notEstablished(ctx, 'the library does not show the empty state (invite card)');
    }
  },
});

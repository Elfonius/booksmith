// Matrix view: search open, "the" typed, Enter. Rules: blank-control, rect-overlap, toolbar-parity.
import { defineView } from '../view-registry.mjs';
import { notEstablished, openReader, sleep, waitFor, waitVisible } from './_state.mjs';

export default defineView({
  id: 'reader-search-open',
  nsQuery: 'view=reader&panel=search&q=the',
  data: 'seeded',
  geometries: 'all',
  async prepare(ctx) {
    if (!(await openReader(ctx))) {
      notEstablished(ctx, 'reader did not reach a readable first page');
      return;
    }
    // In the mock reader no PDF session is ever established (the search button is permanently disabled): skip the 8 s wait.
    if (ctx.target === 'mock') {
      notEstablished(
        ctx,
        'the mock reader has no reading session, so the search control stays disabled',
      );
      return;
    }
    // The search button opens only once a real PDF session is established.
    const enabled = await waitFor(
      ctx.page,
      () => {
        const button = document.querySelector('[data-bs-open-search]');
        return button !== null && !button.disabled;
      },
      { timeoutMs: 8000, label: 'search control enabled' },
    );
    if (!enabled) {
      notEstablished(
        ctx,
        'the search control is disabled: no reading session (the mock reader has none)',
      );
      return;
    }
    await ctx.page.locator('[data-bs-open-search]').first().click();
    if (!(await waitVisible(ctx.page, '.bs-rd-search-input', 4000))) {
      notEstablished(ctx, 'the search bar did not open after clicking the search control');
      return;
    }
    const input = ctx.page.locator('.bs-rd-search-input').first();
    await input.fill('the');
    await input.press('Enter');
    // Wait for the result (at most 8 s); if it is late the state is still captured as "search open, 'the' typed".
    await waitFor(ctx.page, () => document.documentElement.dataset.bsSearchHits !== undefined, {
      timeoutMs: 8000,
      label: 'search results',
    });
    await sleep(120);
  },
});

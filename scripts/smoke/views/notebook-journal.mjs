// Matrix view: the Notebook > Reading journal section (a library with synthetic books; the journal is derived from notes and
// reading sessions. If the seed contains no sessions the section is captured in a calm empty state).
import { defineView } from '../view-registry.mjs';
import { openScreen } from './_screen.mjs';
import { sleep, waitVisible } from './_state.mjs';

export default defineView({
  id: 'notebook-journal',
  nsQuery: 'view=notebook&section=journal',
  data: 'seeded',
  async prepare(ctx) {
    await openScreen(ctx, 'view=notebook', 'notebook');
    const { page } = ctx;
    if (await waitVisible(page, 'button[data-section="journal"]', 8000)) {
      await page.locator('button[data-section="journal"]').first().click();
      await page
        .waitForFunction(
          () => document.querySelector('.bs-nbd[data-section="journal"]') !== null,
          null,
          {
            timeout: 10_000,
          },
        )
        .catch(() => undefined);
      await page
        .waitForFunction(
          () => document.querySelector('[aria-busy="true"], .bs-skel, .bs-nb-page-skel') === null,
          null,
          { timeout: 10_000 },
        )
        .catch(() => undefined);
      await sleep(500);
    }
  },
});

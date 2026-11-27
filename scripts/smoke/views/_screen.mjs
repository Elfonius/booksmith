// A shared preparation helper for screens other than the library/reader (harness; not a product hook).
//
// Because the file starts with `_`, `loadViews` does not count it as a view module. The screen is opened; the sidebar item is expected to have
// `aria-current="page"`, no `aria-busy="true"` should remain and the loading skeleton should disappear.
import { sleep } from './_state.mjs';

/**
 * @param {{ page: import('playwright-core').Page; goto: (q: string) => Promise<void>; h: object }} ctx
 * @param {string} query the product query (`view=notes`)
 * @param {string} nav the sidebar `data-nav` key; not awaited if `null`
 */
export async function openScreen(ctx, query, nav) {
  await ctx.goto(query);
  const { page } = ctx;
  if (nav !== null) {
    await page
      .locator(
        `a.bs-nav[data-nav="${nav}"][aria-current="page"], button.bs-nav[aria-current="page"]`,
      )
      .first()
      .waitFor({ state: 'attached', timeout: 15_000 });
  }
  await page
    .waitForFunction(
      () =>
        document.querySelector('[aria-busy="true"]') === null &&
        document.querySelector('.bs-skel, .bs-nb-page-skel') === null,
      null,
      { timeout: 15_000 },
    )
    .catch(() => undefined);
  await sleep(700);
}

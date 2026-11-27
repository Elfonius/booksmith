// Matrix view: quiet reading after 3 s of inactivity.
// The hidden definition: visibility:hidden OR opacity 0 OR inert. NOTE: the `quiet-hidden` rule and skipping
// blank-control/rect-overlap on a hidden bar are NOT YET in the harness; for now this view only
// establishes the state and captures the nearest measured state. Hiding with opacity only is marked as a NOTE.
import { defineView } from '../view-registry.mjs';
import { barState, markProgressDirty, notEstablished, note, openReader, sleep } from './_state.mjs';

/**
 * If the product has no quiet behavior it is learned once per run so as not to wait 4 s in every cell.
 * The cache ONLY skips the waiting; the signal is given in every cell (otherwise 79/80 cells would stay silent).
 */
let quietUnsupported = false;

/**
 * The product bar hides at the earliest 5 s after open (QUIET_OPEN_GUARD_MS) and 2.5 s after the last activity (QUIET_IDLE_MS).
 * The old 4.2 s wait was shorter than this guard: all cells were counted as state-not-established with "quiet reading is not in the product"
 * (a full matrix, 800 cells). 9 s = 5 s guard + 2.5 s idle + allowance.
 */
async function waitQuiet(page, timeoutMs = 9000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const state = await barState(page);
    if (state !== null) {
      const hiddenByVisibility = state.visibility === 'hidden' || state.inert;
      if (hiddenByVisibility || state.opacity === 0) {
        return { opacityOnly: state.opacity === 0 && !hiddenByVisibility };
      }
    }
    await sleep(100);
  }
  return null;
}

export default defineView({
  id: 'reader-quiet',
  nsQuery: 'view=reader',
  data: 'seeded',
  geometries: 'all',
  async prepare(ctx) {
    if (!(await openReader(ctx))) {
      notEstablished(ctx, 'reader did not reach a readable first page');
      return;
    }
    // The harness must not reset the pointer: a real pointermove wakes the product from quiet.
    ctx.keepPointer = true;
    // If the pointer stays in the top/bottom edge "bring back" zone (e.g. (0,0)) the product does not hide the bar (the top and bottom edge bring it back);
    // it is parked in the middle of the page. This single move resets the hide counter, then it waits.
    {
      const size = await ctx.page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
      await ctx.page.mouse.move(size.w / 2, size.h / 2);
      // The product bar retracts only after the user reads (useQuietChrome `engagedRef`: scrolling down or advancing a page);
      // a harness waiting on a book that was never read could never see the bar hidden. A real wheel scroll counts as reading.
      // This scroll is recorded to the product as reading progress: the next reader open first resets the position.
      markProgressDirty();
      await ctx.page.mouse.wheel(0, 240);
      await sleep(300);
      await ctx.page.mouse.move(size.w / 2 + 1, size.h / 2 + 1);
    }
    if (quietUnsupported) {
      notEstablished(
        ctx,
        'quiet reading is not supported by this build (cached from the first cell)',
      );
      return;
    }
    const state = await waitQuiet(ctx.page);
    if (state === null) {
      quietUnsupported = true;
      notEstablished(
        ctx,
        'the reader toolbar stays visible after 9 s of inactivity (quiet reading: 5 s open guard + 2.5 s idle)',
      );
      return;
    }
    if (state.opacityOnly) {
      note(
        'reader-quiet',
        'the toolbar is hidden by opacity alone; UR8 must hide it with visibility:hidden or inert (opacity-only is reported as blank-control.invisible)',
      );
    }
  },
});

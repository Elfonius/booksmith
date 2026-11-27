// Matrix view: Highlight clicked with no selection, the inline hint is visible. Rule: inert-hint.
// inert-hint is fed only from the real click probe: probeClicks true. Preparation verifies the hint but
// DOES NOT LEAVE IT OPEN: the probe measures that the click ITSELF opens the hint; if preparation leaves the hint open the hover
// baseline already has the hint (the click looks ineffective) and the 3 s timer locks the restore. The probe runs
// AFTER the screenshot.
// The product shows a visible inline hint on Highlight with no selection (the button is not disabled).
import { defineView } from '../view-registry.mjs';
import { clickAt, notEstablished, openReader, sleep } from './_state.mjs';

/** Is the Highlight hint visible right now? (the hint disappears by itself after 3 s; its own wrapper is checked.) */
function hintVisible(page) {
  return page.evaluate(() => {
    const button = document.querySelector('[data-act="highlight"]');
    if (button === null) return false;
    const visible = (node) => {
      if (node === null || node === undefined) return false;
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      let opacity = 1;
      for (let walk = node; walk !== null; walk = walk.parentElement) {
        opacity *= Number.parseFloat(getComputedStyle(walk).opacity);
        if (walk.inert === true || walk.hasAttribute('inert')) return false;
      }
      return getComputedStyle(node).visibility !== 'hidden' && opacity > 0;
    };
    const described = button.getAttribute('aria-describedby');
    if (described !== null) {
      const tip = document.getElementById(described.split(/\s+/)[0]);
      if (visible(tip) && (tip.textContent ?? '').trim() !== '') return true;
    }
    const wrap = button.closest('.bs-rd-hint-wrap');
    const hint =
      wrap === null ? null : wrap.querySelector('[role="tooltip"], [data-bs-hint], .bs-rd-hint');
    return hint !== null && visible(hint) && (hint.textContent ?? '').trim() !== '';
  });
}

export default defineView({
  id: 'reader-highlight-hint',
  nsQuery: 'view=reader',
  data: 'seeded',
  geometries: 'all',
  probeClicks: true,
  async prepare(ctx) {
    if (!(await openReader(ctx))) {
      notEstablished(ctx, 'reader did not reach a readable first page');
      return;
    }
    // A real click: with no selection the button shows a visible hint; preparation verifies the hint...
    if (!(await clickAt(ctx.page, '[data-act="highlight"]'))) {
      notEstablished(ctx, 'the Highlight control is missing from the reader toolbar');
      return;
    }
    const appearBy = Date.now() + 3000;
    while (!(await hintVisible(ctx.page))) {
      if (Date.now() >= appearBy) {
        notEstablished(
          ctx,
          'clicking Highlight without a selection showed no visible inline hint (UR2 regression)',
        );
        return;
      }
      await sleep(50);
    }
    // ...and waits for its window to end: the probe's click must open the hint FRESH.
    const expireBy = Date.now() + 4500;
    while (await hintVisible(ctx.page)) {
      if (Date.now() >= expireBy) {
        notEstablished(
          ctx,
          'the Highlight hint did not clear before probing; a fresh click cannot be measured',
        );
        return;
      }
      await sleep(100);
    }
  },
});

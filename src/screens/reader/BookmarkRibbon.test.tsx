// @vitest-environment jsdom
// The bookmark ribbon at the page corner; filled/line name and action.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n';
import { BookmarkRibbon } from './BookmarkRibbon';

afterEach(() => {
  cleanup();
});

describe('BookmarkRibbon (ADR-042)', () => {
  it('empty bookmark shows the add action and dashed state', () => {
    render(<BookmarkRibbon bookmarked={false} onToggle={vi.fn()} />);
    const button = screen.getByRole('button', { name: t('rd.bm.add') });
    expect(button.getAttribute('data-act')).toBe('bm');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.querySelector('.bs-rd-ribbon')).not.toBeNull();
  });

  it('filled bookmark shows the remove action and pressed state', () => {
    render(<BookmarkRibbon bookmarked onToggle={vi.fn()} />);
    const button = screen.getByRole('button', { name: t('rd.bm.remove') });
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });

  it('clicking toggles the bookmark', () => {
    const onToggle = vi.fn();
    render(<BookmarkRibbon bookmarked={false} onToggle={onToggle} />);
    fireEvent.click(screen.getByRole('button', { name: t('rd.bm.add') }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  describe('anchorToPage (R7: kurdele sayfa kutusunun köşesine)', () => {
    function rect(left: number, top: number, right: number, bottom: number): DOMRect {
      return {
        left,
        top,
        right,
        bottom,
        width: right - left,
        height: bottom - top,
        x: left,
        y: top,
        toJSON: () => ({}),
      };
    }

    /** Stage (1000x700) and a single 400x600 page in the middle; since jsdom gives no size the boxes are faked. */
    function renderStage(anchorToPage: boolean): HTMLElement {
      const { container } = render(
        <div className="bs-rd-sheet" data-testid="stage">
          <BookmarkRibbon bookmarked={false} onToggle={vi.fn()} anchorToPage={anchorToPage} />
          <div className="bs-page bs-page-comic" data-testid="page" />
        </div>,
      );
      const stage = container.querySelector<HTMLElement>('[data-testid="stage"]');
      const page = container.querySelector<HTMLElement>('[data-testid="page"]');
      if (stage === null || page === null) throw new Error('The stage probe is missing.');
      stage.getBoundingClientRect = () => rect(0, 100, 1000, 800);
      page.getBoundingClientRect = () => rect(300, 140, 700, 740);
      return stage;
    }

    it('without anchorToPage the ribbon keeps the CSS corner (no inline position)', () => {
      renderStage(false);
      const button = screen.getByRole('button', { name: t('rd.bm.add') });
      expect(button.style.top).toBe('');
      expect(button.style.right).toBe('');
    });

    it('with anchorToPage the ribbon sits on the page box corner, not the stage corner', async () => {
      const stage = renderStage(true);
      const button = screen.getByRole('button', { name: t('rd.bm.add') });
      // The boxes were faked AFTER the first measurement: trigger the stage and make it re-measure.
      window.dispatchEvent(new Event('resize'));
      await waitFor(() => expect(button.style.right).not.toBe(''));
      // Page right edge 700, stage right edge 1000: the ribbon is at least 300 px inside the stage edge.
      expect(parseFloat(button.style.right)).toBeGreaterThanOrEqual(300);
      // Page top edge is 40 px below the stage top.
      expect(parseFloat(button.style.top)).toBeGreaterThanOrEqual(40 - 4);
      expect(stage.contains(button)).toBe(true);
    });
  });
});

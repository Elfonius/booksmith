// @vitest-environment jsdom

/**
 * Reader percent control.
 *
 * Contract: there are no `−`/`+` buttons; the only control is `ThemedSelect`
 * (`#bs-rd-zoom-preset`). The label in fit mode writes the mode name, in free
 * zoom the rounded percentage referenced to actual size. The list
 * order: Fit width, Fit page, 50, 75, 100, 125, 150, 200, 300, 400.
 */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n';
import { ZoomControl } from './ZoomControl';
import { zoomFromPercent, type ZoomApi } from './useZoom';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

function fakeZoom(overrides: Partial<ZoomApi> = {}): ZoomApi {
  return {
    mode: 'fit-width',
    zoom: 1,
    percent: 100,
    fitPageScale: 1,
    stepIn: vi.fn(),
    stepOut: vi.fn(),
    fitPage: vi.fn(),
    fitWidth: vi.fn(),
    setZoom: vi.fn(),
    ...overrides,
  };
}

function trigger(): HTMLElement {
  return screen.getByRole('button', { name: t('reader.zoom.label') });
}

describe('ZoomControl · tek yüzde denetimi', () => {
  it('has_no_zoom_step_buttons', () => {
    render(<ZoomControl zoom={fakeZoom()} />);
    expect(document.querySelector('[data-act="zout"]')).toBeNull();
    expect(document.querySelector('[data-act="zin"]')).toBeNull();
    expect(trigger().id).toBe('bs-rd-zoom-preset');
  });

  it('labels_fit_width_and_fit_page_with_their_names', () => {
    const { rerender } = render(<ZoomControl zoom={fakeZoom({ mode: 'fit-width' })} />);
    expect(trigger().textContent).toContain(t('reader.zoom.fitWidth'));

    rerender(<ZoomControl zoom={fakeZoom({ mode: 'fit-page' })} />);
    expect(trigger().textContent).toContain(t('reader.zoom.fit'));
    expect(trigger().textContent).not.toContain(t('reader.zoom.percent', { percent: 100 }));
  });

  it('labels_free_zoom_with_the_rounded_real_size_percentage', () => {
    render(
      <ZoomControl
        zoom={fakeZoom({ mode: 'custom', zoom: 1.826, percent: 183, fitPageScale: 1 })}
      />,
    );
    expect(trigger().textContent).toContain(t('reader.zoom.percent', { percent: 137 }));
  });

  it('lists_fit_names_first_then_percentages_in_order', async () => {
    render(<ZoomControl zoom={fakeZoom()} />);
    fireEvent.click(trigger());
    const list = await screen.findByRole('listbox', { name: t('reader.zoom.label') });
    const labels = within(list)
      .getAllByRole('option')
      .map((option) => option.textContent?.trim() ?? '');
    expect(labels).toEqual(
      [t('reader.zoom.fitWidth'), t('reader.zoom.fit'), 50, 75, 100, 125, 150, 200, 300, 400].map(
        (entry) =>
          typeof entry === 'number' ? t('reader.zoom.percent', { percent: entry }) : entry,
      ),
    );
  });

  it('selecting_a_percentage_converts_real_size_to_the_internal_multiplier', async () => {
    const setZoom = vi.fn();
    render(<ZoomControl zoom={fakeZoom({ setZoom })} />);
    fireEvent.click(trigger());
    const list = await screen.findByRole('listbox', { name: t('reader.zoom.label') });
    fireEvent.click(within(list).getByText(t('reader.zoom.percent', { percent: 100 })));

    expect(setZoom).toHaveBeenCalledTimes(1);
    expect(setZoom.mock.calls[0]?.[0]).toBeCloseTo(zoomFromPercent(100, 1), 12);
  });
});

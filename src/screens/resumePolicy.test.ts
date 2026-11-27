// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { createFirstShownFilter, shouldRecordFirstPage } from './resumePolicy';

const locator = (page: number): string => JSON.stringify({ v: 1, type: 'pdf', page });

describe('shouldRecordFirstPage (I1)', () => {
  it('progress_get_failure_does_not_overwrite_progress', () => {
    expect(shouldRecordFirstPage({ ok: false }, 300)).toBe(false);
  });

  it('out_of_range_saved_page_is_not_overwritten', () => {
    expect(shouldRecordFirstPage({ ok: true, progress: { locator_json: locator(500) } }, 300)).toBe(
      false,
    );
  });

  it('unparseable_saved_locator_is_not_overwritten', () => {
    expect(shouldRecordFirstPage({ ok: true, progress: { locator_json: '{bozuk' } }, 300)).toBe(
      false,
    );
  });

  it('no_saved_progress_records_first_page', () => {
    expect(shouldRecordFirstPage({ ok: true, progress: null }, 300)).toBe(true);
  });

  it('valid_saved_page_records_first_page', () => {
    expect(shouldRecordFirstPage({ ok: true, progress: { locator_json: locator(120) } }, 300)).toBe(
      true,
    );
  });
});

describe('createFirstShownFilter (I1)', () => {
  it('suppressed_first_render_is_not_recorded_but_next_page_is', () => {
    const record = vi.fn<(page: number) => void>();
    const filter = createFirstShownFilter({ firstPage: 1, recordFirst: false, record });
    filter(1);
    expect(record).not.toHaveBeenCalled();
    filter(2);
    expect(record).toHaveBeenCalledWith(2);
    // Returning to the first page later is a normal turn and is saved.
    filter(1);
    expect(record).toHaveBeenLastCalledWith(1);
  });

  it('a_different_first_shown_page_is_recorded', () => {
    const record = vi.fn<(page: number) => void>();
    const filter = createFirstShownFilter({ firstPage: 1, recordFirst: false, record });
    filter(4);
    expect(record).toHaveBeenCalledWith(4);
  });

  it('recording_enabled_passes_everything_through', () => {
    const record = vi.fn<(page: number) => void>();
    const filter = createFirstShownFilter({ firstPage: 1, recordFirst: true, record });
    filter(1);
    expect(record).toHaveBeenCalledWith(1);
  });
});

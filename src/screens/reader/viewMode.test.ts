// @vitest-environment jsdom

/**
 * View-mode preference: `bs.viewMode` read/write and default behavior.
 * The pattern is the same as the wheel-setting helpers in `useZoom.ts`; the test uses the real
 * localStorage (jsdom), a storage error is faked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_VIEW_MODE,
  VIEW_MODE_STORAGE_KEY,
  isViewMode,
  readViewMode,
  writeViewMode,
  type ViewMode,
} from './viewMode';

const VALID_MODES: readonly ViewMode[] = ['single', 'continuous', 'spread'];

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('viewMode', () => {
  it('defaults_to_continuous_scroll_when_storage_is_empty', () => {
    // Default is continuous scroll; the saved preference takes priority below.
    expect(DEFAULT_VIEW_MODE).toBe('continuous');
    expect(readViewMode()).toBe(DEFAULT_VIEW_MODE);
  });

  it('reads_each_valid_stored_mode', () => {
    for (const mode of VALID_MODES) {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
      expect(readViewMode()).toBe(mode);
    }
  });

  it('falls_back_to_default_for_invalid_stored_value', () => {
    for (const value of ['', 'double', 'SINGLE', 'continuous ', '0']) {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, value);
      expect(readViewMode()).toBe(DEFAULT_VIEW_MODE);
    }
  });

  it('writes_the_selected_mode_round_trip', () => {
    writeViewMode('spread');
    expect(window.localStorage.getItem(VIEW_MODE_STORAGE_KEY)).toBe('spread');
    expect(readViewMode()).toBe('spread');

    writeViewMode('continuous');
    expect(window.localStorage.getItem(VIEW_MODE_STORAGE_KEY)).toBe('continuous');
    expect(readViewMode()).toBe('continuous');
  });

  it('recognizes_only_the_three_modes', () => {
    for (const mode of VALID_MODES) expect(isViewMode(mode)).toBe(true);
    for (const value of [null, undefined, '', 'double', 'spread ']) {
      expect(isViewMode(value)).toBe(false);
    }
  });

  it('falls_back_to_default_when_storage_read_throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    expect(readViewMode()).toBe(DEFAULT_VIEW_MODE);
  });

  it('swallows_storage_write_errors', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    expect(() => writeViewMode('continuous')).not.toThrow();
  });
});

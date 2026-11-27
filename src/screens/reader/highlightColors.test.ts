// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n';
import {
  DEFAULT_HIGHLIGHT_COLOR,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_COLOR_STORAGE_KEY,
  HIGHLIGHT_LABEL_KEY,
  isHighlightColor,
  readLastHighlightColor,
  writeLastHighlightColor,
} from './highlightColors';

afterEach(() => {
  window.localStorage.removeItem(HIGHLIGHT_COLOR_STORAGE_KEY);
  vi.restoreAllMocks();
});

describe('highlight colours (W3.1)', () => {
  it('has the five meaning colours in spec order, each with a meaning label', () => {
    expect([...HIGHLIGHT_COLORS]).toEqual(['yellow', 'green', 'blue', 'pink', 'purple']);
    for (const color of HIGHLIGHT_COLORS) {
      expect(t(HIGHLIGHT_LABEL_KEY[color]).length).toBeGreaterThan(0);
    }
  });

  it('validates colour names', () => {
    expect(isHighlightColor('blue')).toBe(true);
    expect(isHighlightColor('red')).toBe(false);
    expect(isHighlightColor(null)).toBe(false);
  });

  it('falls back to the default colour when nothing or garbage is stored', () => {
    expect(readLastHighlightColor()).toBe(DEFAULT_HIGHLIGHT_COLOR);
    window.localStorage.setItem(HIGHLIGHT_COLOR_STORAGE_KEY, 'chartreuse');
    expect(readLastHighlightColor()).toBe(DEFAULT_HIGHLIGHT_COLOR);
  });

  it('remembers the last colour', () => {
    writeLastHighlightColor('purple');
    expect(readLastHighlightColor()).toBe('purple');
  });

  it('survives an unreadable or unwritable store', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readLastHighlightColor()).toBe(DEFAULT_HIGHLIGHT_COLOR);
    expect(() => writeLastHighlightColor('green')).not.toThrow();
  });
});

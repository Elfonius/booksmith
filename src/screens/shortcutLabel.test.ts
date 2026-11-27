import { describe, expect, it } from 'vitest';

import { formatShortcutLabel, isMacPlatform } from './shortcutLabel';

describe('shortcutLabel', () => {
  it('detects macOS from navigator.platform or userAgent', () => {
    expect(isMacPlatform({ platform: 'MacIntel', userAgent: '' })).toBe(true);
    expect(isMacPlatform({ platform: 'MacARM64', userAgent: '' })).toBe(true);
    expect(
      isMacPlatform({ platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)' }),
    ).toBe(true);
    expect(isMacPlatform({ platform: 'Win32', userAgent: 'Windows NT 10.0' })).toBe(false);
    expect(isMacPlatform({ platform: 'Linux x86_64', userAgent: 'X11; Linux x86_64' })).toBe(false);
    expect(isMacPlatform(undefined)).toBe(false);
  });

  it('replaces Ctrl with ⌘ on macOS and preserves it elsewhere', () => {
    expect(formatShortcutLabel('Ctrl + F', true)).toBe('⌘ + F');
    expect(formatShortcutLabel('Ctrl+Enter saves · Esc closes', true)).toBe(
      '⌘+Enter saves · Esc closes',
    );
    expect(formatShortcutLabel('Ctrl + F', false)).toBe('Ctrl + F');
    expect(formatShortcutLabel('Alt + ← · Alt + →', true)).toBe('Alt + ← · Alt + →');
  });
});

import { describe, expect, it } from 'vitest';

import {
  BOOK_ORIGIN,
  bookOriginForPlatform,
  bsassetAssetUrl,
  bsassetUrl,
  isWindowsPlatform,
} from './engine';

describe('platform book origin', () => {
  it('treats Windows and missing navigator as Windows', () => {
    expect(isWindowsPlatform(undefined)).toBe(true);
    expect(isWindowsPlatform({ platform: 'Win32' })).toBe(true);
    expect(isWindowsPlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })).toBe(
      true,
    );
    expect(bookOriginForPlatform({ platform: 'Win32' })).toBe('http://bsasset.localhost');
  });

  it('uses bsasset://localhost on macOS and Linux', () => {
    expect(isWindowsPlatform({ platform: 'MacIntel' })).toBe(false);
    expect(isWindowsPlatform({ platform: 'Linux x86_64' })).toBe(false);
    expect(
      isWindowsPlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }),
    ).toBe(false);
    expect(isWindowsPlatform({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })).toBe(false);
    expect(bookOriginForPlatform({ platform: 'MacIntel' })).toBe('bsasset://localhost');
    expect(bookOriginForPlatform({ platform: 'Linux x86_64' })).toBe('bsasset://localhost');
  });

  it('builds bsasset URLs using BOOK_ORIGIN', () => {
    expect(bsassetUrl('book-a')).toBe(`${BOOK_ORIGIN}/book/book-a`);
    expect(bsassetAssetUrl('book-a', 'cover-img')).toBe(
      `${BOOK_ORIGIN}/book/book-a/asset/cover-img`,
    );
  });
});

// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
  epubLocatorFromRange,
  epubLocatorFromValue,
  epubLocatorValue,
  parseEpubLocatorJson,
} from './locator';
import { sanitizeXhtml } from './sanitize';

describe('EPUB locator', () => {
  it('serializes only the documented keys while exposing page to the UI', () => {
    const locator = epubLocatorValue(2, 3, 9, 'Işık', 0.25);
    expect(locator.page).toBe(2);
    expect(JSON.parse(JSON.stringify(locator))).toEqual({
      v: 1,
      type: 'epub',
      spine: 2,
      start: 3,
      end: 9,
      quote: 'Işık',
      ratio: 0.25,
    });
  });

  it('parses stored locators and rejects malformed ranges', () => {
    const parsed = parseEpubLocatorJson(
      '{"v":1,"type":"epub","spine":4,"start":1,"end":5,"quote":"x"}',
    );
    expect(parsed?.page).toBe(4);
    expect(parsed?.start).toBe(1);
    expect(epubLocatorFromValue({ v: 1, type: 'epub', spine: 1, start: 5, end: 2 })).toBeNull();
    expect(parseEpubLocatorJson('not json')).toBeNull();
  });

  it('maps a DOM range to cleaned-text offsets', () => {
    const chapter = sanitizeXhtml('<p>Işık <em>ve</em> gölge.</p>', {
      bookId: 'b1',
      spine: 1,
      href: 'c.xhtml',
      images: [],
      chapterSpines: new Map([['c.xhtml', 1]]),
    });
    const textNode = chapter.spans[0]?.node;
    expect(textNode).toBeDefined();
    const range = document.createRange();
    range.setStart(textNode as Text, 0);
    range.setEnd(textNode as Text, 4);
    const locator = epubLocatorFromRange(range, 1, chapter.spans, 'Işık');
    expect(locator?.start).toBe(0);
    expect(locator?.end).toBe(4);
    expect(locator?.quote).toBe('Işık');
  });
});

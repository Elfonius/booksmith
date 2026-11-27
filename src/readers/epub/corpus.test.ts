// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

// @ts-expect-error -- the dependency-free corpus generator is plain ESM (no type declarations).
import { entriesFor } from '../../../scripts/corpus/generate-epub.mjs';
import { sanitizeXhtml } from './sanitize';

interface CorpusEntry {
  name: string;
  data: Uint8Array;
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();

function chapterHtml(profile: string, name: string): string {
  const entries = entriesFor(profile) as CorpusEntry[];
  const entry = entries.find((candidate) => candidate.name === name);
  if (entry === undefined) throw new Error(`corpus entry missing: ${name}`);
  return decoder.decode(entry.data);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('generated hostile EPUB corpus', () => {
  it('sanitizes every hostile vector with no script, no external request and no forbidden DOM', () => {
    const fetchSpy = vi.fn(() => Promise.resolve({}));
    class ImageSpy {
      src = '';
    }
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('Image', ImageSpy);

    const chapter = sanitizeXhtml(chapterHtml('synthetic-epub-hostile.epub', 'OEBPS/ch1.xhtml'), {
      bookId: 'hostile',
      spine: 1,
      href: 'OEBPS/ch1.xhtml',
      images: [],
      chapterSpines: new Map([
        ['OEBPS/ch1.xhtml', 1],
        ['OEBPS/ch2.xhtml', 2],
        ['OEBPS/ch3.xhtml', 3],
      ]),
    });

    for (const selector of [
      'script',
      'style',
      'link',
      'iframe',
      'object',
      'embed',
      'svg',
      'math',
      'form',
      'input',
      'video',
      'audio',
      'base',
      'meta',
      'img',
    ]) {
      expect(chapter.root.querySelector(selector), selector).toBeNull();
    }
    for (const element of Array.from(chapter.root.querySelectorAll('*'))) {
      for (const attribute of Array.from(element.attributes)) {
        expect(attribute.name.startsWith('on'), attribute.name).toBe(false);
        expect(attribute.name).not.toBe('style');
        if (attribute.name === 'class') {
          expect(attribute.value.startsWith('bs-epub-'), attribute.value).toBe(true);
        }
      }
    }
    expect(chapter.root.querySelectorAll('a')).toHaveLength(0);
    expect(chapter.text).toContain('style ile gizli içerik');
    expect(chapter.text).toContain('dış görsel');
    expect(chapter.text).toContain('../../x');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('serves the large chapter as one chunk without whole-book IPC', () => {
    const html = chapterHtml('synthetic-epub-hostile.epub', 'OEBPS/ch2.xhtml');
    expect(encoder.encode(html).length).toBeGreaterThan(500 * 1024);
    const chapter = sanitizeXhtml(html, {
      bookId: 'hostile',
      spine: 2,
      href: 'OEBPS/ch2.xhtml',
      images: [],
      chapterSpines: new Map([['OEBPS/ch2.xhtml', 2]]),
    });
    expect(chapter.text.length).toBeGreaterThan(400_000);
  });
});

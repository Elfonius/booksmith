// PDF outline resolution. Nested items, a named destination
// and skipping an unresolvable destination are tested with a fake PDF.js object.
import { describe, expect, it } from 'vitest';

import { readOutline, type OutlineItem, type OutlineSource, type PdfOutlineNode } from './outline';

interface Ref {
  num: number;
}

/** A fake document that converts page references to a 0-based index. */
function fakeSource(
  outline: readonly PdfOutlineNode[] | null,
  pages: ReadonlyMap<number, number>,
  named: ReadonlyMap<string, readonly Ref[]> = new Map(),
): OutlineSource {
  return {
    numPages: pages.size,
    async getOutline() {
      return outline;
    },
    async getDestination(name) {
      const destination = named.get(name);
      if (destination === undefined) throw new Error('unknown destination');
      return [...destination];
    },
    async getPageIndex(ref) {
      const num = (ref as Ref).num;
      const index = pages.get(num);
      if (index === undefined) throw new Error('unknown page ref');
      return index;
    },
  };
}

const PAGES = new Map([
  [10, 0],
  [11, 1],
  [12, 2],
]);

describe('readOutline', () => {
  it('resolves nested items, named destinations and page numbers', async () => {
    const source = fakeSource(
      [
        {
          title: 'Part one',
          dest: [{ num: 10 }],
          items: [
            { title: 'Chapter one', dest: [{ num: 11 }] },
            { title: 'Chapter two', dest: 'intro' },
          ],
        },
      ],
      PAGES,
      new Map([['intro', [{ num: 12 }]]]),
    );

    const outline = await readOutline(source);
    expect(outline).toHaveLength(1);
    expect(outline[0]).toMatchObject({ title: 'Part one', page: 1, depth: 0 });
    expect(outline[0]?.children).toHaveLength(2);
    expect(outline[0]?.children[0]).toMatchObject({
      title: 'Chapter one',
      page: 2,
      depth: 1,
    });
    expect(outline[0]?.children[1]).toMatchObject({
      title: 'Chapter two',
      page: 3,
      depth: 1,
    });
  });

  it('skips an item whose target cannot be resolved but keeps resolved children', async () => {
    const source = fakeSource(
      [
        {
          title: 'Broken parent',
          dest: [{ num: 99 }],
          items: [{ title: 'Usable child', dest: [{ num: 12 }] }],
        },
        { title: 'No destination', dest: null },
      ],
      PAGES,
    );

    const outline = await readOutline(source);
    expect(outline).toHaveLength(1);
    expect(outline[0]).toMatchObject({ title: 'Usable child', page: 3, depth: 0 });
    expect(outline[0]?.children).toEqual([]);
  });

  it('returns an empty tree when there is no outline', async () => {
    expect(await readOutline(fakeSource(null, PAGES))).toEqual([]);
    expect(await readOutline(fakeSource([], PAGES))).toEqual([]);
  });

  it('never throws when PDF.js fails', async () => {
    const source: OutlineSource = {
      numPages: 3,
      async getOutline() {
        throw new Error('outline unavailable');
      },
      async getDestination() {
        return null;
      },
      async getPageIndex() {
        return 0;
      },
    };
    expect(await readOutline(source)).toEqual([]);
  });

  it('treats an out-of-range or non-integer page index as unresolved', async () => {
    const source: OutlineSource = {
      numPages: 3,
      async getOutline() {
        return [
          { title: 'Out of range', dest: [{ num: 10 }] },
          { title: 'Fraction', dest: [{ num: 10 }] },
        ];
      },
      async getDestination() {
        return null;
      },
      async getPageIndex() {
        return 3;
      },
    };
    expect(await readOutline(source)).toEqual([]);
  });

  it('flattens depth when a parent target is missing', async () => {
    const source = fakeSource(
      [
        {
          title: 'Missing parent',
          dest: null,
          items: [
            {
              title: 'Child',
              dest: [{ num: 11 }],
              items: [{ title: 'Grandchild', dest: [{ num: 12 }] }],
            },
          ],
        },
      ],
      PAGES,
    );
    const outline: OutlineItem[] = await readOutline(source);
    expect(outline[0]).toMatchObject({ title: 'Child', page: 2, depth: 0 });
    expect(outline[0]?.children[0]).toMatchObject({
      title: 'Grandchild',
      page: 3,
      depth: 1,
    });
  });
});

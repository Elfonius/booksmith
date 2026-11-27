// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { markHighlightNodes } from './highlightMarks';

function nodes(count: number): HTMLElement[] {
  return Array.from({ length: count }, () => document.createElement('div'));
}

describe('markHighlightNodes (W3.1)', () => {
  it('writes id and colour on every rectangle, the note hint only on the last one', () => {
    const list = nodes(3);
    markHighlightNodes(list, { id: 'h1', color: 'pink', hasNote: true });
    expect(list.map((node) => node.dataset.bsHighlightId)).toEqual(['h1', 'h1', 'h1']);
    expect(list.map((node) => node.dataset.bsHighlightColor)).toEqual(['pink', 'pink', 'pink']);
    expect(list.map((node) => node.dataset.bsHighlightNote)).toEqual([undefined, undefined, '1']);
    expect(list.every((node) => node.dataset.bsHighlightRot === undefined)).toBe(true);
  });

  it('leaves colour and note hint out when the highlight has none (default colour is a CSS fallback)', () => {
    const list = nodes(2);
    markHighlightNodes(list, { id: 'h2', color: null });
    expect(list[0]?.dataset.bsHighlightColor).toBeUndefined();
    expect(list.every((node) => node.dataset.bsHighlightNote === undefined)).toBe(true);
  });

  it.each([
    [0, undefined],
    [90, '90'],
    [180, '180'],
    [270, '270'],
    [-90, '270'],
    [360, undefined],
    [450, '90'],
    [45, '90'],
    [Number.NaN, undefined],
  ])('rotation %s gives data-bs-highlight-rot %s', (rotation, expected) => {
    const list = nodes(1);
    markHighlightNodes(list, { id: 'r', color: 'yellow' }, rotation);
    expect(list[0]?.dataset.bsHighlightRot).toBe(expected);
  });

  it('does nothing for an empty rectangle list', () => {
    expect(() => markHighlightNodes([], { id: 'x', color: 'blue', hasNote: true })).not.toThrow();
  });
});

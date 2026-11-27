// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { paintHighlightSpecs, type HighlightSpec } from './engine';
import type { PdfLocator } from './locator';

// The engine's real highlight painting path (`PdfPageView.setHighlights` calls this),
// with the real `locatorToRects` and `paintRects` in jsdom.

function locator(page: number, rotation = 0): PdfLocator {
  return {
    v: 1,
    type: 'pdf',
    page,
    page_label: String(page),
    page_size: { w: 600, h: 800 },
    rotation,
    segments: [{ page, rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }] }],
    quote: 'q',
    prefix: '',
    suffix: '',
  };
}

function spec(id: string, page: number, rotation = 0): HighlightSpec {
  return { id, color: 'yellow', locator: locator(page, rotation) };
}

describe('paintHighlightSpecs', () => {
  it('highlight_failure_does_not_block_page', () => {
    const layer = document.createElement('div');
    const failures: Array<{ id: string; error: unknown }> = [];
    const nodes = paintHighlightSpecs(
      layer,
      [spec('ok-1', 3), spec('bad-rotation', 3, 45), spec('ok-2', 3), spec('other-page', 4)],
      3,
      1,
      (item, error) => failures.push({ id: item.id, error }),
    );

    // locatorToRects drops on a rotation that is not a multiple of 90: only that highlight is dropped.
    expect(nodes.map((node) => node.dataset.bsHighlightId)).toEqual(['ok-1', 'ok-2']);
    expect(layer.querySelectorAll('.bs-highlight')).toHaveLength(2);
    expect(failures.map((failure) => failure.id)).toEqual(['bad-rotation']);
    expect(failures[0]?.error).toBeInstanceOf(RangeError);
  });

  it.each([90, 180, 270])("rotation %i locator'ı boyanır, hata atmaz (A7)", (rotation) => {
    const layer = document.createElement('div');
    const failures: unknown[] = [];
    const nodes = paintHighlightSpecs(layer, [spec('r', 3, rotation)], 3, 1, (_item, error) =>
      failures.push(error),
    );
    expect(failures).toEqual([]);
    expect(nodes).toHaveLength(1);
  });

  it('highlight düğümleri not ipucunu son satırda, dönüşü her düğümde taşır (W3.1)', () => {
    const layer = document.createElement('div');
    const withNote: HighlightSpec = {
      ...spec('n', 3),
      locator: {
        ...locator(3),
        segments: [
          {
            page: 3,
            rects: [
              { x: 0.1, y: 0.2, w: 0.3, h: 0.02 },
              { x: 0.1, y: 0.23, w: 0.2, h: 0.02 },
            ],
          },
        ],
      },
      hasNote: true,
    };
    const nodes = paintHighlightSpecs(layer, [withNote], 3, 1, undefined, 180);
    expect(nodes.length).toBeGreaterThanOrEqual(2);
    expect(nodes.every((node) => node.dataset.bsHighlightRot === '180')).toBe(true);
    expect(nodes.map((node) => node.dataset.bsHighlightNote)).toEqual([
      ...nodes.slice(0, -1).map(() => undefined),
      '1',
    ]);
    // On an unrotated page the attribute is never written.
    const plain = paintHighlightSpecs(layer, [spec('p', 3)], 3, 1);
    expect(plain.every((node) => node.dataset.bsHighlightRot === undefined)).toBe(true);
  });

  it('boyamadan önce katmanı temizler', () => {
    const layer = document.createElement('div');
    paintHighlightSpecs(layer, [spec('a', 1)], 1, 1);
    paintHighlightSpecs(layer, [spec('b', 1)], 1, 1);
    expect(
      [...layer.querySelectorAll<HTMLElement>('.bs-highlight')].map((n) => n.dataset.bsHighlightId),
    ).toEqual(['b']);
  });

  // An invalid rotation record does not interrupt the painting flow; only that highlight is skipped
  // and reported as an orphan via `onFailure`; the valid 90° highlight is painted.
  it('invalid_rotation_is_skipped_while_valid_rotation_is_painted', () => {
    const layer = document.createElement('div');
    const failures: string[] = [];
    const nodes = paintHighlightSpecs(
      layer,
      [spec('bad-rotation', 3, 45), spec('valid-rotation', 3, 90)],
      3,
      1,
      (item) => failures.push(item.id),
    );
    expect(() =>
      paintHighlightSpecs(
        layer,
        [spec('bad-rotation', 3, 45), spec('valid-rotation', 3, 90)],
        3,
        1,
      ),
    ).not.toThrow();
    expect(nodes.map((node) => node.dataset.bsHighlightId)).toEqual(['valid-rotation']);
    expect(failures).toEqual(['bad-rotation']);
  });

  // If `page_size`/`segments` are missing locatorToRects returns empty; the highlight
  // does not vanish silently, it is reported as an orphan and the others are painted.
  it('unpositioned_highlight_is_reported_and_does_not_block_others', () => {
    const layer = document.createElement('div');
    const failures: string[] = [];
    const minimal: HighlightSpec = {
      id: 'minimal',
      color: 'yellow',
      locator: {
        v: 1,
        type: 'pdf',
        page: 3,
        page_label: null,
        rotation: 0,
        quote: '',
        prefix: '',
        suffix: '',
      },
    };
    const nodes = paintHighlightSpecs(layer, [minimal, spec('positioned', 3)], 3, 1, (item) =>
      failures.push(item.id),
    );
    expect(nodes.map((node) => node.dataset.bsHighlightId)).toEqual(['positioned']);
    expect(failures).toEqual(['minimal']);
  });
});

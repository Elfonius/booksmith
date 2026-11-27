import { describe, expect, it } from 'vitest';

import { POINTS_PER_PIXEL } from './comic/engine';
import { REGION_POINTS_PER_PIXEL, comicRegionLocatorJson } from './comic/region';
import { pdfPageGeometry, pdfRegionLocatorJson } from './pdf/region';
import {
  REGION_KEY_FRAME,
  fitRegion,
  isUsableRegion,
  keyFrameForCrop,
  nudgeRegion,
  parseRegionLocator,
  parseRegionRect,
  planRegionCrop,
  pointInBox,
  rectFromPoints,
  regionNotesFromRows,
  regionPercentStyle,
} from './region';

describe('region geometry', () => {
  it('builds a normalized rect from two corners in any order and clamps to the page', () => {
    const rect = rectFromPoints({ x: 0.6, y: 0.8 }, { x: 0.2, y: 0.3 });
    expect(rect.x).toBe(0.2);
    expect(rect.y).toBe(0.3);
    expect(rect.w).toBeCloseTo(0.4, 10);
    expect(rect.h).toBeCloseTo(0.5, 10);
    expect(rectFromPoints({ x: -1, y: 2 }, { x: 5, y: -3 })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('maps pointer positions to the page box and stays normalized under any scale', () => {
    const small = pointInBox(150, 250, { left: 100, top: 200, width: 100, height: 200 });
    const big = pointInBox(200, 300, { left: 100, top: 200, width: 200, height: 400 });
    expect(small).toEqual({ x: 0.5, y: 0.25 });
    expect(big).toEqual(small);
    expect(pointInBox(0, 0, { left: 0, top: 0, width: 0, height: 10 })).toBeNull();
    expect(pointInBox(-50, 999, { left: 0, top: 0, width: 10, height: 10 })).toEqual({
      x: 0,
      y: 1,
    });
  });

  it('rejects accidental clicks and keeps rects inside the page', () => {
    expect(isUsableRegion({ x: 0.1, y: 0.1, w: 0.005, h: 0.3 })).toBe(false);
    expect(isUsableRegion({ x: 0.1, y: 0.1, w: 0.1, h: 0.1 })).toBe(true);
    expect(fitRegion({ x: 0.9, y: 0.95, w: 0.4, h: 0.4 })).toEqual({
      x: 0.6,
      y: 0.6,
      w: 0.4,
      h: 0.4,
    });
  });

  it('keyboard frame starts at 25 percent in the middle; arrows move, shift resizes, never leaves the page', () => {
    expect(REGION_KEY_FRAME).toEqual({ x: 0.375, y: 0.375, w: 0.25, h: 0.25 });
    const moved = nudgeRegion(REGION_KEY_FRAME, 'ArrowRight', false);
    expect(moved.x).toBeCloseTo(0.395, 10);
    expect(moved.w).toBe(0.25);
    const grown = nudgeRegion(REGION_KEY_FRAME, 'ArrowDown', true);
    expect(grown.h).toBeCloseTo(0.27, 10);
    expect(grown.y).toBe(0.375);
    let r = { ...REGION_KEY_FRAME };
    for (let i = 0; i < 100; i++) r = nudgeRegion(r, 'ArrowRight', false);
    expect(r.x + r.w).toBeCloseTo(1, 10);
    for (let i = 0; i < 100; i++) r = nudgeRegion(r, 'ArrowLeft', true);
    expect(r.w).toBeCloseTo(0.04, 10);
    for (let i = 0; i < 100; i++) r = nudgeRegion(r, 'ArrowUp', false);
    expect(r.y).toBe(0);
  });

  it('keyboard frame follows the visible window when edge crop is on (ADR-061)', () => {
    expect(keyFrameForCrop(null)).toEqual({ x: 0.375, y: 0.375, w: 0.25, h: 0.25 });
    // Left 20%, right 0%, top 10%, bottom 30%: window x 0.2..1, y 0.1..0.7 -> center (0.6, 0.4).
    const frame = keyFrameForCrop({ l: 0.2, t: 0.1, r: 0, b: 0.3 });
    expect(frame.w).toBe(0.25);
    expect(frame.h).toBe(0.25);
    expect(frame.x + frame.w / 2).toBeCloseTo(0.6, 10);
    expect(frame.y + frame.h / 2).toBeCloseTo(0.4, 10);
    // Excessive crop: if the window is smaller than the frame the frame fits into the window.
    const tight = keyFrameForCrop({ l: 0.4, t: 0.4, r: 0.4, b: 0.4 });
    expect(tight.x).toBeCloseTo(0.4, 10);
    expect(tight.w).toBeCloseTo(0.2, 10);
    expect(tight.y).toBeCloseTo(0.4, 10);
    expect(tight.h).toBeCloseTo(0.2, 10);
  });

  it('percent style keeps the rect bound to the page box (zoom, spread and RTL need no maths)', () => {
    expect(regionPercentStyle({ x: 0.125, y: 0.25, w: 0.5, h: 0.1 })).toEqual({
      left: '12.500%',
      top: '25.000%',
      width: '50.000%',
      height: '10.000%',
    });
  });
});

describe('region locator parsing (untrusted data)', () => {
  const good = '{"v":1,"type":"comic","page":12,"region":{"x":0.05,"y":0.4,"w":0.9,"h":0.28}}';

  it('reads comic and pdf region locators', () => {
    expect(parseRegionLocator(good)).toEqual({
      page: 12,
      rect: { x: 0.05, y: 0.4, w: 0.9, h: 0.28 },
    });
    expect(
      parseRegionLocator('{"v":1,"type":"pdf","page":3,"region":{"x":0,"y":0,"w":1,"h":1}}'),
    ).not.toBeNull();
  });

  it('ignores broken or unsafe rects instead of drawing them', () => {
    for (const bad of [
      'not json',
      '[]',
      '{"v":2,"type":"pdf","page":1,"region":{"x":0,"y":0,"w":1,"h":1}}',
      '{"v":1,"type":"text","page":1,"region":{"x":0,"y":0,"w":1,"h":1}}',
      '{"v":1,"type":"pdf","page":0,"region":{"x":0,"y":0,"w":1,"h":1}}',
      '{"v":1,"type":"pdf","page":1}',
      '{"v":1,"type":"pdf","page":1,"region":{"x":0.9,"y":0,"w":0.5,"h":0.5}}',
      '{"v":1,"type":"pdf","page":1,"region":{"x":0,"y":0,"w":0,"h":0.5}}',
      '{"v":1,"type":"pdf","page":1,"region":{"x":"0","y":0,"w":1,"h":1}}',
      '{"v":1,"type":"pdf","page":1,"region":{"x":0,"y":0,"w":1,"h":1,"z":1}}',
    ]) {
      expect(parseRegionLocator(bad), bad).toBeNull();
    }
    expect(parseRegionRect(null)).toBeNull();
  });

  it('lists only valid region rows, ordered by page then creation', () => {
    const row = (id: string, kind: string, json: string, at: string) => ({
      id,
      kind,
      color: 'green',
      note: null,
      locator_json: json,
      anchored_hash: 'q',
      created_at: at,
    });
    const notes = regionNotesFromRows([
      row('b', 'region', good, '2'),
      row('x', 'highlight', good, '1'),
      row('bad', 'region', '{"v":1,"type":"comic","page":1}', '1'),
      row('a', 'region', good.replace('"page":12', '"page":3'), '5'),
    ]);
    expect(notes.map((n) => n.id)).toEqual(['a', 'b']);
  });
});

describe('format locators (spec 5.3)', () => {
  it('comic: page_size in image pixels, no text selection fields', () => {
    expect(REGION_POINTS_PER_PIXEL).toBe(POINTS_PER_PIXEL);
    const json = comicRegionLocatorJson(
      12,
      { x: 0.05, y: 0.4, w: 0.9, h: 0.28 },
      { pageSize: { w: 1200, h: 1800 } },
    );
    expect(JSON.parse(json)).toEqual({
      v: 1,
      type: 'comic',
      page: 12,
      page_size: { w: 1600, h: 2400 },
      region: { x: 0.05, y: 0.4, w: 0.9, h: 0.28 },
    });
    expect(json).not.toContain('quote');
    expect(json).not.toContain('segments');
    expect(
      JSON.parse(comicRegionLocatorJson(1, { x: 0, y: 0, w: 0.5, h: 0.5 })),
    ).not.toHaveProperty('page_size');
  });

  it('pdf: unrotated page_size and display rotation come from the viewport', () => {
    const geometry = pdfPageGeometry({
      scale: 2,
      viewport: { width: 1584, height: 1224, rotation: 90 },
    });
    expect(geometry).toEqual({ pageSize: { w: 612, h: 792 }, rotation: 90 });
    const parsed = JSON.parse(
      pdfRegionLocatorJson(7, { x: 0.1, y: 0.22, w: 0.45, h: 0.3 }, geometry),
    );
    expect(parsed).toEqual({
      v: 1,
      type: 'pdf',
      page: 7,
      page_size: { w: 612, h: 792 },
      rotation: 90,
      region: { x: 0.1, y: 0.22, w: 0.45, h: 0.3 },
    });
    expect(pdfPageGeometry(null)).toEqual({});
    expect(parseRegionLocator(JSON.stringify(parsed))?.page).toBe(7);
  });
});

describe('crop plan', () => {
  it('fills the target width, follows the region aspect and caps the page size', () => {
    const plan = planRegionCrop({ x: 0.1, y: 0.2, w: 0.5, h: 0.25 }, 1.5, 160, 120, 960);
    expect(plan).not.toBeNull();
    expect(plan?.width).toBe(160);
    expect(plan?.height).toBe(120);
    expect(plan?.pageWidth).toBeLessThanOrEqual(960);
    expect(plan?.source.w).toBeCloseTo((plan?.pageWidth ?? 0) * 0.5, 6);
    const tall = planRegionCrop({ x: 0, y: 0, w: 0.1, h: 0.9 }, 1.5, 160, 120, 960);
    expect(tall?.height).toBe(120);
    expect(planRegionCrop({ x: 0, y: 0, w: 0, h: 1 }, 1.5, 160, 120, 960)).toBeNull();
  });
});

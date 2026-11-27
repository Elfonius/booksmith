import { describe, expect, it } from 'vitest';

import {
  pageFromLocatorJson,
  pageLocationFromLocatorJson,
  pageLocatorJson,
  progressLocatorJson,
} from './locator';

describe('format-neutral locator envelope', () => {
  it('reads page and ratio for pdf and comic locators', () => {
    expect(pageLocationFromLocatorJson('{"v":1,"type":"pdf","page":4,"ratio":0.25}')).toEqual({
      page: 4,
      ratio: 0.25,
    });
    expect(pageLocationFromLocatorJson('{"v":1,"type":"comic","page":9}')).toEqual({
      page: 9,
      ratio: 0,
    });
    expect(pageFromLocatorJson('{"v":1,"type":"comic","page":2,"ratio":2}')).toBe(2);
    expect(pageLocationFromLocatorJson('{"v":1,"type":"comic","page":2,"ratio":2}')?.ratio).toBe(1);
    // In EPUB the UI page is the spine order; start/end is a required range.
    expect(
      pageLocationFromLocatorJson('{"v":1,"type":"epub","spine":5,"start":3,"end":9,"ratio":0.4}'),
    ).toEqual({ page: 5, ratio: 0.4 });
    expect(pageFromLocatorJson('{"v":1,"type":"epub","spine":2,"start":0,"end":0}')).toBe(2);
  });

  it('rejects other types, bad pages and non-objects', () => {
    for (const bad of [
      'not json',
      '[]',
      'null',
      '{"v":2,"type":"comic","page":1}',
      '{"v":1,"type":"epub","page":1}',
      '{"v":1,"type":"epub","spine":1,"start":5,"end":3}',
      '{"v":1,"type":"epub","spine":0,"start":0,"end":0}',
      '{"v":1,"type":"comic","page":0}',
      '{"v":1,"type":"comic","page":1.5}',
      '{"v":1,"type":"comic","page":"3"}',
      '{"v":1,"type":"comic"}',
    ]) {
      expect(pageLocationFromLocatorJson(bad), bad).toBeNull();
    }
  });

  it('builds page-only and progress locators with the engine family', () => {
    expect(JSON.parse(pageLocatorJson('comic', 7))).toEqual({ v: 1, type: 'comic', page: 7 });
    expect(JSON.parse(pageLocatorJson('pdf', 7))).toEqual({ v: 1, type: 'pdf', page: 7 });
    expect(JSON.parse(progressLocatorJson('comic', 3, 0.5))).toEqual({
      v: 1,
      type: 'comic',
      page: 3,
      ratio: 0.5,
    });
    // If the ratio is missing or invalid it is not written; out of range is clamped.
    expect(JSON.parse(progressLocatorJson('pdf', 3))).toEqual({ v: 1, type: 'pdf', page: 3 });
    expect(JSON.parse(progressLocatorJson('pdf', 3, Number.NaN))).toEqual({
      v: 1,
      type: 'pdf',
      page: 3,
    });
    expect(JSON.parse(progressLocatorJson('pdf', 3, 5)).ratio).toBe(1);
    expect(JSON.parse(pageLocatorJson('epub', 4))).toEqual({
      v: 1,
      type: 'epub',
      spine: 4,
      start: 0,
      end: 0,
    });
    expect(JSON.parse(progressLocatorJson('epub', 4, 0.25))).toEqual({
      v: 1,
      type: 'epub',
      spine: 4,
      start: 0,
      end: 0,
      ratio: 0.25,
    });
  });
});

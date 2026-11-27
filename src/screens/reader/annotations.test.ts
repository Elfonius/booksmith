// Bookmark and panel-note transforms and persistence calls.
import { describe, expect, it } from 'vitest';

import type { AnnotationSummary, Ipc } from '../../ipc';
import {
  bookmarksFromAnnotations,
  notesFromAnnotations,
  removeBookmark,
  toggleBookmarkForPage,
} from './annotations';

function annotation(over: Partial<AnnotationSummary> & { id: string }): AnnotationSummary {
  return {
    book_id: 'b1',
    kind: 'bookmark',
    color: null,
    quote: null,
    note: null,
    locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 1 }),
    anchored_hash: 'q:b1',
    created_at: '2026-11-10T09:00:00Z',
    ...over,
  };
}

interface Recorded {
  name: string;
  args: unknown;
}

function fakeIpc(): { ipc: Ipc; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const ipc = {
    async call(name: string, args: unknown) {
      calls.push({ name, args });
      return null;
    },
  } as unknown as Ipc;
  return { ipc, calls };
}

describe('bookmarksFromAnnotations', () => {
  it('keeps only this book bookmarks, sorts by page and carries the label', () => {
    const bookmarks = bookmarksFromAnnotations([
      annotation({
        id: 'b2',
        note: 'Settlement',
        locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 8 }),
      }),
      annotation({ id: 'h1', kind: 'highlight' }),
      annotation({ id: 'bad', locator_json: '{"v":1,' }),
      annotation({ id: 'b1', locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 3 }) }),
    ]);
    expect(bookmarks.map((entry) => [entry.id, entry.page, entry.label])).toEqual([
      ['b1', 3, null],
      ['b2', 8, 'Settlement'],
    ]);
  });
});

describe('notesFromAnnotations', () => {
  it('keeps highlights, regions and page notes but not bookmarks', () => {
    const notes = notesFromAnnotations([
      annotation({ id: 'b1' }),
      annotation({ id: 'h2', kind: 'highlight', quote: 'alıntı' }),
      annotation({ id: 'r1', kind: 'region' }),
      annotation({ id: 'n1', kind: 'page_note', note: 'not' }),
      annotation({ id: 'bad', kind: 'highlight', locator_json: '{"v":1,' }),
    ]);
    expect(notes.map((entry) => [entry.id, entry.page])).toEqual([
      ['h2', 1],
      ['r1', 1],
      ['n1', 1],
    ]);
  });
});

describe('bookmark persistence (annotation_create / annotation_delete)', () => {
  it('adds a bookmark as page-only annotation', async () => {
    const { ipc, calls } = fakeIpc();
    const result = await toggleBookmarkForPage(ipc, 'b1', 'q:b1', 7, null);
    expect(result).toBe('added');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.name).toBe('annotation_create');
    expect(calls[0]?.args).toMatchObject({
      input: {
        book_id: 'b1',
        kind: 'bookmark',
        color: null,
        quote: null,
        note: null,
        anchored_hash: 'q:b1',
      },
    });
    const args = calls[0]?.args as { input: { locator_json: string } };
    expect(JSON.parse(args.input.locator_json)).toEqual({ v: 1, type: 'pdf', page: 7 });
  });

  it('removes the existing bookmark row instead of writing another', async () => {
    const { ipc, calls } = fakeIpc();
    const result = await toggleBookmarkForPage(ipc, 'b1', 'q:b1', 7, 'bm-1');
    expect(result).toBe('removed');
    expect(calls).toEqual([{ name: 'annotation_delete', args: { id: 'bm-1' } }]);
  });

  it('removeBookmark uses annotation_delete', async () => {
    const { ipc, calls } = fakeIpc();
    await removeBookmark(ipc, 'bm-2');
    expect(calls).toEqual([{ name: 'annotation_delete', args: { id: 'bm-2' } }]);
  });
});

import { describe, expect, it } from 'vitest';

import type { SeriesGroup } from '../../ipc';
import type { LibraryBook } from '../libraryData';
import { buildEntries, entryId, pickNextVolume, stackId, stackKeyOf } from './seriesView';

function book(id: string, over: Partial<LibraryBook> = {}): LibraryBook {
  return {
    id,
    title: id,
    author: null,
    format: 'cbz',
    kind: 'comic',
    progress: null,
    lastOpened: null,
    added: null,
    minutes: null,
    shelf: null,
    cover: `/art/${id}.png`,
    pages: null,
    page: null,
    missing: false,
    quickHash: `q:${id}`,
    ...over,
  };
}

function group(key: string, ids: string[], over: Partial<SeriesGroup> = {}): SeriesGroup {
  return {
    key,
    name: key.toUpperCase(),
    manual: false,
    members: ids.map((id, index) => ({ book_id: id, volume: index + 1 })),
    finished: 0,
    next_book_id: null,
    last_read_at: null,
    last_read_book_id: null,
    ...over,
  };
}

describe('buildEntries', () => {
  const shown = [book('x'), book('b2'), book('y'), book('b1'), book('b3')];
  const groups = [group('berserk', ['b1', 'b2', 'b3'])];

  it('folds_members_into_one_stack_at_the_first_member_position_keeping_the_order', () => {
    const entries = buildEntries(shown, groups, null);
    expect(entries.map(entryId)).toEqual(['x', stackId('berserk'), 'y']);
    const stack = entries[1];
    expect(stack?.kind === 'stack' && stack.members.map((m) => m.id)).toEqual(['b1', 'b2', 'b3']);
  });

  it('a_lone_remaining_volume_stays_a_plain_card', () => {
    const entries = buildEntries([book('b2'), book('x')], groups, null);
    expect(entries.map(entryId)).toEqual(['b2', 'x']);
  });

  it('an_open_series_lists_only_its_filtered_volumes_in_rust_order_with_numbers', () => {
    const entries = buildEntries(shown, groups, 'berserk');
    expect(entries.map(entryId)).toEqual(['b1', 'b2', 'b3']);
    expect(entries.map((e) => (e.kind === 'book' ? e.volume : null))).toEqual([1, 2, 3]);
    const filtered = buildEntries([book('b3'), book('b1')], groups, 'berserk');
    expect(filtered.map(entryId)).toEqual(['b1', 'b3']);
  });

  it('an_unknown_open_key_falls_back_to_the_plain_stacked_list', () => {
    expect(buildEntries(shown, groups, 'yok').map(entryId)).toEqual(['x', stackId('berserk'), 'y']);
  });

  it('stack_ids_round_trip', () => {
    expect(stackKeyOf(stackId('a b'))).toBe('a b');
    expect(stackKeyOf('b1')).toBeNull();
  });
});

describe('pickNextVolume', () => {
  const books = [book('b1'), book('b2'), book('b3', { missing: true }), book('c1'), book('c2')];

  it('picks_the_most_recently_read_series_with_an_openable_next_volume', () => {
    const older = group('a', ['b1', 'b2'], {
      next_book_id: 'b2',
      last_read_at: '2026-11-01T10:00:00Z',
      last_read_book_id: 'b1',
    });
    const newer = group('c', ['c1', 'c2'], {
      next_book_id: 'c2',
      last_read_at: '2026-11-05T10:00:00Z',
      last_read_book_id: 'c1',
    });
    const info = pickNextVolume([older, newer], books);
    expect(info?.next.id).toBe('c2');
    expect(info?.done?.id).toBe('c1');
    expect(info?.doneVolume).toBe(1);
    expect(info?.nextVolume).toBe(2);
  });

  it('skips_missing_files_and_groups_without_a_next_volume', () => {
    const missing = group('m', ['b2', 'b3'], {
      next_book_id: 'b3',
      last_read_at: '2026-11-09T10:00:00Z',
    });
    const none = group('n', ['c1', 'c2'], { last_read_at: '2026-11-09T10:00:00Z' });
    expect(pickNextVolume([missing, none], books)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';

import type { BookSummary } from '../ipc';
import { fakeIpc } from '../test/render';
import { MAX_DROP_PATHS, addDroppedPaths, dropPathsOf } from './libraryDrop';

const BOOK: BookSummary = {
  id: 'b1',
  title: 'Kitap',
  format: 'pdf',
  file_size: 1,
  quick_hash: 'q',
  last_opened_at: null,
  added_at: '2026-10-01T10:00:00Z',
  author: null,
  page_count: null,
  current_page: null,
  progress: null,
  missing: false,
};

describe('dropPathsOf', () => {
  it('reads_string_paths_and_ignores_malformed_payloads', () => {
    expect(dropPathsOf({ paths: ['C:\\a.pdf', 'D:\\b.epub'], position: {} })).toEqual([
      'C:\\a.pdf',
      'D:\\b.epub',
    ]);
    expect(dropPathsOf(null)).toEqual([]);
    expect(dropPathsOf('x')).toEqual([]);
    expect(dropPathsOf({})).toEqual([]);
    expect(dropPathsOf({ paths: 'C:\\a.pdf' })).toEqual([]);
    expect(dropPathsOf({ paths: [1, '', null, 'C:\\ok.pdf'] })).toEqual(['C:\\ok.pdf']);
  });
});

describe('addDroppedPaths', () => {
  it('sends_every_path_to_open_picked_path_in_order_and_classifies_the_rust_errors', async () => {
    const seen: (string | null)[] = [];
    const ipc = fakeIpc({
      open_picked_path: async ({ grant }) => {
        seen.push(grant);
        if (grant === 'C:\\x\\foto.png') {
          throw { code: 'unsupported-extension', message: 'x' };
        }
        if (grant === '\\\\srv\\p\\a.pdf') throw { code: 'network-path', message: 'x' };
        if (grant === 'C:\\x\\yok.pdf') throw new Error('not an IpcError');
        return { ...BOOK, id: grant };
      },
    });
    const outcome = await addDroppedPaths(ipc, [
      'C:\\x\\a.pdf',
      'C:\\x\\foto.png',
      '\\\\srv\\p\\a.pdf',
      'C:\\x\\yok.pdf',
      'C:\\x\\b.epub',
    ]);
    expect(seen).toEqual([
      'C:\\x\\a.pdf',
      'C:\\x\\foto.png',
      '\\\\srv\\p\\a.pdf',
      'C:\\x\\yok.pdf',
      'C:\\x\\b.epub',
    ]);
    expect(outcome.added.map((book) => book.id)).toEqual(['C:\\x\\a.pdf', 'C:\\x\\b.epub']);
    expect(outcome.unsupported).toBe(1);
    expect(outcome.failed).toEqual(['network-path', 'unknown']);
  });

  it('counts_paths_beyond_the_cap_as_too_many_instead_of_dropping_them_silently', async () => {
    const ipc = fakeIpc({ open_picked_path: async () => BOOK });
    const paths = Array.from({ length: MAX_DROP_PATHS + 3 }, (_, index) => `C:\\k\\${index}.pdf`);
    const outcome = await addDroppedPaths(ipc, paths);
    expect(outcome.added).toHaveLength(MAX_DROP_PATHS);
    expect(outcome.failed).toEqual(['too-many-paths', 'too-many-paths', 'too-many-paths']);
    expect(ipc.calls.open_picked_path).toBe(MAX_DROP_PATHS);
  });
});

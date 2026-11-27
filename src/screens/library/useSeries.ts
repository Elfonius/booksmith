/**
 * The library's series: loads the `series_list` response and writes manual corrections (`book_series_set`,
 * `series_rename`). A series is derived; Rust recomputes it on every call. The writing commands return the current list,
 * so stacks update in a single round trip. A load error is a silent degradation: without series info the library keeps
 * working with the plain list (books do not disappear). In mock/prototype mode no series call is made.
 */

import { useCallback, useEffect, useState } from 'react';

import type { Ipc, SeriesGroup } from '../../ipc';

export type SeriesChoice =
  { mode: 'auto' } | { mode: 'off' } | { mode: 'name'; name: string; volume: string | null };

export interface SeriesView {
  groups: readonly SeriesGroup[];
  /** The first response (or error) arrived; the series key in the address is not removed before this. Always `true` in the mock. */
  ready: boolean;
  /** Manual selection: updates the stacks; an error is thrown to the caller (the dialog shows the error). */
  choose: (bookId: string, choice: SeriesChoice) => Promise<void>;
  /** The same name for all volumes of the stack; returns the current list (the key changes with the name). */
  rename: (key: string, name: string) => Promise<readonly SeriesGroup[]>;
}

const NONE: readonly SeriesGroup[] = [];

/**
 * @param reloadToken increments when the library refreshes (a book added/removed); the series is also re-read.
 */
export function useSeries(ipc: Ipc, mock: boolean, reloadToken: number): SeriesView {
  const [groups, setGroups] = useState<readonly SeriesGroup[]>(NONE);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (mock) return undefined;
    let active = true;
    ipc.call('series_list').then(
      (list) => {
        if (!active) return;
        setGroups(list);
        setLoaded(true);
      },
      () => {
        if (!active) return;
        setGroups(NONE);
        setLoaded(true);
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, mock, reloadToken]);

  const choose = useCallback(
    async (bookId: string, choice: SeriesChoice): Promise<void> => {
      const list = await ipc.call(
        'book_series_set',
        choice.mode === 'name'
          ? { bookId, mode: 'name', name: choice.name, volume: choice.volume }
          : { bookId, mode: choice.mode },
      );
      setGroups(list);
    },
    [ipc],
  );

  const rename = useCallback(
    async (key: string, name: string): Promise<readonly SeriesGroup[]> => {
      const list = await ipc.call('series_rename', { key, name });
      setGroups(list);
      return list;
    },
    [ipc],
  );

  return { groups, ready: mock || loaded, choose, rename };
}

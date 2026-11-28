/**
 * Shelves (collections) state in the library: the shelf list, the selected shelf's book ids and shelf actions
 * (create / rename / delete + Undo / remove book from shelf + Undo). The logic comes from the old Collections screen
 * and was moved as it was; business rules are in Rust (`shelf_*` commands), here there are only state and
 * notifications. The selected shelf lives in the address as `collection=<id>`; `first` comes from the old `?view=collections` address
 * and resolves to the first shelf (no selection if there is no shelf).
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { t } from '../../i18n';
import { isIpcError, type BookSummary, type Ipc, type ShelfSummary } from '../../ipc';
import { useToast } from '../../shell/ui';
import { reasonOf, shelfDisplayName } from '../Collections';

/** Undo window (same as other screens: 10 s). */
const UNDO_MS = 10_000;

/** A constant empty set given while membership loads (does not produce a new object on every render). */
const EMPTY: ReadonlySet<string> = new Set();

export type ShelvesStatus = 'loading' | 'ready' | 'error';

export interface ShelfView {
  status: ShelvesStatus;
  shelves: readonly ShelfSummary[];
  selectedId: string | null;
  selected: ShelfSummary | null;
  /** Book ids of the selected shelf; `null` if no shelf is selected. An empty set while membership loads (and `loading`). */
  memberIds: ReadonlySet<string> | null;
  /** The selected shelf's members are loading (a skeleton is shown; "shelf is empty" does not appear by mistake). */
  loading: boolean;
  /** An error occurred while loading the selected shelf's books. */
  memberError: boolean;
  select: (id: string | null) => void;
  retry: () => void;
  retryMembers: () => void;
  /** Refreshes the shelf list and the selected shelf's membership after adding/removing a book. */
  refresh: () => void;
  /** The create dialog finished successfully: the shelf enters the list and is selected. */
  created: (shelf: ShelfSummary) => void;
  /** Rename finished. */
  renamed: (shelf: ShelfSummary) => void;
  /** Delete the selected shelf (no confirmation + [Undo]); books stay in the library. */
  removeSelected: () => Promise<void>;
  /** Remove the book from the selected shelf (+ [Undo]). */
  removeBook: (book: Pick<BookSummary, 'id' | 'title'>) => Promise<void>;
  /** A book was added to a shelf (dialog finished): membership and counters are refreshed. */
  added: (count: number) => void;
}

export function useShelves(ipc: Ipc, initial: string | null): ShelfView {
  const toast = useToast();
  const [status, setStatus] = useState<ShelvesStatus>('loading');
  const [reload, setReload] = useState(0);
  const [shelves, setShelves] = useState<ShelfSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initial === 'first' ? null : initial);
  const [members, setMembers] = useState<{ id: string; ids: ReadonlySet<string> } | null>(null);
  const [memberReload, setMemberReload] = useState(0);
  const [memberError, setMemberError] = useState(false);
  /** The first selection coming from the address is resolved only on the first load (later refreshes do not overwrite the selection). */
  const initialRef = useRef<string | null>(initial);

  useEffect(() => {
    let active = true;
    setStatus('loading');
    ipc.call('shelf_list').then(
      (list) => {
        if (!active) return;
        setShelves(list);
        setStatus('ready');
        const wanted = initialRef.current;
        initialRef.current = null;
        setSelectedId((current) => {
          if (wanted === 'first') {
            return list.find((row) => row.kind !== 'system')?.id ?? list[0]?.id ?? null;
          }
          const candidate = wanted ?? current;
          return candidate !== null && list.some((row) => row.id === candidate) ? candidate : null;
        });
      },
      () => {
        if (active) setStatus('error');
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, reload]);

  useEffect(() => {
    if (selectedId === null) {
      setMembers(null);
      setMemberError(false);
      return undefined;
    }
    let active = true;
    setMemberError(false);
    ipc.call('shelf_books', { shelfId: selectedId }).then(
      (rows) => {
        if (active) {
          setMemberError(false);
          setMembers({ id: selectedId, ids: new Set(rows.map((row) => row.id)) });
        }
      },
      () => {
        if (active) {
          setMemberError(true);
          setMembers({ id: selectedId, ids: new Set() });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, selectedId, memberReload]);

  const refreshList = useCallback(async (): Promise<void> => {
    try {
      setShelves(await ipc.call('shelf_list'));
    } catch {
      // Counter refresh is silent; the main data is already on screen.
    }
  }, [ipc]);

  const selected = shelves.find((row) => row.id === selectedId) ?? null;
  const loading = selectedId !== null && (members === null || members.id !== selectedId);
  const memberIds: ReadonlySet<string> | null =
    selectedId === null
      ? null
      : members !== null && members.id === selectedId
        ? members.ids
        : EMPTY;

  const select = useCallback((id: string | null): void => {
    setSelectedId(id);
  }, []);

  const created = useCallback(
    (shelf: ShelfSummary): void => {
      setShelves((current) => [...current, shelf]);
      setSelectedId(shelf.id);
      toast(t('col.live.created', { name: shelf.name }));
    },
    [toast],
  );

  const renamed = useCallback(
    (shelf: ShelfSummary): void => {
      setShelves((current) => current.map((row) => (row.id === shelf.id ? shelf : row)));
      toast(t('col.live.renamed', { name: shelf.name }));
      void refreshList();
    },
    [refreshList, toast],
  );

  const undoDelete = useCallback(
    async (entry: { name: string; bookIds: readonly string[] }): Promise<void> => {
      try {
        const restored = await ipc.call('shelf_create', { name: entry.name });
        for (const bookId of entry.bookIds) {
          await ipc.call('shelf_add_book', { shelfId: restored.id, bookId });
        }
        setShelves(await ipc.call('shelf_list'));
        setSelectedId(restored.id);
      } catch (thrown: unknown) {
        toast(t('col.error.restore', { reason: reasonOf(thrown) }));
      }
    },
    [ipc, toast],
  );

  const removeSelected = useCallback(async (): Promise<void> => {
    if (selected === null) return;
    const entry = { name: selected.name, bookIds: [...(memberIds ?? [])] };
    try {
      await ipc.call('shelf_delete', { shelfId: selected.id });
    } catch (thrown: unknown) {
      toast(t('col.error.delete', { reason: reasonOf(thrown) }));
      return;
    }
    setShelves((current) => current.filter((row) => row.id !== selected.id));
    setSelectedId(null);
    toast(t('col.live.deleted', { name: shelfDisplayName(selected) }), {
      label: t('toast.undo'),
      onAction: () => void undoDelete(entry),
      ttlMs: UNDO_MS,
    });
  }, [ipc, memberIds, selected, toast, undoDelete]);

  const removeBook = useCallback(
    async (book: Pick<BookSummary, 'id' | 'title'>): Promise<void> => {
      if (selected === null) return;
      try {
        await ipc.call('shelf_remove_book', { shelfId: selected.id, bookId: book.id });
      } catch (thrown: unknown) {
        if (isIpcError(thrown) && thrown.code === 'conflict') {
          toast(t('col.error.removeBuiltIn'));
        } else {
          toast(t('col.error.remove', { reason: reasonOf(thrown) }));
        }
        return;
      }
      setMembers((current) => {
        if (current === null || current.id !== selected.id) return current;
        const next = new Set(current.ids);
        next.delete(book.id);
        return { id: current.id, ids: next };
      });
      void refreshList();
      toast(t('col.live.removed', { title: book.title, name: shelfDisplayName(selected) }), {
        label: t('toast.undo'),
        onAction: () => {
          void ipc.call('shelf_add_book', { shelfId: selected.id, bookId: book.id }).then(
            () => {
              setMemberReload((value) => value + 1);
              void refreshList();
            },
            (thrown: unknown) => {
              toast(t('col.error.add', { reason: reasonOf(thrown) }));
            },
          );
        },
        ttlMs: UNDO_MS,
      });
    },
    [ipc, refreshList, selected, toast],
  );

  const added = useCallback(
    (count: number): void => {
      setMemberReload((value) => value + 1);
      void refreshList();
      if (selected !== null) {
        toast(t('col.live.addedn', { count, name: shelfDisplayName(selected) }));
      }
    },
    [refreshList, selected, toast],
  );

  const retry = useCallback((): void => {
    setReload((value) => value + 1);
  }, []);

  const retryMembers = useCallback((): void => {
    setMemberError(false);
    setMemberReload((value) => value + 1);
  }, []);

  const refresh = useCallback((): void => {
    void refreshList();
    setMemberReload((value) => value + 1);
  }, [refreshList]);

  return {
    status,
    shelves,
    selectedId,
    selected,
    memberIds,
    loading,
    memberError,
    select,
    retry,
    retryMembers,
    refresh,
    created,
    renamed,
    removeSelected,
    removeBook,
    added,
  };
}

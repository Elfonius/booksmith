/**
 * Shelf (collection) pieces: the "Shelves" selector and strip in the library use the dialogs and
 * fields in this file. There is no separate Collections screen (removed from the sidebar; `?view=collections`
 * redirects to the shelves view in the library). What remains in this file: the create-shelf dialog, the add-book-to-shelf
 * dialog (Turkish-folded search), the inline rename field and the "Add to shelf" dialog in the card menu.
 * Books come from the `shelf_*` IPCs; business rules are in Rust.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { t, type MessageKey } from '../i18n';
import { isIpcError, LIBRARY_PAGE_MAX, type Ipc, type ShelfSummary } from '../ipc';
import { errorKeyOf } from '../ipc/errorKey';
import { fold } from '../readers/pdf/fold';
import { ThemedIcon } from '../shell/icons';
import { Dialog, useToast } from '../shell/ui';
import { coverFor, fromSummary, type LibraryBook } from './libraryData';
import '../styles/library.css';
import '../styles/collections.css';

const NAME_MAX = 80;

const SYSTEM_SHELF_KEYS: Readonly<Record<string, MessageKey>> = {
  'sys-books': 'lib.kind.book',
  'sys-comics': 'lib.kind.comic',
  'sys-articles': 'lib.kind.article',
};

/** Folded EN and TR names of built-in shelves (used to disambiguate pre-existing manual shelves). */
const RESERVED_SYSTEM_SHELF_FOLDS: ReadonlySet<string> = new Set(
  ['Books', 'Comics', 'Articles', 'Kitap', 'Çizgiroman', 'Makale'].map((label) => fold(label)),
);

/**
 * Localized display name for built-in (`kind === 'system'`) shelves; pre-existing manual shelves
 * whose folded name collides with a built-in shelf get a disambiguating suffix.
 */
export function shelfDisplayName(shelf: Pick<ShelfSummary, 'id' | 'name' | 'kind'>): string {
  if (shelf.kind === 'system') {
    const key = SYSTEM_SHELF_KEYS[shelf.id];
    return key === undefined ? shelf.name : t(key);
  }
  if (RESERVED_SYSTEM_SHELF_FOLDS.has(fold(shelf.name))) {
    return t('col.disambig.manual', { name: shelf.name });
  }
  return shelf.name;
}

type LoadState = 'loading' | 'ready' | 'error';

export function reasonOf(error: unknown): string {
  return t(errorKeyOf(isIpcError(error) ? error.code : 'unknown'));
}

/** Create error: an empty name and a Turkish-folded conflict are stated in clear text. */
function createErrorOf(error: unknown): string {
  const code = isIpcError(error) ? error.code : 'unknown';
  if (code === 'conflict') return t('col.error.conflict');
  if (code === 'invalid-argument') return t('col.error.empty');
  return t('col.error.create', { reason: t(errorKeyOf(code)) });
}

function renameErrorOf(error: unknown): string {
  const code = isIpcError(error) ? error.code : 'unknown';
  if (code === 'conflict') return t('col.error.conflict');
  if (code === 'invalid-argument') return t('col.error.empty');
  return t('col.error.rename', { reason: t(errorKeyOf(code)) });
}

/** All pages of the library; for the add-book-to-shelf list. */
async function loadLibraryBooks(ipc: Ipc): Promise<LibraryBook[]> {
  const books: LibraryBook[] = [];
  let offset = 0;
  let total = Number.POSITIVE_INFINITY;
  while (offset < total) {
    const page = await ipc.call('library_books', { offset, limit: LIBRARY_PAGE_MAX });
    for (const item of page.items) books.push(fromSummary(item));
    total = page.total;
    if (page.items.length === 0) break;
    offset += page.items.length;
  }
  return books;
}

/** Shared skeleton row for the loading view. */
function SkeletonRows({ count }: { count: number }): ReactNode {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <span
          className={`bs-col-skel-row${index % 3 === 0 ? ' short' : ''}`}
          aria-hidden="true"
          key={`skeleton-${index}`}
        />
      ))}
    </>
  );
}

/* ---------------------------------------------------------------- new shelf */

export function CreateShelfDialog({
  ipc,
  onClose,
  onCreated,
}: {
  ipc: Ipc;
  onClose: () => void;
  onCreated: (shelf: ShelfSummary) => void;
}): ReactNode {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const shelf = await ipc.call('shelf_create', { name });
      busyRef.current = false;
      onCreated(shelf);
      onClose();
    } catch (thrown: unknown) {
      busyRef.current = false;
      setBusy(false);
      setError(createErrorOf(thrown));
    }
  }, [ipc, name, onClose, onCreated]);

  return (
    <Dialog
      title={t('col.new')}
      onClose={() => {
        if (!busyRef.current) onClose();
      }}
      actions={[
        { label: t('ui.cancel') },
        {
          label: t('col.new.create'),
          primary: true,
          onClick: () => {
            void submit();
          },
        },
      ]}
      body={
        <div className="bs-col-form">
          <label className="bs-col-label">
            <span>{t('col.new.name')}</span>
            <input
              ref={inputRef}
              className="bs-col-input"
              type="text"
              maxLength={NAME_MAX}
              placeholder={t('col.new.ph')}
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
          </label>
          {error === null ? null : (
            <p className="bs-col-error" role="alert">
              {error}
            </p>
          )}
        </div>
      }
    />
  );
}

/* ---------------------------------------------------------------- remove/add book from shelf */

export function AddBooksDialog({
  ipc,
  shelf,
  existingIds,
  onClose,
  onAdded,
}: {
  ipc: Ipc;
  shelf: ShelfSummary;
  existingIds: ReadonlySet<string>;
  onClose: () => void;
  onAdded: (count: number) => void;
}): ReactNode {
  const toast = useToast();
  const [state, setState] = useState<LoadState>('loading');
  const [library, setLibrary] = useState<LibraryBook[]>([]);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [reload, setReload] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    setState('loading');
    loadLibraryBooks(ipc).then(
      (books) => {
        if (!active) return;
        setLibrary(books);
        setState('ready');
      },
      () => {
        if (active) setState('error');
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, reload]);

  useEffect(() => {
    if (state === 'ready') searchRef.current?.focus();
  }, [state]);

  const tokens = useMemo(() => fold(query).split(' ').filter(Boolean), [query]);
  const visible = useMemo(
    () =>
      library.filter((book) => {
        if (existingIds.has(book.id)) return false;
        const text = fold(`${book.title} ${book.author ?? ''}`);
        return tokens.every((token) => text.includes(token));
      }),
    [existingIds, library, tokens],
  );

  const submit = useCallback((): void => {
    const ids = [...picked];
    if (ids.length === 0) return;
    void Promise.all(
      ids.map((bookId) => ipc.call('shelf_add_book', { shelfId: shelf.id, bookId })),
    ).then(
      () => onAdded(ids.length),
      (error: unknown) => {
        toast(t('col.error.add', { reason: reasonOf(error) }));
      },
    );
  }, [ipc, onAdded, picked, shelf.id, toast]);

  let body: ReactNode;
  if (state === 'loading') {
    body = (
      <div className="bs-col-add" aria-busy="true">
        <p className="bs-sr" role="status">
          {t('mi.loading')}
        </p>
        <SkeletonRows count={4} />
      </div>
    );
  } else if (state === 'error') {
    body = (
      <div className="bs-col-add" role="alert">
        <p>{t('col.error.load.p')}</p>
        <button
          type="button"
          className="bs-btn bs-btn-plate"
          onClick={() => setReload((value) => value + 1)}
        >
          {t('col.error.retry')}
        </button>
      </div>
    );
  } else {
    body = (
      <div className="bs-col-add">
        <label className="bs-col-search">
          <ThemedIcon name="search" />
          <input
            ref={searchRef}
            type="search"
            autoComplete="off"
            spellCheck={false}
            className="bs-col-input"
            placeholder={t('col.add.ph')}
            aria-label={t('col.add.search')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <ul
          className="bs-col-addlist"
          aria-label={t('col.add.h', { name: shelfDisplayName(shelf) })}
        >
          {visible.length === 0 ? (
            <li className="bs-col-addnone">{t('col.add.none')}</li>
          ) : (
            visible.map((book) => {
              const checked = picked.has(book.id);
              return (
                <li key={book.id}>
                  <label className="bs-col-addrow">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        setPicked((current) => {
                          const next = new Set(current);
                          if (next.has(book.id)) next.delete(book.id);
                          else next.add(book.id);
                          return next;
                        });
                      }}
                    />
                    <span
                      className="bs-col-addcover"
                      aria-hidden="true"
                      style={{ backgroundImage: `url(${coverFor(book.id, book.format)})` }}
                    />
                    <span className="bs-col-addtext">
                      <b>{book.title}</b>
                      <span>{book.author ?? ''}</span>
                    </span>
                  </label>
                </li>
              );
            })
          )}
        </ul>
        <p className="bs-col-hint" role="status">
          {t('col.add.n', { count: picked.size })}
        </p>
      </div>
    );
  }

  return (
    <Dialog
      title={t('col.add.h', { name: shelfDisplayName(shelf) })}
      onClose={onClose}
      actions={[
        { label: t('ui.cancel') },
        {
          label: t('col.add.go'),
          primary: true,
          onClick: submit,
        },
      ]}
      body={body}
    />
  );
}

/* ---------------------------------------------------------------- add to shelf from the library */

export interface AddToShelfProps {
  ipc: Ipc;
  book: Pick<LibraryBook, 'id' | 'title'>;
  onClose: () => void;
  onChanged?: () => void;
}

/**
 * The "Add to shelf" dialog in the library card menu: a shelf selection list,
 * "already in it" on shelves the book is a member of, and a shortcut to create a new shelf
 * and add directly.
 */
export function AddToShelf({ ipc, book, onClose, onChanged }: AddToShelfProps): ReactNode {
  const toast = useToast();
  const [state, setState] = useState<LoadState>('loading');
  const [shelves, setShelves] = useState<ShelfSummary[]>([]);
  const [memberIds, setMemberIds] = useState<ReadonlySet<string>>(() => new Set());
  const [reload, setReload] = useState(0);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    let active = true;
    setState('loading');
    Promise.all([ipc.call('shelf_list'), ipc.call('shelves_for_book', { bookId: book.id })]).then(
      ([list, mine]) => {
        if (!active) return;
        setShelves(list);
        setMemberIds(new Set(mine.map((shelf) => shelf.id)));
        setState('ready');
      },
      () => {
        if (active) setState('error');
      },
    );
    return () => {
      active = false;
    };
  }, [book.id, ipc, reload]);

  const add = useCallback(
    async (shelf: ShelfSummary): Promise<void> => {
      if (busyRef.current || memberIds.has(shelf.id)) return;
      busyRef.current = true;
      try {
        await ipc.call('shelf_add_book', { shelfId: shelf.id, bookId: book.id });
        toast(t('col.live.added', { title: book.title, name: shelfDisplayName(shelf) }));
        onChanged?.();
        onClose();
      } catch (thrown: unknown) {
        toast(t('col.error.add', { reason: reasonOf(thrown) }));
      } finally {
        busyRef.current = false;
      }
    },
    [book.id, book.title, ipc, memberIds, onChanged, onClose, toast],
  );

  const createAndAdd = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(null);
    try {
      const shelf = await ipc.call('shelf_create', { name });
      await ipc.call('shelf_add_book', { shelfId: shelf.id, bookId: book.id });
      toast(t('col.live.added', { title: book.title, name: shelf.name }));
      onChanged?.();
      onClose();
    } catch (thrown: unknown) {
      setError(createErrorOf(thrown));
    } finally {
      busyRef.current = false;
    }
  }, [book.id, book.title, ipc, name, onChanged, onClose, toast]);

  let body: ReactNode;
  if (state === 'loading') {
    body = (
      <div aria-busy="true">
        <p className="bs-sr" role="status">
          {t('mi.loading')}
        </p>
        <SkeletonRows count={3} />
      </div>
    );
  } else if (state === 'error') {
    body = (
      <div role="alert">
        <p>{t('col.error.load.p')}</p>
        <button
          type="button"
          className="bs-btn bs-btn-plate"
          onClick={() => setReload((value) => value + 1)}
        >
          {t('col.error.retry')}
        </button>
      </div>
    );
  } else {
    body = (
      <div className="bs-col-picker">
        {shelves.length === 0 ? <p className="bs-col-hint">{t('col.none.rail')}</p> : null}
        <ul className="bs-col-picklist">
          {shelves.map((shelf) => {
            const member = memberIds.has(shelf.id);
            return (
              <li key={shelf.id}>
                <button
                  type="button"
                  className="bs-col-pick"
                  disabled={member}
                  onClick={() => void add(shelf)}
                >
                  <span className="bs-col-pick-name">{shelfDisplayName(shelf)}</span>
                  <span className="bs-col-pick-count">
                    {t('col.count', { count: shelf.book_count })}
                  </span>
                  {member ? <span className="bs-col-pick-in">{t('col.menu.in')}</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="bs-col-newinline">
          <input
            className="bs-col-input"
            type="text"
            maxLength={NAME_MAX}
            placeholder={t('col.new.ph')}
            aria-label={t('col.new.name')}
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void createAndAdd();
              }
            }}
          />
          <button
            type="button"
            className="bs-btn bs-btn-primary"
            onClick={() => void createAndAdd()}
          >
            {t('col.new.create')}
          </button>
        </div>
        {error === null ? null : (
          <p className="bs-col-error" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <Dialog
      title={t('col.menu.addto')}
      onClose={onClose}
      actions={[{ label: t('ui.cancel') }]}
      body={body}
    />
  );
}

/* ---------------------------------------------------------------- rename field */

export function RenameField({
  ipc,
  shelf,
  onCancel,
  onRenamed,
}: {
  ipc: Ipc;
  shelf: ShelfSummary;
  onCancel: () => void;
  onRenamed: (shelf: ShelfSummary) => void;
}): ReactNode {
  const [value, setValue] = useState(shelf.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const settled = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const commit = useCallback(async (): Promise<void> => {
    if (settled.current || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await ipc.call('shelf_rename', { shelfId: shelf.id, name: value });
      settled.current = true;
      onRenamed(updated);
    } catch (thrown: unknown) {
      setBusy(false);
      setError(renameErrorOf(thrown));
    }
  }, [busy, ipc, onRenamed, shelf.id, value]);

  return (
    <div className="bs-col-rename">
      <input
        ref={inputRef}
        className="bs-col-input bs-col-rename-input"
        type="text"
        maxLength={NAME_MAX}
        aria-label={t('col.rename.label')}
        value={value}
        disabled={busy}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void commit();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            settled.current = true;
            onCancel();
          }
        }}
        onBlur={() => {
          if (!settled.current) void commit();
        }}
      />
      {error === null ? null : (
        <p className="bs-col-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

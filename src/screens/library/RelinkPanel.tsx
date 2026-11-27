/**
 * Relinking in the missing-file tag: if a file with **the same content** is found in the library
 * folders, "Found: <file name>" and [Link] are shown; the user confirms (no automatic linking).
 * If none is found guidance is shown and the user can pick the file themselves. The book id, notes and progress stay the same;
 * if the content is not the same Rust does not link and says why.
 *
 * It is a presentation layer: search, validation and linking are in Rust (`library_relink_candidates`/`_apply`).
 */

import { useEffect, useState, type ReactNode } from 'react';

import { t } from '../../i18n';
import { isIpcError, type Ipc, type RelinkSuggestion } from '../../ipc';
import { errorKeyOf } from '../../ipc/errorKey';
import { useToast } from '../../shell/ui';
import '../../styles/roots.css';

export interface RelinkPanelProps {
  ipc: Ipc;
  bookId: string;
  /** Linked: the caller closes the window and refreshes the library. */
  onLinked: () => void;
}

type Search = { state: 'searching' } | { state: 'done'; suggestion: RelinkSuggestion | null };

export function RelinkPanel({ ipc, bookId, onLinked }: RelinkPanelProps): ReactNode {
  const toast = useToast();
  const [search, setSearch] = useState<Search>({ state: 'searching' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setSearch({ state: 'searching' });
    ipc.call('library_relink_candidates', { bookIds: [bookId] }).then(
      (rows) => {
        if (active) setSearch({ state: 'done', suggestion: rows[0] ?? null });
      },
      () => {
        // If the search fails the "not found" path stays open: the user can pick the file themselves.
        if (active) setSearch({ state: 'done', suggestion: null });
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, bookId]);

  const link = async (path: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await ipc.call('library_relink_apply', { bookId, path });
      toast(t('relink.done'));
      onLinked();
    } catch (thrown: unknown) {
      setBusy(false);
      const reason = t(errorKeyOf(isIpcError(thrown) ? thrown.code : 'unknown'));
      setError(t('relink.failed', { reason }));
    }
  };

  const choose = async (): Promise<void> => {
    let picked: string | null;
    try {
      picked = await ipc.pickBookFile({
        title: t('relink.picker.title'),
        filterName: t('lib.picker.filter'),
      });
    } catch {
      setError(t('lib.picker.failed'));
      return;
    }
    if (picked !== null) await link(picked);
  };

  const suggestion = search.state === 'done' ? search.suggestion : null;
  return (
    <div className="bs-relink" aria-busy={search.state === 'searching'}>
      {search.state === 'searching' ? (
        <>
          <p role="status">{t('relink.searching')}</p>
          <div className="bs-roots-skel" aria-hidden="true">
            <span className="bs-skel" />
            <span className="bs-skel" />
          </div>
        </>
      ) : suggestion !== null ? (
        <div className="bs-relink-found" role="status">
          <span className="bs-relink-file">
            {t('relink.found', { file: suggestion.file_name })}
          </span>
          <span className="bs-pn">{t('relink.found.d')}</span>
          <div className="bs-relink-act">
            <button
              type="button"
              className="bs-btn bs-btn-primary"
              disabled={busy}
              onClick={() => void link(suggestion.path)}
            >
              {t('relink.link')}
            </button>
          </div>
        </div>
      ) : (
        <p className="bs-pn" role="status">
          {t('relink.none')}
        </p>
      )}
      {search.state === 'done' ? (
        <div className="bs-relink-act">
          <button
            type="button"
            className="bs-btn bs-btn-plate"
            disabled={busy}
            onClick={() => void choose()}
          >
            {t('relink.choose')}
          </button>
        </div>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="bs-pn">
          {error}
        </p>
      )}
    </div>
  );
}

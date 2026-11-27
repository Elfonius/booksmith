/**
 * Settings > Data > "Library folders": the list of registered folders, rescan, remove
 * and "Add folder". Removing a folder only stops watching: books, notes, progress and files
 * stay as they are (the confirmation window says this). New books found at launch also appear here as an "N new books
 * found — add" row (none is added automatically).
 *
 * Prototype: `docs/design/north-star/views/misc-settings.js` (Library tab) and `portable.js`.
 */

import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';

import { formatDate, t } from '../../i18n';
import type { Ipc, LibraryRootInfo } from '../../ipc';
import { Dialog, useToast } from '../../shell/ui';
import { useLanguage } from '../workshop/hooks';
import { ROOTS_CHANGED_EVENT, getNewFound, requestAddFolder, subscribeNewFound } from './events';
import { FolderAddController } from './FolderAddController';
import '../../styles/roots.css';

/** "Last seen" date: Intl options are not visible text. */
const CHECKED_FORMAT: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };

export interface RootsSectionProps {
  ipc: Ipc;
}

export function RootsSection({ ipc }: RootsSectionProps): ReactNode {
  const toast = useToast();
  useLanguage();
  const [roots, setRoots] = useState<LibraryRootInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [removing, setRemoving] = useState<LibraryRootInfo | null>(null);
  const newFound = useSyncExternalStore(subscribeNewFound, getNewFound);

  useEffect(() => {
    let active = true;
    setFailed(false);
    ipc.call('roots_list').then(
      (rows) => {
        if (active) setRoots(rows);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, reloadToken]);

  useEffect(() => {
    const refresh = (): void => setReloadToken((value) => value + 1);
    window.addEventListener(ROOTS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(ROOTS_CHANGED_EVENT, refresh);
  }, []);

  const remove = useCallback(
    async (root: LibraryRootInfo): Promise<void> => {
      try {
        await ipc.call('roots_remove', { rootId: root.id });
        toast(t('roots.removed'));
      } catch {
        toast(t('roots.list.failed'));
      }
      setReloadToken((value) => value + 1);
    },
    [ipc, toast],
  );

  return (
    <div className="bs-roots-sec">
      <div className="bs-data-head">
        <h3 className="bs-ph">{t('roots.h')}</h3>
        <p className="bs-pn">{t('roots.d')}</p>
      </div>
      {failed ? (
        <p className="bs-pn" role="status">
          {t('roots.list.failed')}
        </p>
      ) : roots === null ? (
        <div aria-busy="true">
          <p className="bs-pn" role="status">
            {t('roots.list.loading')}
          </p>
          <div className="bs-roots-skel" aria-hidden="true">
            <span className="bs-skel" />
            <span className="bs-skel" />
          </div>
        </div>
      ) : roots.length === 0 ? (
        <p className="bs-pn">{t('roots.empty')}</p>
      ) : (
        <ul className="bs-roots-list" aria-label={t('roots.list')}>
          {roots.map((root) => {
            const fresh = newFound.find((entry) => entry.root_id === root.id);
            return (
              <li className="bs-roots-item" key={root.id} data-reachable={root.reachable}>
                <div className="bs-roots-main">
                  <span className="bs-roots-name">{root.name}</span>
                  <code className="bs-roots-path" lang="en">
                    {root.path}
                  </code>
                  <span className="bs-roots-meta">
                    {t('roots.row.books', { count: root.book_count })}
                    {' · '}
                    {root.last_scan_at === null
                      ? t('roots.row.never')
                      : t('roots.row.checked', {
                          when: formatDate(new Date(root.last_scan_at), CHECKED_FORMAT),
                        })}
                  </span>
                  {root.reachable ? null : (
                    <span className="bs-roots-warn" role="status">
                      {t('roots.row.unreachable')}
                    </span>
                  )}
                  {fresh === undefined ? null : (
                    <span className="bs-roots-new" role="status">
                      {t('roots.found', { count: fresh.count, folder: fresh.name })}{' '}
                      <button
                        type="button"
                        className="bs-btn bs-btn-quiet"
                        onClick={() => requestAddFolder(root.id)}
                      >
                        {t('roots.found.add')}
                      </button>
                    </span>
                  )}
                </div>
                <div className="bs-roots-act">
                  <button
                    type="button"
                    className="bs-btn bs-btn-plate"
                    disabled={!root.reachable}
                    aria-label={t('roots.rescan.label', { folder: root.name })}
                    onClick={() => requestAddFolder(root.id)}
                  >
                    {t('roots.rescan')}
                  </button>
                  <button
                    type="button"
                    className="bs-btn bs-btn-plate"
                    aria-label={t('roots.remove.label', { folder: root.name })}
                    onClick={() => setRemoving(root)}
                  >
                    {t('roots.remove')}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="bs-roots-add">
        <button type="button" className="bs-btn bs-btn-primary" onClick={() => requestAddFolder()}>
          {t('roots.add')}
        </button>
      </div>
      {removing === null ? null : (
        <Dialog
          title={t('roots.remove.title', { folder: removing.name })}
          body={<p>{t('roots.remove.body')}</p>}
          actions={[
            { label: t('roots.sum.cancel') },
            {
              label: t('roots.remove.confirm'),
              primary: true,
              onClick: () => void remove(removing),
            },
          ]}
          onClose={() => setRemoving(null)}
        />
      )}
      <FolderAddController ipc={ipc} />
    </div>
  );
}

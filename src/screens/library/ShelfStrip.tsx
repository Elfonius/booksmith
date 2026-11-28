/**
 * Shelf strip: when a shelf is selected in the library, above the list the shelf name, book count and shelf actions
 * (rename, delete, add book). Pieces of the old Collections screen are reused
 * (`RenameField`, `AddBooksDialog`); the logic is in `useShelves`. No confirmation is asked when a shelf is deleted, [Undo] is given.
 */

import { useState, type ReactNode } from 'react';

import { t } from '../../i18n';
import type { Ipc } from '../../ipc';
import { Icon } from '../../shell/icons';
import { AddBooksDialog, RenameField, shelfDisplayName } from '../Collections';
import type { ShelfView } from './useShelves';

export function ShelfStrip({ ipc, view }: { ipc: Ipc; view: ShelfView }): ReactNode {
  const [renaming, setRenaming] = useState(false);
  const [adding, setAdding] = useState(false);
  const shelf = view.selected;
  if (shelf === null) return null;
  const isSystem = shelf.kind === 'system';
  const name = shelfDisplayName(shelf);
  const count = view.loading ? shelf.book_count : (view.memberIds?.size ?? shelf.book_count);

  return (
    <>
      <div
        className="bs-lib-strip bs-plate"
        role="region"
        aria-label={t('shelf.strip.label', { name })}
        data-bs-shelf-strip=""
      >
        <button
          type="button"
          className="bs-btn bs-btn-plate bs-lib-strip-back"
          onClick={() => view.select(null)}
        >
          <Icon name="arrowl" />
          <span>{t('shelf.menu.all')}</span>
        </button>
        <div className="bs-lib-strip-t">
          {!isSystem && renaming ? (
            <RenameField
              ipc={ipc}
              shelf={shelf}
              onCancel={() => setRenaming(false)}
              onRenamed={(updated) => {
                setRenaming(false);
                view.renamed(updated);
              }}
            />
          ) : (
            <h2 className="bs-lib-strip-name">{name}</h2>
          )}
          <p className="bs-lib-strip-sub">{t('col.count', { count })}</p>
        </div>
        <div className="bs-lib-strip-a">
          {isSystem ? null : (
            <>
              <button
                type="button"
                className="bs-btn bs-btn-plate"
                onClick={() => setRenaming(true)}
              >
                {t('col.menu.rename')}
              </button>
              <button
                type="button"
                className="bs-btn bs-btn-plate"
                disabled={view.loading}
                onClick={() => void view.removeSelected()}
              >
                {t('col.menu.delete')}
              </button>
            </>
          )}
          <button type="button" className="bs-btn bs-btn-primary" onClick={() => setAdding(true)}>
            <Icon name="plus" />
            <span>{t('col.add')}</span>
          </button>
        </div>
      </div>
      {adding ? (
        <AddBooksDialog
          ipc={ipc}
          shelf={shelf}
          existingIds={view.memberIds ?? new Set<string>()}
          onClose={() => setAdding(false)}
          onAdded={view.added}
        />
      ) : null}
    </>
  );
}

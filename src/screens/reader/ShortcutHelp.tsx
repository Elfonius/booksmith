/**
 * Shortcut help: `?` or More > Shortcuts.
 *
 * The content is GENERATED from the `READER_SHORTCUT_GROUPS` table in `readerKeys.ts`;
 * there is no hand-copied shortcut list here. The `keysKey` value is separated by
 * ` · ` and each piece becomes a separate `<kbd>` chip. Esc and Done close the dialog;
 * the caller gives focus back to the opener control. `role="dialog"` and
 * `aria-modal` are given explicitly; the heading is bound with `aria-labelledby`.
 *
 * The single-key shortcuts switch (WCAG 2.1.4) is here and in Settings > Reading;
 * both write the `singleKeys.ts` store, which the reader reads from on every key.
 */
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { t } from '../../i18n';
import { useLanguage, useStyleKind } from '../workshop/hooks';
import { READER_SHORTCUT_GROUPS } from '../readerKeys';
import { formatShortcutLabel } from '../shortcutLabel';
import { readSingleKeys, writeSingleKeys } from './singleKeys';
import '../../styles/settings.css'; // the `.bs-mi-tg` switch (the same component as Settings)

const LEFT_GROUP_IDS: ReadonlySet<string> = new Set(['reading', 'zoom']);

export interface ShortcutHelpProps {
  open: boolean;
  onClose: () => void;
  /**
   * Does the engine support text? If not, the search shortcut group is not listed: there is
   * no shortcut in the table that does not work. Default true.
   */
  textSupported?: boolean;
  /** Is there a region note (PDF, comics)? If not, the region row is not listed. Default true (like `textSupported`). */
  regionSupported?: boolean;
}

/** Closing goes through a single path: the native `close` event (otherwise a direct callback). */
function useHelpDialog(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const node = ref.current;
    if (node === null || node.open) return;
    if (typeof node.showModal === 'function') node.showModal();
    else node.setAttribute('open', '');
  }, []);
  const closeDialog = (): void => {
    const node = ref.current;
    if (node === null) return;
    if (typeof node.close === 'function') node.close();
    else {
      node.removeAttribute('open');
      onCloseRef.current();
    }
  };
  return { ref, closeDialog };
}

export function ShortcutHelp({
  open,
  onClose,
  textSupported = true,
  regionSupported = true,
}: ShortcutHelpProps): ReactNode {
  if (!open) return null;
  return (
    <ShortcutHelpDialog
      onClose={onClose}
      textSupported={textSupported}
      regionSupported={regionSupported}
    />
  );
}

function ShortcutHelpDialog({
  onClose,
  textSupported,
  regionSupported,
}: {
  onClose: () => void;
  textSupported: boolean;
  regionSupported: boolean;
}): ReactNode {
  const { ref, closeDialog } = useHelpDialog(onClose);
  const [singleKeys, setSingleKeys] = useState<boolean>(() => readSingleKeys());
  // Smithy section headings are UPPERCASE in pixel type; uppercasing is with `toLocaleUpperCase(lang)` (TR İ/I), not CSS.
  const smithy = useStyleKind() === 'smithy';
  const language = useLanguage();
  const heading = (text: string): string => (smithy ? text.toLocaleUpperCase(language) : text);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeDialog();
  };
  return createPortal(
    <dialog
      ref={ref}
      className="bs-dialog bs-panel bs-rd-helpdlg"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bs-rd-help-title"
      onClose={onClose}
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        event.preventDefault();
        closeDialog();
      }}
    >
      <div className="bs-dlg-in bs-stitcher">
        <h2 className="bs-dialog-h" id="bs-rd-help-title">
          {t('rd.help')}
        </h2>
        <div className="bs-dialog-b">
          <p className="bs-rd-helpnote">{t('rd.k.quiet')}</p>
          <div className="bs-rd-singlekeys">
            <div className="bs-rd-singlekeys-t">
              <span id="bs-rd-single-l">{t('rd.k.single')}</span>
              <span className="bs-rd-helpnote" id="bs-rd-single-d">
                {formatShortcutLabel(t('rd.k.single.d'))}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              className="bs-mi-tg"
              data-bs-single-keys=""
              aria-checked={singleKeys ? 'true' : 'false'}
              aria-labelledby="bs-rd-single-l"
              aria-describedby="bs-rd-single-d"
              onClick={() => {
                const next = !singleKeys;
                writeSingleKeys(next);
                setSingleKeys(next);
              }}
            >
              <span className="bs-mi-tg-track" aria-hidden="true">
                <span className="bs-mi-tg-thumb" />
              </span>
              <span className="bs-mi-tg-state" aria-hidden="true">
                {t(singleKeys ? 'personalize.quiet.on' : 'personalize.quiet.off')}
              </span>
            </button>
          </div>
          <div className="bs-rd-keygroups">
            {(() => {
              const visible = READER_SHORTCUT_GROUPS.filter(
                (group) => textSupported || group.id !== 'search',
              );
              const cols = [
                visible.filter((g) => LEFT_GROUP_IDS.has(g.id)),
                visible.filter((g) => !LEFT_GROUP_IDS.has(g.id)),
              ].filter((col) => col.length > 0);
              return cols.map((col, colIndex) => (
                <div key={colIndex} className="bs-rd-keycol">
                  {col.map((group) => (
                    <section
                      key={group.id}
                      className="bs-rd-kg"
                      aria-labelledby={`bs-rd-kg-${group.id}`}
                    >
                      <h3 className="bs-rd-kgh" id={`bs-rd-kg-${group.id}`}>
                        {heading(t(group.labelKey))}
                      </h3>
                      <dl className="bs-rd-keys">
                        {group.rows
                          .filter((row) => textSupported || row.needsSelection !== true)
                          .filter((row) => regionSupported || row.needsRegion !== true)
                          .map((row) => (
                            <div
                              key={row.labelKey}
                              className="bs-rd-keyrow"
                              data-single={row.single ? '1' : undefined}
                            >
                              <dt>{t(row.labelKey)}</dt>
                              <dd>
                                {(row.keys ?? [row.keysKey])
                                  .flatMap((keyName) =>
                                    formatShortcutLabel(t(keyName)).split(' · '),
                                  )
                                  .map((part, index) => (
                                    <kbd key={`${row.keysKey}-${index}`}>{part}</kbd>
                                  ))}
                              </dd>
                            </div>
                          ))}
                      </dl>
                    </section>
                  ))}
                </div>
              ));
            })()}
          </div>
          <p className="bs-rd-helpnote">{formatShortcutLabel(t('rd.k.wcag'))}</p>
        </div>
        <div className="bs-dialog-a">
          <button type="button" className="bs-btn bs-btn-primary" onClick={() => closeDialog()}>
            {t('rd.done')}
          </button>
        </div>
      </div>
    </dialog>,
    document.getElementById('bs-layer') ?? document.body,
  );
}

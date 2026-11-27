/**
 * Settings > Reading > "Notebook files": an optional Markdown mirror. Default OFF. When turned on,
 * marks are written in the background as one `.md` per book to the `Notebook` folder in the data directory (Rust,
 * debounced, atomic); when turned off the files are NOT deleted and the user is told. Errors are not silent: the last state
 * and a short error appear in this row.
 *
 * Business rules are in Rust (`notebook_mirror_*`); here there are the switch, status row and polling. Since `DataSection`
 * is another job's file the row sits on the Reading tab.
 */

import { useEffect, useId, useState, type ReactNode } from 'react';

import { formatDate, getLanguage, t } from '../../i18n';
import { isIpcError, type Ipc, type NotebookMirrorStatus } from '../../ipc';
import { useStyleKind } from '../workshop/hooks';

/** State polling interval (ms) while on. */
const POLL_MS = 3000;

function reasonOf(error: unknown): string {
  return isIpcError(error) ? error.message : t('mirror.error.generic');
}

export function NotebookMirrorSection({ ipc }: { ipc: Ipc }): ReactNode {
  const id = useId();
  const smithy = useStyleKind() === 'smithy';
  const [status, setStatus] = useState<NotebookMirrorStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [keptCount, setKeptCount] = useState<number | null>(null);
  const [live, setLive] = useState('');

  const enabled = status?.enabled === true;

  useEffect(() => {
    let active = true;
    const load = (): void => {
      ipc.call('notebook_mirror_status').then(
        (next) => {
          if (active) setStatus(next);
        },
        () => undefined,
      );
    };
    load();
    if (!enabled) {
      return () => {
        active = false;
      };
    }
    const timer = window.setInterval(load, POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [ipc, enabled]);

  const change = (next: boolean): void => {
    setFailure(null);
    ipc.call('notebook_mirror_set', { enabled: next }).then(
      (updated) => {
        setStatus(updated);
        if (next) {
          setKeptCount(null);
          setLive('');
        } else if (updated.files > 0) {
          setKeptCount(updated.files);
          setLive(t('mirror.kept', { count: updated.files }));
        } else {
          setKeptCount(null);
        }
      },
      (error: unknown) => {
        setFailure(t('mirror.toggle.failed', { reason: reasonOf(error) }));
      },
    );
  };

  let statusText = t('mirror.status.loading');
  if (status !== null) {
    if (!status.enabled) statusText = t('mirror.status.off');
    else if (status.state === 'writing') statusText = t('mirror.status.writing');
    else if (status.state === 'error') {
      // Rust's short fixed message is English; a real translation in the UI language is shown.
      statusText = t('mirror.status.error', { reason: t('mirror.error.generic') });
    } else statusText = t('mirror.status.idle', { count: status.files });
  }
  const lastOk =
    status?.enabled === true && status.last_ok_at !== null
      ? t('mirror.last', {
          date: formatDate(new Date(Date.parse(status.last_ok_at)), {
            dateStyle: 'medium',
            timeStyle: 'short',
          }),
        })
      : null;
  const title = t('mirror.h');
  const toggleLabel = `${id}-l`;
  const toggleDesc = `${id}-d`;

  return (
    <section className="bs-se-sec bs-plate" aria-labelledby={`${id}-h`}>
      <h3 className="bs-se-h" id={`${id}-h`}>
        {smithy ? title.toLocaleUpperCase(getLanguage()) : title}
      </h3>
      <p className="bs-se-hd">{t('mirror.d')}</p>
      <div className="bs-se-body">
        <div className="bs-mi-row" data-bs-mirror="">
          <div className="bs-mi-row-t">
            <span className="bs-mi-row-l" id={toggleLabel}>
              {t('mirror.row')}
            </span>
            <span className="bs-mi-row-d" id={toggleDesc}>
              {t('mirror.rowd')}
            </span>
            <span className="bs-mi-row-note" data-bs-mirror-status="" data-state={status?.state}>
              {statusText}
              {lastOk === null ? '' : ` · ${lastOk}`}
            </span>
            {status === null ? null : (
              <span className="bs-mi-row-note" lang="en">
                {t('mirror.folder', { folder: status.folder })}
              </span>
            )}
            {keptCount === null ? null : (
              <span className="bs-mi-row-note" data-bs-mirror-kept="">
                {t('mirror.kept', { count: keptCount })}
              </span>
            )}
            {failure === null ? null : (
              <span className="bs-mi-row-note" role="alert">
                {failure}
              </span>
            )}
          </div>
          <div className="bs-mi-row-c">
            <button
              type="button"
              role="switch"
              className="bs-mi-tg"
              aria-checked={enabled ? 'true' : 'false'}
              aria-labelledby={toggleLabel}
              aria-describedby={toggleDesc}
              onClick={() => change(!enabled)}
            >
              <span className="bs-mi-tg-track" aria-hidden="true">
                <span className="bs-mi-tg-thumb" />
              </span>
              <span className="bs-mi-tg-state" aria-hidden="true">
                {t(enabled ? 'personalize.quiet.on' : 'personalize.quiet.off')}
              </span>
            </button>
          </div>
        </div>
        <p className="bs-sr" role="status" aria-live="polite">
          {live}
        </p>
      </div>
    </section>
  );
}

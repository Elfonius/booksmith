/**
 * "Add folder" window: the folder is scanned in the background (skeleton + number), the summary is
 * shown (new / already in the library / duplicate / moved / unreadable / other types, with a clear reason),
 * and if the user confirms the new books are added. Cancel is available at every stage. Nothing is
 * written until the summary is confirmed; files are not copied, moved or modified.
 *
 * It is a presentation layer: classification and counts are in Rust (`booksmith-import`), here they are only shown.
 * Prototype: `docs/design/north-star/views/portable.js` (`BS.portable.folderDialog`).
 */

import { useEffect, useRef, type ReactNode } from 'react';

import { formatNumber, t, type MessageKey } from '../../i18n';
import type { Ipc, RootsJobStatus, ScanSample, ScanSummary } from '../../ipc';
import { errorKeyOf } from '../../ipc/errorKey';
import { SUPPORTED_FORMATS, formatList } from '../libraryData';
import { Dialog, type DialogAction } from '../../shell/ui';
import { useLanguage } from '../workshop/hooks';
import '../../styles/roots.css';
import { useRootsJob, type FolderSource, type RootsJobView } from './useRootsJob';

/** Broken-file reason code → translation key (an explicit table: typed i18n, no dead keys). */
const REASON_KEY: Readonly<Record<string, MessageKey>> = {
  empty: 'roots.reason.empty',
  unreadable: 'roots.reason.unreadable',
  'bad-signature': 'roots.reason.bad-signature',
};

function reasonOf(code: string): string {
  return t(REASON_KEY[code] ?? 'roots.reason.unreadable');
}

export interface FolderDialogProps {
  ipc: Ipc;
  source: FolderSource;
  /** Window closed (if a job is running it is cancelled first). */
  onClose: () => void;
  /** Import finished or rescan completed: the caller refreshes the list/books. */
  onFinished: (status: RootsJobStatus) => void;
  /** Shows a notification (the caller's `useToast`). */
  notify: (text: string) => void;
  /** Poll interval (ms); tests shorten it. */
  pollMs?: number;
}

/** A single line of the summary. */
function SummaryRow({ label, value }: { label: string; value: number }): ReactNode {
  return (
    <div className="bs-roots-row">
      <dt>{label}</dt>
      <dd>{formatNumber(value)}</dd>
    </div>
  );
}

function Samples({
  samples,
  detail,
}: {
  samples: readonly ScanSample[];
  detail: (sample: ScanSample) => string;
}): ReactNode {
  return (
    <ul className="bs-roots-samples">
      {samples.map((sample) => (
        <li key={`${sample.file_name}\u0000${sample.detail}`}>
          <bdi>{sample.file_name}</bdi>
          <span>{detail(sample)}</span>
        </li>
      ))}
    </ul>
  );
}

function SummaryBody({ summary, language }: { summary: ScanSummary; language: string }): ReactNode {
  if (summary.found === 0) {
    return (
      <>
        <p>
          {t('roots.sum.none', {
            folder: summary.folder_name,
            formats: formatList(SUPPORTED_FORMATS, language),
          })}
        </p>
        <p className="bs-pn">{t('roots.sum.promise')}</p>
      </>
    );
  }
  const skipped = summary.skipped_links + summary.skipped_hidden;
  return (
    <>
      <p className="bs-roots-head">
        {t('roots.sum.head', { count: summary.found, folder: summary.folder_name })}
      </p>
      <dl className="bs-roots-sum" aria-label={t('roots.sum.list')}>
        <SummaryRow label={t('roots.sum.new')} value={summary.new} />
        {summary.known > 0 ? (
          <SummaryRow label={t('roots.sum.known')} value={summary.known} />
        ) : null}
        {summary.duplicates > 0 ? (
          <SummaryRow label={t('roots.sum.dup')} value={summary.duplicates} />
        ) : null}
        {summary.moved > 0 ? (
          <SummaryRow label={t('roots.sum.moved')} value={summary.moved} />
        ) : null}
        {summary.corrupt > 0 ? (
          <SummaryRow label={t('roots.sum.corrupt')} value={summary.corrupt} />
        ) : null}
        {summary.unsupported > 0 ? (
          <SummaryRow label={t('roots.sum.unsupported')} value={summary.unsupported} />
        ) : null}
      </dl>
      {summary.duplicates > 0 ? <p className="bs-pn">{t('roots.sum.dup.note')}</p> : null}
      {summary.moved > 0 ? <p className="bs-pn">{t('roots.sum.moved.note')}</p> : null}
      {summary.corrupt > 0 ? (
        <>
          <p className="bs-pn">{t('roots.sum.corrupt.note')}</p>
          <Samples samples={summary.corrupt_samples} detail={(sample) => reasonOf(sample.detail)} />
        </>
      ) : null}
      {summary.duplicate_samples.length > 0 || summary.moved_samples.length > 0 ? (
        <details className="bs-roots-more">
          <summary>{t('roots.sum.examples')}</summary>
          <Samples
            samples={summary.duplicate_samples}
            detail={(sample) => t('roots.sample.dup', { title: sample.detail })}
          />
          <Samples
            samples={summary.moved_samples}
            detail={(sample) => t('roots.sample.moved', { title: sample.detail })}
          />
        </details>
      ) : null}
      {skipped > 0 ? <p className="bs-pn">{t('roots.sum.skipped', { count: skipped })}</p> : null}
      {summary.truncated ? (
        <p className="bs-pn" role="status">
          {t('roots.sum.truncated')}
        </p>
      ) : null}
      <p className="bs-pn">{t('roots.sum.promise')}</p>
    </>
  );
}

/** Skeleton + number: no spinner; progress bar and live-region text. */
function ProgressBody({ view, folder }: { view: RootsJobView; folder: string }): ReactNode {
  const status = view.status;
  const importing = view.phase === 'importing';
  const processed = status?.processed ?? 0;
  const total = status?.total ?? null;
  const known = total !== null && total > 0;
  const text = importing
    ? t('roots.importing')
    : known
      ? t('roots.checking')
      : t('roots.scanning', { folder });
  const count = importing
    ? t('roots.importing.count', { done: processed, total: total ?? 0 })
    : known
      ? t('roots.checking.count', { done: processed, total })
      : t('roots.scanning.count', { count: processed });
  return (
    <div className="bs-roots-progress" aria-busy="true">
      <p role="status" aria-live="polite">
        {text}
      </p>
      <div
        className="bs-roots-bar"
        role="progressbar"
        aria-label={text}
        aria-valuemin={0}
        aria-valuemax={known ? (total ?? 0) : undefined}
        aria-valuenow={known ? processed : undefined}
        style={{ ['--bs-roots-p' as string]: known ? String(processed / (total ?? 1)) : '0' }}
        data-indeterminate={known ? undefined : 'true'}
      >
        <span className={known ? 'bs-roots-bar-fill' : 'bs-roots-bar-fill bs-skel'} />
      </div>
      <p className="bs-pn">{count}</p>
      <div className="bs-roots-skel" aria-hidden="true">
        <span className="bs-skel" />
        <span className="bs-skel" />
        <span className="bs-skel" />
      </div>
    </div>
  );
}

export function FolderDialog({
  ipc,
  source,
  onClose,
  onFinished,
  notify,
  pollMs,
}: FolderDialogProps): ReactNode {
  const language = useLanguage();
  const { view, confirm, cancel } = useRootsJob(ipc, source, pollMs);
  const folderLabel =
    view.status?.summary?.folder_name ??
    (source.kind === 'path' ? (source.path.split(/[\\/]/).filter(Boolean).pop() ?? '') : '');
  const finished = useRef(false);

  // Finish: report once (the list refreshes, the notification is written).
  useEffect(() => {
    if (finished.current) return;
    const status = view.status;
    if (status === null) return;
    const folder = status.summary?.folder_name ?? folderLabel;
    if (view.phase === 'done') {
      finished.current = true;
      if (status.failed > 0) {
        notify(t('roots.done.partial', { added: status.added, failed: status.failed, folder }));
      } else if (status.added === 0) {
        notify(
          source.kind === 'root'
            ? t('roots.rescan.none', { folder })
            : t('roots.done.none', { folder }),
        );
      } else {
        notify(t('roots.done', { count: status.added, folder }));
      }
      onFinished(status);
    } else if (view.phase === 'cancelled' && status.root_id !== null && status.added > 0) {
      finished.current = true;
      notify(t('roots.stopped', { count: status.added }));
      onFinished(status);
    }
  }, [view.phase, view.status, folderLabel, notify, onFinished, source.kind]);

  const close = (): void => {
    if (view.phase === 'scanning' || view.phase === 'importing' || view.phase === 'ready') {
      cancel();
    }
    onClose();
  };

  const summary = view.status?.summary ?? null;
  const actions: DialogAction[] = [];
  let body: ReactNode;
  switch (view.phase) {
    case 'starting':
    case 'scanning':
    case 'importing':
      body = <ProgressBody view={view} folder={folderLabel} />;
      actions.push({ label: t('roots.stop'), onClick: close, keepOpen: true });
      break;
    case 'ready':
      body = summary === null ? null : <SummaryBody summary={summary} language={language} />;
      actions.push({ label: t('roots.sum.cancel'), onClick: close, keepOpen: true });
      actions.push({
        label:
          summary !== null && summary.new > 0
            ? t('roots.sum.import', { count: summary.new })
            : t('roots.sum.watch'),
        primary: true,
        onClick: confirm,
        keepOpen: true,
      });
      break;
    case 'done':
      body = (
        <p role="status">
          {view.status !== null && view.status.added > 0
            ? t('roots.done', { count: view.status.added, folder: folderLabel })
            : source.kind === 'root'
              ? t('roots.rescan.none', { folder: folderLabel })
              : t('roots.done.none', { folder: folderLabel })}
        </p>
      );
      actions.push({ label: t('roots.close'), primary: true, onClick: onClose, keepOpen: true });
      break;
    case 'cancelled':
      body = <p role="status">{t('roots.stopped', { count: view.status?.added ?? 0 })}</p>;
      actions.push({ label: t('roots.close'), primary: true, onClick: onClose, keepOpen: true });
      break;
    case 'failed':
      body = (
        <p role="alert">
          {t('roots.failed', { reason: t(errorKeyOf(view.errorCode ?? 'unknown')) })}
        </p>
      );
      actions.push({ label: t('roots.close'), primary: true, onClick: onClose, keepOpen: true });
      break;
  }
  return (
    <Dialog
      title={t('roots.dialog.title')}
      body={body}
      actions={actions}
      onClose={close}
      className="bs-roots-dlg"
    />
  );
}

/**
 * Error card for a book that cannot be opened.
 *
 * It speaks according to the error kind:
 * - Permanent (encrypted, multi-part, corrupt, unsupported): does not say "try again";
 *   the description already says what to do. Single action: back to the library.
 * - Missing file: a sentence with the reason and the fix (Relink).
 * - Transient (I/O, lock, unknown): a hint to try opening again.
 * The technical code is folded under "Technical detail". In this state the toolbar is only Back +
 * the title (`Reader.tsx`): a button that does not work is not shown.
 *
 * A "Show file in Explorer" action was not added: there is no IPC counterpart (only existing
 * actions are used; the picker comes later).
 */
import type { ReactNode } from 'react';

import { t } from '../../i18n';
import { errorKeyOf } from '../../ipc/errorKey';

export type ReaderErrorKind = 'permanent' | 'missing' | 'transient';

/** Missing file: the book or file is not in place. */
const MISSING_CODES: ReadonlySet<string> = new Set(['missing-pdf', 'missing-file', 'not-found']);

/** Errors that might be fixed by retrying (transient); an unknown code also falls here. */
const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  'io-error',
  'http-error',
  'pdf-http',
  'page-http',
  'no-host',
  'internal',
  'aborted',
  'unknown',
]);

/** The error kind of the code. Known permanent codes are in the `errorKeyOf` table; a code not in the table is transient. */
export function readerErrorKind(code: string): ReaderErrorKind {
  if (MISSING_CODES.has(code)) return 'missing';
  if (TRANSIENT_CODES.has(code)) return 'transient';
  return errorKeyOf(code) === 'error.unknown' ? 'transient' : 'permanent';
}

export interface ReaderErrorProps {
  code: string;
  /** Returns to the library (`Reader` supplies `navigate('library')`). */
  onBack: () => void;
}

export function ReaderError({ code, onBack }: ReaderErrorProps): ReactNode {
  const kind = readerErrorKind(code);
  return (
    <div className="bs-rd-state bs-rd-error" role="alert" data-bs-error-kind={kind}>
      <h1 className="bs-rd-state-title">{t('error.title')}</h1>
      <p className="bs-rd-state-body">{t(errorKeyOf(code))}</p>
      {kind === 'permanent' ? null : (
        <p className="bs-rd-state-body">
          {t(kind === 'missing' ? 'error.hint.missing' : 'error.hint')}
        </p>
      )}
      <div className="bs-rd-error-actions">
        <button
          type="button"
          className="bs-btn bs-btn-primary"
          data-bs-error-back=""
          onClick={onBack}
        >
          {t('error.back')}
        </button>
      </div>
      <details className="bs-rd-error-details">
        <summary>{t('error.details')}</summary>
        <p className="bs-rd-state-code">{t('error.code', { code })}</p>
      </details>
    </div>
  );
}

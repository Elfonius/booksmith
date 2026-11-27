/**
 * "Similar marks" strip (Echo): when a mark or a note being written is open,
 * at the bottom, up to 3 similar marks from other books. Local FTS5 + `fold()` (Rust `notebook_echoes`); no network,
 * no AI. It NEVER appears above the reading surface: it sits only under the mark selected in Notebook, the focused
 * card in Notes, and the note editor.
 *
 * If there is no result (below threshold, short text, error) NOTHING is drawn: no empty heading, "not found" line or
 * skeleton. Every row has an "irrelevant" button (a personal preference; Rust `notebook_echo_dismiss`). The name "Echo"
 * appears only in the tooltip; the label is plain: "Similar marks".
 *
 * Business rules are in Rust (threshold, ordering, deduplication); this file has drawing, error silence and focus.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';

import { t } from '../../i18n';
import type { Ipc, NotebookEcho } from '../../ipc';
import '../../styles/notebook.css';

/** Time (ms) to wait before sending a request on typed text. */
const DRAFT_DEBOUNCE_MS = 700;
/** No request is sent until the typed text has at least this many words (a cheap pre-filter; the real threshold is in Rust). */
const DRAFT_MIN_WORDS = 3;

export type EchoSource =
  { kind: 'annotation'; annotationId: string } | { kind: 'draft'; bookId: string; text: string };

export interface EchoStripProps {
  ipc: Ipc;
  source: EchoSource;
  /** If given, a row opens the source book at that mark; if not, the row is informational (editor). */
  onOpen?: (echo: NotebookEcho) => void;
  /** Extra key to make the strip re-query when the source changes (e.g. note text saved). */
  refreshKey?: number;
}

function wordCount(text: string): number {
  return text.split(/\s+/u).filter((word) => word !== '').length;
}

export function EchoStrip({ ipc, source, onOpen, refreshKey = 0 }: EchoStripProps): ReactNode {
  const [echoes, setEchoes] = useState<NotebookEcho[]>([]);
  const [live, setLive] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);

  const sourceKey =
    source.kind === 'annotation' ? `a:${source.annotationId}` : `d:${source.bookId}:${source.text}`;
  const annotationId = source.kind === 'annotation' ? source.annotationId : null;
  const bookId = source.kind === 'draft' ? source.bookId : null;
  const text = source.kind === 'draft' ? source.text : null;

  useEffect(() => {
    let active = true;
    if (text !== null && wordCount(text) < DRAFT_MIN_WORDS) {
      setEchoes([]);
      return undefined;
    }
    const run = (): void => {
      ipc
        .call('notebook_echoes', { annotationId, bookId, text })
        .then(
          (rows) => {
            if (!active) return;
            setEchoes(rows);
            if (rows.length > 0) setLive(t('echo.live', { count: rows.length }));
            else setLive('');
          },
          () => {
            // Errors stay silent: the strip is extra information; it never blocks reading or writing, and draws nothing empty either.
            if (active) setEchoes([]);
          },
        )
        .catch(() => undefined);
    };
    if (text === null) {
      run();
      return () => {
        active = false;
      };
    }
    const timer = window.setTimeout(run, DRAFT_DEBOUNCE_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
    // `sourceKey` is the full identity of the source; the detail fields are derived from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ipc, sourceKey, refreshKey]);

  const dismiss = (echo: NotebookEcho): void => {
    setEchoes((current) => current.filter((row) => row.annotation_id !== echo.annotation_id));
    setLive(t('echo.dismissed'));
    ipc
      .call('notebook_echo_dismiss', { sourceId: annotationId, targetId: echo.annotation_id })
      .catch(() => undefined);
  };

  if (echoes.length === 0) {
    // The live region stays in place (so the "hidden" announcement can still be read after the last row).
    return live === '' ? null : (
      <p className="bs-sr" role="status" aria-live="polite">
        {live}
      </p>
    );
  }

  return (
    <section className="bs-echo" aria-labelledby={`bs-echo-h-${sourceKey}`} data-bs-echo="">
      <h3
        className="bs-echo-h"
        id={`bs-echo-h-${sourceKey}`}
        ref={headingRef}
        title={t('echo.hint')}
      >
        {t('echo.title')}
      </h3>
      <ul className="bs-echo-list">
        {echoes.map((echo) => {
          const where =
            echo.page === null
              ? t('echo.row.nopage', { book: echo.book_title })
              : t('echo.row', { book: echo.book_title, page: echo.page });
          const body = (
            <>
              <span className="bs-echo-src">{where}</span>
              <span className="bs-echo-q">{echo.snippet}</span>
            </>
          );
          return (
            <li className="bs-echo-item" key={echo.annotation_id} data-bs-echo-row="">
              {onOpen === undefined ? (
                <span className="bs-echo-row" data-static="">
                  {body}
                </span>
              ) : (
                <button
                  type="button"
                  className="bs-echo-row"
                  title={t('echo.open')}
                  onClick={() => onOpen(echo)}
                >
                  {body}
                </button>
              )}
              <button
                type="button"
                className="bs-echo-no"
                aria-label={t('echo.dismiss.label', { book: echo.book_title })}
                onClick={() => dismiss(echo)}
              >
                {t('echo.dismiss')}
              </button>
            </li>
          );
        })}
      </ul>
      <p className="bs-sr" role="status" aria-live="polite">
        {live}
      </p>
    </section>
  );
}

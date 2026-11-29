/**
 * Comic diagnostic measurement: when the reader opens, Rust writes a session marker; page loads
 * (page, encoded bytes, natural width x height, decode ms) and the renderer JS heap (when
 * `performance.memory` exists) are written to the local diagnostic log at open and every 5 seconds
 * for 60 seconds. Lines are bounded (`MAX_LINES`); no paths or titles; no network. Failures are
 * swallowed because diagnostics are optional.
 */

import type { Ipc } from '../../ipc';
import type { PageMetrics } from './engine';

/** Heap sampling interval and total window. */
export const HEAP_SAMPLE_MS = 5000;
export const SAMPLING_WINDOW_MS = 60_000;
/** Maximum lines written in one session. */
export const MAX_LINES = 40;

type DiagIpc = Pick<Ipc, 'call'>;

export interface ComicDiagnostics {
  onPageMetrics(metrics: PageMetrics): void;
  stop(): void;
}

function heapMiB(): string {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory;
  const used = memory?.usedJSHeapSize;
  return typeof used === 'number' ? `${Math.round(used / 1048576)} MiB` : 'n/a';
}

export function startComicDiagnostics(ipc: DiagIpc): ComicDiagnostics {
  const startedAt = performance.now();
  let written = 0;
  let stopped = false;
  const emit = (line: string): void => {
    if (written >= MAX_LINES) return;
    written += 1;
    void ipc.call('diag_log', { lines: [`comic ${line}`] }).catch(() => undefined);
  };
  const heapLine = (label: string): void =>
    emit(
      `${label} t=${Math.round(performance.now() - startedAt)}ms heap=${heapMiB()} ` +
        `dpr=${typeof window === 'undefined' ? 'n/a' : window.devicePixelRatio} ` +
        `win=${typeof window === 'undefined' ? 'n/a' : `${window.innerWidth}x${window.innerHeight}`}`,
    );
  void ipc.call('diag_reader_session', { active: true }).catch(() => undefined);
  heapLine('open');
  const timer = setInterval(() => {
    if (stopped || performance.now() - startedAt > SAMPLING_WINDOW_MS) {
      clearInterval(timer);
      return;
    }
    heapLine('heap');
  }, HEAP_SAMPLE_MS);
  return {
    onPageMetrics(metrics) {
      if (stopped || performance.now() - startedAt > SAMPLING_WINDOW_MS) return;
      emit(
        `page ${metrics.page} bytes=${metrics.bytes} decoded=${metrics.width}x${metrics.height} ` +
          `decode=${metrics.decodeMs}ms heap=${heapMiB()}`,
      );
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      void ipc.call('diag_reader_session', { active: false }).catch(() => undefined);
    },
  };
}

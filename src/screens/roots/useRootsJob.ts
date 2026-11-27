/**
 * Front-end driver of the folder scan/import job. The job runs in Rust on a background thread;
 * here there is only start, polling (`roots_job_status`), confirm (`roots_scan_import`) and cancel.
 * There are no business rules: counts, classes and reasons come from Rust.
 *
 * Polling (not events): no missed-event problem, easy for tests and the mock. The interval is `ROOTS_POLL_MS`.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { isIpcError, type Ipc, type RootsJobStatus } from '../../ipc';

/** Poll interval (ms). */
export const ROOTS_POLL_MS = 250;

export type FolderSource = { kind: 'path'; path: string } | { kind: 'root'; rootId: string };

export type JobPhase =
  'starting' | 'scanning' | 'ready' | 'importing' | 'done' | 'cancelled' | 'failed';

export interface RootsJobView {
  phase: JobPhase;
  status: RootsJobStatus | null;
  /** IPC error code for `failed` (`network-path`, `busy`, …). */
  errorCode: string | null;
}

const INITIAL: RootsJobView = { phase: 'starting', status: null, errorCode: null };

function phaseOf(status: RootsJobStatus): JobPhase {
  switch (status.phase) {
    case 'scanning':
    case 'ready':
    case 'importing':
    case 'done':
    case 'cancelled':
    case 'failed':
      return status.phase;
    default:
      return 'failed';
  }
}

function codeOf(error: unknown): string {
  return isIpcError(error) ? error.code : 'unknown';
}

export interface RootsJobControls {
  view: RootsJobView;
  /** Confirms the summary: imports the new files and registers the folder. */
  confirm: () => void;
  /** Stops the running job (scan or import). */
  cancel: () => void;
}

/**
 * The job starts when `source` is given; idle while `null`. Unmount or a `source` change cancels the running job.
 */
export function useRootsJob(
  ipc: Ipc,
  source: FolderSource | null,
  pollMs: number = ROOTS_POLL_MS,
): RootsJobControls {
  const [view, setView] = useState<RootsJobView>(INITIAL);
  const jobId = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(false);
  const phase = useRef<JobPhase>('starting');
  const sourceRef = useRef<FolderSource | null>(source);
  sourceRef.current = source;
  const sourceKey =
    source === null ? null : source.kind === 'path' ? `p:${source.path}` : `r:${source.rootId}`;

  const apply = useCallback((status: RootsJobStatus): void => {
    if (!alive.current) return;
    phase.current = phaseOf(status);
    setView({
      phase: phase.current,
      status,
      errorCode: phase.current === 'failed' ? (status.error_code ?? 'internal') : null,
    });
  }, []);

  const fail = useCallback((error: unknown): void => {
    if (!alive.current) return;
    phase.current = 'failed';
    setView((current) => ({ ...current, phase: 'failed', errorCode: codeOf(error) }));
  }, []);

  const poll = useCallback(
    async (id: string): Promise<void> => {
      try {
        const status = await ipc.call('roots_job_status', { jobId: id });
        if (!alive.current || jobId.current !== id) return;
        apply(status);
        if (status.phase === 'scanning' || status.phase === 'importing') {
          timer.current = setTimeout(() => void poll(id), pollMs);
        } else if (
          status.phase === 'ready' &&
          sourceRef.current?.kind === 'root' &&
          status.summary?.new === 0
        ) {
          // The registered folder was rescanned and there is nothing new: only the "last scan" time is written.
          const imported = await ipc.call('roots_scan_import', { jobId: id });
          if (!alive.current || jobId.current !== id) return;
          apply(imported);
          timer.current = setTimeout(() => void poll(id), pollMs);
        }
      } catch (error: unknown) {
        fail(error);
      }
    },
    [apply, fail, ipc, pollMs],
  );

  useEffect(() => {
    if (source === null) return undefined;
    alive.current = true;
    phase.current = 'starting';
    jobId.current = null;
    setView(INITIAL);
    void (async () => {
      try {
        const started = await ipc.call('roots_scan_start', {
          grant: source.kind === 'path' ? source.path : null,
          rootId: source.kind === 'root' ? source.rootId : null,
        });
        if (!alive.current) return;
        jobId.current = started.job_id;
        apply(started);
        timer.current = setTimeout(() => void poll(started.job_id), pollMs);
      } catch (error: unknown) {
        fail(error);
      }
    })();
    return () => {
      alive.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      const running = phase.current === 'scanning' || phase.current === 'importing';
      const id = jobId.current;
      if (running && id !== null) {
        void Promise.resolve(ipc.call('roots_job_cancel', { jobId: id })).catch(() => undefined);
      }
    };
    // The `source` object can be recreated on every render; its identity is `sourceKey` (path or folder id).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ipc, sourceKey]);

  const confirm = useCallback((): void => {
    const id = jobId.current;
    if (id === null || phase.current !== 'ready') return;
    void (async () => {
      try {
        const status = await ipc.call('roots_scan_import', { jobId: id });
        if (!alive.current) return;
        apply(status);
        timer.current = setTimeout(() => void poll(id), pollMs);
      } catch (error: unknown) {
        fail(error);
      }
    })();
  }, [apply, fail, ipc, poll, pollMs]);

  const cancel = useCallback((): void => {
    const id = jobId.current;
    if (id === null) return;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    void (async () => {
      try {
        const status = await ipc.call('roots_job_cancel', { jobId: id });
        apply(status);
      } catch (error: unknown) {
        fail(error);
      }
    })();
  }, [apply, fail, ipc]);

  return { view, confirm, cancel };
}

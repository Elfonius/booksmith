/**
 * First-run detection. The decision is not in Rust but is in one place and testable: the welcome is shown if the `settings` key
 * `onboarding.done` is missing AND the library has no books at all.
 *
 * - For an existing user (library filled, no setting) the welcome DOES NOT appear and the marker is written silently:
 *   it will not appear again even if all books are removed later.
 * - A read/write error DOES NOT show the welcome (it does not bother the user; the error is swallowed).
 * - There is no new IPC command or migration: `setting_get` / `setting_set` / `library_books`.
 */

import type { Ipc } from '../../ipc';

/** The setting key that records that the welcome is finished. */
export const ONBOARDING_SETTING = 'onboarding.done';

export type FirstRunDecision = 'show' | 'skip';

type Reader = Pick<Ipc, 'call'>;

/** Welcome finished or skipped: it does not appear again. Errors are silent. */
export async function markOnboardingDone(ipc: Reader): Promise<void> {
  try {
    await ipc.call('setting_set', { key: ONBOARDING_SETTING, valueJson: 'true' });
  } catch {
    // If it cannot be written the welcome may appear again on the next launch; the error is not shown to the user.
  }
}

/** Should the welcome be shown at app launch? */
export async function detectFirstRun(ipc: Reader): Promise<FirstRunDecision> {
  try {
    const done = await ipc.call('setting_get', { key: ONBOARDING_SETTING });
    if (done !== null) return 'skip';
    const page = await ipc.call('library_books', { offset: 0, limit: 1 });
    if (page.total === 0) return 'show';
    await markOnboardingDone(ipc);
    return 'skip';
  } catch {
    return 'skip';
  }
}

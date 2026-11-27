/**
 * Visibility gate for the Apprentice tab.
 *
 * Silence invariant ("Silence"): the Apprentice enters the reading surface only when three conditions
 * are all true — `apprentice.enabled` is on, there is at least one
 * provider, the engine supports `pageText` (PDF/TXT/MD/EPUB text; not
 * comics). If one condition is missing the tab is not drawn at all.
 *
 * While `apprentice.enabled` is off `ai_provider_list` is **not called**: an off Apprentice
 * produces not even a single `ai_*` command (tested with the mock `callCount`).
 */

import type { Ipc, ProviderEntry } from '../../ipc';
import type { ReaderKind } from '../../readers/engine';

/** Key of the enable setting (same as Settings > Apprentice). */
export const APPRENTICE_ENABLED_KEY = 'apprentice.enabled';

export interface ApprenticeAvailability {
  /** Is the setting on and is there at least one provider? */
  readonly enabled: boolean;
  /** Provider list (empty while off; no unnecessary `ai_*` call). */
  readonly providers: readonly ProviderEntry[];
}

export interface ApprenticeVisibilityInput {
  readonly enabled: boolean;
  readonly providerCount: number;
  /** Does the engine offer `pageText` (`isTextEngine`)? */
  readonly pageTextSupported: boolean;
  readonly kind: ReaderKind;
}

/**
 * The pure rule for tab visibility. All four conditions are required; comics
 * are also excluded separately because they do not offer `pageText` (defensive double check).
 */
export function apprenticeTabVisible(input: ApprenticeVisibilityInput): boolean {
  return (
    input.enabled && input.providerCount > 0 && input.pageTextSupported && input.kind !== 'comic'
  );
}

/**
 * Reads the setting and the providers. While off `ai_provider_list` is not called; so
 * the returned list is empty. The caller swallows the error and hides the tab.
 */
export async function loadApprenticeAvailability(
  ipc: Pick<Ipc, 'call'>,
): Promise<ApprenticeAvailability> {
  const setting = await ipc.call('setting_get', { key: APPRENTICE_ENABLED_KEY });
  if (setting === null || setting.value_json.trim() !== 'true') {
    return { enabled: false, providers: [] };
  }
  const providers = await ipc.call('ai_provider_list');
  return { enabled: providers.length > 0, providers };
}

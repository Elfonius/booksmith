/**
 * Small hooks specific to the Workshop screen (same behavior as their twins in the Stats screen; copied so the screen stays
 * independent): redraw when the active language and the visual language (`data-style`) change.
 */

import { useEffect, useState } from 'react';

import { getLanguage, subscribeLanguage, type Language } from '../../i18n';
import type { Ipc } from '../../ipc';

export function useLanguage(): Language {
  const [language, setCurrent] = useState<Language>(() => getLanguage());
  useEffect(() => subscribeLanguage(() => setCurrent(getLanguage())), []);
  return language;
}

/** Active visual language: `smithy` (Smithy) or `minimal` (Minimal). */
export function useStyleKind(): 'smithy' | 'minimal' {
  const read = (): 'smithy' | 'minimal' =>
    document.documentElement.dataset.style === 'smithy' ? 'smithy' : 'minimal';
  const [kind, setKind] = useState(read);
  useEffect(() => {
    setKind(read());
    const observer = new MutationObserver(() => setKind(read()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-style'],
    });
    return () => observer.disconnect();
  }, []);
  return kind;
}

/**
 * Is the Apprentice on (`apprentice.enabled`; only JSON `true` is on)? Read with a single `setting_get`; no `ai_*` call
 * (an off Apprentice does not touch the network/provider). `null` = not yet known (the mascot is not drawn, no jump); error = off.
 */
export function useApprenticeEnabled(ipc: Pick<Ipc, 'call'>): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    ipc.call('setting_get', { key: 'apprentice.enabled' }).then(
      (row) => {
        if (active) setEnabled(row !== null && row.value_json.trim() === 'true');
      },
      () => {
        if (active) setEnabled(false);
      },
    );
    return () => {
      active = false;
    };
  }, [ipc]);
  return enabled;
}

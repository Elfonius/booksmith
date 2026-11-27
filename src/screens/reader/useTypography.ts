/**
 * Text layout setting: `settings` `reader.typography.layout`, validated and stored by Rust.
 * The reader and Settings share a single value for the same IPC instance: when one changes the other
 * updates instantly. If the write fails the change stays valid in this session and a visible notification appears.
 */
import { useCallback, useEffect, useState } from 'react';

import { t } from '../../i18n';
import type { Ipc } from '../../ipc';
import {
  DEFAULT_TYPOGRAPHY,
  TYPOGRAPHY_SETTING_KEY,
  parseTypography,
  serializeTypography,
  type Typography,
} from '../../readers/typography';
import { useToast } from '../../shell/ui';

interface TypographyStore {
  value: Typography;
  loaded: boolean;
  listeners: Set<(value: Typography) => void>;
}

/** A single store per IPC instance (in mock tests every instance is separate). */
const stores = new WeakMap<Ipc, TypographyStore>();

function storeOf(ipc: Ipc): TypographyStore {
  let store = stores.get(ipc);
  if (store === undefined) {
    store = { value: DEFAULT_TYPOGRAPHY, loaded: false, listeners: new Set() };
    stores.set(ipc, store);
  }
  return store;
}

/** `[setting, change]`: the value is Balanced until the first read finishes (book open does not wait). */
export function useTypography(ipc: Ipc): readonly [Typography, (next: Typography) => void] {
  const toast = useToast();
  const [value, setValue] = useState<Typography>(() => storeOf(ipc).value);

  useEffect(() => {
    const store = storeOf(ipc);
    store.listeners.add(setValue);
    setValue(store.value);
    if (!store.loaded) {
      store.loaded = true;
      ipc.call('setting_get', { key: TYPOGRAPHY_SETTING_KEY }).then(
        (row) => {
          store.value = parseTypography(row?.value_json);
          for (const listener of store.listeners) listener(store.value);
        },
        () => {
          // Could not be read: continue with Balanced; it is retried on the next open.
          store.loaded = false;
        },
      );
    }
    return () => {
      store.listeners.delete(setValue);
    };
  }, [ipc]);

  const change = useCallback(
    (next: Typography): void => {
      const store = storeOf(ipc);
      store.value = next;
      store.loaded = true;
      for (const listener of store.listeners) listener(next);
      ipc
        .call('setting_set', { key: TYPOGRAPHY_SETTING_KEY, valueJson: serializeTypography(next) })
        .catch(() => toast(t('typo.save.failed')));
    },
    [ipc, toast],
  );

  return [value, change] as const;
}

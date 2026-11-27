/**
 * Keeps the latest value in a ref.
 *
 * Callers pass `onClose` as an inline arrow function; every render produces a new identity.
 * If we put it in an effect's dependencies the effect is rebuilt on every render
 * (focus jumps to the start, listeners rebind). Instead the effect reads from this
 * ref and depends only on what really must change.
 */

import { useLayoutEffect, useRef } from 'react';

export function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value);
  // Updated in a layout effect: after paint, before browser events and normal
  // effects; writing a ref during render is unsafe in concurrent mode.
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

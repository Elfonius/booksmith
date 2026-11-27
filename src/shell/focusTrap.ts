/**
 * Tab focus trap in modal windows: native `showModal` can let Tab escape to the browser chrome (address bar/main window);
 * in WebView2 focus falls out of the page. On the last control Tab wraps to the first, on the first Shift+Tab wraps to the last.
 */
const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Handles the Tab event; returns `true` if wrapping was done (the caller has called `preventDefault`). */
export function trapTab(
  event: KeyboardEvent | React.KeyboardEvent,
  container: HTMLElement,
): boolean {
  if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey) return false;
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (node) => node.closest('[hidden]') === null,
  );
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (first === undefined || last === undefined) return false;
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && container.contains(active);
  if (event.shiftKey) {
    // From an out-of-order focused element such as the heading Shift+Tab also goes to the end.
    if (!inside || active === first || !nodes.includes(active as HTMLElement)) {
      event.preventDefault();
      last.focus();
      return true;
    }
    return false;
  }
  if (!inside || active === last) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

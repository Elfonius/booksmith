/**
 * Platform-aware keyboard shortcut label formatting.
 *
 * Replaces `Ctrl` modifier labels with `⌘` on macOS while keeping
 * i18n dictionary strings unchanged.
 */

export function isMacPlatform(
  nav: { platform?: string; userAgent?: string } | undefined = typeof navigator !== 'undefined'
    ? navigator
    : undefined,
): boolean {
  if (!nav) return false;
  const platform = nav.platform ?? '';
  if (/^Mac/i.test(platform) || /iPhone|iPad|iPod/i.test(platform)) {
    return true;
  }
  const ua = nav.userAgent ?? '';
  return /\bMacintosh\b/i.test(ua);
}

/**
 * Formats a shortcut string or hint containing `Ctrl` for the current platform.
 * On macOS, `Ctrl` is replaced with `⌘`.
 */
export function formatShortcutLabel(label: string, mac: boolean = isMacPlatform()): string {
  if (!mac) return label;
  return label.replace(/\bCtrl\b/g, '⌘');
}

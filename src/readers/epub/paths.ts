/**
 * In-EPUB path resolution (twin of Rust `epub::resolve_reference`).
 *
 * Only in-archive relative paths are accepted: absolute path, drive/scheme, backslash,
 * control character and `..` escaping the root are rejected. Percent
 * encoding is decoded; the query is dropped, the fragment is returned separately.
 */

export interface ResolvedHref {
  /** Path normalized against the archive root. */
  path: string;
  /** Percent-decoded fragment; `null` if none. */
  fragment: string | null;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function hasControl(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * Resolves `baseHref` (the chapter file) + `href`. `null` for an invalid/external target.
 */
export function resolveContentHref(baseHref: string, href: string): ResolvedHref | null {
  const reference = href.trim();
  if (reference === '' || hasControl(reference)) return null;
  const hash = reference.indexOf('#');
  const withoutFragment = hash < 0 ? reference : reference.slice(0, hash);
  const rawFragment = hash < 0 ? null : reference.slice(hash + 1);
  const pathPart = withoutFragment.split('?')[0] ?? '';
  const trimmed = pathPart.trim();
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || trimmed.startsWith('//')) {
    return null;
  }
  if (SCHEME.test(trimmed)) return null;
  const decoded = decode(trimmed);
  if (
    decoded === null ||
    decoded.includes('\\') ||
    decoded.includes(':') ||
    decoded.startsWith('/') ||
    decoded.startsWith('//') ||
    hasControl(decoded)
  ) {
    return null;
  }
  const baseParts = baseHref.split('/');
  baseParts.pop();
  const parts = baseParts.filter((part) => part !== '');
  if (decoded !== '') {
    for (const part of decoded.split('/')) {
      if (part === '' || part === '.') continue;
      if (part === '..') {
        if (parts.pop() === undefined) return null;
      } else {
        parts.push(part);
      }
    }
  } else {
    const baseName = baseHref.split('/').at(-1) ?? '';
    if (baseName === '') return null;
    parts.push(baseName);
  }
  if (parts.length === 0) return null;
  let fragment: string | null = null;
  if (rawFragment !== null && rawFragment !== '') {
    const decodedFragment = decode(rawFragment);
    if (decodedFragment === null) return null;
    fragment = decodedFragment.slice(0, 256);
  }
  return { path: parts.join('/'), fragment };
}

/** Safe anchor id: written into the chapter + resource id namespace. */
export function epubAnchorId(spine: number, fragment: string): string {
  const safe = fragment
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `bs-epub-${spine}-${safe === '' ? 'a' : safe}`;
}

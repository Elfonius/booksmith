/**
 * Pixel size from the image header (without decoding): for the memory-limit decision and for decoding very large
 * images to a target size. Pure TS; reads bytes, decodes nothing.
 *
 * Supported: PNG, JPEG, GIF, WebP (VP8/VP8L/VP8X), BMP. `null` on an unrecognized or
 * broken header (including AVIF: the caller decodes and measures).
 */

export interface ImageSize {
  width: number;
  height: number;
}

function u16be(b: Uint8Array, at: number): number {
  return ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
}

function u16le(b: Uint8Array, at: number): number {
  return (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
}

function u32be(b: Uint8Array, at: number): number {
  return (u16be(b, at) * 0x10000 + u16be(b, at + 2)) >>> 0;
}

function u32le(b: Uint8Array, at: number): number {
  return (u16le(b, at) + u16le(b, at + 2) * 0x10000) >>> 0;
}

function ascii(b: Uint8Array, at: number, length: number): string {
  let out = '';
  for (let index = 0; index < length; index += 1) out += String.fromCharCode(b[at + index] ?? 0);
  return out;
}

function valid(width: number, height: number): ImageSize | null {
  return width > 0 && height > 0 ? { width, height } : null;
}

function pngSize(b: Uint8Array): ImageSize | null {
  if (b.length < 24 || ascii(b, 12, 4) !== 'IHDR') return null;
  return valid(u32be(b, 16), u32be(b, 20));
}

function gifSize(b: Uint8Array): ImageSize | null {
  if (b.length < 10) return null;
  return valid(u16le(b, 6), u16le(b, 8));
}

function bmpSize(b: Uint8Array): ImageSize | null {
  if (b.length < 26) return null;
  const headerSize = u32le(b, 14);
  if (headerSize === 12) return valid(u16le(b, 18), u16le(b, 20));
  const width = u32le(b, 18) | 0;
  const height = u32le(b, 22) | 0;
  return valid(Math.abs(width), Math.abs(height));
}

function webpSize(b: Uint8Array): ImageSize | null {
  if (b.length < 25) return null;
  const chunk = ascii(b, 12, 4);
  if (chunk === 'VP8 ') {
    if (b.length < 30 || b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return valid(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
  }
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const b0 = b[21] ?? 0;
    const b1 = b[22] ?? 0;
    const b2 = b[23] ?? 0;
    const b3 = b[24] ?? 0;
    const width = 1 + (b0 | ((b1 & 0x3f) << 8));
    const height = 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
    return valid(width, height);
  }
  if (chunk === 'VP8X') {
    if (b.length < 30) return null;
    const width = 1 + ((b[24] ?? 0) | ((b[25] ?? 0) << 8) | ((b[26] ?? 0) << 16));
    const height = 1 + ((b[27] ?? 0) | ((b[28] ?? 0) << 8) | ((b[29] ?? 0) << 16));
    return valid(width, height);
  }
  return null;
}

/** Frame header (SOFn): 0xC0–0xCF except C4 (DHT), C8 (JPG) and CC (DAC). */
function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function jpegSize(b: Uint8Array): ImageSize | null {
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    let marker = b[at + 1] ?? 0;
    // Padding bytes (0xFF 0xFF ...) are skipped.
    while (marker === 0xff && at + 2 < b.length) {
      at += 1;
      marker = b[at + 1] ?? 0;
    }
    // Markers without length: TEM, RSTn, SOI, EOI.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      at += 2;
      continue;
    }
    const length = u16be(b, at + 2);
    if (length < 2) return null;
    if (isStartOfFrame(marker)) {
      if (at + 9 > b.length) return null;
      return valid(u16be(b, at + 7), u16be(b, at + 5));
    }
    at += 2 + length;
  }
  return null;
}

/** Size by the byte signature; `null` if unrecognized. */
export function readImageSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') return pngSize(bytes);
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return jpegSize(bytes);
  }
  if (ascii(bytes, 0, 4) === 'GIF8') return gifSize(bytes);
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return webpSize(bytes);
  if (ascii(bytes, 0, 2) === 'BM') return bmpSize(bytes);
  return null;
}

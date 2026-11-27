import { describe, expect, it } from 'vitest';

import { readImageSize } from './imageSize';

function bytes(...parts: Array<number[] | string>): Uint8Array {
  const out: number[] = [];
  for (const part of parts) {
    if (typeof part === 'string') for (const ch of part) out.push(ch.charCodeAt(0));
    else out.push(...part);
  }
  return Uint8Array.from(out);
}

const be32 = (value: number): number[] => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff,
];
const le16 = (value: number): number[] => [value & 0xff, (value >>> 8) & 0xff];
const le32 = (value: number): number[] => [...le16(value & 0xffff), ...le16(value >>> 16)];

describe('readImageSize', () => {
  it('reads PNG dimensions from IHDR', () => {
    const png = bytes(
      [0x89],
      'PNG',
      [0x0d, 0x0a, 0x1a, 0x0a],
      be32(13),
      'IHDR',
      be32(1200),
      be32(1800),
    );
    expect(readImageSize(png)).toEqual({ width: 1200, height: 1800 });
  });

  it('reads JPEG dimensions past other segments (APP0, comment, fill bytes)', () => {
    const jpeg = bytes(
      [0xff, 0xd8],
      [0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46], // APP0, length 4 (2 bytes of data)
      [0xff, 0xff, 0xfe, 0x00, 0x03, 0x41], // padding + comment (length 3)
      [0xff, 0xc0, 0x00, 0x0b, 0x08, 0x0b, 0xb8, 0x07, 0xd0, 0x03], // SOF0: 2000×3000
    );
    expect(readImageSize(jpeg)).toEqual({ width: 2000, height: 3000 });
  });

  it('skips DHT (C4) and finds a progressive SOF2', () => {
    const jpeg = bytes(
      [0xff, 0xd8],
      [0xff, 0xc4, 0x00, 0x05, 0x00, 0x00, 0x00],
      [0xff, 0xc2, 0x00, 0x0b, 0x08, 0x01, 0x2c, 0x00, 0xc8, 0x03], // 200×300
    );
    expect(readImageSize(jpeg)).toEqual({ width: 200, height: 300 });
  });

  it('reads GIF and BMP dimensions', () => {
    expect(readImageSize(bytes('GIF89a', le16(640), le16(480), [0, 0, 0]))).toEqual({
      width: 640,
      height: 480,
    });
    const bmp = bytes('BM', new Array(12).fill(0), le32(40), le32(300), le32(0xfffffe70), [1, 0]);
    // negative height (top-down BMP): -400 → 400
    expect(readImageSize(bmp)).toEqual({ width: 300, height: 400 });
  });

  it('reads the three WebP flavours', () => {
    const riff = (chunk: string, body: number[]): Uint8Array =>
      bytes('RIFF', le32(100), 'WEBP', chunk, le32(body.length), body);
    // VP8 (lossy): 3-byte frame tag + 9d 01 2a + w,h (14 bit)
    expect(
      readImageSize(riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(800), ...le16(1200)])),
    ).toEqual({ width: 800, height: 1200 });
    // VP8L (lossless): 0x2f + 14 bit (w-1) + 14 bit (h-1)
    const w = 500 - 1;
    const h = 700 - 1;
    const bits = w | (h << 14);
    expect(
      readImageSize(
        riff('VP8L', [0x2f, bits & 0xff, (bits >>> 8) & 0xff, (bits >>> 16) & 0xff, bits >>> 24]),
      ),
    ).toEqual({ width: 500, height: 700 });
    // VP8X: flags(4) + 24 bit (w-1) + 24 bit (h-1)
    expect(readImageSize(riff('VP8X', [0, 0, 0, 0, 0x63, 0x01, 0x00, 0xc7, 0x02, 0x00]))).toEqual({
      width: 356,
      height: 712,
    });
  });

  it('returns null for unknown, truncated or empty input', () => {
    expect(readImageSize(new Uint8Array())).toBeNull();
    expect(readImageSize(bytes('%PDF-1.7'))).toBeNull();
    expect(readImageSize(bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a]))).toBeNull();
    expect(readImageSize(bytes([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toBeNull();
    // A zero-size header is invalid.
    expect(
      readImageSize(
        bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a], be32(13), 'IHDR', be32(0), be32(5)),
      ),
    ).toBeNull();
  });
});

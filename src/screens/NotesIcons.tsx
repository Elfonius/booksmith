/**
 * Small icons for the Notes, Bookmarks and Settings screens.
 *
 * Exactly North Star `notes.js` `NX.icon`: in Smithy a 7×7 pixel bitmap
 * (integer pixels, `crispEdges`), in Minimal a line icon. Both stay in the DOM;
 * CSS decides which is visible (`html[data-style]`), so a theme
 * change does not need a redraw. The color is `currentColor`.
 */

import type { ReactNode } from 'react';

export type NtIconName = 'marker' | 'note' | 'ribbon' | 'jump' | 'trash' | 'image' | 'download';

const BITMAP: Record<NtIconName, readonly string[]> = {
  marker: ['.....xx', '....xxx', '...xxx.', '..xxx..', '.xxx...', '.xx....', 'xx.....'],
  note: ['.......', 'xxxxxxx', '.......', 'xxxxxxx', '.......', 'xxxxx..', '.......'],
  ribbon: ['.xxxxx.', '.xxxxx.', '.xxxxx.', '.xxxxx.', '.xx.xx.', '.x...x.', '.......'],
  jump: ['....x..', '.....x.', 'xxxxxxx', '.....x.', '....x..', '.......', '.......'],
  trash: ['..xxx..', 'xxxxxxx', '.x.x.x.', '.x.x.x.', '.x.x.x.', '.xxxxx.', '.......'],
  image: ['xxxxxxx', 'x.....x', 'x.x...x', 'x..x.xx', 'x.xxxxx', 'x.....x', 'xxxxxxx'],
  download: ['...x...', '...x...', '...x...', 'xxxxxxx', '.xxxxx.', '..xxx..', 'xxxxxxx'],
};

const LINE: Record<NtIconName, string> = {
  marker: 'M14 3.5l5.5 5.5-8 8H6v-5.5zM4 21h16',
  note: 'M5 7h14M5 12h14M5 17h9',
  ribbon: 'M7 4h10v16.5l-5-3.8-5 3.8z',
  jump: 'M7 17L17 7M9 7h8v8',
  trash: 'M5 7h14M9 7V4.5h6V7M7 7l1 12.5h8L17 7M10 11v5M14 11v5',
  image: 'M4.5 5.5h15v13h-15zM4.5 15.5l4-4 3.5 3.5 2.5-2.5 5 5',
  download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 19.5h14',
};

/** Bitmap rows → adjacent 1×1 runs (a single `rect` per run). */
function bitmapRects(rows: readonly string[]): ReactNode[] {
  const rects: ReactNode[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (row.charAt(x) !== 'x') {
        x += 1;
        continue;
      }
      const start = x;
      while (x < row.length && row.charAt(x) === 'x') x += 1;
      rects.push(<rect key={`${y}:${start}`} x={start} y={y} width={x - start} height={1} />);
    }
  });
  return rects;
}

export function NtIcon({ name }: { name: NtIconName }): ReactNode {
  const rows = BITMAP[name];
  return (
    <>
      <svg
        className="bs-nt-bm"
        viewBox={`0 0 ${rows[0]?.length ?? 7} ${rows.length}`}
        aria-hidden="true"
        focusable="false"
        shapeRendering="crispEdges"
      >
        {bitmapRects(rows)}
      </svg>
      <svg className="bs-svg bs-nt-line" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d={LINE[name]} />
      </svg>
    </>
  );
}

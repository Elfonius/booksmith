/**
 * Pixel sprites: empty-state images (`EmptySprite`) and horizontal frame-strip
 * animations (`SpriteAnim`). Both are DECORATIVE: `alt=""`, `aria-hidden`;
 * they carry no information and are not used on the reading screen.
 *
 * Size: art pixel = `--bs-px` (integer device pixel). Sprites are shown at 1× file
 * size (`80×80`, strip frame `48×48`); CSS `sprites.css`.
 * In the Minimal theme the sprite is not shown (no ornament); the Minimal icon stays in the DOM and CSS selects.
 */

import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';

import '../styles/sprites.css';

/** Empty-state sprites: `public/art/common/empty/<name>.png`. */
export type EmptySpriteName = 'notes' | 'bookmarks' | 'collections' | 'stats';

export function EmptySprite({
  name,
  className,
}: {
  name: EmptySpriteName;
  className?: string;
}): ReactNode {
  return (
    <img
      className={`bs-empty-sprite${className === undefined ? '' : ` ${className}`}`}
      src={`/art/common/empty/empty-${name}.png`}
      alt=""
      aria-hidden="true"
      draggable={false}
      width={80}
      height={80}
    />
  );
}

/**
 * Animation strip: 4 frames, horizontal, each frame 48×48 (`public/art/common/anim/`).
 * The loop duration is a named constant (here, not in CSS); the frame count is fixed at 4.
 */
export type SpriteCycle = 'lantern' | 'hearth' | 'cat';

/** Loop durations (ms). Only here; CSS reads the `--bs-sprite-cycle` variable. */
export const SPRITE_CYCLE_MS: Readonly<Record<SpriteCycle, number>> = {
  lantern: 1200,
  hearth: 900,
  cat: 2400,
};

/** Strip frame count (horizontal). */
export const SPRITE_FRAMES = 4;

export const SPRITE_SRC: Readonly<Record<SpriteCycle, string>> = {
  lantern: '/art/common/anim/anim-lantern.png',
  hearth: '/art/common/anim/anim-hearth.png',
  cat: '/art/common/anim/anim-cat.png',
};

export function SpriteAnim({
  cycle,
  className,
}: {
  cycle: SpriteCycle;
  className?: string;
}): ReactNode {
  const ref = useRef<HTMLSpanElement>(null);

  // Does not play while the tab is hidden; restarts when visible (CSS paused state).
  useEffect(() => {
    const sync = (): void => {
      if (ref.current !== null) {
        ref.current.dataset.paused = document.hidden ? 'true' : 'false';
      }
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);

  // Art markers (matrix `art-visible`/`art-squash`): the box shows a SINGLE frame of the strip (frame 48x48 art pixels, strip
  // 4 frames); `data-art-window` reports that this crop is deliberate, otherwise the whole strip would count as "drawn art".
  const style = {
    backgroundImage: `url(${SPRITE_SRC[cycle]})`,
    '--bs-sprite-cycle': `${SPRITE_CYCLE_MS[cycle]}ms`,
  } as CSSProperties;

  return (
    <span
      ref={ref}
      className={`bs-sprite-anim${className === undefined ? '' : ` ${className}`}`}
      data-cycle={cycle}
      data-paused="false"
      data-art={`sprite-${cycle}`}
      data-art-size="48x48"
      data-art-window="48x48"
      aria-hidden="true"
      style={style}
    />
  );
}

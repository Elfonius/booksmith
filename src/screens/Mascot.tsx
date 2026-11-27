/**
 * Apprentice mascot: a 64x64 art-pixel, 6-pose pixel-art sprite (`public/art/mascot/`).
 *
 * It is DECORATIVE: `alt=""` + `aria-hidden`. Meaning is always in the adjacent text (status text, `role="status"`,
 * setting description); the mascot alone carries no information. It is never placed over reading text.
 *
 * Size: art pixel = `--bs-px` (integer device pixel); the sprite is drawn at whole multiple (1x), `image-rendering: pixelated`.
 * - `full`: 64x64 art pixels (full height).
 * - `bust`: the top 38 rows and columns 12..51 (40x38; head and upper torso); only standing poses (idle/thinking/speaking/waving). The sleeping and
 *   reading poses are low/wide so they cannot be cropped; if `bust` is requested `full` is drawn.
 * Motion: at most a 2-frame, 1 art-pixel "breath" (CSS `mascot.css`); absent under `prefers-reduced-motion`, with Animations
 * off and in the Minimal theme.
 */

import type { ReactNode } from 'react';

import '../styles/mascot.css';

export type MascotPose = 'idle' | 'thinking' | 'speaking' | 'reading' | 'sleeping' | 'waving';
export type MascotSize = 'full' | 'bust';

/** File per sprite (source: `docs/design/identity/art-v2/mascot/`, generator `tools/build-mascot.py`). */
export const MASCOT_POSES: readonly MascotPose[] = [
  'idle',
  'thinking',
  'speaking',
  'reading',
  'sleeping',
  'waving',
];

export function mascotSrc(pose: MascotPose): string {
  return `/art/mascot/mascot-${pose}.png`;
}

/** Poses that cannot be cropped: a `bust` request returns to full height. */
function effectiveSize(pose: MascotPose, size: MascotSize): MascotSize {
  return size === 'bust' && (pose === 'sleeping' || pose === 'reading') ? 'full' : size;
}

export interface MascotProps {
  readonly pose: MascotPose;
  readonly size?: MascotSize;
  readonly className?: string;
  /** Light breath animation (default on; CSS still turns it off under reduced motion). */
  readonly breathe?: boolean;
}

export function Mascot({ pose, size = 'full', className, breathe = true }: MascotProps): ReactNode {
  return (
    <span
      className={`bs-mascot${className === undefined ? '' : ` ${className}`}`}
      data-pose={pose}
      data-size={effectiveSize(pose, size)}
      data-breathe={breathe ? 'true' : 'false'}
      aria-hidden="true"
    >
      <img src={mascotSrc(pose)} alt="" draggable={false} width={64} height={64} />
    </span>
  );
}

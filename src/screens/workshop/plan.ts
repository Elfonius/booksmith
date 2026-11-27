/**
 * Workshop screen layout plan: the scene fits the window width at an INTEGER scale.
 *
 * A pure function (no DOM, unit-tested): the measured area and `devicePixelRatio` go in, scene scale and layout come out.
 *  - `side`: scene on the left, sign in the right column (when there is enough width; the scene takes most of the screen).
 *  - `stack`: scene on top at full width, sign below (in a narrow window). The scene is NEVER cropped horizontally: the smallest
 *    scale is k = 1 (one source pixel = one device pixel) and the scene stays small.
 */

import { SCENE_H, SCENE_W } from '../../shell/winterGeometry';

/** Minimum width of the sign column, CSS px (beside the scene in the side-by-side layout). */
export const BOARD_MIN_WIDTH = 320;
/** Gap between the two columns, CSS px. */
export const COLUMN_GAP = 24;

export interface ScenePlan {
  mode: 'side' | 'stack';
  /** Integer device pixels per source pixel. */
  k: number;
  /** CSS px / source pixel (`k / dpr`). */
  unit: number;
  /** Scene size in CSS px. */
  width: number;
  height: number;
}

function sized(mode: ScenePlan['mode'], k: number, dpr: number): ScenePlan {
  const unit = k / dpr;
  return { mode, k, unit, width: SCENE_W * unit, height: SCENE_H * unit };
}

/**
 * @param availWidth  width of the content area (CSS px)
 * @param availHeight visible height of the content area (CSS px); the scene does not exceed it (except k = 1)
 * @param dpr         `devicePixelRatio`
 * @param withBoard   whether to draw the sign. When workshop life is off the scene is alone: no side column is reserved
 */
export function planScene(
  availWidth: number,
  availHeight: number,
  dpr: number,
  withBoard = true,
): ScenePlan {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const width = Math.max(availWidth, 0);
  const height = Math.max(availHeight, 0);
  const byHeight = Math.max(1, Math.floor((height * ratio) / SCENE_H));
  const sideWidth = width - BOARD_MIN_WIDTH - COLUMN_GAP;
  const sideK = Math.floor((Math.max(sideWidth, 0) * ratio) / SCENE_W);
  if (withBoard && sideK >= 1) return sized('side', Math.min(sideK, byHeight), ratio);
  const stackK = Math.max(1, Math.floor((width * ratio) / SCENE_W));
  return sized('stack', Math.min(stackK, byHeight), ratio);
}

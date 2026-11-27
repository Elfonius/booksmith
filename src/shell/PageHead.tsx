/**
 * Shared page heading plate: the same "pixel heading + subheading" plate in the top bar of Notes, Bookmarks, Collections,
 * Notebook and Stats (source: North Star `misc.css`
 * `.mi-head-t`). Smithy: plate ground + pixel heading; Minimal: heading + subheading stacked (no plate).
 *
 * The heading scale is a SINGLE rule and is not chosen per screen: `shell.css` `--bs-font-size-pagehead` comes from the window tier (compact
 * width or short height → pixel-1, otherwise pixel-2); the Settings and Workshop headings read the same variable. The style lives only in
 * `src/styles/pagehead.css`; screens provide the heading text, the subheading (counter) and an optional
 * small scene mark (the forge in Stats).
 */

import type { ReactNode } from 'react';
import '../styles/pagehead.css';

export interface PageHeadProps {
  /** Screen heading (`<h1>`). */
  title: string;
  /** Subheading / counter; if empty it is not shown but the live region stays in place (screen reader update). */
  sub?: ReactNode;
  /** `<h1>` id: so the screen body can bind it with `aria-labelledby`. */
  titleId?: string;
  /** Decorative mark between heading and subheading (ornament; must be `aria-hidden`). */
  mark?: ReactNode;
}

export function PageHead({ title, sub, titleId, mark }: PageHeadProps): ReactNode {
  return (
    <div className="bs-pagehead">
      <h1 id={titleId} className="bs-pagehead-title">
        {title}
      </h1>
      {mark ?? null}
      <p className="bs-pagehead-sub" aria-live="polite">
        {sub ?? ''}
      </p>
    </div>
  );
}

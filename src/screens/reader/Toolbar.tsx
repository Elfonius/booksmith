/**
 * Right group of the reader toolbar.
 *
 * The order is a contract: Search · Highlight · Note | Panel · View | Full screen · More.
 * `Panel` is visible at every width; `More` is visible at every width:
 * its menu always has the truly functional Ambience, Focus session and Shortcuts;
 * at narrow tiers Full screen, and at very narrow tiers Highlight and Note, drop into it.
 *
 * The tier decision is made by the pure `toolbarLayoutFor` in `toolbarLayout.ts`;
 * the measure is the bar's own CSS width (not the screen). In the wide layout buttons
 * show icon + text label; when the label is hidden the accessible name stays in
 * `aria-label` and a delayed tooltip is shown with `useTooltip` (`title`
 * is not used).
 */

import { useEffect, useState, type ReactNode, type RefObject } from 'react';

import { t } from '../../i18n';
import { ThemedIcon } from '../../shell/icons';
import { Menu, TooltipView, useTooltip, type MenuGroup } from '../../shell/ui';
import { toolbarLayoutFor, type ToolbarControlId, type ToolbarLayout } from './toolbarLayout';
import { readSingleKeys } from './singleKeys';
import { VIEW_POPOVER_ID } from './ViewPopover';

/**
 * DOM id of the `More` menu. The smoke test finds the menu from the button's `aria-controls`
 * target; since `Menu` does not give an id to its portaled box,
 * the id is attached here on open.
 */
const MORE_MENU_ID = 'bs-rd-more-menu';

/** Display label of the control moved into the menu: the same dictionary key as the bar name. */
function moreItemLabel(id: ToolbarControlId): string {
  if (id === 'search') return t('rd.search');
  if (id === 'highlight') return t('rd.highlight');
  if (id === 'note') return t('rd.note');
  if (id === 'look') return t('rd.look');
  return t('rd.full');
}

/** Tracks the bar's own width; if there is no measurement the wide tier is returned. */
export function useToolbarLayout(barRef: RefObject<HTMLElement | null>): ToolbarLayout {
  const [widthCss, setWidthCss] = useState(0);

  useEffect(() => {
    const measure = (): void => {
      const bar = barRef.current;
      setWidthCss(bar === null ? 0 : bar.clientWidth);
    };
    measure();
    window.addEventListener('resize', measure);
    const observer =
      typeof ResizeObserver === 'function' && barRef.current !== null
        ? new ResizeObserver(measure)
        : null;
    if (observer !== null && barRef.current !== null) observer.observe(barRef.current);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [barRef]);

  return toolbarLayoutFor(widthCss);
}

export interface ReaderToolbarProps {
  /** The bar's container (Reader's `.bs-rd-bar` div): the tier measurement comes from here. */
  barRef: RefObject<HTMLDivElement | null>;
  searchOpen: boolean;
  fullscreen: boolean;
  /** Is the View (formerly Personalize) window open (`aria-expanded`). */
  lookOpen: boolean;
  /** Is the panel open (`aria-pressed` + `aria-expanded`). */
  panelOpen: boolean;
  /** Is ambience playing (`aria-pressed`). */
  ambienceOn: boolean;
  /** Is a focus session in progress (`aria-pressed`). */
  focusOn: boolean;
  /** Is the Highlight-without-selection hint visible (the hint sits beside the button). */
  highlightHintVisible: boolean;
  /**
   * Does the engine support text? If not (comics) Search and Highlight are removed from the bar and
   * the More menu: a control that does not work is not shown. Default true.
   */
  textSupported?: boolean;
  /**
   * Is there a region note (PDF, comics)? If so a "Region note" row appears in the "More" menu
   * (shortcut `R`, written as a hint when the single-key switch is on). Default false.
   */
  regionSupported?: boolean;
  /** Is the region tool on (an "On" hint in the menu row). */
  regionActive?: boolean;
  searchButtonRef: RefObject<HTMLButtonElement | null>;
  noteButtonRef: RefObject<HTMLButtonElement | null>;
  panelButtonRef: RefObject<HTMLButtonElement | null>;
  onToggleSearch: () => void;
  onHighlight: () => void;
  onNote: (button: HTMLButtonElement) => void;
  onTogglePanel: () => void;
  onLook: (button: HTMLButtonElement) => void;
  onToggleFullscreen: () => void;
  /** Opens the ambience popover (the button becomes the focus/anchor). */
  onAmb: (button: HTMLButtonElement) => void;
  /** Opens the focus popover (the button becomes the focus/anchor). */
  onFocus: (button: HTMLButtonElement) => void;
  /** More > Shortcuts: opens the shortcut help dialog. */
  onHelp: (button: HTMLButtonElement) => void;
  /** More > Region note: toggles the tool (places the keyboard frame). */
  onRegion?: () => void;
  /** More > Leave a note for later (Return): opens the single-line note dialog. If absent the row does not appear. */
  onLeaveNote?: () => void;
}

export function ReaderToolbar({
  barRef,
  searchOpen,
  fullscreen,
  lookOpen,
  panelOpen,
  ambienceOn,
  focusOn,
  highlightHintVisible,
  textSupported = true,
  regionSupported = false,
  regionActive = false,
  searchButtonRef,
  noteButtonRef,
  panelButtonRef,
  onToggleSearch,
  onHighlight,
  onNote,
  onTogglePanel,
  onLook,
  onToggleFullscreen,
  onAmb,
  onFocus,
  onHelp,
  onRegion,
  onLeaveNote,
}: ReaderToolbarProps): ReactNode {
  const layout = useToolbarLayout(barRef);
  const { tip, show: showTip, hide: hideTip } = useTooltip();
  const [moreAnchor, setMoreAnchor] = useState<HTMLButtonElement | null>(null);
  /** Controls that need text: if the engine does not support it they are not shown anywhere. */
  const textOnly = (id: ToolbarControlId): boolean => id === 'search' || id === 'highlight';
  const shown = new Set(layout.bar.filter((id) => textSupported || !textOnly(id)));
  const moreIds = layout.more.filter((id) => textSupported || !textOnly(id));
  const showSearch = shown.has('search');
  const showHighlight = shown.has('highlight');
  const showNote = shown.has('note');
  const showPanel = shown.has('panel');
  const showLook = shown.has('look');
  const showFullscreen = shown.has('full');
  const showLabels = layout.showLabels;

  // When the menu opens an id is given to the portaled box (`aria-controls` for the smoke test).
  useEffect(() => {
    if (moreAnchor === null) return;
    const menus = document.querySelectorAll<HTMLElement>('[role="menu"].bs-pop');
    const menu = menus[menus.length - 1];
    if (menu !== undefined && menu.id === '') menu.id = MORE_MENU_ID;
  }, [moreAnchor]);

  // When the tier changes (e.g. wide to narrow) the open menu is unmounted; the anchor state
  // is cleared. Otherwise the button stays bound to the old anchor with `aria-expanded="true"`
  // and the menu opens by itself.
  useEffect(() => {
    setMoreAnchor(null);
  }, [layout.tier]);

  const enter =
    (text: string) =>
    (event: { currentTarget: HTMLElement }): void => {
      showTip(event.currentTarget, text);
    };

  const menuGroups: MenuGroup[] = [];
  if (moreIds.length > 0) {
    menuGroups.push({
      radio: false,
      items: moreIds.map((id) => ({ id, label: moreItemLabel(id) })),
    });
  }
  menuGroups.push({
    radio: false,
    items: [
      ...(regionSupported && onRegion !== undefined
        ? [
            {
              id: 'region',
              label: t('region.menu'),
              hint: regionActive ? t('rd.state.on') : readSingleKeys() ? 'R' : undefined,
            },
          ]
        : []),
      ...(onLeaveNote === undefined ? [] : [{ id: 'leave', label: t('resume.leave') }]),
      { id: 'amb', label: t('rd.amb'), hint: ambienceOn ? t('rd.state.on') : undefined },
      { id: 'focus', label: t('rd.focus'), hint: focusOn ? t('rd.state.on') : undefined },
      { id: 'help', label: t('rd.help'), hint: '?' },
    ],
  });

  return (
    <>
      {showSearch ? (
        <button
          ref={searchButtonRef}
          type="button"
          className="bs-rd-tb"
          data-act="search"
          data-bs-open-search=""
          aria-label={t('rd.search')}
          aria-pressed={searchOpen ? 'true' : 'false'}
          onMouseEnter={enter(t('rd.search.tip'))}
          data-tooltip={t('rd.search.tip')}
          onMouseLeave={hideTip}
          onFocus={enter(t('rd.search.tip'))}
          onBlur={hideTip}
          onClick={() => {
            hideTip();
            onToggleSearch();
          }}
        >
          <ThemedIcon name="search" />
          {showLabels ? <span className="bs-rd-tb-l">{t('rd.search')}</span> : null}
        </button>
      ) : null}

      {showHighlight ? (
        <span className="bs-rd-hint-wrap">
          <button
            type="button"
            className="bs-rd-tb"
            data-act="highlight"
            data-bs-toolbar-action="highlight"
            aria-label={t('rd.highlight')}
            aria-describedby={highlightHintVisible ? 'bs-rd-highlight-hint' : undefined}
            onMouseEnter={enter(t('rd.highlight.tip'))}
            data-tooltip={t('rd.highlight.tip')}
            onMouseLeave={hideTip}
            onFocus={enter(t('rd.highlight.tip'))}
            onBlur={hideTip}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              hideTip();
              onHighlight();
            }}
          >
            <ThemedIcon name="marker" />
            {showLabels ? <span className="bs-rd-tb-l">{t('rd.highlight')}</span> : null}
          </button>
          {highlightHintVisible ? (
            <span
              className="bs-rd-hint"
              id="bs-rd-highlight-hint"
              data-bs-hint=""
              role="status"
              aria-live="polite"
            >
              {t('rd.highlight.hint')}
            </span>
          ) : null}
        </span>
      ) : null}

      {showNote ? (
        <button
          ref={noteButtonRef}
          type="button"
          className="bs-rd-tb"
          data-act="note"
          data-bs-toolbar-action="note"
          aria-label={t('rd.note')}
          aria-haspopup="dialog"
          onMouseEnter={enter(t('rd.note.tip'))}
          data-tooltip={t('rd.note.tip')}
          onMouseLeave={hideTip}
          onFocus={enter(t('rd.note.tip'))}
          onBlur={hideTip}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            hideTip();
            onNote(event.currentTarget);
          }}
        >
          <ThemedIcon name="pagenote" />
          {showLabels ? <span className="bs-rd-tb-l">{t('rd.note')}</span> : null}
        </button>
      ) : null}

      <span className="bs-rd-sep" aria-hidden="true" />

      {showPanel ? (
        <button
          ref={panelButtonRef}
          type="button"
          className="bs-rd-tb"
          data-act="panel"
          aria-label={t('rd.panel')}
          aria-pressed={panelOpen ? 'true' : 'false'}
          aria-expanded={panelOpen ? 'true' : 'false'}
          aria-controls="bs-rd-panel"
          onMouseEnter={enter(t('rd.panel.tip'))}
          data-tooltip={t('rd.panel.tip')}
          onMouseLeave={hideTip}
          onFocus={enter(t('rd.panel.tip'))}
          onBlur={hideTip}
          onClick={() => {
            hideTip();
            onTogglePanel();
          }}
        >
          <ThemedIcon name="panel" />
          {showLabels ? <span className="bs-rd-tb-l">{t('rd.panel')}</span> : null}
        </button>
      ) : null}

      {showLook ? (
        <button
          type="button"
          className="bs-rd-tb bs-rd-look"
          data-act="look"
          aria-label={t('rd.look')}
          aria-haspopup="dialog"
          aria-expanded={lookOpen ? 'true' : 'false'}
          aria-controls={lookOpen ? VIEW_POPOVER_ID : undefined}
          onMouseEnter={enter(t('rd.look.tip'))}
          data-tooltip={t('rd.look.tip')}
          onMouseLeave={hideTip}
          onFocus={enter(t('rd.look.tip'))}
          onBlur={hideTip}
          onClick={(event) => {
            hideTip();
            onLook(event.currentTarget);
          }}
        >
          <ThemedIcon name="aa" />
          {showLabels ? <span className="bs-rd-tb-l">{t('rd.look')}</span> : null}
        </button>
      ) : null}

      {showFullscreen ? (
        <>
          <span className="bs-rd-sep" aria-hidden="true" />
          <button
            type="button"
            className="bs-rd-tb"
            data-act="full"
            data-bs-fullscreen=""
            aria-label={t('rd.full')}
            aria-pressed={fullscreen ? 'true' : 'false'}
            onMouseEnter={enter(t('rd.full.tip'))}
            data-tooltip={t('rd.full.tip')}
            onMouseLeave={hideTip}
            onFocus={enter(t('rd.full.tip'))}
            onBlur={hideTip}
            onClick={() => {
              hideTip();
              onToggleFullscreen();
            }}
          >
            <ThemedIcon name="fullscreen" />
            {showLabels ? <span className="bs-rd-tb-l">{t('rd.full')}</span> : null}
          </button>
        </>
      ) : null}

      <button
        type="button"
        className="bs-rd-tb"
        data-act="more"
        data-has={ambienceOn || focusOn ? '1' : undefined}
        aria-label={t('rd.more')}
        aria-haspopup="menu"
        aria-controls={moreAnchor === null ? undefined : MORE_MENU_ID}
        aria-expanded={moreAnchor === null ? 'false' : 'true'}
        onMouseEnter={enter(t('rd.more'))}
        data-tooltip={t('rd.more')}
        onMouseLeave={hideTip}
        onFocus={enter(t('rd.more'))}
        onBlur={hideTip}
        onClick={(event) => {
          hideTip();
          const button = event.currentTarget;
          setMoreAnchor((current) => (current === button ? null : button));
        }}
      >
        <ThemedIcon name="more" />
      </button>

      {moreAnchor === null ? null : (
        <Menu
          anchor={moreAnchor}
          groups={menuGroups}
          label={t('rd.more')}
          onPick={(id) => {
            if (id === 'search') onToggleSearch();
            else if (id === 'highlight') onHighlight();
            else if (id === 'note' && moreAnchor !== null) onNote(moreAnchor);
            else if (id === 'look' && moreAnchor !== null) onLook(moreAnchor);
            else if (id === 'full') onToggleFullscreen();
            else if (id === 'region') onRegion?.();
            else if (id === 'leave') onLeaveNote?.();
            else if (id === 'amb' && moreAnchor !== null) onAmb(moreAnchor);
            else if (id === 'focus' && moreAnchor !== null) onFocus(moreAnchor);
            else if (id === 'help' && moreAnchor !== null) onHelp(moreAnchor);
          }}
          onClose={() => setMoreAnchor(null)}
        />
      )}

      <TooltipView tip={tip} />
    </>
  );
}

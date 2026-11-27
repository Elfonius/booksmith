/**
 * View window: the surface that opens under the View button.
 *
 * Contract:
 * - Page layout is three cards: Continuous, Single page and Spread. Spread
 *   is drawn only on fixed-page engines (PDF, comics); on fluid text
 *   formats (EPUB/TXT/MD) the card is disabled and the reason is written as a calm hint
 *   (no false promise). When the window is too narrow for two pages, single page
 *   is shown automatically and the hint says so.
 * - Zoom is a SINGLE control: two fit modes + zoom out/in steps (the old double
 *   control, segment + dropdown, was removed). State comes from a single source
 *   (`ZoomApi`); this component keeps no copy of zoom state.
 * - The reading theme shows the current preference (including `auto`), independent of the app theme,
 *   on the cards.
 * - Mouse wheel and quiet reading read the existing settings (`bs.wheelMode`,
 *   `bs.quietReading`) from the caller's state; persistence is Reader's.
 * - Esc closes and gives focus to the View button; an outside click closes. The window
 *   opens under the bar and its height is limited to the area below the bar.
 */
import {
  useCallback,
  useEffect,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import '../../styles/settings.css';
import { t } from '../../i18n';
import { ThemedIcon } from '../../shell/icons';
import { useAnchoredPopover } from '../../shell/ui';
import { useLatest } from '../../shell/useLatest';
import {
  READING_THEMES,
  resolveReadingTheme,
  type AppTheme,
  type ReadingThemePreference,
} from '../../styles/theme';
import type { PageCrop, ReadingDirection } from '../../readers/engine';
import type { CropMode } from '../../readers/pdf/crop';
import type { Typography } from '../../readers/typography';
import { RangeSlider } from './RangeSlider';
import { TypographySection } from './TypographySection';
import type { ViewMode } from './viewMode';
import { zoomLabel, type ZoomApi, type ZoomWheelMode } from './useZoom';

/** `aria-controls` target; the Toolbar button binds to this id. */
export const VIEW_POPOVER_ID = 'bs-rd-viewpop';

const READING_LABEL: Record<ReadingThemePreference, Parameters<typeof t>[0]> = {
  auto: 'rt.auto',
  paper: 'rt.paper',
  sepia: 'rt.sepia',
  dark: 'rt.dark',
  eink: 'rt.eink',
  lantern: 'rt.lantern',
};

const LAYOUT_OPTIONS: ReadonlyArray<{ mode: ViewMode; label: Parameters<typeof t>[0] }> = [
  { mode: 'continuous', label: 'personalize.viewMode.continuous' },
  { mode: 'single', label: 'personalize.viewMode.single' },
  { mode: 'spread', label: 'personalize.viewMode.spread' },
];

const DIRECTION_OPTIONS: ReadonlyArray<{
  value: ReadingDirection;
  label: Parameters<typeof t>[0];
}> = [
  { value: 'ltr', label: 'rd.look.direction.ltr' },
  { value: 'rtl', label: 'rd.look.direction.rtl' },
];

const CROP_OPTIONS: ReadonlyArray<{ mode: CropMode; label: Parameters<typeof t>[0] }> = [
  { mode: 'off', label: 'rd.crop.off' },
  { mode: 'auto', label: 'rd.crop.auto' },
  { mode: 'manual', label: 'rd.crop.manual' },
];

const CROP_EDGES: ReadonlyArray<{ edge: keyof PageCrop; label: Parameters<typeof t>[0] }> = [
  { edge: 't', label: 'rd.crop.edge.top' },
  { edge: 'b', label: 'rd.crop.edge.bottom' },
  { edge: 'l', label: 'rd.crop.edge.left' },
  { edge: 'r', label: 'rd.crop.edge.right' },
];

const CROP_HINT_ID = 'bs-rd-viewpop-crop-hint';

const READING_OPTIONS: readonly ReadingThemePreference[] = ['auto', ...READING_THEMES];
const WHEEL_OPTIONS: readonly ZoomWheelMode[] = ['scroll', 'zoom'];
/** Type sample on the cards; not translated, decorative (aria-hidden). */
const THEME_SAMPLE = 'Aa';

const SPREAD_HINT_ID = 'bs-rd-viewpop-spread-hint';
const QUIET_LABEL_ID = 'bs-rd-viewpop-quiet';
const QUIET_HINT_ID = 'bs-rd-viewpop-quiet-hint';

/** A simple 12×12 currentColor page-layout glyph (no new sprite/PNG). */
function LayoutGlyph({ mode }: { mode: ViewMode }): ReactNode {
  if (mode === 'continuous') {
    return (
      <svg className="bs-rd-look-glyph" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
        <path d="M3 1h6v3H3zM3 5h6v3H3zM3 9h6v2H3z" />
      </svg>
    );
  }
  if (mode === 'spread') {
    return (
      <svg className="bs-rd-look-glyph" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
        <path d="M1 2h4v8H1zM7 2h4v8H7z" />
      </svg>
    );
  }
  return (
    <svg className="bs-rd-look-glyph" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <path d="M3 1h6v10H3z" />
    </svg>
  );
}

/** Font-size decrease/increase glyph (currentColor, 12×12 grid). */
function SizeGlyph({ plus }: { plus: boolean }): ReactNode {
  return (
    <svg
      className="bs-rd-look-glyph bs-rd-look-glyph-line"
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2 6h8" />
      {plus ? <path d="M6 2v8" /> : null}
    </svg>
  );
}

/** Radio navigation with arrow keys: cycles among the cards in the same group. */
function moveRadio(event: ReactKeyboardEvent<HTMLElement>): void {
  const step =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0;
  if (step === 0) return;
  const group = event.currentTarget.parentElement;
  if (group === null) return;
  const radios = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
  const index = radios.indexOf(event.currentTarget as HTMLButtonElement);
  if (index < 0 || radios.length === 0) return;
  event.preventDefault();
  const next = radios[(index + step + radios.length) % radios.length];
  next?.focus();
  next?.click();
}

export interface ViewPopoverProps {
  /** View button: position and focus target after Esc. */
  anchor: HTMLElement;
  onClose: () => void;
  theme: AppTheme;
  reading: ReadingThemePreference;
  onReading: (reading: ReadingThemePreference) => void;
  zoom: ZoomApi;
  viewMode: ViewMode;
  onViewMode: (mode: ViewMode) => void;
  /** Can the engine draw spreads (PDF/comics)? If not, the card is disabled and the hint says why. */
  spreadSupported?: boolean;
  /** Mode is spread but the window is narrow: single page is shown (calm hint). */
  spreadFallback?: boolean;
  wheelMode: ZoomWheelMode;
  onWheelMode: (mode: ZoomWheelMode) => void;
  quietReading: boolean;
  onQuietReading: (enabled: boolean) => void;
  /**
   * Reading direction (right to left). Given only if the engine reports `capabilities.readingDirection`
   * (comics); if not given the section is not shown (no control that does not work).
   */
  direction?: ReadingDirection;
  onDirection?: (direction: ReadingDirection) => void;
  /**
   * A font-size control instead of the fit buttons for text formats.
   * If not given the existing page zoom section is drawn (PDF/CBZ).
   */
  fontZoom?: {
    percent: number;
    /** Slider range and step (percent). */
    min: number;
    max: number;
    step: number;
    onChange(percent: number): void;
    onDecrease(): void;
    onIncrease(): void;
  };
  /**
   * Text layout: line spacing, measure, typeface, margin + presets. `supported`
   * is true only on fluid text engines (TXT/MD/EPUB); in PDF/CBZ the section appears inactive and the hint
   * says why. If not given the section is not drawn.
   */
  typography?: {
    value: Typography;
    supported: boolean;
    /** Does the open book carry its own typeface (`ReaderCapabilities.bookTypeface`); picks the "Book's own" hint. */
    bookTypeface?: boolean;
    onChange(next: Typography): void;
  };
  /**
   * PDF margin crop: Off / Auto / Manual + four manual margin sliders. Given only if the engine
   * reports `capabilities.pageCrop`; if not given the section is not drawn (no control that does not work).
   */
  crop?: {
    mode: CropMode;
    /** Margin ratios (0..0.4); sliders show percent. */
    margins: PageCrop;
    /** Automatic measurement in progress. */
    measuring: boolean;
    /** Automatic measurement found no content bounds. */
    measureFailed: boolean;
    onMode(mode: CropMode): void;
    /** `percent` 0..40. */
    onEdge(edge: keyof PageCrop, percent: number): void;
  };
}

export function ViewPopover({
  anchor,
  onClose,
  theme,
  reading,
  onReading,
  zoom,
  viewMode,
  onViewMode,
  spreadSupported = true,
  spreadFallback = false,
  wheelMode,
  onWheelMode,
  quietReading,
  onQuietReading,
  direction = 'ltr',
  onDirection,
  fontZoom,
  typography,
  crop,
}: ViewPopoverProps): ReactNode {
  const onCloseRef = useLatest(onClose);
  const onPlaced = useCallback((box: HTMLDivElement): void => {
    // Scrolling is no longer in the outer paper but in the `.bs-rd-lookscroll` container inside it; rewind to the top on open.
    const scroll = box.querySelector<HTMLElement>('.bs-rd-lookscroll');
    box.scrollTop = 0;
    if (scroll !== null) scroll.scrollTop = 0;
    const selected = box.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]');
    const first = selected ?? box.querySelector<HTMLButtonElement>('[role="radio"]');
    first?.focus();
  }, []);
  const { boxRef, style } = useAnchoredPopover({ anchor, placement: 'below', onPlaced });

  /** Esc / outside click; Esc gives focus to the opener, an outside click does not. */
  useEffect(() => {
    const onDown = (event: MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (boxRef.current?.contains(target) === true || anchor.contains(target)) return;
      // The percent selector lives in a portal; its open list does not close View.
      if (target instanceof Element && target.closest('.bs-select-list') !== null) return;
      onCloseRef.current();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // An open listbox handles Escape itself (ThemedSelect).
      if (document.querySelector('[role="listbox"]') !== null) return;
      event.preventDefault();
      anchor.focus();
      onCloseRef.current();
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [anchor, boxRef, onCloseRef]);

  // In fit mode the mode name is shown instead of a percentage; shared helper.
  const zoomValue = zoomLabel(zoom);

  return createPortal(
    <div
      ref={boxRef}
      id={VIEW_POPOVER_ID}
      className="bs-pop bs-panel bs-rd-viewpop"
      role="dialog"
      aria-label={t('rd.look')}
      style={style}
    >
      <div className="bs-rd-lookbody">
        {/*
         * The scroll container is INSIDE the paper: the stitch ring and the paper margin stay fixed; the bottom edge
         * of the last section does not exceed the inner bound of the stitching.
         */}
        <div className="bs-rd-lookscroll" data-bs-look-scroll="">
          <section
            className="bs-pgroup"
            role="radiogroup"
            aria-label={t('personalize.viewMode.title')}
          >
            <h3 className="bs-ph">{t('personalize.viewMode.title')}</h3>
            <div className="bs-rd-look-cards">
              {LAYOUT_OPTIONS.map((option) => {
                const unavailable = option.mode === 'spread' && !spreadSupported;
                return (
                  <button
                    key={option.mode}
                    type="button"
                    role="radio"
                    aria-checked={viewMode === option.mode ? 'true' : 'false'}
                    aria-disabled={unavailable ? 'true' : undefined}
                    aria-describedby={
                      option.mode === 'spread' && (!spreadSupported || viewMode === 'spread')
                        ? SPREAD_HINT_ID
                        : undefined
                    }
                    className="bs-rd-look-card"
                    data-value={option.mode}
                    data-unavailable={unavailable ? '' : undefined}
                    onClick={() => {
                      if (!unavailable) onViewMode(option.mode);
                    }}
                    onKeyDown={moveRadio}
                  >
                    <LayoutGlyph mode={option.mode} />
                    <span className="bs-rd-look-card-n">{t(option.label)}</span>
                  </button>
                );
              })}
            </div>
            {!spreadSupported ? (
              <p className="bs-pn" id={SPREAD_HINT_ID} data-bs-spread-hint="unsupported">
                {t('rd.look.spread.unsupported')}
              </p>
            ) : viewMode === 'spread' ? (
              spreadFallback ? (
                <p className="bs-pn" id={SPREAD_HINT_ID} role="status" data-bs-spread-hint="narrow">
                  {t('rd.look.spread.narrow')}
                </p>
              ) : (
                <p className="bs-pn" id={SPREAD_HINT_ID} data-bs-spread-hint="cover">
                  {t('rd.look.spread.hint')}
                </p>
              )
            ) : null}
          </section>

          {onDirection === undefined ? null : (
            <section
              className="bs-pgroup"
              role="radiogroup"
              aria-label={t('rd.look.direction.title')}
            >
              <h3 className="bs-ph">{t('rd.look.direction.title')}</h3>
              <div className="bs-rd-look-wheel">
                {DIRECTION_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={direction === option.value ? 'true' : 'false'}
                    className="bs-chip bs-rd-look-opt"
                    data-value={option.value}
                    data-bs-direction={option.value}
                    onClick={() => onDirection(option.value)}
                    onKeyDown={moveRadio}
                  >
                    {t(option.label)}
                  </button>
                ))}
              </div>
              <p className="bs-pn">{t('rd.look.direction.hint')}</p>
            </section>
          )}

          <section className="bs-pgroup">
            <h3 className="bs-ph">
              {fontZoom === undefined ? t('reader.zoom.label') : t('reader.fontSize')}
            </h3>
            {fontZoom === undefined ? (
              <>
                <div className="bs-rd-look-fit" role="group" aria-label={t('reader.zoom.label')}>
                  <button
                    type="button"
                    className="bs-chip bs-rd-look-opt"
                    aria-pressed={zoom.mode === 'fit-width' ? 'true' : 'false'}
                    data-value="fit-width"
                    onClick={() => zoom.fitWidth()}
                  >
                    {t('reader.zoom.fitWidth')}
                  </button>
                  <button
                    type="button"
                    className="bs-chip bs-rd-look-opt"
                    aria-pressed={zoom.mode === 'fit-page' ? 'true' : 'false'}
                    data-value="fit-page"
                    onClick={() => zoom.fitPage()}
                  >
                    {t('reader.zoom.fit')}
                  </button>
                </div>
                {/*
                 * A single zoom control: fit modes + step buttons; the value is read in one place
                 * (the percent preset list is in the toolbar zoom selector; there is no second list here).
                 */}
                <div className="bs-rd-look-stepper" data-bs-zoom-stepper="">
                  <button
                    type="button"
                    className="bs-rd-look-step"
                    data-value="zoom-out"
                    aria-label={t('reader.zoom.out')}
                    title={t('reader.zoom.out')}
                    onClick={() => zoom.stepOut()}
                  >
                    <ThemedIcon name="zoomout" />
                  </button>
                  <span
                    className="bs-rd-look-zoomvalue"
                    data-bs-zoom-value=""
                    role="status"
                    aria-live="polite"
                  >
                    {zoomValue}
                  </span>
                  <button
                    type="button"
                    className="bs-rd-look-step"
                    data-value="zoom-in"
                    aria-label={t('reader.zoom.in')}
                    title={t('reader.zoom.in')}
                    onClick={() => zoom.stepIn()}
                  >
                    <ThemedIcon name="zoomin" />
                  </button>
                </div>
              </>
            ) : (
              <div className="bs-rd-look-fit bs-rd-look-font" data-bs-font-zoom="">
                <button
                  type="button"
                  className="bs-rd-look-step"
                  data-value="font-smaller"
                  aria-label={t('reader.fontSize.decrease')}
                  title={t('reader.fontSize.decrease')}
                  onClick={fontZoom.onDecrease}
                >
                  <SizeGlyph plus={false} />
                </button>
                <RangeSlider
                  label={t('reader.fontSize')}
                  value={fontZoom.percent}
                  min={fontZoom.min}
                  max={fontZoom.max}
                  step={fontZoom.step}
                  showValue={false}
                  onChange={fontZoom.onChange}
                  formatValue={(percent) => t('reader.fontSize.percent', { percent })}
                  data={{ 'data-bs-font-slider': '' }}
                />
                <span
                  className="bs-rd-look-switchlabel bs-rd-look-fontvalue"
                  data-bs-font-percent=""
                  aria-live="polite"
                >
                  {t('reader.fontSize.percent', { percent: fontZoom.percent })}
                </span>
                <button
                  type="button"
                  className="bs-rd-look-step"
                  data-value="font-larger"
                  aria-label={t('reader.fontSize.increase')}
                  title={t('reader.fontSize.increase')}
                  onClick={fontZoom.onIncrease}
                >
                  <SizeGlyph plus />
                </button>
              </div>
            )}
          </section>

          {/* A control that does not work is not shown; in PDF/comics the text-layout section is not drawn at all. */}
          {typography === undefined || !typography.supported ? null : (
            <TypographySection
              value={typography.value}
              supported={typography.supported}
              bookTypeface={typography.bookTypeface === true}
              onChange={typography.onChange}
            />
          )}

          {crop === undefined ? null : (
            <section
              className="bs-pgroup"
              role="radiogroup"
              aria-label={t('rd.crop.title')}
              data-bs-crop-section=""
            >
              <h3 className="bs-ph">{t('rd.crop.title')}</h3>
              <div className="bs-rd-look-wheel bs-rd-look-crop">
                {CROP_OPTIONS.map((option) => (
                  <button
                    key={option.mode}
                    type="button"
                    role="radio"
                    aria-checked={crop.mode === option.mode ? 'true' : 'false'}
                    aria-describedby={CROP_HINT_ID}
                    className="bs-chip bs-rd-look-opt"
                    data-value={option.mode}
                    data-bs-crop-mode={option.mode}
                    onClick={() => crop.onMode(option.mode)}
                    onKeyDown={moveRadio}
                  >
                    {t(option.label)}
                  </button>
                ))}
              </div>
              {crop.mode === 'manual' ? (
                <div
                  className="bs-rd-crop-edges"
                  role="group"
                  aria-label={t('rd.crop.edges')}
                  data-bs-crop-edges=""
                >
                  {CROP_EDGES.map(({ edge, label }) => (
                    <div className="bs-rd-crop-edge" key={edge}>
                      <span className="bs-rd-look-switchlabel" aria-hidden="true">
                        {t(label)}
                      </span>
                      <RangeSlider
                        label={t(label)}
                        value={Math.round(crop.margins[edge] * 100)}
                        min={0}
                        max={40}
                        step={1}
                        onChange={(percent) => crop.onEdge(edge, percent)}
                        formatValue={(percent) => t('rd.crop.percent', { percent })}
                        data={{ 'data-bs-crop-edge': edge }}
                      />
                    </div>
                  ))}
                </div>
              ) : null}
              <p
                className="bs-pn"
                id={CROP_HINT_ID}
                role="status"
                data-bs-crop-hint={
                  crop.mode === 'auto' && crop.measuring
                    ? 'measuring'
                    : crop.mode === 'auto' && crop.measureFailed
                      ? 'none'
                      : crop.mode
                }
              >
                {crop.mode === 'auto' && crop.measuring
                  ? t('rd.crop.measuring')
                  : crop.mode === 'auto' && crop.measureFailed
                    ? t('rd.crop.none')
                    : t(`rd.crop.hint.${crop.mode}`)}
              </p>
            </section>
          )}

          <div className="bs-rd-look-sep" aria-hidden="true" />

          <section className="bs-pgroup" role="radiogroup" aria-label={t('pers.reading')}>
            <h3 className="bs-ph">{t('pers.reading')}</h3>
            <div className="bs-rd-look-themes">
              {READING_OPTIONS.map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={reading === value ? 'true' : 'false'}
                  className="bs-rd-look-theme"
                  data-value={value}
                  data-reading-theme={value === 'auto' ? resolveReadingTheme(theme, 'auto') : value}
                  onClick={() => onReading(value)}
                  onKeyDown={moveRadio}
                >
                  <span className="bs-rd-look-theme-a" aria-hidden="true">
                    {THEME_SAMPLE}
                  </span>
                  <span className="bs-rd-look-theme-n">{t(READING_LABEL[value])}</span>
                </button>
              ))}
            </div>
          </section>

          <section
            className="bs-pgroup"
            role="radiogroup"
            aria-label={t('personalize.wheel.title')}
          >
            <h3 className="bs-ph">{t('personalize.wheel.title')}</h3>
            <div className="bs-rd-look-wheel">
              {WHEEL_OPTIONS.map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={wheelMode === value ? 'true' : 'false'}
                  className="bs-chip bs-rd-look-opt"
                  data-value={value}
                  onClick={() => onWheelMode(value)}
                  onKeyDown={moveRadio}
                >
                  {t(value === 'scroll' ? 'personalize.wheel.scroll' : 'personalize.wheel.zoom')}
                </button>
              ))}
            </div>
            <p className="bs-pn">{t('rd.look.wheel.hint')}</p>
          </section>

          <section className="bs-pgroup">
            <h3 className="bs-ph">{t('rd.look.space')}</h3>
            <div className="bs-rd-look-switchrow">
              <span className="bs-rd-look-switchlabel" id={QUIET_LABEL_ID}>
                {t('personalize.quiet.title')}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={quietReading ? 'true' : 'false'}
                aria-labelledby={QUIET_LABEL_ID}
                aria-describedby={QUIET_HINT_ID}
                className="bs-mi-tg"
                data-bs-quiet-reading=""
                data-value={quietReading ? 'on' : 'off'}
                onClick={() => onQuietReading(!quietReading)}
              >
                <span className="bs-mi-tg-track" aria-hidden="true">
                  <span className="bs-mi-tg-thumb" />
                </span>
                <span className="bs-mi-tg-state" aria-hidden="true">
                  {t(quietReading ? 'personalize.quiet.on' : 'personalize.quiet.off')}
                </span>
              </button>
            </div>
            <p className="bs-rd-look-hint" id={QUIET_HINT_ID}>
              {t('personalize.quiet.hint')}
            </p>
          </section>
        </div>
      </div>
    </div>,
    document.getElementById('bs-layer') ?? document.body,
  );
}

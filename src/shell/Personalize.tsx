/**
 * Personalize panel: app theme, language and reading theme.
 *
 * The three selectors that sat in the reader toolbar were moved here;
 * the panel sits in the same place on every screen and can also be opened while reading.
 * Behavior is the same as the prototype: selection applies instantly, the radio group
 * moves with arrow keys, Esc / outside click closes.
 *
 * Appearance: not a rough copy of Settings > Appearance but a "quick panel" in workshop language: a theme thumbnail
 * strip (2x2; the selected one gets a `btn` plaque + ember bead), language as two plaques, six reading-theme sample strips and at the bottom
 * "All settings". In Minimal the same structure is drawn with a flat surface (no plaque/pixel). Classes are in `menus.css`.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { LANGUAGES, t, type Language } from '../i18n';
import {
  APP_THEMES,
  READING_THEMES,
  resolveReadingTheme,
  type AppTheme,
  type ReadingThemePreference,
} from '../styles/theme';
import '../styles/settings.css'; // theme thumbnails (`.bs-mi-th*`) and the reading sample (`.bs-mi-rt-sw`) are defined here
import { Icon } from './icons';
import { useLatest } from './useLatest';

export const APP_THEME_LABEL = {
  'smithy-day': 'theme.smithy-day',
  'smithy-night': 'theme.smithy-night',
  'minimal-light': 'theme.minimal-light',
  'minimal-dark': 'theme.minimal-dark',
} as const;

const READING_LABEL: Record<ReadingThemePreference, Parameters<typeof t>[0]> = {
  auto: 'rt.auto',
  paper: 'rt.paper',
  sepia: 'rt.sepia',
  dark: 'rt.dark',
  eink: 'rt.eink',
  lantern: 'rt.lantern',
};

/** Thumbnail scenes (the same files as Settings > Appearance); Minimal themes fall to a mockup. */
const THEME_SCENE: Partial<Record<AppTheme, string>> = {
  'smithy-night': '/art/scenes/empty-library-night-1x.png',
  'smithy-day': '/art/scenes/empty-library-day-1x.png',
};

export interface PersonalizeProps {
  anchor: HTMLElement;
  theme: AppTheme;
  language: Language;
  reading: ReadingThemePreference;
  onTheme: (theme: AppTheme) => void;
  onLanguage: (language: Language) => void;
  onReading: (reading: ReadingThemePreference) => void;
  onClose: () => void;
  /** "All settings" link (full-screen Settings). If not given the link is not drawn. */
  onAllSettings?: () => void;
}

export interface Option {
  value: string;
  label: string;
  lang?: string;
  /** Preview drawn above the label (theme thumbnail, reading sample). */
  preview?: ReactNode;
}

/** Radio-group arrow-key navigation: right/down forward, left/up back; selection applies instantly. */
function onGroupKeyDown(
  event: ReactKeyboardEvent<HTMLButtonElement>,
  row: HTMLDivElement | null,
): void {
  const all = Array.from(row?.querySelectorAll<HTMLButtonElement>('.bs-opt') ?? []);
  const index = all.indexOf(event.currentTarget);
  const step =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0;
  if (step === 0) return;
  event.preventDefault();
  const next = all[(index + step + all.length) % all.length];
  next?.focus();
  next?.click();
}

export function RadioGroup({
  title,
  current,
  hint,
  name,
  kind,
  options,
  value,
  onSelect,
}: {
  title: string;
  /** Selected name shown at the right of the heading row (reading-theme samples are nameless). */
  current?: string;
  hint?: string;
  name: string;
  /** Row format: `themes` (thumbnail 2x2), `chips` (side-by-side plaques), `swatches` (reading samples). */
  kind: 'themes' | 'chips' | 'swatches';
  options: Option[];
  value: string;
  onSelect: (value: string) => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  return (
    <div className="bs-pgroup" role="radiogroup" aria-label={title}>
      <h3 className="bs-ph" id={`bs-pg-${name}`}>
        <span>{title}</span>
        {current === undefined ? null : <span className="bs-pers-cur">{current}</span>}
      </h3>
      <div className={`bs-popts bs-pers-${kind}`} ref={rowRef}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={option.value === value ? 'true' : 'false'}
            aria-label={kind === 'swatches' ? option.label : undefined}
            title={kind === 'swatches' ? option.label : undefined}
            data-value={option.value}
            lang={option.lang}
            className={`bs-opt bs-pers-o bs-pers-o-${kind}`}
            onClick={() => onSelect(option.value)}
            onKeyDown={(event) => onGroupKeyDown(event, rowRef.current)}
          >
            {option.preview ?? null}
            {kind === 'swatches' ? null : <span className="bs-pers-n">{option.label}</span>}
          </button>
        ))}
      </div>
      {hint === undefined ? null : <p className="bs-pn">{hint}</p>}
    </div>
  );
}

/** Theme thumbnail: Smithy scene or Minimal mockup (the same classes as Settings > Appearance). */
export function ThemeThumb({ value }: { value: AppTheme }) {
  const scene = THEME_SCENE[value];
  return (
    <span className="bs-mi-th" data-th={value} aria-hidden="true">
      {scene === undefined ? (
        <span className="bs-mi-th-mock">
          <i className="s" />
          <i className="l1" />
          <i className="l2" />
          <i className="l3" />
          <i className="a" />
        </span>
      ) : (
        <span
          className="bs-mi-th-scene"
          style={{ '--bs-th-scene': `url(${scene})` } as CSSProperties}
        />
      )}
    </span>
  );
}

/** Reading-theme sample: page color + "Aa" (colors come from `data-reading-theme`). */
function ReadingSwatch({ value }: { value: string }) {
  return (
    <span className="bs-mi-rt-sw" data-reading-theme={value} aria-hidden="true">
      <span className="bs-mi-rt-aa">{t('settings.rt.sample')}</span>
    </span>
  );
}

export function Personalize({
  anchor,
  theme,
  language,
  reading,
  onTheme,
  onLanguage,
  onReading,
  onClose,
  onAllSettings,
}: PersonalizeProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ left: 0, top: 0, visibility: 'hidden' });
  // onClose arrives inline from the caller; if the effect depends on it, it is
  // rebuilt on every selection and focus jumps to the first option.
  const onCloseRef = useLatest(onClose);

  /**
   * `Esc` and the visible close button return focus to the opener control
   * (`personalize_focus_returns_to_look_button`). It is not returned on an outside click:
   * the user clicked another control, so focus should stay there.
   */
  const close = useCallback(
    (restoreFocus: boolean) => {
      if (restoreFocus) anchor.focus();
      onCloseRef.current();
    },
    [anchor, onCloseRef],
  );

  /** The `auto` row does not just say "Auto": it also writes the theme resolved from the app theme. */
  const resolvedAuto = resolveReadingTheme(theme, 'auto');

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box === null) return;
    const rect = anchor.getBoundingClientRect();
    const bounds = box.getBoundingClientRect();
    const gap = 4;
    let left = rect.right + gap;
    let top = rect.top;
    if (left + bounds.width > window.innerWidth - gap)
      left = Math.max(gap, window.innerWidth - gap - bounds.width);
    if (top + bounds.height > window.innerHeight - gap)
      top = Math.max(gap, window.innerHeight - gap - bounds.height);
    setStyle({ left: `${left}px`, top: `${top}px`, visibility: 'visible' });
  }, [anchor]);

  useEffect(() => {
    const box = boxRef.current;
    if (box === null) return;
    box.querySelector<HTMLButtonElement>('.bs-opt')?.focus();
    const onDown = (event: MouseEvent): void => {
      if (!box.contains(event.target as Node) && !anchor.contains(event.target as Node))
        close(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
      }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [anchor, close]);

  const smithy = theme.startsWith('smithy');
  /** Smithy headings are UPPERCASE in pixel type: `toLocaleUpperCase(lang)` (TR İ/I), not CSS. */
  const label = (text: string): string => (smithy ? text.toLocaleUpperCase(language) : text);
  const readingLabel = (value: ReadingThemePreference): string =>
    value === 'auto'
      ? t('reader.look.auto', { theme: t(READING_LABEL[resolvedAuto]) })
      : t(READING_LABEL[value]);

  return createPortal(
    <div
      ref={boxRef}
      className="bs-pop bs-panel bs-pers-pop"
      role="dialog"
      aria-label={t('pers.title')}
      style={style}
    >
      <div className="bs-pers-panel bs-stitcher" data-bs-look-panel="">
        <div className="bs-ph-row">
          <h2 className="bs-ptitle">{label(t('pers.title'))}</h2>
          <button
            type="button"
            className={`bs-btn bs-pers-x ${smithy ? 'bs-btn-plate' : 'bs-btn-quiet'}`}
            aria-label={t('pers.close')}
            onClick={() => close(true)}
          >
            <Icon name="x" />
          </button>
        </div>

        <RadioGroup
          title={label(t('pers.theme'))}
          name="theme"
          kind="themes"
          value={theme}
          options={APP_THEMES.map((value) => ({
            value,
            label: t(APP_THEME_LABEL[value]),
            preview: <ThemeThumb value={value} />,
          }))}
          onSelect={(value) => {
            if (APP_THEMES.includes(value as AppTheme)) onTheme(value as AppTheme);
          }}
        />

        <RadioGroup
          title={label(t('pers.language'))}
          name="lang"
          kind="chips"
          value={language}
          options={LANGUAGES.map((value) => ({
            value,
            label: t(value === 'en' ? 'lang.en' : 'lang.tr'),
            lang: value,
          }))}
          onSelect={(value) => {
            if (value === 'en' || value === 'tr') onLanguage(value);
          }}
        />

        <RadioGroup
          title={label(t('pers.reading'))}
          current={readingLabel(reading)}
          hint={t('pers.reading.hint')}
          name="rt"
          kind="swatches"
          value={reading}
          options={(['auto', ...READING_THEMES] as ReadingThemePreference[]).map((value) => ({
            value,
            label: readingLabel(value),
            preview: <ReadingSwatch value={value === 'auto' ? resolvedAuto : value} />,
          }))}
          onSelect={(value) => {
            onReading(value as ReadingThemePreference);
          }}
        />

        {onAllSettings === undefined ? null : (
          <div className="bs-pfoot">
            <button
              type="button"
              className={`bs-btn bs-pers-all ${smithy ? 'bs-btn-plate' : 'bs-btn-quiet'}`}
              data-bs-all-settings=""
              onClick={onAllSettings}
            >
              {t('pers.all')}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.getElementById('bs-layer') ?? document.body,
  );
}

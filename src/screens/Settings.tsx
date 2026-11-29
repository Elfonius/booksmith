/**
 * Settings, full screen.
 *
 * Tabs: Appearance (app + reading theme), Language, Reading (page layout,
 * mouse wheel, quiet reading), Data and backup (`DataSection`), About.
 * Every change applies immediately. Preferences persist through the existing storage path
 * (localStorage; moving them to the `settings` table is separate work): theme/language/reading theme
 * come from `App`'s state, and reading preferences from the reader's own helpers
 * (`readViewMode`/`readWheelMode`/`readQuietReading`); so when the reader
 * opens it reads the same values.
 */

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from 'react';

import {
  LANGUAGES,
  formatDate,
  formatNumber,
  getLanguage,
  t,
  type Language,
  type MessageKey,
} from '../i18n';
import type {
  AppInfo,
  Ipc,
  KeyStatus,
  NetworkClass,
  ProviderEntry,
  ProviderFamily,
  ProviderModelList,
  ProviderProfile,
} from '../ipc';
import { errorKeyOf } from '../ipc/errorKey';
import { getAppAmbience } from '../audio/appAmbience';
import { useAppAmbience } from '../shell/AmbientSound';
import { Icon, ThemedIcon } from '../shell/icons';
import { PageHead } from '../shell/PageHead';
import { ThemedSelect, type SelectOption } from '../shell/Select';
import { TopBarSlot } from '../shell/slots';
import { Dialog } from '../shell/ui';
import { ModelPicker } from './settings/ModelPicker';
import {
  APP_THEMES,
  READING_THEMES,
  resolveReadingTheme,
  type AppTheme,
  type ReadingThemePreference,
} from '../styles/theme';
import appIcon from '../../docs/design/identity/art-v2/scenes/app-icon-32-t.png';
import { requestOnboarding } from '../shell/appEvents';
import { DataSection } from './settings/DataSection';
import { NotebookMirrorSection } from './settings/NotebookMirrorSection';
import { LicenseBody, ThirdPartyBody, useLegalNotices } from './settings/ThirdPartyLicenses';
import { Mascot } from './Mascot';
import { HW_ACCEL_SETTING_KEY, clientReport } from './diagReport';
import { readAnimations, writeAnimations } from '../shell/animations';
import { readQuietReading, writeQuietReading } from './reader/useQuietChrome';
import { readSingleKeys, writeSingleKeys } from './reader/singleKeys';
import { readViewMode, writeViewMode, type ViewMode } from './reader/viewMode';
import { readWheelMode, writeWheelMode, type ZoomWheelMode } from './reader/useZoom';
import { TYPOGRAPHY_FIELDS, TYPOGRAPHY_PRESET_OPTIONS } from './reader/typographyFields';
import { useTypography } from './reader/useTypography';
import { withField, withPreset, type PresetName, type Typography } from '../readers/typography';
import '../readers/text/text.css';
import '../styles/typography.css';
import '../styles/settings.css';

/** Reading theme cards: first "follow the app theme", then five themes. */
const READING_CHOICES: readonly ReadingThemePreference[] = ['auto', ...READING_THEMES];

/** Data folders; the path text is not a translation. */
const DATA_DIRS = {
  roaming: String.raw`%APPDATA%\BookSmith`,
  local: String.raw`%LOCALAPPDATA%\BookSmith`,
} as const;

export const SETTINGS_TABS = [
  'appearance',
  'language',
  'reading',
  'data',
  'cirak',
  'about',
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

export function settingsTabFrom(value: string | null): SettingsTab {
  return (SETTINGS_TABS as readonly string[]).includes(value ?? '')
    ? (value as SettingsTab)
    : 'appearance';
}

const TAB_LABEL: Record<SettingsTab, MessageKey> = {
  appearance: 'settings.tab.appearance',
  language: 'settings.tab.language',
  reading: 'settings.tab.reading',
  data: 'settings.tab.data',
  cirak: 'settings.tab.cirak',
  about: 'settings.tab.about',
};

// Tab icons: all are `ThemedIcon` (Smithy 16×16 multi-color sprite, Minimal a line version of the same names).
const TAB_ICON = {
  appearance: 'aa',
  language: 'language',
  reading: 'reading',
  data: 'data',
  cirak: 'notebook',
  about: 'spark',
} as const;

const APP_THEME_DESC: Record<AppTheme, MessageKey> = {
  'smithy-day': 'settings.theme.smithy-day.d',
  'smithy-night': 'settings.theme.smithy-night.d',
  'minimal-light': 'settings.theme.minimal-light.d',
  'minimal-dark': 'settings.theme.minimal-dark.d',
};

const APP_THEME_LABEL: Record<AppTheme, MessageKey> = {
  'smithy-day': 'theme.smithy-day',
  'smithy-night': 'theme.smithy-night',
  'minimal-light': 'theme.minimal-light',
  'minimal-dark': 'theme.minimal-dark',
};

const READING_LABEL: Record<Exclude<ReadingThemePreference, 'auto'>, MessageKey> = {
  paper: 'rt.paper',
  sepia: 'rt.sepia',
  dark: 'rt.dark',
  eink: 'rt.eink',
  lantern: 'rt.lantern',
};

/** Smithy preview: an art-v2 scene (window + shelf); a flat mockup in Minimal. */
const THEME_SCENE: Partial<Record<AppTheme, string>> = {
  'smithy-night': '/art/scenes/empty-library-night-1x.png',
  'smithy-day': '/art/scenes/empty-library-day-1x.png',
};

export interface SettingsProps {
  ipc: Ipc;
  theme: AppTheme;
  language: Language;
  reading: ReadingThemePreference;
  onTheme: (theme: AppTheme) => void;
  onLanguage: (language: Language) => void;
  onReading: (reading: ReadingThemePreference) => void;
}

function writeTabToUrl(tab: SettingsTab): void {
  try {
    const query = new URLSearchParams(window.location.search);
    query.set('tab', tab);
    window.history.replaceState(null, '', `?${query.toString()}`);
  } catch {
    // Restricted environment: the tab stays in memory.
  }
}

// ---------------------------------------------------------------- controls

/**
 * In Smithy, section headings are written in UPPERCASE with pixel text, the same label language as Statistics and Notes.
 * The uppercasing is done in the app, not with CSS `text-transform` (`toLocaleUpperCase(lang)`, Turkish İ/I is correct); in Minimal the text stays as written.
 */
const SmithyContext = createContext(false);

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}): ReactNode {
  const id = useId();
  const smithy = useContext(SmithyContext);
  return (
    <section className="bs-se-sec bs-plate" aria-labelledby={id}>
      <h3 className="bs-se-h" id={id}>
        {smithy ? title.toLocaleUpperCase(getLanguage()) : title}
      </h3>
      {description === undefined ? null : <p className="bs-se-hd">{description}</p>}
      <div className="bs-se-body">{children}</div>
    </section>
  );
}

function Row({
  label,
  description,
  note,
  id,
  children,
}: {
  label: string;
  description?: string;
  note?: string;
  id: string;
  children: ReactNode;
}): ReactNode {
  return (
    <div className="bs-mi-row">
      <div className="bs-mi-row-t">
        <span className="bs-mi-row-l" id={`${id}-l`}>
          {label}
        </span>
        {description === undefined ? null : (
          <span className="bs-mi-row-d" id={`${id}-d`}>
            {description}
          </span>
        )}
        {note === undefined ? null : (
          <span className="bs-mi-row-note" id={`${id}-n`}>
            {note}
          </span>
        )}
      </div>
      <div className="bs-mi-row-c">{children}</div>
    </div>
  );
}

function Segmented<V extends string>({
  labelledBy,
  options,
  value,
  onChange,
}: {
  labelledBy: string;
  options: readonly { value: V; label: string }[];
  value: V;
  onChange: (value: V) => void;
}): ReactNode {
  return (
    <div className="bs-mi-seg" role="radiogroup" aria-labelledby={labelledBy}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          className="bs-mi-opt"
          aria-checked={option.value === value ? 'true' : 'false'}
          tabIndex={option.value === value ? 0 : -1}
          data-value={option.value}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => {
            const step =
              event.key === 'ArrowRight' || event.key === 'ArrowDown'
                ? 1
                : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                  ? -1
                  : 0;
            if (step === 0) return;
            event.preventDefault();
            const group = event.currentTarget.parentElement;
            const all = Array.from(group?.querySelectorAll<HTMLButtonElement>('.bs-mi-opt') ?? []);
            const next = all[(all.indexOf(event.currentTarget) + step + all.length) % all.length];
            next?.focus();
            next?.click();
          }}
        >
          <span>{option.label}</span>
        </button>
      ))}
    </div>
  );
}

function Toggle({
  labelledBy,
  describedBy,
  checked,
  onChange,
  disabled = false,
}: {
  labelledBy: string;
  describedBy?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}): ReactNode {
  return (
    <button
      type="button"
      role="switch"
      className="bs-mi-tg"
      aria-checked={checked ? 'true' : 'false'}
      aria-disabled={disabled ? 'true' : undefined}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      data-disabled={disabled ? 'true' : undefined}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
    >
      <span className="bs-mi-tg-track" aria-hidden="true">
        <span className="bs-mi-tg-thumb" />
      </span>
      <span className="bs-mi-tg-state" aria-hidden="true">
        {t(checked ? 'personalize.quiet.on' : 'personalize.quiet.off')}
      </span>
    </button>
  );
}

/** Card group (radiogroup): arrow keys navigate and select; a single tabindex. */
function CardGroup({
  label,
  className,
  children,
}: {
  label: string;
  className: string;
  children: ReactNode;
}): ReactNode {
  return (
    <div
      className={className}
      role="radiogroup"
      aria-label={label}
      onKeyDown={(event) => {
        const step =
          event.key === 'ArrowRight' || event.key === 'ArrowDown'
            ? 1
            : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
              ? -1
              : 0;
        if (step === 0) return;
        const all = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
        );
        const index = all.indexOf(document.activeElement as HTMLButtonElement);
        if (index < 0) return;
        event.preventDefault();
        const next = all[(index + step + all.length) % all.length];
        next?.focus();
        next?.click();
      }}
    >
      {children}
    </div>
  );
}

function Check(): ReactNode {
  return (
    <span className="bs-mi-theme-chk" aria-hidden="true">
      <Icon name="check" />
    </span>
  );
}

// ---------------------------------------------------------------- tabs

/**
 * Workshop life switch: `settings` `workshop.enabled` (ON if absent). When off, the title, item, quote,
 * seal and greeting plaque are not drawn at all; the Workshop screen is left with only the scene and sound.
 */
function useWorkshopEnabled(ipc: Ipc): [boolean, (next: boolean) => void] {
  const [enabled, setEnabled] = useState(true);
  useEffect(() => {
    let active = true;
    void ipc.call('setting_get', { key: 'workshop.enabled' }).then(
      (row) => {
        if (active && row !== null) setEnabled(row.value_json.trim() !== 'false');
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [ipc]);
  const change = (next: boolean): void => {
    setEnabled(next);
    void ipc
      .call('setting_set', { key: 'workshop.enabled', valueJson: next ? 'true' : 'false' })
      .catch(() => setEnabled(!next));
  };
  return [enabled, change];
}

/**
 * Hardware acceleration: the `app.hardwareAcceleration` setting, on by default. Rust reads it at
 * startup (WebView2 flags); a change needs a restart, so `changed` drives a visible note.
 */
function useHardwareAcceleration(ipc: Ipc): [boolean, (next: boolean) => void, boolean] {
  const [enabled, setEnabled] = useState(true);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    let active = true;
    void ipc.call('setting_get', { key: HW_ACCEL_SETTING_KEY }).then(
      (row) => {
        if (active && row !== null) setEnabled(row.value_json.trim() !== 'false');
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [ipc]);
  const change = (next: boolean): void => {
    setEnabled(next);
    setChanged(true);
    void ipc
      .call('setting_set', { key: HW_ACCEL_SETTING_KEY, valueJson: next ? 'true' : 'false' })
      .catch(() => {
        setEnabled(!next);
        setChanged(false);
      });
  };
  return [enabled, change, changed];
}

function Appearance({
  ipc,
  theme,
  reading,
  onTheme,
  onReading,
}: Pick<SettingsProps, 'ipc' | 'theme' | 'reading' | 'onTheme' | 'onReading'>): ReactNode {
  const resolvedAuto = resolveReadingTheme(theme, 'auto');
  const [animations, setAnimations] = useState<boolean>(() => readAnimations());
  const [workshopOn, setWorkshopOn] = useWorkshopEnabled(ipc);
  const [hwAccel, setHwAccel, hwChanged] = useHardwareAcceleration(ipc);
  const sound = useAppAmbience();
  const soundOn = sound.status === 'on' || sound.status === 'starting' || sound.status === 'paused';
  return (
    <>
      <Section title={t('settings.theme.h')} description={t('settings.theme.d')}>
        <CardGroup label={t('settings.theme.h')} className="bs-mi-themes">
          {APP_THEMES.map((value) => {
            const scene = THEME_SCENE[value];
            const style =
              scene === undefined
                ? undefined
                : ({ '--bs-th-scene': `url(${scene})` } as CSSProperties);
            return (
              <button
                key={value}
                type="button"
                role="radio"
                className="bs-mi-theme"
                aria-checked={theme === value ? 'true' : 'false'}
                tabIndex={theme === value ? 0 : -1}
                data-value={value}
                onClick={() => onTheme(value)}
              >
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
                    <span className="bs-mi-th-scene" style={style} />
                  )}
                </span>
                <span className="bs-mi-theme-t">
                  <span className="bs-mi-theme-n">{t(APP_THEME_LABEL[value])}</span>
                  <span className="bs-mi-theme-d">{t(APP_THEME_DESC[value])}</span>
                </span>
                {theme === value ? <Check /> : null}
              </button>
            );
          })}
        </CardGroup>
      </Section>

      <Section title={t('settings.rt.h')} description={t('settings.rt.d')}>
        <CardGroup label={t('settings.rt.h')} className="bs-mi-rts">
          {READING_CHOICES.map((value) => {
            const swatch = value === 'auto' ? resolvedAuto : value;
            const label =
              value === 'auto'
                ? t('reader.look.auto', { theme: t(READING_LABEL[resolvedAuto]) })
                : t(READING_LABEL[value]);
            return (
              <button
                key={value}
                type="button"
                role="radio"
                className="bs-mi-rt"
                aria-checked={reading === value ? 'true' : 'false'}
                tabIndex={reading === value ? 0 : -1}
                data-value={value}
                onClick={() => onReading(value)}
              >
                <span className="bs-mi-rt-sw" data-reading-theme={swatch} aria-hidden="true">
                  <span className="bs-mi-rt-aa">{t('settings.rt.sample')}</span>
                  <span className="bs-mi-rt-lines">
                    <i />
                    <i />
                  </span>
                </span>
                <span className="bs-mi-rt-n">{label}</span>
                {reading === value ? <Check /> : null}
              </button>
            );
          })}
        </CardGroup>
      </Section>

      <Section title={t('settings.anim.h')} description={t('settings.anim.d')}>
        <Row label={t('settings.anim.row')} description={t('settings.anim.rowd')} id="bs-se-anim">
          <Toggle
            labelledBy="bs-se-anim-l"
            describedBy="bs-se-anim-d"
            checked={animations}
            onChange={(value) => {
              setAnimations(value);
              writeAnimations(value);
            }}
          />
        </Row>
      </Section>

      <Section title={t('settings.workshop.h')} description={t('settings.workshop.d')}>
        <Row
          label={t('settings.workshop.row')}
          description={t('settings.workshop.rowd')}
          id="bs-se-workshop"
        >
          <Toggle
            labelledBy="bs-se-workshop-l"
            describedBy="bs-se-workshop-d"
            checked={workshopOn}
            onChange={setWorkshopOn}
          />
        </Row>
      </Section>

      <Section title={t('settings.sound.h')} description={t('settings.sound.d')}>
        <Row label={t('settings.sound.row')} note={t('ambient.note')} id="bs-se-sound">
          <Toggle
            labelledBy="bs-se-sound-l"
            describedBy="bs-se-sound-n"
            checked={soundOn}
            onChange={() => getAppAmbience().toggle()}
          />
        </Row>
      </Section>

      <Section title={t('settings.hw.h')} description={t('settings.hw.d')}>
        <Row
          label={t('settings.hw.row')}
          description={t('settings.hw.rowd')}
          note={t('settings.hw.safe')}
          id="bs-se-hw"
        >
          <Toggle
            labelledBy="bs-se-hw-l"
            describedBy="bs-se-hw-d"
            checked={hwAccel}
            onChange={setHwAccel}
          />
        </Row>
        <p className="bs-mi-row-note" role="status" aria-live="polite">
          {hwChanged ? t('settings.hw.restart') : ''}
        </p>
      </Section>
    </>
  );
}

function LanguageTab({
  language,
  onLanguage,
}: Pick<SettingsProps, 'language' | 'onLanguage'>): ReactNode {
  const words = t('settings.lang.ex.words').split('|');
  const sorted = [...words].sort(new Intl.Collator(language).compare).join(', ');
  const rows: [MessageKey, string][] = [
    ['settings.lang.ex.date', formatDate(new Date(), { dateStyle: 'long' })],
    ['settings.lang.ex.num', formatNumber(1234567.891)],
    ['settings.lang.ex.sort', sorted],
  ];
  return (
    <>
      <Section title={t('settings.lang.h')} description={t('settings.lang.d')}>
        <CardGroup label={t('settings.lang.h')} className="bs-mi-langs">
          {LANGUAGES.map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              className="bs-mi-lang"
              lang={value}
              aria-checked={language === value ? 'true' : 'false'}
              tabIndex={language === value ? 0 : -1}
              data-value={value}
              onClick={() => onLanguage(value)}
            >
              <span className="bs-mi-lang-n">{t(value === 'en' ? 'lang.en' : 'lang.tr')}</span>
              {language === value ? <Check /> : null}
            </button>
          ))}
        </CardGroup>
      </Section>
      <Section title={t('settings.lang.ex')} description={t('settings.lang.ex.d')}>
        <dl className="bs-se-ex" aria-label={t('settings.lang.ex')}>
          {rows.map(([key, value]) => (
            <div className="bs-se-ex-r" key={key}>
              <dt>{t(key)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </>
  );
}

/**
 * Text layout: the same field list as the reader's "Aa" popover (`typographyFields`), the same
 * value (`useTypography`, Rust `settings`); a change is reflected immediately in the preview and in an open reader.
 */
function TypographySettings({ ipc }: { ipc: Ipc }): ReactNode {
  const [typography, setTypography] = useTypography(ipc);
  return (
    <Section title={t('typo.title')} description={t('settings.reading.typo.d')}>
      <Row id="bs-se-typo-preset" label={t('typo.preset')}>
        <Segmented<PresetName | 'custom'>
          labelledBy="bs-se-typo-preset-l"
          value={typography.preset}
          options={TYPOGRAPHY_PRESET_OPTIONS.map((option) => ({
            value: option.value,
            label: t(option.label),
          }))}
          onChange={(value) => {
            // "Custom" is a status indicator: selecting it does not change the layout.
            if (value !== 'custom') setTypography(withPreset(value));
          }}
        />
      </Row>
      {TYPOGRAPHY_FIELDS.map((field) => (
        <Row
          key={field.field}
          id={`bs-se-typo-${field.field}`}
          label={t(field.label)}
          description={
            field.field === 'font' && typography.font === 'book'
              ? t('typo.font.book.live')
              : undefined
          }
        >
          <Segmented
            labelledBy={`bs-se-typo-${field.field}-l`}
            value={String(typography[field.field])}
            options={field.options.map((option) => ({
              value: option.value,
              label: t(option.label),
            }))}
            onChange={(value) =>
              setTypography(
                withField(typography, field.field, value as Typography[typeof field.field]),
              )
            }
          />
        </Row>
      ))}
      <div className="bs-typo-preview" data-bs-typo-preview="" aria-label={t('typo.preview')}>
        <article
          className="bs-text-article"
          lang={getLanguage()}
          data-bs-lines={typography.lineSpacing}
          data-bs-measure={typography.measure}
          data-bs-font={typography.font}
          data-bs-margin={typography.margin}
        >
          <h3 className="bs-text-heading">{t('typo.sample.h')}</h3>
          <p>{t('typo.sample.p')}</p>
        </article>
      </div>
      <p className="bs-se-hd">{t('typo.unsupported')}</p>
    </Section>
  );
}

function ReadingTab({ ipc }: { ipc: Ipc }): ReactNode {
  const [viewMode, setViewMode] = useState<ViewMode>(() => readViewMode());
  const [wheel, setWheel] = useState<ZoomWheelMode>(() => readWheelMode());
  const [quiet, setQuiet] = useState<boolean>(() => readQuietReading());
  const [singleKeys, setSingleKeys] = useState<boolean>(() => readSingleKeys());
  return (
    <>
      <Section title={t('settings.reading.page')}>
        <Row
          id="bs-se-layout"
          label={t('personalize.viewMode.title')}
          description={t('settings.reading.layout.d')}
        >
          <Segmented
            labelledBy="bs-se-layout-l"
            value={viewMode}
            options={[
              { value: 'single', label: t('personalize.viewMode.single') },
              { value: 'spread', label: t('personalize.viewMode.spread') },
              { value: 'continuous', label: t('personalize.viewMode.continuous') },
            ]}
            onChange={(value) => {
              const next: ViewMode =
                value === 'continuous' ? 'continuous' : value === 'spread' ? 'spread' : 'single';
              setViewMode(next);
              writeViewMode(next);
            }}
          />
        </Row>
        <Row
          id="bs-se-wheel"
          label={t('personalize.wheel.title')}
          description={t('settings.reading.wheel.d')}
        >
          <Segmented
            labelledBy="bs-se-wheel-l"
            value={wheel}
            options={[
              { value: 'scroll', label: t('personalize.wheel.scroll') },
              { value: 'zoom', label: t('personalize.wheel.zoom') },
            ]}
            onChange={(value) => {
              const next: ZoomWheelMode = value === 'zoom' ? 'zoom' : 'scroll';
              setWheel(next);
              writeWheelMode(next);
            }}
          />
        </Row>
        <Row
          id="bs-se-quiet"
          label={t('personalize.quiet.title')}
          description={t('settings.reading.quiet.d')}
        >
          <Toggle
            labelledBy="bs-se-quiet-l"
            describedBy="bs-se-quiet-d"
            checked={quiet}
            onChange={(value) => {
              setQuiet(value);
              writeQuietReading(value);
            }}
          />
        </Row>
        <Row id="bs-se-singlekeys" label={t('rd.k.single')} description={t('rd.k.single.d')}>
          <Toggle
            labelledBy="bs-se-singlekeys-l"
            describedBy="bs-se-singlekeys-d"
            checked={singleKeys}
            onChange={(value) => {
              setSingleKeys(value);
              writeSingleKeys(value);
            }}
          />
        </Row>
      </Section>
      <TypographySettings ipc={ipc} />
      <NotebookMirrorSection ipc={ipc} />
    </>
  );
}

function DataTab({ ipc }: { ipc: Ipc }): ReactNode {
  const smithy = useContext(SmithyContext);
  const [books, setBooks] = useState<{ id: string; title: string }[]>([]);
  useEffect(() => {
    let active = true;
    ipc.call('library_books', { offset: 0, limit: 500 }).then(
      (page) => {
        if (active) setBooks(page.items.map((book) => ({ id: book.id, title: book.title })));
      },
      () => {
        // The book picker stays empty; JSON export is unaffected.
      },
    );
    return () => {
      active = false;
    };
  }, [ipc]);
  return (
    <>
      <div className="bs-se-data bs-plate">
        <DataSection ipc={ipc} books={books} pixelCase={smithy} />
      </div>
      <Section title={t('settings.data.where')} description={t('settings.data.where.d')}>
        <ul className="bs-se-where">
          <li className="bs-stitcher">
            <code lang="en">{DATA_DIRS.roaming}</code>
            <span>{t('settings.data.roaming')}</span>
          </li>
          <li className="bs-stitcher">
            <code lang="en">{DATA_DIRS.local}</code>
            <span>{t('settings.data.local')}</span>
          </li>
        </ul>
      </Section>
      <Section title={t('settings.about.privacy')}>
        <div className="bs-se-net bs-stitcher">
          <span className="bs-se-net-ic" data-px="check" aria-hidden="true">
            <Icon name="check" />
          </span>
          <div>
            <p className="bs-se-net-t">{t('settings.data.net')}</p>
            <p className="bs-se-net-d">{t('settings.data.net.d')}</p>
          </div>
        </div>
      </Section>
    </>
  );
}

/* ---------------------------------------------------------------- apprentice */

/** Same key as Rust `booksmith_core::ai::SETTING_ENABLED`. */
const APPRENTICE_SETTING = 'apprentice.enabled';

const FAMILY_LABEL: Record<ProviderFamily, MessageKey> = {
  openai_compatible: 'settings.cirak.family.openai',
  anthropic: 'settings.cirak.family.anthropic',
  gemini: 'settings.cirak.family.gemini',
};

const NET_LABEL: Record<NetworkClass, MessageKey> = {
  local: 'settings.cirak.net.local',
  lan: 'settings.cirak.net.lan',
  cloud: 'settings.cirak.net.cloud',
};

const NET_INVALID_LABEL: MessageKey = 'settings.cirak.net.invalid';

/** With an empty base URL, the family's own address (display only; it makes no request). */
const DEFAULT_BASE: Record<ProviderFamily, string> = {
  openai_compatible: '',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com',
};

type PresetKind = 'cloud' | 'local' | 'custom';

interface Preset {
  id: string;
  label: MessageKey;
  kind: PresetKind;
  family: ProviderFamily;
  baseUrl: string;
  /** Suggested model (editable); empty = the user types their own model (local servers). */
  model: string;
}

/**
 * Presets only fill in the form (name, family, address, suggested model): nothing connects to any address by itself.
 * Model names are suggestions; change them under "Advanced".
 */
const PRESETS: readonly Preset[] = [
  {
    id: 'openai',
    label: 'settings.cirak.preset.openai',
    kind: 'cloud',
    family: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  {
    id: 'anthropic',
    label: 'settings.cirak.preset.anthropic',
    kind: 'cloud',
    family: 'anthropic',
    baseUrl: '',
    model: 'claude-haiku-5-5',
  },
  {
    id: 'gemini',
    label: 'settings.cirak.preset.gemini',
    kind: 'cloud',
    family: 'gemini',
    baseUrl: '',
    model: 'gemini-2.5-flash',
  },
  {
    id: 'openrouter',
    label: 'settings.cirak.preset.openrouter',
    kind: 'cloud',
    family: 'openai_compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openrouter/auto',
  },
  {
    id: 'deepseek',
    label: 'settings.cirak.preset.deepseek',
    kind: 'cloud',
    family: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    id: 'opencode-go',
    // Documented Go API base; old `zen/go/v1` records are mapped to this address in `policy.rs`
    // (saved settings are not broken). The model id is the raw `id` (e.g. deepseek-v4-pro).
    label: 'settings.cirak.preset.opencodego',
    kind: 'cloud',
    family: 'openai_compatible',
    baseUrl: 'https://opencode.ai/inference/go/v1',
    model: 'deepseek-v4-pro',
  },
  {
    id: 'ollama',
    label: 'settings.cirak.preset.ollama',
    kind: 'local',
    family: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: '',
  },
  {
    id: 'lmstudio',
    label: 'settings.cirak.preset.lmstudio',
    kind: 'local',
    family: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: '',
  },
  {
    id: 'custom',
    label: 'settings.cirak.preset.custom',
    kind: 'custom',
    family: 'openai_compatible',
    baseUrl: '',
    model: '',
  },
];

const PRESET_KIND_LABEL: Record<PresetKind, MessageKey> = {
  cloud: 'settings.cirak.preset.kind.cloud',
  local: 'settings.cirak.preset.kind.local',
  custom: 'settings.cirak.preset.kind.custom',
};

const PRESET_PICKED: Record<PresetKind, MessageKey> = {
  cloud: 'settings.cirak.preset.picked.cloud',
  local: 'settings.cirak.preset.picked.local',
  custom: 'settings.cirak.preset.picked.custom',
};

/** Display heuristic only (to hide the key field); Rust decides the network class (`network_class`). */
function looksLocal(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl.trim()).hostname.replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

/** Display heuristic only (for the OpenCode Go API format picker); the real policy is in Rust (`policy.rs`). */
function isOpencodeGoBase(baseUrl: string): boolean {
  try {
    const path = new URL(baseUrl.trim()).pathname.replace(/\/+$/, '');
    return (
      path === '/inference/go/v1' ||
      path === '/inference/go' ||
      path === '/zen/go/v1' ||
      path === '/zen/go'
    );
  } catch {
    return false;
  }
}

interface ProviderDraft {
  id: string;
  label: string;
  family: ProviderFamily;
  baseUrl: string;
  model: string;
  key: string;
  timeoutSecs: number;
  saved: boolean;
  /** The form was opened for a new provider (the preset choice is shown); it does not change after saving either. */
  adding: boolean;
  hasKey: boolean;
  keyMasked: string | null;
}

type FeedbackTone = 'ok' | 'danger' | 'info';

interface Feedback {
  tone: FeedbackTone;
  key: MessageKey;
  params?: Readonly<Record<string, string | number>>;
  /** Short error text from the provider (including the HTTP status); never the key. */
  detail?: string;
}

interface PendingDelete {
  id: string;
  label: string;
}

interface DraftProblem {
  key: MessageKey;
  field: 'name' | 'base' | 'model' | 'key';
}

/** Twin of Rust `is_enabled`: only JSON `true` is on. */
function readEnabled(valueJson: string | undefined): boolean {
  if (valueJson === undefined) return false;
  try {
    return JSON.parse(valueJson) === true;
  } catch {
    return false;
  }
}

function ipcCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return 'unknown';
}

/** `IpcError.detail` (HTTP status + provider text); `undefined` if absent. */
function ipcDetailOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('detail' in error)) return undefined;
  const detail = (error as { detail?: unknown }).detail;
  return typeof detail === 'string' && detail.trim() !== '' ? detail.trim() : undefined;
}

function providerErrorKey(error: unknown, context: 'provider' | 'key'): MessageKey {
  if (ipcCodeOf(error) === 'invalid-argument') {
    return context === 'key'
      ? 'settings.cirak.provider.key.invalid'
      : 'settings.cirak.provider.invalid';
  }
  return errorKeyOf(ipcCodeOf(error));
}

function draftProblem(draft: ProviderDraft): DraftProblem | null {
  if (draft.label.trim() === '')
    return { key: 'settings.cirak.provider.name.required', field: 'name' };
  if (draft.family === 'openai_compatible' && draft.baseUrl.trim() === '') {
    return { key: 'settings.cirak.provider.base.required', field: 'base' };
  }
  if (draft.model.trim() === '')
    return { key: 'settings.cirak.provider.model.required', field: 'model' };
  if (draft.key !== '' && !/^[\x21-\x7e]{8,512}$/.test(draft.key)) {
    return { key: 'settings.cirak.provider.key.invalid', field: 'key' };
  }
  return null;
}

/** Lowercase letters/digits/`-`/`_`, at most 40 characters (Rust `ProviderProfile::validate`). */
function newProviderId(): string {
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function CirakNote({
  tone,
  detail,
  children,
}: {
  tone: FeedbackTone;
  detail?: string;
  children: ReactNode;
}): ReactNode {
  return (
    <div
      className="bs-mi-note"
      data-kind={tone === 'info' ? undefined : tone}
      role={tone === 'danger' ? 'alert' : 'status'}
      aria-live={tone === 'danger' ? undefined : 'polite'}
    >
      <span className="bs-mi-note-ic" aria-hidden="true">
        <Icon name={tone === 'danger' ? 'warn' : tone === 'ok' ? 'check' : 'spark'} />
      </span>
      <div className="bs-mi-note-b">
        <p>{children}</p>
        {detail === undefined ? null : (
          <p className="bs-se-err-detail" dir="auto">
            {detail}
          </p>
        )}
      </div>
    </div>
  );
}

function Field({
  id,
  label,
  help,
  children,
}: {
  id: string;
  label: string;
  help?: string;
  children: ReactNode;
}): ReactNode {
  return (
    <div className="bs-se-field">
      <label className="bs-se-field-label" htmlFor={id}>
        {label}
      </label>
      {children}
      {help === undefined ? null : (
        <p className="bs-se-help" id={`${id}-help`}>
          {help}
        </p>
      )}
    </div>
  );
}

function CirakTab({ ipc }: { ipc: Ipc }): ReactNode {
  const uid = useId();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [settingError, setSettingError] = useState(false);
  const [providers, setProviders] = useState<ProviderEntry[] | null>(null);
  const [providersError, setProvidersError] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [toggleFeedback, setToggleFeedback] = useState<MessageKey | null>(null);
  const [draft, setDraft] = useState<ProviderDraft | null>(null);
  const [formSession, setFormSession] = useState(0);
  const [preset, setPreset] = useState('');
  const [advOpen, setAdvOpen] = useState(false);
  const [keyForced, setKeyForced] = useState(false);
  const [formBusy, setFormBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [modelsBusy, setModelsBusy] = useState(false);
  const [models, setModels] = useState<ProviderModelList>({ models: [], fetched_at: null });
  const [modelsFeedback, setModelsFeedback] = useState<Feedback | null>(null);
  const [formError, setFormError] = useState<MessageKey | null>(null);
  const [testFeedback, setTestFeedback] = useState<Feedback | null>(null);
  const [sectionFeedback, setSectionFeedback] = useState<Feedback | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);

  const addButtonRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const baseRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  /** Id of the open form: so a late cache response is not written to another form. */
  const formTokenRef = useRef(0);

  useEffect(() => {
    let active = true;
    setSettingError(false);
    setProvidersError(false);
    void (async () => {
      try {
        const row = await ipc.call('setting_get', { key: APPRENTICE_SETTING });
        if (active) setEnabled(readEnabled(row?.value_json));
      } catch {
        if (active) {
          setEnabled(null);
          setSettingError(true);
        }
      }
      try {
        const list = await ipc.call('ai_provider_list');
        if (active) setProviders(list);
      } catch {
        if (active) {
          setProviders(null);
          setProvidersError(true);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [ipc, reloadToken]);

  useEffect(() => {
    if (formSession === 0) return;
    requestAnimationFrame(() => {
      // For a new provider the first preset card, when editing the key field (if absent, the first field after the form heading).
      const form = formRef.current;
      const target =
        form?.querySelector<HTMLElement>('[role="radio"]') ??
        keyRef.current ??
        form?.querySelector<HTMLElement>('input');
      target?.focus();
    });
  }, [formSession]);

  const patchDraft = (patch: Partial<ProviderDraft>): void => {
    setDraft((previous) => (previous === null ? previous : { ...previous, ...patch }));
  };

  const reloadProviders = async (): Promise<ProviderEntry[] | null> => {
    try {
      const list = await ipc.call('ai_provider_list');
      setProviders(list);
      setProvidersError(false);
      return list;
    } catch {
      setProvidersError(true);
      return null;
    }
  };

  const retry = (): void => {
    setEnabled(null);
    setProviders(null);
    setReloadToken((value) => value + 1);
  };

  const closeForm = (): void => {
    formTokenRef.current += 1;
    setDraft(null);
    setFormError(null);
    setTestFeedback(null);
    setModels({ models: [], fetched_at: null });
    setModelsFeedback(null);
    setPreset('');
    setAdvOpen(false);
    setKeyForced(false);
    const target = returnFocusRef.current;
    requestAnimationFrame(() => {
      if (target?.isConnected === true) target.focus();
      else addButtonRef.current?.focus();
    });
  };

  const openDraft = (next: ProviderDraft, source: HTMLElement | null): void => {
    formTokenRef.current += 1;
    returnFocusRef.current = source;
    setDraft(next);
    setFormError(null);
    setTestFeedback(null);
    setModels({ models: [], fetched_at: null });
    setModelsFeedback(null);
    setPreset('');
    setAdvOpen(false);
    setKeyForced(false);
    setSectionFeedback(null);
    setFormSession((value) => value + 1);
  };

  const addProvider = (source: HTMLElement | null): void => {
    openDraft(
      {
        id: newProviderId(),
        label: '',
        family: 'openai_compatible',
        baseUrl: '',
        model: '',
        key: '',
        timeoutSecs: 30,
        saved: false,
        adding: true,
        hasKey: false,
        keyMasked: null,
      },
      source,
    );
  };

  const applyKeyStatus = (id: string, status: KeyStatus): void => {
    setDraft((previous) =>
      previous !== null && previous.id === id
        ? { ...previous, hasKey: status.present, keyMasked: status.masked }
        : previous,
    );
  };

  const editProvider = (entry: ProviderEntry, source: HTMLElement): void => {
    openDraft(
      {
        id: entry.profile.id,
        label: entry.profile.label,
        family: entry.profile.family,
        baseUrl: entry.profile.base_url,
        model: entry.profile.model,
        key: '',
        timeoutSecs: entry.profile.timeout_secs,
        saved: true,
        adding: false,
        hasKey: entry.key.present,
        keyMasked: entry.key.masked,
      },
      source,
    );
    void ipc.call('ai_key_status', { providerId: entry.profile.id }).then(
      (status) => applyKeyStatus(entry.profile.id, status),
      () => undefined,
    );
    // The last fetched list comes from cache; no network call (Rust `refresh=false`).
    const token = formTokenRef.current;
    void ipc.call('ai_models_list', { providerId: entry.profile.id, refresh: false }).then(
      (cached) => {
        if (formTokenRef.current === token) setModels(cached);
      },
      () => undefined,
    );
  };

  /** A preset only fills in the form (name, family, address, suggested model); no network call. */
  const applyPreset = (value: string): void => {
    const next = PRESETS.find((entry) => entry.id === value);
    if (next === undefined) return;
    setPreset(value);
    setFormError(null);
    setTestFeedback(null);
    setKeyForced(false);
    patchDraft({
      label: t(next.kind === 'custom' ? 'settings.cirak.preset.custom.name' : next.label),
      family: next.family,
      baseUrl: next.baseUrl,
      model: next.model,
    });
    // If the address or model will come from the user, "Advanced" opens by itself.
    setAdvOpen(next.kind === 'custom' || next.model === '');
    // So the next step (key or Advanced) is not left below the window; it only makes it visible, without motion.
    requestAnimationFrame(() => {
      const form = formRef.current;
      const target =
        next.kind === 'cloud' ? keyRef.current : (form?.querySelector('.bs-se-adv') ?? null);
      target?.scrollIntoView?.({ block: 'nearest' });
    });
  };

  /** If a field inside "Advanced" is missing, it opens the section and focuses the field. */
  const revealAndFocus = (ref: { current: HTMLInputElement | null }): void => {
    setAdvOpen(true);
    requestAnimationFrame(() => ref.current?.focus());
  };

  const validate = (): boolean => {
    if (draft === null) return false;
    const problem = draftProblem(draft);
    if (problem === null) return true;
    setFormError(problem.key);
    if (problem.field === 'name') revealAndFocus(nameRef);
    else if (problem.field === 'base') revealAndFocus(baseRef);
    else if (problem.field === 'model') revealAndFocus(modelRef);
    else keyRef.current?.focus();
    return false;
  };

  /** Writes the profile and (if entered) the key; the key field is cleared in every case. */
  const persistDraft = async (): Promise<ProviderEntry | null> => {
    if (draft === null || !validate()) return null;
    const current = draft;
    setFormBusy(true);
    setFormError(null);
    setTestFeedback(null);
    try {
      const profile: ProviderProfile = {
        id: current.id,
        label: current.label.trim(),
        family: current.family,
        base_url: current.baseUrl.trim(),
        model: current.model.trim(),
        timeout_secs: current.timeoutSecs,
      };
      const entry = await ipc.call('ai_provider_save', { profile });
      let keyStatus: KeyStatus | null = null;
      let keyError: unknown = null;
      if (current.key !== '') {
        try {
          keyStatus = await ipc.call('ai_key_set', {
            providerId: entry.profile.id,
            key: current.key,
          });
        } catch (error) {
          keyError = error;
        } finally {
          // The key value is removed from state right after submission.
          patchDraft({ key: '' });
        }
      }
      const list = await reloadProviders();
      const fresh =
        list?.find((row) => row.profile.id === entry.profile.id) ??
        (keyStatus === null ? entry : { ...entry, key: keyStatus });
      setDraft((previous) =>
        previous === null
          ? previous
          : {
              ...previous,
              id: fresh.profile.id,
              saved: true,
              hasKey: fresh.key.present,
              keyMasked: fresh.key.masked,
              key: '',
            },
      );
      if (keyError !== null) {
        setFormError(providerErrorKey(keyError, 'key'));
        return null;
      }
      return fresh;
    } catch (error) {
      setFormError(providerErrorKey(error, 'provider'));
      return null;
    } finally {
      setFormBusy(false);
    }
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const saved = await persistDraft();
    if (saved === null) return;
    if (saved.key_reset) {
      // The origin changed; the key is not sent to the new endpoint, and the user enters it again.
      setSectionFeedback({ tone: 'danger', key: 'settings.cirak.provider.key.reset' });
    } else {
      setSectionFeedback({ tone: 'ok', key: 'settings.cirak.provider.saved' });
    }
    closeForm();
  };

  const handleTest = async (): Promise<void> => {
    const saved = await persistDraft();
    if (saved === null) return;
    setTestBusy(true);
    setTestFeedback({ tone: 'info', key: 'settings.cirak.provider.test.running' });
    try {
      const result = await ipc.call('ai_test_connection', { providerId: saved.profile.id });
      setTestFeedback({
        tone: 'ok',
        key: 'settings.cirak.provider.test.ok',
        params: { model: result.model, class: t(NET_LABEL[result.network_class]) },
      });
    } catch (error) {
      setTestFeedback({
        tone: 'danger',
        key: errorKeyOf(ipcCodeOf(error)),
        detail: ipcDetailOf(error),
      });
    } finally {
      setTestBusy(false);
    }
  };

  /** "Fetch models": first saves the form (the key is written too), then a single GET. */
  const handleFetchModels = async (): Promise<void> => {
    if (enabled !== true) {
      setModelsFeedback({ tone: 'info', key: 'settings.cirak.provider.models.off' });
      return;
    }
    const saved = await persistDraft();
    if (saved === null) return;
    setModelsBusy(true);
    setModelsFeedback({ tone: 'info', key: 'settings.cirak.provider.models.fetching' });
    try {
      const result = await ipc.call('ai_models_list', {
        providerId: saved.profile.id,
        refresh: true,
      });
      setModels(result);
      setModelsFeedback(
        result.models.length === 0
          ? { tone: 'info', key: 'settings.cirak.provider.models.empty' }
          : {
              tone: 'ok',
              key: 'settings.cirak.provider.models.loaded',
              params: { count: result.models.length },
            },
      );
    } catch (error) {
      setModelsFeedback({
        tone: 'danger',
        key: errorKeyOf(ipcCodeOf(error)),
        detail: ipcDetailOf(error),
      });
    } finally {
      setModelsBusy(false);
    }
  };

  const handleClearKey = async (): Promise<void> => {
    if (draft === null || !draft.saved) return;
    try {
      const status = await ipc.call('ai_key_clear', { providerId: draft.id });
      applyKeyStatus(draft.id, status);
      patchDraft({ key: '' });
      await reloadProviders();
      setSectionFeedback({ tone: 'ok', key: 'settings.cirak.provider.key.cleared' });
      setFormError(null);
    } catch (error) {
      setFormError(providerErrorKey(error, 'key'));
    }
  };

  const handleDelete = async (target: PendingDelete): Promise<void> => {
    try {
      await ipc.call('ai_provider_delete', { providerId: target.id });
      if (draft?.id === target.id) closeForm();
      await reloadProviders();
      setSectionFeedback({ tone: 'ok', key: 'settings.cirak.provider.deleted' });
    } catch (error) {
      setSectionFeedback({ tone: 'danger', key: providerErrorKey(error, 'provider') });
    }
  };

  const handleToggle = async (next: boolean): Promise<void> => {
    if (toggleBusy) return;
    setToggleBusy(true);
    setToggleFeedback('settings.cirak.toggle.saving');
    try {
      await ipc.call('ai_enabled_set', { enabled: next });
      setEnabled(next);
      setToggleFeedback('settings.cirak.toggle.saved');
      if (!next) {
        setDraft(null);
        setPendingDelete(null);
        setFormError(null);
        setTestFeedback(null);
        setSectionFeedback(null);
      } else if (providersError) {
        void reloadProviders();
      }
    } catch {
      setToggleFeedback('settings.cirak.toggle.error');
    } finally {
      setToggleBusy(false);
    }
  };

  const renderSkeleton = (): ReactNode => (
    <>
      <div className="bs-se-skel" aria-hidden="true">
        <span className="bs-se-skel-row" />
        <span className="bs-se-skel-row" />
      </div>
      <p className="bs-sr" role="status">
        {t('settings.cirak.loading')}
      </p>
    </>
  );

  const renderProviders = (): ReactNode => {
    const list = providers ?? [];
    const familyOptions: readonly SelectOption<ProviderFamily>[] = (
      ['openai_compatible', 'anthropic', 'gemini'] as const
    ).map((value) => ({ value, label: t(FAMILY_LABEL[value]) }));
    const chosenPreset = PRESETS.find((entry) => entry.id === preset);
    // For a new provider only the cards are visible until a preset is chosen; when editing the form is complete immediately.
    const showBody = draft !== null && (!draft.adding || chosenPreset !== undefined);
    const keyHidden =
      draft !== null &&
      draft.family === 'openai_compatible' &&
      looksLocal(draft.baseUrl) &&
      !draft.hasKey &&
      !keyForced &&
      draft.key === '';
    const nameId = `${uid}-provider-name`;
    const familyId = `${uid}-provider-family`;
    const baseId = `${uid}-provider-base`;
    const modelId = `${uid}-provider-model`;
    const keyId = `${uid}-provider-key`;
    const presetId = `${uid}-provider-preset`;
    const opencodeFormatId = `${uid}-provider-opencode-format`;
    const formTitleId = `${uid}-provider-form-title`;
    const showOpencodeFormat =
      draft !== null &&
      (preset === 'opencode-go' || isOpencodeGoBase(draft.baseUrl)) &&
      (draft.family === 'openai_compatible' || draft.family === 'anthropic');

    return (
      <Section title={t('settings.cirak.providers')} description={t('settings.cirak.providers.d')}>
        {providersError ? (
          <CirakNote tone="danger">
            {t('settings.cirak.load.error')}{' '}
            <button
              type="button"
              className="bs-btn bs-btn-plate"
              onClick={() => {
                void reloadProviders();
              }}
            >
              {t('settings.cirak.retry')}
            </button>
          </CirakNote>
        ) : providers === null ? (
          renderSkeleton()
        ) : (
          <>
            {list.length === 0 && draft === null ? (
              <div className="bs-se-prov-empty">
                <p className="bs-se-prov-empty-h">{t('settings.cirak.provider.empty')}</p>
                <p className="bs-se-help">{t('settings.cirak.provider.empty.d')}</p>
                <button
                  ref={addButtonRef}
                  type="button"
                  className="bs-btn bs-btn-primary"
                  onClick={(event) => addProvider(event.currentTarget)}
                >
                  <Icon name="plus" />
                  <span>{t('settings.cirak.provider.add')}</span>
                </button>
              </div>
            ) : null}

            {list.length === 0 ? null : (
              <ul className="bs-se-prov-list" aria-label={t('settings.cirak.providers')}>
                {list.map((entry) => {
                  const base =
                    entry.profile.base_url.trim() === ''
                      ? DEFAULT_BASE[entry.profile.family]
                      : entry.profile.base_url;
                  const netKey =
                    entry.network_class === null
                      ? NET_INVALID_LABEL
                      : NET_LABEL[entry.network_class];
                  return (
                    <li key={entry.profile.id} className="bs-se-prov-card">
                      <div className="bs-se-prov-head">
                        <span className="bs-se-prov-name">{entry.profile.label}</span>
                        <span
                          className="bs-se-prov-badge"
                          data-net={entry.network_class ?? 'invalid'}
                        >
                          {t(netKey)}
                        </span>
                      </div>
                      <p className="bs-se-prov-meta">
                        {t(FAMILY_LABEL[entry.profile.family])} · {entry.profile.model}
                      </p>
                      <p className="bs-se-prov-url">
                        {base.length === 0 ? t('settings.cirak.provider.base.none') : base}
                      </p>
                      <p
                        className="bs-se-prov-key"
                        data-present={entry.key.present ? 'true' : 'false'}
                      >
                        {entry.key.present
                          ? t('settings.cirak.provider.key.saved', {
                              masked: entry.key.masked ?? '',
                            })
                          : t('settings.cirak.provider.key.none')}
                      </p>
                      <div className="bs-se-prov-actions">
                        <button
                          type="button"
                          className="bs-btn bs-btn-plate"
                          onClick={(event) => editProvider(entry, event.currentTarget)}
                        >
                          {t('settings.cirak.provider.edit')}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {draft === null ? (
              list.length === 0 ? null : (
                <div className="bs-se-prov-add">
                  <button
                    ref={addButtonRef}
                    type="button"
                    className="bs-btn bs-btn-plate"
                    onClick={(event) => addProvider(event.currentTarget)}
                  >
                    <Icon name="plus" />
                    <span>{t('settings.cirak.provider.add')}</span>
                  </button>
                </div>
              )
            ) : (
              <form
                ref={formRef}
                className="bs-se-prov-form"
                onSubmit={(event) => {
                  void handleSave(event);
                }}
                noValidate
                aria-labelledby={formTitleId}
                aria-busy={formBusy ? 'true' : undefined}
              >
                <h3 className="bs-se-form-title" id={formTitleId}>
                  {t(
                    draft.adding
                      ? 'settings.cirak.provider.form.add'
                      : 'settings.cirak.provider.form.edit',
                  )}
                </h3>

                {draft.adding ? (
                  <div className="bs-se-field">
                    <p className="bs-se-field-label" id={presetId}>
                      {t('settings.cirak.preset.q')}
                    </p>
                    <CardGroup label={t('settings.cirak.preset.q')} className="bs-se-presets">
                      {PRESETS.map((entry, index) => (
                        <button
                          key={entry.id}
                          type="button"
                          role="radio"
                          className="bs-se-preset"
                          aria-checked={preset === entry.id ? 'true' : 'false'}
                          tabIndex={preset === entry.id || (preset === '' && index === 0) ? 0 : -1}
                          data-value={entry.id}
                          data-kind={entry.kind}
                          disabled={formBusy}
                          onClick={() => applyPreset(entry.id)}
                        >
                          <span className="bs-se-preset-n">{t(entry.label)}</span>
                          <span className="bs-se-preset-k">{t(PRESET_KIND_LABEL[entry.kind])}</span>
                          {preset === entry.id ? <Check /> : null}
                        </button>
                      ))}
                    </CardGroup>
                    <p className="bs-se-help" role="status" aria-live="polite">
                      {chosenPreset === undefined ? '' : t(PRESET_PICKED[chosenPreset.kind])}
                    </p>
                  </div>
                ) : null}

                {showBody ? (
                  <>
                    {keyHidden ? (
                      <div className="bs-se-field bs-se-keyfree">
                        <p className="bs-se-help">{t('settings.cirak.provider.key.local')}</p>
                        <button
                          type="button"
                          className="bs-btn bs-btn-quiet"
                          disabled={formBusy}
                          onClick={() => setKeyForced(true)}
                        >
                          {t('settings.cirak.provider.key.need')}
                        </button>
                      </div>
                    ) : (
                      <Field
                        id={keyId}
                        label={t('settings.cirak.provider.key')}
                        help={t('settings.cirak.provider.key.d')}
                      >
                        <input
                          ref={keyRef}
                          id={keyId}
                          className="bs-se-input"
                          type="password"
                          autoComplete="off"
                          spellCheck={false}
                          placeholder={t(
                            draft.hasKey
                              ? 'settings.cirak.provider.key.ph.keep'
                              : 'settings.cirak.provider.key.ph',
                          )}
                          value={draft.key}
                          onChange={(event) => {
                            setFormError(null);
                            patchDraft({ key: event.target.value });
                          }}
                          maxLength={512}
                          aria-describedby={`${keyId}-help`}
                          disabled={formBusy}
                        />
                        <p
                          className="bs-se-key-state"
                          data-present={draft.hasKey ? 'true' : 'false'}
                        >
                          {draft.hasKey
                            ? t('settings.cirak.provider.key.saved', {
                                masked: draft.keyMasked ?? '',
                              })
                            : t('settings.cirak.provider.key.none')}
                        </p>
                        {draft.saved && draft.hasKey ? (
                          <button
                            type="button"
                            className="bs-btn bs-btn-plate"
                            disabled={formBusy}
                            onClick={() => {
                              void handleClearKey();
                            }}
                          >
                            {t('settings.cirak.provider.key.clear')}
                          </button>
                        ) : null}
                      </Field>
                    )}

                    <Field
                      id={modelId}
                      label={t('settings.cirak.provider.model')}
                      help={t('settings.cirak.provider.model.d')}
                    >
                      <ModelPicker
                        id={modelId}
                        label={t('settings.cirak.provider.model')}
                        listLabel={t('settings.cirak.provider.models.list')}
                        placeholder={t('settings.cirak.provider.model.ph')}
                        value={draft.model}
                        models={models.models}
                        inputRef={modelRef}
                        describedBy={`${modelId}-help`}
                        disabled={formBusy}
                        onChange={(value) => {
                          setFormError(null);
                          setModelsFeedback(null);
                          patchDraft({ model: value });
                        }}
                        onFetch={() => {
                          void handleFetchModels();
                        }}
                        fetchLabel={t('settings.cirak.provider.models.fetch')}
                        fetchBusyLabel={t('settings.cirak.provider.models.fetching')}
                        fetchBusy={modelsBusy}
                        fetchDisabled={enabled !== true || formBusy}
                        status={
                          modelsFeedback === null ? null : (
                            <CirakNote tone={modelsFeedback.tone} detail={modelsFeedback.detail}>
                              {t(modelsFeedback.key, modelsFeedback.params)}
                            </CirakNote>
                          )
                        }
                      />
                      {enabled === true ? (
                        <p className="bs-se-help">{t('settings.cirak.provider.models.note')}</p>
                      ) : (
                        <p className="bs-se-help">{t('settings.cirak.provider.models.off')}</p>
                      )}
                    </Field>

                    {showOpencodeFormat ? (
                      <div className="bs-se-field">
                        <span className="bs-se-field-label" id={opencodeFormatId}>
                          {t('settings.cirak.opencode.format')}
                        </span>
                        <Segmented<'openai_compatible' | 'anthropic'>
                          labelledBy={opencodeFormatId}
                          value={draft.family === 'anthropic' ? 'anthropic' : 'openai_compatible'}
                          options={[
                            {
                              value: 'openai_compatible',
                              label: t('settings.cirak.opencode.format.openai'),
                            },
                            {
                              value: 'anthropic',
                              label: t('settings.cirak.opencode.format.anthropic'),
                            },
                          ]}
                          onChange={(value) => {
                            setFormError(null);
                            setTestFeedback(null);
                            patchDraft({ family: value });
                          }}
                        />
                        <p className="bs-se-help">{t('settings.cirak.opencode.format.d')}</p>
                      </div>
                    ) : null}

                    <details
                      className="bs-se-adv"
                      open={advOpen}
                      onToggle={(event) => setAdvOpen(event.currentTarget.open)}
                    >
                      <summary className="bs-se-adv-s">
                        <span className="bs-se-adv-ic" aria-hidden="true">
                          <Icon name="chevron" />
                        </span>
                        <span>{t('settings.cirak.adv')}</span>
                      </summary>
                      <div className="bs-se-adv-b">
                        <p className="bs-se-help">{t('settings.cirak.adv.d')}</p>

                        <Field id={nameId} label={t('settings.cirak.provider.name')}>
                          <input
                            ref={nameRef}
                            id={nameId}
                            className="bs-se-input"
                            type="text"
                            value={draft.label}
                            onChange={(event) => {
                              setFormError(null);
                              patchDraft({ label: event.target.value });
                            }}
                            maxLength={60}
                            autoComplete="off"
                            disabled={formBusy}
                            required
                          />
                        </Field>

                        <Field
                          id={familyId}
                          label={t('settings.cirak.provider.family')}
                          help={t('settings.cirak.provider.family.d')}
                        >
                          <ThemedSelect
                            id={familyId}
                            label={t('settings.cirak.provider.family')}
                            value={draft.family}
                            options={familyOptions}
                            onChange={(value) => {
                              setFormError(null);
                              patchDraft({ family: value });
                            }}
                            disabled={formBusy}
                          />
                        </Field>

                        <Field
                          id={baseId}
                          label={t('settings.cirak.provider.base')}
                          help={t('settings.cirak.provider.base.d')}
                        >
                          <input
                            ref={baseRef}
                            id={baseId}
                            className="bs-se-input"
                            type="text"
                            inputMode="url"
                            spellCheck={false}
                            autoComplete="off"
                            placeholder={t('settings.cirak.provider.base.ph')}
                            value={draft.baseUrl}
                            onChange={(event) => {
                              setFormError(null);
                              patchDraft({ baseUrl: event.target.value });
                            }}
                            maxLength={300}
                            aria-describedby={`${baseId}-help`}
                            disabled={formBusy}
                          />
                        </Field>
                      </div>
                    </details>
                  </>
                ) : null}

                <div className="bs-se-form-actions">
                  {showBody ? (
                    <>
                      <button type="submit" className="bs-btn bs-btn-primary" disabled={formBusy}>
                        {t(
                          formBusy
                            ? 'settings.cirak.provider.saving'
                            : 'settings.cirak.provider.save',
                        )}
                      </button>
                      <button
                        type="button"
                        className="bs-btn bs-btn-plate"
                        disabled={formBusy || testBusy}
                        onClick={() => {
                          void handleTest();
                        }}
                      >
                        {t(
                          testBusy
                            ? 'settings.cirak.provider.test.running'
                            : 'settings.cirak.provider.test',
                        )}
                      </button>
                      {draft.saved ? (
                        <button
                          type="button"
                          className="bs-btn bs-btn-plate bs-se-danger"
                          disabled={formBusy}
                          onClick={() => setPendingDelete({ id: draft.id, label: draft.label })}
                        >
                          {t('settings.cirak.provider.delete')}
                        </button>
                      ) : null}
                    </>
                  ) : null}
                  <button
                    type="button"
                    className="bs-btn bs-btn-quiet"
                    disabled={formBusy}
                    onClick={closeForm}
                  >
                    {t('settings.cirak.provider.cancel')}
                  </button>
                </div>
                {showBody ? (
                  <p className="bs-se-help">{t('settings.cirak.provider.test.note')}</p>
                ) : null}

                {formError === null ? null : <CirakNote tone="danger">{t(formError)}</CirakNote>}
                {testFeedback === null ? null : (
                  <CirakNote tone={testFeedback.tone} detail={testFeedback.detail}>
                    {t(testFeedback.key, testFeedback.params)}
                  </CirakNote>
                )}
              </form>
            )}
          </>
        )}

        {sectionFeedback === null ? null : (
          <CirakNote tone={sectionFeedback.tone} detail={sectionFeedback.detail}>
            {t(sectionFeedback.key, sectionFeedback.params)}
          </CirakNote>
        )}
      </Section>
    );
  };

  return (
    <>
      <Section title={t('settings.cirak.switches')} description={t('settings.cirak.d')}>
        {settingError ? (
          <CirakNote tone="danger">
            {t('settings.cirak.load.error')}{' '}
            <button type="button" className="bs-btn bs-btn-plate" onClick={retry}>
              {t('settings.cirak.retry')}
            </button>
          </CirakNote>
        ) : enabled === null ? (
          renderSkeleton()
        ) : (
          <>
            <div className="bs-mascot-card" data-bs-mascot-card={enabled ? 'on' : 'off'}>
              <Mascot pose={enabled ? 'waving' : 'sleeping'} />
              <p className="bs-mascot-card-p">
                {t(enabled ? 'settings.cirak.mascot.on' : 'settings.cirak.mascot.off')}
              </p>
            </div>
            <Row
              id="bs-se-cnb"
              label={t('settings.cirak.notebook')}
              description={t('settings.cirak.notebook.d')}
              note={t('settings.cirak.notebook.why')}
            >
              <Toggle
                labelledBy="bs-se-cnb-l"
                describedBy="bs-se-cnb-d bs-se-cnb-n"
                checked
                disabled
                onChange={() => undefined}
              />
            </Row>
            <Row
              id="bs-se-cai"
              label={t('settings.cirak.apprentice')}
              description={t(
                enabled ? 'settings.cirak.apprentice.d.on' : 'settings.cirak.apprentice.d.off',
              )}
            >
              <Toggle
                labelledBy="bs-se-cai-l"
                describedBy="bs-se-cai-d"
                checked={enabled}
                disabled={toggleBusy}
                onChange={(value) => {
                  void handleToggle(value);
                }}
              />
            </Row>
            {toggleFeedback === null ? null : (
              <p
                className="bs-se-inline-status"
                data-kind={toggleFeedback === 'settings.cirak.toggle.error' ? 'danger' : undefined}
                role="status"
                aria-live="polite"
              >
                {t(toggleFeedback)}
              </p>
            )}
          </>
        )}
      </Section>

      {enabled === true ? renderProviders() : null}

      <Section title={t('settings.about.privacy')}>
        <ul className="bs-se-privacy">
          <li>
            <span className="bs-se-privacy-ic" data-px="check" aria-hidden="true">
              <Icon name="check" />
            </span>
            <span>{t('settings.cirak.privacy.notebook')}</span>
          </li>
          <li>
            <span className="bs-se-privacy-ic" data-px="check" aria-hidden="true">
              <Icon name="check" />
            </span>
            <span>{t('settings.cirak.net')}</span>
          </li>
          <li>
            <span className="bs-se-privacy-ic" data-px="check" aria-hidden="true">
              <Icon name="check" />
            </span>
            <span>{t('settings.cirak.privacy.key')}</span>
          </li>
          <li>
            <span className="bs-se-privacy-ic" data-px="check" aria-hidden="true">
              <Icon name="check" />
            </span>
            <span>{t('settings.cirak.privacy.auto')}</span>
          </li>
        </ul>
      </Section>

      {pendingDelete === null ? null : (
        <Dialog
          title={t('settings.cirak.provider.delete.title')}
          body={
            <p className="bs-se-dialog-text">
              {t('settings.cirak.provider.delete.body', { name: pendingDelete.label })}
            </p>
          }
          actions={[
            // First focus is on Cancel; Enter does not run the destructive action.
            { label: t('settings.cirak.provider.cancel'), autoFocus: true },
            {
              label: t('settings.cirak.provider.delete.confirm'),
              className: 'bs-se-danger',
              onClick: () => {
                void handleDelete(pendingDelete);
              },
            },
          ]}
          onClose={() => setPendingDelete(null)}
        />
      )}
    </>
  );
}

/** Three seals (24x24 art pixels, day/night `seal-*.png`); in Minimal a check mark shows instead of a seal. */
const SEALS = [
  {
    id: 'local',
    title: 'settings.about.seal.local',
    body: 'settings.about.seal.local.d',
  },
  {
    id: 'offline',
    title: 'settings.about.seal.offline',
    body: 'settings.about.seal.offline.d',
  },
  {
    id: 'yours',
    title: 'settings.about.seal.yours',
    body: 'settings.about.seal.yours.d',
  },
] as const satisfies readonly { id: string; title: MessageKey; body: MessageKey }[];

interface Credit {
  /** Project/font name and license id are not translations. */
  name: string | { key: MessageKey };
  license: string | { key: MessageKey };
  use: MessageKey;
  /** Font copyright line (from the OFL files in the repo, `public/fonts/*-OFL.*`). */
  notice?: { key: MessageKey };
}

/**
 * Verified real dependencies: `package.json` (react, pdfjs-dist, @tauri-apps/api), `Cargo.toml` (Tauri,
 * rusqlite `bundled` = SQLite) and `public/fonts` (Inter, Source Serif 4, Tiny5). License ids come from the packages'
 * own `package.json`/license files; the full dependency list is in the lock files.
 */
const CREDITS: readonly Credit[] = [
  { name: 'PDF.js', license: 'Apache-2.0', use: 'settings.about.use.pdf' },
  { name: 'React', license: 'MIT', use: 'settings.about.use.ui' },
  {
    name: 'Tauri',
    license: { key: 'settings.about.lic.dual' },
    use: 'settings.about.use.shell',
  },
  {
    name: 'Rust',
    license: { key: 'settings.about.lic.dual' },
    use: 'settings.about.use.core',
  },
  {
    name: 'SQLite',
    license: { key: 'settings.about.lic.pd' },
    use: 'settings.about.use.db',
  },
  {
    name: 'Inter',
    license: { key: 'settings.about.lic.ofl' },

    use: 'settings.about.use.font',
    notice: { key: 'settings.about.notice.inter' },
  },
  {
    name: { key: 'settings.about.name.serif' },
    license: { key: 'settings.about.lic.ofl' },

    use: 'settings.about.use.font',
    notice: { key: 'settings.about.notice.serif' },
  },
  {
    name: 'Tiny5',
    license: { key: 'settings.about.lic.ofl' },

    use: 'settings.about.use.font',
    notice: { key: 'settings.about.notice.pixel' },
  },
];

/** Name or license: a plain string (single word/id) or a dictionary key. */
function creditText(value: string | { key: MessageKey }): string {
  return typeof value === 'string' ? value : t(value.key);
}

function DiagnosticsSection({ ipc }: { ipc: Ipc }): ReactNode {
  const [status, setStatus] = useState('');
  const copy = async (): Promise<void> => {
    try {
      const row = await ipc.call('setting_get', { key: HW_ACCEL_SETTING_KEY });
      const enabled = row === null || row.value_json.trim() !== 'false';
      const report = await ipc.call('diag_report', { client: clientReport(enabled) });
      await navigator.clipboard.writeText(report);
      setStatus(t('settings.diag.done'));
    } catch {
      setStatus(t('settings.diag.failed'));
    }
  };
  return (
    <Section title={t('settings.diag.h')} description={t('settings.diag.d')}>
      <button type="button" className="bs-btn bs-btn-plate" onClick={() => void copy()}>
        {t('settings.diag.copy')}
      </button>
      <p className="bs-mi-row-note" role="status" aria-live="polite">
        {status}
      </p>
    </Section>
  );
}

function AboutTab({ ipc }: { ipc: Ipc }): ReactNode {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const legal = useLegalNotices();
  useEffect(() => {
    let active = true;
    ipc.call('app_info').then(
      (value) => {
        if (active) setInfo(value);
      },
      () => {
        // Only the version row stays missing; there is no error that concerns the user.
      },
    );
    return () => {
      active = false;
    };
  }, [ipc]);
  const logo = { '--bs-se-logo': `url(${appIcon})` } as CSSProperties;
  return (
    <>
      <div className="bs-se-about">
        <span className="bs-se-logo" aria-hidden="true" style={logo}>
          <Icon name="spark" />
        </span>
        <div>
          <h3 className="bs-se-ab-n">{t('brand.name')}</h3>
          {info === null ? null : (
            <p className="bs-se-ab-v">{t('settings.about.version', { version: info.version })}</p>
          )}
          <p className="bs-se-ab-d">{t('settings.about.tag')}</p>
        </div>
      </div>

      <Section title={t('settings.about.promises')}>
        <ul className="bs-se-seals">
          {SEALS.map((seal) => (
            <li className="bs-se-seal bs-stitcher" key={seal.id}>
              <span className="bs-se-seal-img" data-seal={seal.id} aria-hidden="true" />
              <span className="bs-se-seal-ic" aria-hidden="true">
                <Icon name="check" />
              </span>
              <div>
                <b className="bs-se-seal-t">{t(seal.title)}</b>
                <p className="bs-se-seal-d">{t(seal.body)}</p>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      <DiagnosticsSection ipc={ipc} />

      <Section title={t('settings.about.welcome.h')} description={t('settings.about.welcome.d')}>
        <button type="button" className="bs-btn bs-btn-plate" onClick={() => requestOnboarding()}>
          {t('settings.about.welcome.show')}
        </button>
      </Section>

      <Section title={t('settings.about.license')}>
        <LicenseBody state={legal} />
      </Section>

      <Section title={t('settings.about.credits')} description={t('settings.about.credits.d')}>
        <table className="bs-se-credits" aria-label={t('settings.about.credits')}>
          <thead>
            <tr>
              <th scope="col">{t('settings.about.col.name')}</th>
              <th scope="col">{t('settings.about.col.license')}</th>
              <th scope="col">{t('settings.about.col.use')}</th>
            </tr>
          </thead>
          <tbody>
            {CREDITS.map((credit) => (
              <tr key={creditText(credit.name)}>
                <th scope="row" lang="en">
                  {creditText(credit.name)}
                </th>
                <td>{creditText(credit.license)}</td>
                <td>
                  {t(credit.use)}
                  {credit.notice === undefined ? null : (
                    <span className="bs-se-credit-n" lang="en">
                      {creditText(credit.notice)}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="bs-se-hd">{t('settings.about.credits.more')}</p>
      </Section>

      <Section title={t('settings.about.third')} description={t('settings.about.third.d')}>
        <ThirdPartyBody state={legal} />
      </Section>

      <Section title={t('settings.about.art')}>
        <p className="bs-se-hd">{t('settings.about.art.d')}</p>
      </Section>

      <Section title={t('settings.about.privacy')}>
        <p className="bs-se-hd">{t('settings.data.net')}</p>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------- screen

export function Settings({
  ipc,
  theme,
  language,
  reading,
  onTheme,
  onLanguage,
  onReading,
}: SettingsProps): ReactNode {
  const [tab, setTab] = useState<SettingsTab>(() =>
    settingsTabFrom(new URLSearchParams(window.location.search).get('tab')),
  );
  const tabs = SETTINGS_TABS;

  const choose = (next: SettingsTab): void => {
    setTab(next);
    writeTabToUrl(next);
  };

  let panel: ReactNode;
  if (tab === 'appearance') {
    panel = (
      <Appearance
        ipc={ipc}
        theme={theme}
        reading={reading}
        onTheme={onTheme}
        onReading={onReading}
      />
    );
  } else if (tab === 'language') {
    panel = <LanguageTab language={language} onLanguage={onLanguage} />;
  } else if (tab === 'reading') {
    panel = <ReadingTab ipc={ipc} />;
  } else if (tab === 'data') {
    panel = <DataTab ipc={ipc} />;
  } else if (tab === 'cirak') {
    panel = <CirakTab ipc={ipc} />;
  } else {
    panel = <AboutTab ipc={ipc} />;
  }

  return (
    <SmithyContext.Provider value={theme.startsWith('smithy')}>
      <TopBarSlot>
        <div className="bs-se-top">
          <PageHead title={t('settings.title')} titleId="bs-se-title" sub={t('settings.sub')} />
        </div>
      </TopBarSlot>

      <div className="bs-se-wrap">
        <div className="bs-se">
          <div className="bs-se-left bs-panel">
            <div
              className="bs-se-tabs"
              role="tablist"
              aria-orientation="vertical"
              aria-label={t('settings.tabs')}
            >
              {tabs.map((id, index) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  id={`bs-se-tab-${id}`}
                  className="bs-se-tab"
                  aria-selected={tab === id ? 'true' : 'false'}
                  aria-controls="bs-se-panel"
                  tabIndex={tab === id ? 0 : -1}
                  data-tab={id}
                  onClick={() => choose(id)}
                  onKeyDown={(event) => {
                    const step =
                      event.key === 'ArrowDown' || event.key === 'ArrowRight'
                        ? 1
                        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
                          ? -1
                          : 0;
                    let target = -1;
                    if (step !== 0) target = (index + step + tabs.length) % tabs.length;
                    else if (event.key === 'Home') target = 0;
                    else if (event.key === 'End') target = tabs.length - 1;
                    if (target < 0) return;
                    event.preventDefault();
                    const next = tabs[target];
                    if (next === undefined) return;
                    choose(next);
                    document.getElementById(`bs-se-tab-${next}`)?.focus();
                  }}
                >
                  <ThemedIcon name={TAB_ICON[id]} />
                  <span>{t(TAB_LABEL[id])}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="bs-se-right bs-frame">
            <div
              className="bs-se-panel bs-scroll"
              role="tabpanel"
              id="bs-se-panel"
              tabIndex={-1}
              aria-labelledby={`bs-se-tab-${tab}`}
            >
              <h2 className="bs-se-title">{t(TAB_LABEL[tab])}</h2>
              {panel}
            </div>
          </div>
        </div>
      </div>
    </SmithyContext.Provider>
  );
}

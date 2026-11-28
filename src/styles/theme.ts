/**
 * Theme and art-pixel runtime.
 *
 * The single source is `docs/design/identity/tokens.css`: this module carries no token **value**,
 * it only writes the `data-theme` / `data-reading-theme` attributes and the
 * `--bs-px` variable.
 *
 * The two layers are independent: the app theme (four variants) and the reading theme (five
 * variants + `auto`). `auto` is not a CSS value; at runtime it is resolved from the app
 * theme to a concrete reading theme and the preference
 * is stored in `data-reading-preference`.
 *
 * Pure functions (`pxFor`, `resolveReadingTheme`, validators) do not touch the DOM;
 * unit tests run in Node (no jsdom needed).
 */

/** Four app themes; the `data-theme` values. */
export const APP_THEMES = ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark'] as const;
export type AppTheme = (typeof APP_THEMES)[number];

/** Five reading themes; the concrete `data-reading-theme` values. */
export const READING_THEMES = ['paper', 'sepia', 'dark', 'eink', 'lantern'] as const;
export type ReadingTheme = (typeof READING_THEMES)[number];

/** Reading-theme preference: five concrete themes or `auto`, which follows the app theme. */
export type ReadingThemePreference = ReadingTheme | 'auto';

/** `auto` resolution (`RT_AUTO`): app theme → reading theme. */
const READING_THEME_FOR_APP: Record<AppTheme, ReadingTheme> = {
  'smithy-night': 'lantern',
  'smithy-day': 'sepia',
  'minimal-dark': 'dark',
  'minimal-light': 'paper',
};

/** Default app theme. */
export const DEFAULT_APP_THEME: AppTheme = 'smithy-night';
/** Default reading preference: follow the app theme. */
export const DEFAULT_READING_PREFERENCE: ReadingThemePreference = 'auto';

export const THEME_STORAGE_KEY = 'bs.theme';
export const READING_THEME_STORAGE_KEY = 'bs.readingTheme';

/** Is the `data-theme` value one of the four themes? */
export function isAppTheme(value: string | null | undefined): value is AppTheme {
  return value !== null && value !== undefined && (APP_THEMES as readonly string[]).includes(value);
}

/** Is the reading preference one of the five themes or `auto`? */
export function isReadingThemePreference(
  value: string | null | undefined,
): value is ReadingThemePreference {
  return (
    value === 'auto' ||
    (value !== null && value !== undefined && (READING_THEMES as readonly string[]).includes(value))
  );
}

/**
 * Preference → concrete reading theme. `auto` follows the app theme; an explicit choice
 * is independent of the app theme ("Smithy Night + Sepia" is possible).
 */
export function resolveReadingTheme(
  appTheme: AppTheme,
  preference: ReadingThemePreference,
): ReadingTheme {
  return preference === 'auto' ? READING_THEME_FOR_APP[appTheme] : preference;
}

/**
 * Art pixel (CSS px): `round(2·dpr)/dpr`, at least 1 device pixel.
 * 100% → 2, 125% → 2.4, 150% → 2, 200% → 2.
 */
export function pxFor(dpr: number): number {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const devicePixels = Math.max(1, Math.round(2 * ratio));
  return devicePixels / ratio;
}

function queryValue(name: string): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get(name);
}

/** localStorage read; silently null if access is blocked (private mode). */
export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** localStorage write; silently swallowed if access is blocked (rule: try/catch is mandatory). */
export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage is disabled; the preference lives only in this session.
  }
}

/** Startup theme: `?theme=` → localStorage → default (selection order). */
export function initialAppTheme(): AppTheme {
  const fromQuery = queryValue('theme');
  if (isAppTheme(fromQuery)) return fromQuery;
  const stored = readStored(THEME_STORAGE_KEY);
  return isAppTheme(stored) ? stored : DEFAULT_APP_THEME;
}

/** Startup reading preference: `?rt=` → localStorage → `auto`. */
export function initialReadingPreference(): ReadingThemePreference {
  const fromQuery = queryValue('rt');
  if (isReadingThemePreference(fromQuery)) return fromQuery;
  const stored = readStored(READING_THEME_STORAGE_KEY);
  return isReadingThemePreference(stored) ? stored : DEFAULT_READING_PREFERENCE;
}

/** The app theme written in the document; if absent falls to the startup order (React's initial state). */
export function currentAppTheme(): AppTheme {
  const value = typeof document === 'undefined' ? null : document.documentElement.dataset.theme;
  return isAppTheme(value) ? value : initialAppTheme();
}

/** The reading preference written in the document; if absent falls to the startup order. */
export function currentReadingPreference(): ReadingThemePreference {
  const value =
    typeof document === 'undefined' ? null : document.documentElement.dataset.readingPreference;
  return isReadingThemePreference(value) ? value : initialReadingPreference();
}

interface ApplyOptions {
  /** If it is a user choice write the preference to localStorage (the startup application does not write). */
  persist?: boolean;
}

/** Writes the app theme to `<html data-theme>`; tokens come from CSS. */
export function applyAppTheme(theme: AppTheme, options: ApplyOptions = {}): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.bsTheme = theme;
  // Visual language: Smithy has sprites, Minimal is flat. The CSS knows both languages.
  root.dataset.style = theme.startsWith('smithy') ? 'smithy' : 'minimal';
  if (options.persist === true) writeStored(THEME_STORAGE_KEY, theme);
}

/**
 * Resolves the reading preference and writes the concrete value to `<html data-reading-theme>`.
 * The preference (including `auto`) stays readable in `data-reading-preference`; CSS recognizes only
 * concrete values (tokens.css).
 */
export function applyReadingPreference(
  preference: ReadingThemePreference,
  appTheme: AppTheme,
  options: ApplyOptions = {},
): ReadingTheme {
  const resolved = resolveReadingTheme(appTheme, preference);
  const root = document.documentElement;
  root.dataset.readingPreference = preference;
  root.dataset.readingTheme = resolved;
  root.dataset.bsReadingTheme = resolved;
  if (options.persist === true) writeStored(READING_THEME_STORAGE_KEY, preference);
  return resolved;
}

/** Writes the `--bs-px` variable and the `data-bs-px` diagnostic attribute. */
export function applyPx(): number {
  const root = document.documentElement;
  const px = pxFor(window.devicePixelRatio || 1);
  root.style.setProperty('--bs-px', `${px}px`);
  // Base art pixel: Library shelf derives integer multiples (`data-scale`) from this.
  root.style.setProperty('--bs-px-base', `${px}px`);
  root.dataset.bsPx = String(px);
  return px;
}

/**
 * Watches `devicePixelRatio` changes (window moved to another screen, scale changed)
 * with `matchMedia('(resolution: …dppx)')` and rewrites `--bs-px`
 * (the identity/px.js `watch` pattern). Returns a remove function.
 */
export function watchPx(): () => void {
  let media: MediaQueryList | null = null;
  const onResolutionChange = (): void => install();
  function install(): void {
    if (media !== null) media.removeEventListener('change', onResolutionChange);
    applyPx();
    media = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    media.addEventListener('change', onResolutionChange);
  }
  install();
  return () => {
    if (media !== null) media.removeEventListener('change', onResolutionChange);
  };
}

/** Theme + reading preference + art pixel at startup; called before React. */
export function initTheme(): { theme: AppTheme; readingTheme: ReadingTheme } {
  const theme = initialAppTheme();
  applyAppTheme(theme);
  const readingTheme = applyReadingPreference(initialReadingPreference(), theme);
  watchPx();
  return { theme, readingTheme };
}

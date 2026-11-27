/**
 * i18n core: typed dictionary, instant language change, `Intl` formatters.
 *
 * Rules:
 * - Default language is English; language choice is `?lang=` → localStorage → `en`.
 * - Language change is instant: `<html lang>` is updated, subscribed components
 *   redraw; no reload.
 * - The key set is defined in EN; TR carries the same set completely (`tr.ts`).
 * - Embedded text is forbidden: every visible text comes from the dictionary.
 *
 * There is no dependency on React: `subscribeLanguage` is a thin external-store subscription
 * (the React side binds with `useSyncExternalStore`), so the core runs in Node
 * tests without React.
 */
import { en, type MessageKey } from './en';
import { tr } from './tr';

export type Language = 'en' | 'tr';
export type { MessageKey };

/** Supported languages; the order is the order in the language picker (EN default). */
export const LANGUAGES: readonly Language[] = ['en', 'tr'];

const DICTIONARIES: Record<Language, Record<MessageKey, string>> = { en, tr };
const LANGUAGE_STORAGE_KEY = 'bs.lang';
const DEFAULT_LANGUAGE: Language = 'en';

let currentLanguage: Language = DEFAULT_LANGUAGE;
const listeners = new Set<() => void>();

/** Is the value a supported language? */
export function isLanguage(value: string | null | undefined): value is Language {
  return value === 'en' || value === 'tr';
}

/** Active UI language. */
export function getLanguage(): Language {
  return currentLanguage;
}

function writeDocumentLanguage(language: Language): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.lang = language;
  root.dataset.bsLang = language;
}

/** Changes the language: `<html lang>` + diagnostic attribute + notify subscribers. */
export function setLanguage(language: Language): void {
  const changed = language !== currentLanguage;
  currentLanguage = language;
  writeDocumentLanguage(language);
  if (changed) for (const listener of listeners) listener();
}

/** Listens for language changes; returns a remove function (React `useSyncExternalStore`). */
export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readStoredLanguage(): string | null {
  try {
    return window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function queryLanguage(): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get('lang');
}

/**
 * Startup language: `?lang=tr|en` → localStorage → `en`. Called before React;
 * so the first paint is in the right language.
 */
export function initLanguage(): Language {
  const fromQuery = queryLanguage();
  const fromStorage = readStoredLanguage();
  const language = isLanguage(fromQuery)
    ? fromQuery
    : isLanguage(fromStorage)
      ? fromStorage
      : DEFAULT_LANGUAGE;
  setLanguage(language);
  return language;
}

/** User choice: changes the language and persists the preference (DB settings later). */
export function setLanguagePreference(language: Language): void {
  setLanguage(language);
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Storage is disabled; the language lives only in this session.
  }
}

/** Number format: TR decimal comma, thousands dot; EN the reverse. */
export function formatNumber(value: number): string {
  return new Intl.NumberFormat(currentLanguage).format(value);
}

/** Date format; default short date. The caller can pass `Intl.DateTimeFormatOptions`. */
export function formatDate(
  value: Date | number,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' },
): string {
  return new Intl.DateTimeFormat(currentLanguage, options).format(value);
}

/**
 * Translation: `{name}` placeholders are filled; number parameters are formatted with `Intl`.
 * A missing key is caught at compile time (`MessageKey`), and falls back to
 * English at runtime.
 */
export function t(key: MessageKey, params?: Readonly<Record<string, string | number>>): string {
  const dictionary = DICTIONARIES[currentLanguage];
  let template = dictionary[key] ?? en[key];
  // Plural: if `<key>.one|other` exists it is chosen by `count` (Intl.PluralRules).
  // Turkish also has no multiple forms but the rule is read from the same place.
  if (params !== undefined && typeof params.count === 'number') {
    const category = new Intl.PluralRules(currentLanguage).select(params.count);
    const plural = `${key}.${category}`;
    const candidate =
      (dictionary as Record<string, string>)[plural] ?? (en as Record<string, string>)[plural];
    if (candidate !== undefined) template = candidate;
  }
  if (params === undefined) return template;
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    const value = params[name];
    if (value === undefined) return placeholder;
    return typeof value === 'number' ? formatNumber(value) : value;
  });
}

/**
 * Workshop text keys (the file name is historical: the item shelf was removed). The greeting type and the quote time
 * cluster come from Rust as ids (`booksmith-core::workshop`); here there is only the id -> i18n key mapping.
 * There is no title or item (the user is always "Master"; the TR address is in the text itself, EN has no address).
 * The `art-v2/common/props` and `common/mono` sprite files stay in the repo but are no longer used.
 */

import type { MessageKey } from '../../i18n';

const GREETING_KEYS: Readonly<Record<string, MessageKey>> = {
  welcome: 'wk.greet.welcome',
  morning: 'wk.greet.morning',
  afternoon: 'wk.greet.afternoon',
  evening: 'wk.greet.evening',
  night: 'wk.greet.night',
};

/** Greeting id -> text key; an unknown id falls to "welcome" (a broken payload does not break the page). */
export function greetingKey(id: string): MessageKey {
  return GREETING_KEYS[id] ?? 'wk.greet.welcome';
}

const SPAN_KEYS: Readonly<Record<string, MessageKey>> = {
  week: 'wk.quote.week',
  month: 'wk.quote.month',
  months: 'wk.quote.months',
  year: 'wk.quote.year',
};

export function spanKey(id: string): MessageKey {
  return SPAN_KEYS[id] ?? 'wk.quote.months';
}

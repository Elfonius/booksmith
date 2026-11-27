/**
 * Palette search aliases (`pal.k.*`): synonyms that do not appear in the command's name. The dictionaries of both languages are searched TOGETHER:
 * someone typing "library" in the Turkish UI or "kutuphane" in the English UI also finds the command. Folding is done in search
 * (`search.ts`, `fold()`); here the text is only joined.
 */
import type { MessageKey } from '../../i18n';
import { en } from '../../i18n/en';
import { tr } from '../../i18n/tr';

export function aliases(key: MessageKey): string {
  return `${en[key]} ${tr[key]}`;
}

/**
 * Single definition of the text-layout controls: the View window ("Aa") and Settings >
 * Reading are drawn from the same field/option list; the two surfaces cannot diverge. Labels are i18n keys.
 */
import type { MessageKey } from '../../i18n';
import type { PresetName, TextLayout } from '../../readers/typography';

export interface TypographyFieldOption {
  readonly value: string;
  readonly label: MessageKey;
}

export interface TypographyField {
  readonly field: keyof TextLayout;
  readonly label: MessageKey;
  readonly options: readonly TypographyFieldOption[];
}

export const TYPOGRAPHY_FIELDS: readonly TypographyField[] = [
  {
    field: 'lineSpacing',
    label: 'typo.lines',
    options: [
      { value: 'tight', label: 'typo.lines.tight' },
      { value: 'normal', label: 'typo.lines.normal' },
      { value: 'relaxed', label: 'typo.lines.relaxed' },
    ],
  },
  {
    field: 'measure',
    label: 'typo.measure',
    options: [
      { value: 'narrow', label: 'typo.measure.narrow' },
      { value: 'medium', label: 'typo.measure.medium' },
      { value: 'wide', label: 'typo.measure.wide' },
    ],
  },
  {
    field: 'font',
    label: 'typo.font',
    options: [
      { value: 'book', label: 'typo.font.book' },
      { value: 'serif', label: 'typo.font.serif' },
      { value: 'sans', label: 'typo.font.sans' },
    ],
  },
  {
    field: 'margin',
    label: 'typo.margin',
    options: [
      { value: 'narrow', label: 'typo.margin.narrow' },
      { value: 'medium', label: 'typo.margin.medium' },
      { value: 'wide', label: 'typo.margin.wide' },
    ],
  },
];

export const TYPOGRAPHY_PRESET_OPTIONS: readonly {
  readonly value: PresetName | 'custom';
  readonly label: MessageKey;
}[] = [
  { value: 'comfortable', label: 'typo.preset.comfortable' },
  { value: 'balanced', label: 'typo.preset.balanced' },
  { value: 'compact', label: 'typo.preset.compact' },
  { value: 'custom', label: 'typo.preset.custom' },
];

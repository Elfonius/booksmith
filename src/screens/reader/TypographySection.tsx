/**
 * "Text layout" section in the View window: preset (Comfortable / Balanced / Compact /
 * Custom) + line spacing, column width, typeface and margin. The change applies immediately
 * (Reader redraws and keeps the reading position); the state is in `useTypography`, this component only draws.
 * In PDF and comics (fixed page) the controls are disabled and the reason is written (no control that does not work).
 */
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';

import '../../styles/typography.css';
import { t } from '../../i18n';
import { withField, withPreset, type PresetName, type Typography } from '../../readers/typography';
import { TYPOGRAPHY_FIELDS, TYPOGRAPHY_PRESET_OPTIONS } from './typographyFields';

const HINT_ID = 'bs-rd-typo-hint';
const FONT_HINT_ID = 'bs-rd-typo-font-hint';

/** Radio navigation with arrow keys (same rule as the other groups in the View window). */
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
  const radios = Array.from(
    group.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'),
  );
  const index = radios.indexOf(event.currentTarget as HTMLButtonElement);
  if (index < 0 || radios.length === 0) return;
  event.preventDefault();
  const next = radios[(index + step + radios.length) % radios.length];
  next?.focus();
  next?.click();
}

export interface TypographySectionProps {
  value: Typography;
  /** Is the engine fluid text (TXT/MD/EPUB)? If not, the controls are disabled and the hint says why. */
  supported: boolean;
  /** Does the open book carry its own typeface? When "Book's own" is selected the hint says so. */
  bookTypeface?: boolean;
  onChange: (next: Typography) => void;
}

export function TypographySection({
  value,
  supported,
  bookTypeface = false,
  onChange,
}: TypographySectionProps): ReactNode {
  // In PDF/comics the section is already inactive and `typo.unsupported` gives the reason; the "Book's own" hint appears only in
  // fluid text and only when that option is selected (no control that does not work).
  const showFontHint = supported && value.font === 'book';
  const fontHintKind = bookTypeface ? 'carried' : 'fallback';
  return (
    <section
      className="bs-pgroup bs-rd-typo"
      data-bs-typography=""
      data-bs-typography-supported={supported ? 'true' : 'false'}
    >
      <h3 className="bs-ph">{t('typo.title')}</h3>

      <div className="bs-rd-typo-group" role="radiogroup" aria-label={t('typo.preset')}>
        <span className="bs-rd-look-switchlabel bs-rd-typo-label" aria-hidden="true">
          {t('typo.preset')}
        </span>
        <div className="bs-rd-look-wheel">
          {TYPOGRAPHY_PRESET_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={value.preset === option.value ? 'true' : 'false'}
              aria-describedby={HINT_ID}
              className="bs-chip bs-rd-look-opt"
              data-value={option.value}
              data-bs-typo-preset={option.value}
              disabled={!supported}
              onClick={() => {
                // "Custom" is a state indicator, not a preset: selecting it does not change the layout.
                if (option.value !== 'custom') onChange(withPreset(option.value as PresetName));
              }}
              onKeyDown={moveRadio}
            >
              {t(option.label)}
            </button>
          ))}
        </div>
      </div>

      {TYPOGRAPHY_FIELDS.map((field) => (
        <div
          key={field.field}
          className="bs-rd-typo-group"
          role="radiogroup"
          aria-label={t(field.label)}
        >
          <span className="bs-rd-look-switchlabel bs-rd-typo-label" aria-hidden="true">
            {t(field.label)}
          </span>
          <div className="bs-rd-look-wheel">
            {field.options.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={value[field.field] === option.value ? 'true' : 'false'}
                aria-describedby={field.field === 'font' && showFontHint ? FONT_HINT_ID : HINT_ID}
                className="bs-chip bs-rd-look-opt"
                data-value={option.value}
                data-bs-typo-field={field.field}
                disabled={!supported}
                onClick={() =>
                  onChange(
                    withField(value, field.field, option.value as Typography[typeof field.field]),
                  )
                }
                onKeyDown={moveRadio}
              >
                {t(option.label)}
              </button>
            ))}
          </div>
          {field.field === 'font' && showFontHint ? (
            <p className="bs-pn" id={FONT_HINT_ID} data-bs-typography-font-hint={fontHintKind}>
              {t(bookTypeface ? 'typo.font.book.live' : 'typo.font.book.none')}
            </p>
          ) : null}
        </div>
      ))}

      <p
        className="bs-pn"
        id={HINT_ID}
        data-bs-typography-hint={supported ? 'live' : 'unsupported'}
      >
        {t(supported ? 'typo.hint' : 'typo.unsupported')}
      </p>
    </section>
  );
}

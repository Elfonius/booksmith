/**
 * Shared themed slider: font size and ambience volume use the same
 * component. The track, fill and thumb are drawn only with `--bs-*` tokens;
 * in the four theme variants theme tokens determine the colors.
 *
 * Keyboard: arrow keys step by step, Home/End to the ends, PageUp/PageDown ten steps.
 * The value text (`%`) is visible and also announced via `aria-valuetext`.
 */

import { type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';

import '../../styles/range-slider.css';

export interface RangeSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange(value: number): void;
  formatValue(value: number): string;
  /** Show the value text beside the component (default true). */
  showValue?: boolean;
  disabled?: boolean;
  /** The caller's extra `data-*` markers (e.g. `data-bs-font-slider`). */
  data?: Readonly<Record<string, string>>;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Snaps floating-point residue to the step grid (0.25 + 0.05 → 0.3). */
function snap(value: number, min: number, step: number): number {
  if (!(step > 0)) return value;
  return Number((Math.round((value - min) / step) * step + min).toFixed(10));
}

export function RangeSlider({
  label,
  value,
  min,
  max,
  step,
  onChange,
  formatValue,
  showValue = true,
  disabled = false,
  data,
}: RangeSliderProps): ReactNode {
  const current = clamp(value, min, max);
  const span = max - min;
  const percent = span > 0 ? ((current - min) / span) * 100 : 0;

  const commit = (next: number): void => {
    const bounded = clamp(snap(next, min, step), min, max);
    if (Math.abs(bounded - current) < 1e-9) return;
    onChange(bounded);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (disabled) return;
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        next = current + step;
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        next = current - step;
        break;
      case 'PageUp':
        next = current + step * 10;
        break;
      case 'PageDown':
        next = current - step * 10;
        break;
      case 'Home':
        next = min;
        break;
      case 'End':
        next = max;
        break;
      default:
        return;
    }
    event.preventDefault();
    commit(next);
  };

  return (
    <span className="bs-slider" style={{ '--bs-slider-p': String(percent) } as CSSProperties}>
      <input
        className="bs-slider-input"
        type="range"
        min={min}
        max={max}
        step={step}
        value={current}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={formatValue(current)}
        onChange={(event) => {
          const next = Number.parseFloat(event.target.value);
          if (Number.isFinite(next)) commit(next);
        }}
        onKeyDown={handleKeyDown}
        {...data}
      />
      {showValue ? (
        <span className="bs-slider-value" aria-hidden="true">
          {formatValue(current)}
        </span>
      ) : null}
    </span>
  );
}

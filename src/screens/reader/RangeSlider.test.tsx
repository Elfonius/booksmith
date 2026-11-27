// @vitest-environment jsdom
// Font size and ambience volume use the shared themed slider.
// The track + filled part + prominent thumb are token-based; arrow keys change the value
// step by step and the percent value is written next to the slider.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RangeSlider } from './RangeSlider';

const sliderCss = readFileSync(resolve(process.cwd(), 'src/styles/range-slider.css'), 'utf8');

afterEach(() => {
  cleanup();
});

function renderSlider(overrides: Partial<Parameters<typeof RangeSlider>[0]> = {}) {
  const onChange = vi.fn();
  render(
    <RangeSlider
      label="Text size"
      value={100}
      min={75}
      max={200}
      step={5}
      onChange={onChange}
      formatValue={(value) => `${value}%`}
      {...overrides}
    />,
  );
  return { onChange, slider: screen.getByRole('slider', { name: 'Text size' }) };
}

describe('RangeSlider (K5)', () => {
  it('renders a range control with a visible percentage and aria value text', () => {
    const { slider } = renderSlider();
    expect(slider.getAttribute('type')).toBe('range');
    expect(slider.getAttribute('min')).toBe('75');
    expect(slider.getAttribute('max')).toBe('200');
    expect(slider.getAttribute('step')).toBe('5');
    expect(slider.getAttribute('aria-valuetext')).toBe('100%');
    expect(screen.getByText('100%')).toBeTruthy();
  });

  it('keyboard arrows, Home and End commit bounded steps', () => {
    const { onChange, slider } = renderSlider();
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith(105);
    fireEvent.keyDown(slider, { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith(105);
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith(95);
    fireEvent.keyDown(slider, { key: 'Home' });
    expect(onChange).toHaveBeenLastCalledWith(75);
    fireEvent.keyDown(slider, { key: 'End' });
    expect(onChange).toHaveBeenLastCalledWith(200);
    fireEvent.keyDown(slider, { key: 'PageUp' });
    expect(onChange).toHaveBeenLastCalledWith(150);
    // 100 − 50 falls below the lower bound (75): stays at the bound.
    fireEvent.keyDown(slider, { key: 'PageDown' });
    expect(onChange).toHaveBeenLastCalledWith(75);
  });

  it('can hide the inline value and stays token-only in all themes', () => {
    const { slider } = renderSlider({ showValue: false });
    expect(slider.closest('.bs-slider')?.textContent).toBe('');
    // The four themes come through tokens: no fixed color/px/duration.
    expect(sliderCss).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(sliderCss).not.toMatch(/\b\d+px\b/);
    expect(sliderCss).not.toMatch(/\b\d+m?s\b/);
    expect(sliderCss).toMatch(/var\(--bs-color-progress-mid\)/);
    expect(sliderCss).toMatch(/var\(--bs-color-accent\)/);
    expect(sliderCss).toMatch(/var\(--bs-slider-p/);
  });
});

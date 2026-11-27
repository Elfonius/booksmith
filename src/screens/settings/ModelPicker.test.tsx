// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ModelPicker } from './ModelPicker';

afterEach(cleanup);

function Harness({
  models,
  initial = '',
  onChange,
}: {
  models: readonly string[];
  initial?: string;
  onChange: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <ModelPicker
      id="model"
      label="Model"
      ariaLabel="Model"
      value={value}
      models={models}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
    />
  );
}

function setup(models: readonly string[], initial = '') {
  const onChange = vi.fn();
  render(<Harness models={models} initial={initial} onChange={onChange} />);
  return { onChange, input: screen.getByRole('combobox', { name: 'Model' }) };
}

describe('ModelPicker', () => {
  it('is a combobox that opens a listbox and filters by typing', () => {
    const { input } = setup(['deepseek-v4-pro', 'kimi-k3', 'glm-5.2']);
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.getAttribute('aria-autocomplete')).toBe('list');

    fireEvent.focus(input);
    expect(input.getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByRole('listbox', { name: 'Model' });
    expect(within(list).getAllByRole('option')).toHaveLength(3);

    fireEvent.change(input, { target: { value: 'kimi' } });
    expect(
      within(list)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['kimi-k3']);
  });

  it('filters with the shared fold() (Turkish İ/I/ı, no ad-hoc lowercasing)', () => {
    const { input } = setup(['İstanbul-model', 'Işık-model', 'kimi-k3']);
    fireEvent.focus(input);
    const options = () =>
      within(screen.getByRole('listbox', { name: 'Model' }))
        .queryAllByRole('option')
        .map((option) => option.textContent);

    fireEvent.change(input, { target: { value: 'ISIK' } });
    expect(options()).toEqual(['Işık-model']);

    fireEvent.change(input, { target: { value: 'istanbul' } });
    expect(options()).toEqual(['İstanbul-model']);
  });

  it('selects with the keyboard and reports the chosen model', () => {
    const { input, onChange } = setup(['deepseek-v4-pro', 'kimi-k3']);
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.getAttribute('aria-activedescendant')).toBe('model-option-1');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('kimi-k3');
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps free text when no list is available', () => {
    const { input, onChange } = setup([]);
    fireEvent.focus(input);
    expect(screen.queryByRole('option')).toBeNull();
    fireEvent.change(input, { target: { value: 'my-own-model' } });
    expect(onChange).toHaveBeenCalledWith('my-own-model');
  });

  it('keeps a free-text model that is not in the fetched list', () => {
    const { input, onChange } = setup(['deepseek-v4-pro']);
    fireEvent.change(input, { target: { value: 'not-listed' } });
    expect(onChange).toHaveBeenCalledWith('not-listed');
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('closes with Escape and selects by click', () => {
    const { input, onChange } = setup(['kimi-k3']);
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.getAttribute('aria-expanded')).toBe('false');
    fireEvent.focus(input);
    fireEvent.mouseDown(screen.getByRole('option', { name: 'kimi-k3' }));
    expect(onChange).toHaveBeenCalledWith('kimi-k3');
  });
});

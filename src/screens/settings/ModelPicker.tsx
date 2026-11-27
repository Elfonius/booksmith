import { useMemo, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';

import { fold } from '../../readers/pdf/fold';

/**
 * Searchable model picker (ARIA combobox + listbox).
 *
 * The text field carries both a free model name and the search query: if the list cannot be fetched (empty)
 * only the text remains; if there is a list it filters as you type, arrow keys navigate, Enter selects.
 * The selection is passed up only via `onChange`; it makes no network call.
 */
export interface ModelPickerProps {
  id: string;
  label: string;
  /** Accessible name if there is no visible `<label>` (e.g. component test). */
  ariaLabel?: string;
  /** Accessible name of the list box (does not collide with the input's name). */
  listLabel?: string;
  placeholder?: string;
  value: string;
  models: readonly string[];
  onChange: (value: string) => void;
  onFetch?: () => void;
  fetchLabel?: string;
  fetchBusyLabel?: string;
  fetchBusy?: boolean;
  fetchDisabled?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  describedBy?: string;
  disabled?: boolean;
  /** Status/description line under the list (e.g. "3 models loaded"). */
  status?: ReactNode;
}

export function ModelPicker({
  id,
  label,
  ariaLabel,
  listLabel,
  placeholder,
  value,
  models,
  onChange,
  onFetch,
  fetchLabel,
  fetchBusyLabel,
  fetchBusy = false,
  fetchDisabled = false,
  inputRef,
  describedBy,
  disabled = false,
  status,
}: ModelPickerProps): ReactNode {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [typed, setTyped] = useState(false);
  const listId = `${id}-list`;
  const optionId = (index: number): string => `${id}-option-${index}`;

  const query = fold(value.trim());
  const filtered = useMemo(() => {
    if (models.length === 0) return [];
    if (!typed || query === '') return [...models];
    return models.filter((model) => fold(model).includes(query));
  }, [models, query, typed]);

  const openList = (): void => {
    if (models.length === 0) return;
    setTyped(false);
    setOpen(true);
    setActive(-1);
  };

  const choose = (model: string): void => {
    onChange(model);
    setTyped(false);
    setOpen(false);
    setActive(-1);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (models.length === 0) return;
      event.preventDefault();
      if (!open) {
        setOpen(true);
        setActive(event.key === 'ArrowDown' ? 0 : filtered.length - 1);
        return;
      }
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((current) => {
        const start = current < 0 ? (step > 0 ? -1 : 0) : current;
        return (start + step + filtered.length) % filtered.length;
      });
      return;
    }
    if (event.key === 'Enter' && open && active >= 0) {
      const model = filtered[active];
      if (model !== undefined) {
        event.preventDefault();
        choose(model);
      }
      return;
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
      setActive(-1);
      return;
    }
    if (event.key === 'Home' && open) {
      event.preventDefault();
      setActive(filtered.length === 0 ? -1 : 0);
      return;
    }
    if (event.key === 'End' && open) {
      event.preventDefault();
      setActive(filtered.length === 0 ? -1 : filtered.length - 1);
      return;
    }
    if (event.key === 'Tab') setOpen(false);
  };

  const activeOption = open && active >= 0 ? filtered[active] : undefined;

  return (
    <div className="bs-se-modelpicker">
      <div className="bs-se-modelrow">
        <input
          ref={inputRef}
          id={id}
          className="bs-se-input"
          type="text"
          role="combobox"
          aria-label={ariaLabel}
          aria-autocomplete="list"
          aria-expanded={open ? 'true' : 'false'}
          aria-controls={listId}
          aria-activedescendant={activeOption === undefined ? undefined : optionId(active)}
          aria-describedby={describedBy}
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={placeholder ?? label}
          disabled={disabled}
          onFocus={openList}
          onClick={openList}
          onBlur={() => setOpen(false)}
          onChange={(event) => {
            onChange(event.target.value);
            setTyped(true);
            setOpen(true);
            setActive(-1);
          }}
          onKeyDown={onKeyDown}
        />
        {onFetch === undefined || fetchLabel === undefined ? null : (
          <button
            type="button"
            className="bs-btn bs-btn-plate bs-se-modelfetch"
            disabled={disabled || fetchDisabled || fetchBusy}
            onClick={onFetch}
          >
            {fetchBusy ? (fetchBusyLabel ?? fetchLabel) : fetchLabel}
          </button>
        )}
      </div>
      {open && filtered.length > 0 ? (
        <ul id={listId} className="bs-se-modellist" role="listbox" aria-label={listLabel ?? label}>
          {filtered.map((model, index) => (
            <li
              key={model}
              id={optionId(index)}
              role="option"
              aria-selected={model === value ? 'true' : 'false'}
              data-active={index === active ? 'true' : 'false'}
              onMouseDown={(event) => {
                event.preventDefault();
                choose(model);
              }}
            >
              {model}
            </li>
          ))}
        </ul>
      ) : (
        <ul id={listId} role="listbox" aria-label={listLabel ?? label} hidden />
      )}
      {status === undefined ? null : <div className="bs-se-modelstatus">{status}</div>}
    </div>
  );
}

/**
 * Series strip and series dialogs: while a series is open, on top of the library the name + "M of N volumes read" + rename;
 * the "Series…" dialog in the card menu (name, volume number, "Remove from series", "Group automatically") and "fix series name".
 * It changes only BookSmith's grouping; the book file is never changed. Validation is in Rust (`book_series_set`,
 * `series_rename`); here only an empty name / bad volume is flagged quickly and a server error is shown with a clear text.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';

import { formatNumber, t } from '../../i18n';
import { Icon } from '../../shell/icons';
import { Dialog } from '../../shell/ui';
import type { SeriesChoice } from './useSeries';

export interface SeriesStripProps {
  name: string;
  read: number;
  total: number;
  onBack: () => void;
  onRename: () => void;
}

export function SeriesStrip({ name, read, total, onBack, onRename }: SeriesStripProps): ReactNode {
  return (
    <div
      className="bs-lib-strip bs-plate"
      role="region"
      aria-label={t('series.strip.label', { name })}
      data-bs-series-strip=""
    >
      <button type="button" className="bs-btn bs-btn-plate bs-lib-strip-back" onClick={onBack}>
        <Icon name="arrowl" />
        <span>{t('series.strip.back')}</span>
      </button>
      <div className="bs-lib-strip-t">
        <h2 className="bs-lib-strip-name">{name}</h2>
        <p className="bs-lib-strip-sub">
          {t('series.strip.sub', { read: formatNumber(read), total: formatNumber(total) })}
        </p>
      </div>
      <div className="bs-lib-strip-a">
        <button type="button" className="bs-btn bs-btn-plate" onClick={onRename}>
          {t('series.strip.rename')}
        </button>
      </div>
    </div>
  );
}

/** A single-field dialog with a name field (rename the series). */
export function RenameSeriesDialog({
  name,
  onSave,
  onClose,
}: {
  name: string;
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}): ReactNode {
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const submit = async (): Promise<void> => {
    if (busyRef.current) return;
    if (value.trim() === '') {
      setError(t('series.err.name'));
      inputRef.current?.focus();
      return;
    }
    busyRef.current = true;
    setError(null);
    try {
      await onSave(value);
      onClose();
    } catch {
      busyRef.current = false;
      setError(t('series.err.save'));
    }
  };

  return (
    <Dialog
      title={t('series.rename.title')}
      onClose={() => {
        if (!busyRef.current) onClose();
      }}
      actions={[
        { label: t('ui.cancel') },
        {
          label: t('series.rename.save'),
          primary: true,
          keepOpen: true,
          onClick: () => void submit(),
        },
      ]}
      body={
        <div className="bs-col-form">
          <label className="bs-col-label">
            <span>{t('series.rename.label')}</span>
            <input
              ref={inputRef}
              className="bs-col-input"
              type="text"
              maxLength={200}
              value={value}
              aria-invalid={error === null ? undefined : true}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
          </label>
          <p className="bs-col-hint">{t('series.rename.hint')}</p>
          {error === null ? null : (
            <p className="bs-col-error" role="alert">
              {error}
            </p>
          )}
        </div>
      }
    />
  );
}

export interface SeriesDialogProps {
  /** The book's current series (`null` if none). */
  current: { name: string; volume: string | null } | null;
  onChoose: (choice: SeriesChoice) => Promise<void>;
  onClose: () => void;
}

/** "Series…" in the card menu: put the book in a series, give a volume number or remove it from the series. */
export function SeriesDialog({ current, onChoose, onClose }: SeriesDialogProps): ReactNode {
  const [name, setName] = useState(current?.name ?? '');
  const [volume, setVolume] = useState(current?.volume ?? '');
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const volumeRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameRef.current?.focus();
    nameRef.current?.select();
  }, []);

  const run = async (choice: SeriesChoice): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(null);
    try {
      await onChoose(choice);
      onClose();
    } catch {
      busyRef.current = false;
      setError(t('series.err.save'));
    }
  };

  const save = (): void => {
    if (name.trim() === '') {
      setError(t('series.err.name'));
      nameRef.current?.focus();
      return;
    }
    const trimmed = volume.trim();
    if (trimmed !== '' && !/^\d+(\.\d+)?$/.test(trimmed)) {
      setError(t('series.err.vol'));
      volumeRef.current?.focus();
      return;
    }
    void run({ mode: 'name', name, volume: trimmed === '' ? null : trimmed });
  };

  return (
    <Dialog
      title={t('series.dlg.title')}
      onClose={() => {
        if (!busyRef.current) onClose();
      }}
      actions={[
        { label: t('ui.cancel') },
        ...(current === null
          ? []
          : [
              {
                label: t('series.dlg.remove'),
                keepOpen: true,
                onClick: () => void run({ mode: 'off' }),
              },
            ]),
        // Always present: a book "removed from the series" does not appear in the group, this button is the way back.
        { label: t('series.dlg.auto'), keepOpen: true, onClick: () => void run({ mode: 'auto' }) },
        { label: t('series.dlg.save'), primary: true, keepOpen: true, onClick: save },
      ]}
      body={
        <div className="bs-col-form">
          <label className="bs-col-label">
            <span>{t('series.dlg.name')}</span>
            <input
              ref={nameRef}
              className="bs-col-input"
              type="text"
              maxLength={200}
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  save();
                }
              }}
            />
          </label>
          <label className="bs-col-label">
            <span>{t('series.dlg.vol')}</span>
            <input
              ref={volumeRef}
              className="bs-col-input"
              type="text"
              inputMode="decimal"
              maxLength={8}
              value={volume}
              onChange={(event) => setVolume(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  save();
                }
              }}
            />
          </label>
          <p className="bs-col-hint">{t('series.dlg.hint')}</p>
          {error === null ? null : (
            <p className="bs-col-error" role="alert">
              {error}
            </p>
          )}
        </div>
      }
    />
  );
}

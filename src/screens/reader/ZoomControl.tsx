/**
 * The single percentage control of the reader toolbar.
 *
 * The `−` / `+` buttons were removed; keyboard shortcuts and Ctrl+wheel remain
 * as they are. The visible label in fit mode is the mode name ("Fit width"/"Fit page");
 * if the user picked a percentage or zoomed freely, a rounded percentage referenced to
 * **actual size** is written (100% = 72 dpi PDF points → 96 dpi CSS
 * pixels). The internal multiplier stays fit-based; the conversion is done with `useZoom` helpers
 * only at display/selection time.
 *
 * The list order is a contract: Fit width, Fit page, 50, 75, 100, 125, 150, 200,
 * 300, 400. The percentage row's value is the label itself; so a free
 * percentage (e.g. 137%) is written correctly on the trigger even if it does not match in the list. The label
 * logic is shared with the View window (`zoomLabel`).
 */

import type { ReactNode } from 'react';

import { t } from '../../i18n';
import { ThemedSelect, type SelectOption } from '../../shell/Select';
import { ZOOM_PERCENT_PRESETS, zoomFromPercent, zoomLabel, type ZoomApi } from './useZoom';

export interface ZoomControlProps {
  zoom: ZoomApi;
}

export function ZoomControl({ zoom }: ZoomControlProps): ReactNode {
  const fitWidthLabel = t('reader.zoom.fitWidth');
  const fitPageLabel = t('reader.zoom.fit');
  const value = zoomLabel(zoom);
  const options: SelectOption<string>[] = [
    { value: fitWidthLabel, label: fitWidthLabel },
    { value: fitPageLabel, label: fitPageLabel },
    ...ZOOM_PERCENT_PRESETS.map((percent) => {
      const label = t('reader.zoom.percent', { percent });
      return { value: label, label };
    }),
  ];

  return (
    <div className="bs-rd-zoom" data-bs-zoom="">
      <ThemedSelect
        id="bs-rd-zoom-preset"
        label={t('reader.zoom.label')}
        value={value}
        options={options}
        onChange={(choice) => {
          if (choice === fitPageLabel) {
            zoom.fitPage();
            return;
          }
          if (choice === fitWidthLabel) {
            zoom.fitWidth();
            return;
          }
          const percent = ZOOM_PERCENT_PRESETS.find(
            (value) => t('reader.zoom.percent', { percent: value }) === choice,
          );
          if (percent !== undefined) zoom.setZoom(zoomFromPercent(percent, zoom.fitPageScale));
        }}
      />
    </div>
  );
}

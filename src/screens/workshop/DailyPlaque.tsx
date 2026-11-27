/**
 * Plaque of the day: at the day's first open, a single-line, dismissible thin plaque above the library.
 * "Welcome to your workshop." (NO title address: the title is only on the Workshop screen) + "Visit the Workshop". It is not a notification: no modal, it steals no focus, no `aria-live`;
 * when dismissed or when the user goes to the Workshop it does not appear again that day (`workshop.greeted_on`, Rust). If workshop life is off
 * (or the payload is not ready) it is not drawn at all.
 */

import type { ReactNode } from 'react';

import { t } from '../../i18n';
import { ThemedIcon, Icon } from '../../shell/icons';
import type { Navigate } from '../../shell/types';
import { useLanguage } from './hooks';
import type { WorkshopHandle } from './useWorkshop';
import '../../styles/workshop.css';

export function DailyPlaque({
  handle,
  navigate,
  mock,
}: {
  /** The library's single `useWorkshopState(ipc, false)` call (the plaque and the seals share the same payload). */
  handle: WorkshopHandle;
  navigate: Navigate;
  mock: boolean;
}): ReactNode {
  useLanguage();
  const { load, dismissGreeting } = handle;
  if (load.status !== 'ready' || !load.state.enabled || !load.state.first_open_today) return null;
  return (
    <aside className="bs-wk-today bs-plate" aria-label={t('wk.title')}>
      <ThemedIcon name="workshop" />
      <p className="bs-wk-today-t">{t('wk.today.welcome')}</p>
      <button
        type="button"
        className="bs-btn bs-btn-plate bs-wk-today-go"
        onClick={() => navigate('workshop', { mock: mock ? '1' : null })}
      >
        {t('wk.today.go')}
      </button>
      <button
        type="button"
        className="bs-wk-today-x"
        aria-label={t('wk.today.close')}
        title={t('wk.today.close')}
        onClick={() => void dismissGreeting()}
      >
        <Icon name="x" />
      </button>
    </aside>
  );
}

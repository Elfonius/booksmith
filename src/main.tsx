import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { initLanguage } from './i18n';
import './styles/app.css';
import { initAnimations } from './shell/animations';
import { initTheme } from './styles/theme';

/*
 * Startup order: language and theme are written **before** React; so the first paint
 * is done with the right theme, reading surface and `<html lang>` ("no flash of
 * the wrong theme"; language change is instant). `initTheme` also writes
 * `--bs-px = round(2·dpr)/dpr` and watches for `devicePixelRatio` changes.
 *
 * No inline style/script: the CSP `style-src 'self'` and `script-src 'self'` are preserved.
 */
initTheme();
initLanguage();
initAnimations();

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('BookSmith root element is missing');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

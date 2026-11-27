/**
 * App shell: a hanging-sign left menu, top bar, body, right column,
 * overlay layer, screen-reader announcement and a skip-to-content link.
 *
 * The prototype `app.js buildShell()` + `app.css` are adapted exactly. Screens give content to the top
 * bar, the right column and the sidebar via portals (`slots.tsx`);
 * the `data-layout` / `data-height` tiers are written by `layout.ts`.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { t, type Language } from '../i18n';
import type { AppTheme, ReadingThemePreference } from '../styles/theme';
import { IconSprite } from './icons';
import { applyLayoutTiers } from './layout';
import { Sidebar } from './Sidebar';
import { SlotProvider, useSlotTargets } from './slots';
import { TopBar } from './TopBar';
import type { Navigate, ViewName } from './types';
import { ToastProvider } from './ui';

export interface AppShellProps {
  view: ViewName;
  navigate: Navigate;
  theme: AppTheme;
  language: Language;
  reading: ReadingThemePreference;
  onTheme: (theme: AppTheme) => void;
  onLanguage: (language: Language) => void;
  onReading: (reading: ReadingThemePreference) => void;
  live: string;
  children: ReactNode;
}

/** The inner component that writes the layout tiers according to the window size. */
function ShellFrame(props: AppShellProps): ReactNode {
  const { setTopbar, setAside } = useSlotTargets();
  // Prototype `chrome:'bare'`: no left menu in the reader, the page is full width.
  const bare = props.view === 'reader';
  const mainRef = useRef<HTMLElement>(null);
  const [ready, setReady] = useState(false);

  useLayoutEffect(() => {
    applyLayoutTiers();
    document.documentElement.dataset.chrome = bare ? 'bare' : 'full';
    setReady(true);
  }, [bare]);

  useEffect(() => {
    const onResize = (): void => applyLayoutTiers();
    window.addEventListener('resize', onResize);
    void document.fonts?.ready.then(onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const skip = useCallback(() => {
    mainRef.current?.focus();
  }, []);

  return (
    <>
      <IconSprite />
      <a
        className="bs-skip"
        href="#bs-main"
        onClick={(event) => {
          event.preventDefault();
          skip();
        }}
      >
        {t('shell.skip')}
      </a>

      <div className="bs-app" id="bs-app">
        {bare ? null : (
          <Sidebar
            view={props.view}
            navigate={props.navigate}
            theme={props.theme}
            language={props.language}
            reading={props.reading}
            onTheme={props.onTheme}
            onLanguage={props.onLanguage}
            onReading={props.onReading}
          />
        )}

        <main
          ref={mainRef}
          className="bs-main"
          id="bs-main"
          tabIndex={-1}
          aria-label={t('shell.content')}
        >
          <TopBar onRef={setTopbar} />
          <div className="bs-body">{ready ? props.children : null}</div>
        </main>

        <aside className="bs-aside" ref={setAside} />
      </div>

      <div className="bs-layer" id="bs-layer" />
      <div className="bs-live" aria-live="polite" aria-atomic="true">
        {props.live}
      </div>
    </>
  );
}

export function AppShell(props: AppShellProps): ReactNode {
  return (
    <SlotProvider>
      <ToastProvider>
        <ShellFrame {...props} />
      </ToastProvider>
    </SlotProvider>
  );
}

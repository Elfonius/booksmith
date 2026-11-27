/**
 * First-launch welcome: a single-screen, dismissible, three-step warm welcome.
 *
 *   1. "Welcome to your workshop" + winter scene (Smithy) / plain welcome (Minimal),
 *   2. theme (4 thumbnails) + language: Personalize panel's `RadioGroup` component is reused; the selection
 *      applies instantly,
 *   3. "Bring your first book": Add book button + drag-and-drop hint.
 *
 * Rules: opens only when the book count is 0 AND `onboarding.done` is missing (`firstRun.ts`); Skip on every step;
 * Esc = skip; finish/skip writes `onboarding.done` (it does not appear again). Settings > About and the command palette
 * show the tour again (`SHOW_ONBOARDING_EVENT`). Keyboard: navigate with Tab, focus moves to the step heading. `prefers-reduced-motion`
 * and `data-animations=off` stop the scene motion (WinterDiorama). There is no reading/network; nothing is
 * added automatically.
 *
 * Presentation layer: while `dialog[open]` is open the Ctrl+K palette does not open; the Library hint strip and plaque of the day are
 * not drawn until the welcome finishes anyway (the library is empty). Priority: welcome > hint > plaque.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { LANGUAGES, formatNumber, t, type Language, type MessageKey } from '../../i18n';
import { EVENTS, type Ipc } from '../../ipc';
import type { DroppedImport } from '../../ipc/generated/DroppedImport';
import { SUPPORTED_FORMATS, formatList } from '../../screens/libraryData';
import { useLanguage, useStyleKind } from '../../screens/workshop/hooks';
import { APP_THEMES, type AppTheme } from '../../styles/theme';
import '../../styles/onboarding.css';
import { requestAddFolderFrom } from '../../screens/roots/events';
import { SHOW_ONBOARDING_EVENT, requestAddBook } from '../appEvents';
import { trapTab } from '../focusTrap';
import { Icon, ThemedIcon } from '../icons';
import { APP_THEME_LABEL, RadioGroup, ThemeThumb } from '../Personalize';
import { useToast } from '../ui';
import type { Navigate, ViewName } from '../types';
import { WinterDiorama, useDevicePixelRatio } from '../WinterScene';
import { SCENE_H, SCENE_W } from '../winterGeometry';
import { detectFirstRun, markOnboardingDone } from './firstRun';

export type OnboardingStep = 1 | 2 | 3;
const STEPS: readonly OnboardingStep[] = [1, 2, 3];

/** Step texts in an explicit table (no dynamic keys: dead-key scan and typed i18n). */
const STEP_LABEL: Readonly<Record<OnboardingStep, MessageKey>> = {
  1: 'onb.step.1',
  2: 'onb.step.2',
  3: 'onb.step.3',
};
const STEP_HEADING: Readonly<Record<OnboardingStep, MessageKey>> = {
  1: 'onb.s1.h',
  2: 'onb.s2.h',
  3: 'onb.s3.h',
};
const STEP_BODY: Readonly<Record<OnboardingStep, MessageKey>> = {
  1: 'onb.s1.p',
  2: 'onb.s2.p',
  3: 'onb.s3.p',
};

/** At most this height (CSS px) for the welcome scene: in a short window the scene is not drawn at all. */
const SCENE_MAX_HEIGHT = 190;
const SCENE_MIN_VIEWPORT = 540;
/** Edge thickness of the wood+iron frame (art pixels): a 408x280 frame wraps the 384x256 scene. */
const FRAME_BORDER = 12;
const FRAME_W = SCENE_W + FRAME_BORDER * 2;
const FRAME_H = SCENE_H + FRAME_BORDER * 2;
/** Delays (ms) after a drop at which whether the book was added is checked: Library does the add itself. */
const DROP_CHECK_DELAYS: readonly number[] = [800, 2500];

function queryParam(name: string): string | null {
  return new URLSearchParams(window.location.search).get(name);
}

export interface OnboardingDialogProps {
  step: OnboardingStep;
  onStep: (step: OnboardingStep) => void;
  theme: AppTheme;
  language: Language;
  onTheme: (theme: AppTheme) => void;
  onLanguage: (language: Language) => void;
  /** Skip or finish: persistence is the caller's. */
  onFinish: (skipped: boolean) => void;
  /** "Add book": the welcome closes and Library opens the file picker. */
  onAddBook: () => void;
  /** "Pick folder": Library opens the folder picker, shows the summary, adds on confirm. */
  onAddFolder: () => void;
}

function Scene(): ReactNode {
  const dpr = useDevicePixelRatio();
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [roomy, setRoomy] = useState(() => window.innerHeight >= SCENE_MIN_VIEWPORT);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box === null) return undefined;
    // The dialog opens with `showModal` in the parent's layout effect: the first measurement can be 0; size is tracked afterward.
    const measure = (): void => {
      setWidth(box.clientWidth);
      setRoomy(window.innerHeight >= SCENE_MIN_VIEWPORT);
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(box);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, []);
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const byWidth = Math.floor((Math.max(width, 0) * ratio) / FRAME_W);
  const byHeight = Math.floor((SCENE_MAX_HEIGHT * ratio) / FRAME_H);
  const k = Math.max(1, Math.min(byWidth, byHeight));
  const unit = k / ratio;
  return (
    <div className="bs-onb-scene" ref={boxRef}>
      {roomy && width > 0 ? (
        <div className="bs-onb-frame" style={{ '--bs-onb-u': `${unit}px` } as CSSProperties}>
          <WinterDiorama empty hidden={false} label={t('onb.s1.scene')} unit={unit} />
        </div>
      ) : null}
    </div>
  );
}

export function OnboardingDialog({
  step,
  onStep,
  theme,
  language,
  onTheme,
  onLanguage,
  onFinish,
  onAddBook,
  onAddFolder,
}: OnboardingDialogProps): ReactNode {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const smithy = useStyleKind() === 'smithy';
  const uiLanguage = useLanguage();
  const lab = (text: string): string => (smithy ? text.toLocaleUpperCase(uiLanguage) : text);

  useLayoutEffect(() => {
    const previous = document.activeElement;
    returnFocusRef.current =
      previous instanceof HTMLElement && previous !== document.body ? previous : null;
    const node = dialogRef.current;
    if (node !== null && !node.open) {
      if (typeof node.showModal === 'function') node.showModal();
      else node.setAttribute('open', '');
    }
    return () => {
      const target = returnFocusRef.current;
      const current = document.activeElement;
      if (
        target !== null &&
        target.isConnected &&
        (current === null || current === document.body || current.closest('dialog') !== null)
      ) {
        target.focus();
      }
    };
  }, []);

  // Focus management: on every step the heading takes focus (the screen reader reads the step; Tab goes to the first control).
  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const formats = formatList(SUPPORTED_FORMATS, language);
  const titleId = 'bs-onb-title';

  return createPortal(
    <dialog
      ref={dialogRef}
      className="bs-dialog bs-panel bs-onb"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-bs-onboarding=""
      data-step={step}
      onKeyDown={(event) => {
        if (event.key === 'Tab') trapTab(event, event.currentTarget);
        // Esc = skip (reversible: shown again from About).
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onFinish(true);
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        onFinish(true);
      }}
    >
      <div className="bs-dlg-in bs-stitcher bs-onb-in">
        <div className="bs-onb-body">
          <ol className="bs-onb-steps" aria-label={t('onb.progress', { n: step })}>
            {STEPS.map((n) => (
              <li
                key={n}
                className="bs-onb-step"
                aria-current={n === step ? 'step' : undefined}
                data-done={n < step ? '1' : undefined}
              >
                <span className="bs-onb-sn" aria-hidden="true">
                  {n < step ? <Icon name="check" /> : formatNumber(n)}
                </span>
                <span className="bs-onb-sl">{t(STEP_LABEL[n])}</span>
              </li>
            ))}
          </ol>

          {step === 1 ? (
            smithy ? (
              <Scene />
            ) : (
              <div className="bs-onb-mark" aria-hidden="true">
                <span className="bs-se-logo">
                  <Icon name="spark" />
                </span>
              </div>
            )
          ) : null}

          <h2 className="bs-onb-h" id={titleId} tabIndex={-1} ref={headingRef}>
            {t(STEP_HEADING[step])}
          </h2>
          <p className="bs-onb-p">{t(STEP_BODY[step], { formats })}</p>

          {step === 2 ? (
            <div className="bs-pers-panel bs-onb-pick">
              <RadioGroup
                title={lab(t('pers.theme'))}
                name="onb-theme"
                kind="themes"
                value={theme}
                options={APP_THEMES.map((value) => ({
                  value,
                  label: t(APP_THEME_LABEL[value]),
                  preview: <ThemeThumb value={value} />,
                }))}
                onSelect={(value) => {
                  if (APP_THEMES.includes(value as AppTheme)) onTheme(value as AppTheme);
                }}
              />
              <RadioGroup
                title={lab(t('pers.language'))}
                name="onb-lang"
                kind="chips"
                value={language}
                options={LANGUAGES.map((value) => ({
                  value,
                  label: t(value === 'en' ? 'lang.en' : 'lang.tr'),
                  lang: value,
                }))}
                onSelect={(value) => {
                  if (value === 'en' || value === 'tr') onLanguage(value);
                }}
              />
            </div>
          ) : null}

          {step === 3 ? (
            <div className="bs-onb-add">
              <div className="bs-onb-add-btns">
                <button type="button" className="bs-btn bs-btn-primary" onClick={onAddBook}>
                  <ThemedIcon name="plus" />
                  {t('onb.add')}
                </button>
                <button type="button" className="bs-btn bs-btn-plate" onClick={onAddFolder}>
                  {t('onb.folder')}
                </button>
              </div>
              <p className="bs-pn">{t('onb.s3.folder')}</p>
              <p className="bs-onb-drop">
                <Icon name="shelf" />
                <span>{t('onb.s3.drop')}</span>
              </p>
            </div>
          ) : null}

          <p className="bs-onb-priv">{t('onb.privacy')}</p>
        </div>

        <div className="bs-onb-acts">
          <span className="bs-onb-acts-l">
            <button
              type="button"
              className={`bs-btn ${smithy ? 'bs-btn-plate' : 'bs-btn-quiet'} bs-onb-skip`}
              onClick={() => onFinish(true)}
            >
              {t('onb.skip')}
            </button>
            {step === 3 ? (
              <button
                type="button"
                className={`bs-btn ${smithy ? 'bs-btn-plate' : 'bs-btn-quiet'}`}
                onClick={() => onStep((step - 1) as OnboardingStep)}
              >
                {t('onb.back')}
              </button>
            ) : null}
          </span>
          {step < 3 ? (
            <span className="bs-onb-acts-r">
              {step > 1 ? (
                <button
                  type="button"
                  className={`bs-btn ${smithy ? 'bs-btn-plate' : 'bs-btn-quiet'}`}
                  onClick={() => onStep((step - 1) as OnboardingStep)}
                >
                  {t('onb.back')}
                </button>
              ) : null}
              <button
                type="button"
                className="bs-btn bs-btn-primary"
                onClick={() => onStep((step + 1) as OnboardingStep)}
              >
                {t('onb.next')}
              </button>
            </span>
          ) : null}
        </div>
      </div>
    </dialog>,
    document.getElementById('bs-layer') ?? document.body,
  );
}

export interface OnboardingHostProps {
  ipc: Ipc;
  mock: boolean;
  view: ViewName;
  navigate: Navigate;
  theme: AppTheme;
  language: Language;
  onTheme: (theme: AppTheme) => void;
  onLanguage: (language: Language) => void;
}

/**
 * The root component that runs the welcome (inside App, under `ToastProvider`). The open decision is `detectFirstRun`;
 * in design preview (`?mock=1`) it opens only with `?onboarding=1` (+ `&step=N`).
 */
export function OnboardingHost({
  ipc,
  mock,
  view,
  navigate,
  theme,
  language,
  onTheme,
  onLanguage,
}: OnboardingHostProps): ReactNode {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<OnboardingStep>(1);
  const latest = useRef({ ipc, mock, view, navigate, toast });
  latest.current = { ipc, mock, view, navigate, toast };
  const openRef = useRef(false);
  openRef.current = open;

  const show = useCallback((first: OnboardingStep): void => {
    setStep(first);
    setOpen(true);
  }, []);

  // Open decision (once).
  useEffect(() => {
    let active = true;
    if (mock) {
      if (queryParam('onboarding') === '1') {
        const requested = Number(queryParam('step'));
        show(requested === 2 || requested === 3 ? requested : 1);
      }
      return undefined;
    }
    void detectFirstRun(ipc).then((decision) => {
      if (active && decision === 'show') show(1);
    });
    return () => {
      active = false;
    };
  }, [ipc, mock, show]);

  // Show again (About, palette).
  useEffect(() => {
    const onShow = (): void => show(1);
    window.addEventListener(SHOW_ONBOARDING_EVENT, onShow);
    return () => window.removeEventListener(SHOW_ONBOARDING_EVENT, onShow);
  }, [show]);

  const finish = useCallback((skipped: boolean): void => {
    setOpen(false);
    const now = latest.current;
    if (!now.mock) void markOnboardingDone(now.ipc);
    if (skipped) now.toast(t('onb.skipped'));
  }, []);

  const addBook = useCallback((): void => {
    const now = latest.current;
    setOpen(false);
    if (!now.mock) void markOnboardingDone(now.ipc);
    // After the dialog is gone: Library opens the file picker.
    window.setTimeout(() => requestAddBook(now.view, now.navigate), 0);
  }, []);

  const addFolder = useCallback((): void => {
    const now = latest.current;
    setOpen(false);
    if (!now.mock) void markOnboardingDone(now.ipc);
    // After the dialog is gone: Library opens the folder picker (via `?addFolder=1` if on another screen).
    window.setTimeout(() => requestAddFolderFrom(now.view, now.navigate), 0);
  }, []);

  // A file dropped at the third step: Library adds it with its own drag-and-drop gate; if a book arrives the welcome ends.
  // The renderer does not handle the raw DOM drop event; the result comes with Rust's `dropImported` event.
  useEffect(() => {
    if (!open || step !== 3 || mock) return undefined;
    let active = true;
    let off: (() => void) | null = null;
    const timers: number[] = [];
    const check = (): void => {
      void Promise.resolve(latest.current.ipc.call('library_books', { offset: 0, limit: 1 }))
        .then((page) => {
          if (active && openRef.current && page.total > 0) finish(false);
        })
        .catch(() => undefined);
    };
    void latest.current.ipc
      .on(EVENTS.dropImported, (payload) => {
        const result = payload as DroppedImport;
        if (result.added.length === 0) return;
        for (const delay of DROP_CHECK_DELAYS) timers.push(window.setTimeout(check, delay));
      })
      .then((stop) => {
        if (active) off = stop;
        else stop();
      })
      .catch(() => undefined);
    return () => {
      active = false;
      off?.();
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [open, step, mock, finish]);

  const dialog = useMemo(
    () =>
      open ? (
        <OnboardingDialog
          step={step}
          onStep={setStep}
          theme={theme}
          language={language}
          onTheme={onTheme}
          onLanguage={onLanguage}
          onFinish={finish}
          onAddBook={addBook}
          onAddFolder={addFolder}
        />
      ) : null,
    [open, step, theme, language, onTheme, onLanguage, finish, addBook, addFolder],
  );
  return dialog;
}

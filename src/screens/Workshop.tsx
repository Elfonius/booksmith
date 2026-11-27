/**
 * Workshop screen (North Star `views/workshop.js`): the "Workshop" tab of the Room screen. The winter-night
 * blacksmith house fits the window width at an integer scale (snow, forge flicker, sound toggle) and beside/below it a
 * wooden "sign": greeting of the day, Apprentice corner, returning quote, "Forged" shelf. In the Minimal theme there is NO pixel scene: the same
 * content is a calm card page ("Forged" = a grid of mini covers).
 *
 * There are NO business rules here: the quote and greeting type come from Rust (`workshop_state`). there is no title ladder or item
 * shelf (the user is always "Master"). When workshop life is off (`enabled: false`) only the scene and sound are drawn.
 * Vision: no notifications (`aria-live` is not used), no streaks/goals, no locked silhouettes.
 */

import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';

import { t } from '../i18n';
import type { ForgedBook, Ipc, WorkshopQuote, WorkshopState } from '../ipc';
import { AmbientSoundBar } from '../shell/AmbientSound';
import { PageHead } from '../shell/PageHead';
import { TopBarSlot } from '../shell/slots';
import type { Navigate } from '../shell/types';
import { WinterDiorama, useDevicePixelRatio } from '../shell/WinterScene';
import { coverFor } from './libraryData';
import { Mascot } from './Mascot';
import { useApprenticeEnabled, useLanguage, useStyleKind } from './workshop/hooks';
import { greetingKey, spanKey } from './workshop/items';
import { planScene, type ScenePlan } from './workshop/plan';
import { useWorkshopState } from './workshop/useWorkshop';
import '../styles/workshop.css';

export interface WorkshopProps {
  ipc: Ipc;
  navigate: Navigate;
  mock: boolean;
}

/** Measured content area (CSS px): the inner box of the frame (padding subtracted). */
function useCaseSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = ref.current;
    if (node === null) return;
    const measure = (): void => {
      const style = getComputedStyle(node);
      const px = (value: string): number => Number.parseFloat(value) || 0;
      const width = node.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
      const height = node.clientHeight - px(style.paddingTop) - px(style.paddingBottom);
      setSize((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/* ---------------------------------------------------------------- sign parts */

/** Greeting of the day (no title; the TR address "Usta" is in the text itself, EN has no address). */
function Hello({ state }: { state: WorkshopState }): ReactNode {
  return (
    <header className="bs-wk-hello bs-plate">
      <h2 className="bs-wk-greet" id="bs-wk-greet">
        {t(greetingKey(state.greeting))}
      </h2>
    </header>
  );
}

/**
 * Apprentice corner: if the Apprentice is on it reads seated on a stool (reading), if off it sleeps by the anvil (sleeping).
 * A decorative mascot + real text; it does not cover the scene, it sits inside the sign. No `ai_*` call is made.
 */
function ApprenticeCorner({
  on,
  navigate,
  mock,
}: {
  on: boolean;
  navigate: Navigate;
  mock: boolean;
}): ReactNode {
  return (
    <section className="bs-wk-apprentice bs-plate" aria-labelledby="bs-wk-apprentice-h">
      <div className="bs-mascot-card" data-bs-wk-apprentice={on ? 'on' : 'off'}>
        <Mascot pose={on ? 'reading' : 'sleeping'} />
        <div className="bs-mascot-card-text">
          <h3 className="bs-mascot-card-h" id="bs-wk-apprentice-h">
            {t('wk.apprentice.h')}
          </h3>
          <p className="bs-mascot-card-p">{t(on ? 'wk.apprentice.on' : 'wk.apprentice.off')}</p>
          <button
            type="button"
            className="bs-btn bs-btn-plate"
            onClick={() => navigate('settings', { tab: 'cirak', mock: mock ? '1' : null })}
          >
            {t('wk.apprentice.settings')}
          </button>
        </div>
      </div>
    </section>
  );
}

function Quote({
  quote,
  navigate,
  mock,
}: {
  quote: WorkshopQuote;
  navigate: Navigate;
  mock: boolean;
}): ReactNode {
  const source = [t('wk.quote.source', { title: quote.book_title }), quote.book_author]
    .filter((part): part is string => part !== null && part !== '')
    .join(' · ');
  return (
    <section className="bs-wk-quote bs-plate" aria-labelledby="bs-wk-quote-h">
      <h3 className="bs-wk-lead" id="bs-wk-quote-h">
        {t(spanKey(quote.span))}
      </h3>
      <blockquote className="bs-wk-q">
        <p>{quote.quote}</p>
      </blockquote>
      {quote.note === null ? null : (
        <p className="bs-wk-note">
          <span className="bs-wk-note-l">{t('wk.quote.note')}</span>
          <span className="bs-wk-note-t">{quote.note}</span>
        </p>
      )}
      <p className="bs-wk-src">{source}</p>
      <button
        type="button"
        className="bs-btn bs-btn-plate bs-wk-go"
        aria-label={t('wk.quote.go.aria', { title: quote.book_title })}
        onClick={() =>
          navigate('reader', {
            book: quote.book_id,
            page: quote.page === null ? null : String(quote.page),
            mock: mock ? '1' : null,
          })
        }
      >
        {t('wk.quote.go')}
      </button>
    </section>
  );
}

function Forged({
  books,
  navigate,
  mock,
  smithy,
}: {
  books: readonly ForgedBook[];
  navigate: Navigate;
  mock: boolean;
  smithy: boolean;
}): ReactNode {
  if (books.length === 0) return null;
  return (
    <section className="bs-wk-forged" aria-labelledby="bs-wk-forged-h">
      <h3 className="bs-wk-h" id="bs-wk-forged-h">
        {t('wk.forged.h')}
      </h3>
      <p className="bs-wk-hd">{t('wk.forged.sub')}</p>
      <ul className="bs-wk-books">
        {books.map((book) => (
          <li className="bs-wk-book" key={book.id}>
            <a
              className="bs-wk-book-link"
              href={`?view=reader&book=${encodeURIComponent(book.id)}`}
              aria-label={t('wk.forged.open', { title: book.title })}
              title={book.title}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                navigate('reader', { book: book.id, mock: mock ? '1' : null });
              }}
            >
              <span
                className="bs-wk-cover"
                aria-hidden="true"
                style={{ backgroundImage: `url(${coverFor(book.id, book.format)})` }}
              >
                {smithy ? <span className="bs-wk-stamp" /> : null}
              </span>
              <span className="bs-wk-book-t">{book.title}</span>
              {book.author === null ? null : <span className="bs-wk-book-a">{book.author}</span>}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Board({
  state,
  navigate,
  mock,
  smithy,
  apprentice,
}: {
  state: WorkshopState;
  navigate: Navigate;
  mock: boolean;
  smithy: boolean;
  /** Is the Apprentice on; `null` = not yet known (the corner is not drawn). */
  apprentice: boolean | null;
}): ReactNode {
  return (
    <div className="bs-wk-board" aria-label={t('wk.board')} role="region">
      <Hello state={state} />
      {apprentice === null ? null : (
        <ApprenticeCorner on={apprentice} navigate={navigate} mock={mock} />
      )}
      {state.quote === null ? null : <Quote quote={state.quote} navigate={navigate} mock={mock} />}
      <Forged books={state.forged} navigate={navigate} mock={mock} smithy={smithy} />
    </div>
  );
}

function Skeleton(): ReactNode {
  return (
    <div className="bs-wk-board bs-wk-skeleton" aria-busy="true">
      <p className="bs-sr" role="status">
        {t('wk.loading')}
      </p>
      <span className="bs-wk-skel bs-wk-skel-hello" aria-hidden="true" />
      <span className="bs-wk-skel bs-wk-skel-quote" aria-hidden="true" />
    </div>
  );
}

function ErrorState({ onRetry }: { onRetry: () => void }): ReactNode {
  return (
    <div className="bs-wk-board bs-wk-error" role="alert">
      <h2 className="bs-wk-greet">{t('wk.error.title')}</h2>
      <p className="bs-wk-hd">{t('wk.error.body')}</p>
      <button type="button" className="bs-btn" onClick={onRetry}>
        {t('wk.retry')}
      </button>
    </div>
  );
}

/* ---------------------------------------------------------------- screen */

export function Workshop({ ipc, navigate, mock }: WorkshopProps): ReactNode {
  useLanguage();
  const style = useStyleKind();
  const smithy = style === 'smithy';
  const dpr = useDevicePixelRatio();
  const caseRef = useRef<HTMLDivElement>(null);
  const size = useCaseSize(caseRef);
  const { load, reload } = useWorkshopState(ipc, true);
  const apprentice = useApprenticeEnabled(ipc);

  const enabled = load.status !== 'ready' || load.state.enabled;
  const plan: ScenePlan = planScene(
    size.width,
    size.height,
    dpr,
    enabled && load.status !== 'error',
  );

  let board: ReactNode = null;
  if (load.status === 'loading') board = <Skeleton />;
  else if (load.status === 'error') board = <ErrorState onRetry={reload} />;
  else if (load.state.enabled)
    board = (
      <Board
        state={load.state}
        navigate={navigate}
        mock={mock}
        smithy={smithy}
        apprentice={apprentice}
      />
    );

  return (
    <>
      <TopBarSlot>
        <div className="bs-wk-top">
          <PageHead title={t('wk.title')} titleId="bs-wk-title" sub={t('wk.sub')} />
        </div>
      </TopBarSlot>
      <section className="bs-wk" aria-labelledby="bs-wk-title" data-style={style}>
        <div ref={caseRef} className="bs-wk-case bs-frame bs-scroll">
          <div
            className="bs-wk-layout"
            data-mode={smithy ? plan.mode : 'page'}
            style={
              {
                '--bs-wk-scene-w': `${plan.width}px`,
              } as CSSProperties
            }
          >
            {smithy ? (
              <div className="bs-wk-stage">
                <WinterDiorama empty hidden={false} label={t('lib.empty.scene')} unit={plan.unit}>
                  <AmbientSoundBar />
                </WinterDiorama>
              </div>
            ) : null}
            {board}
            {smithy ? null : (
              <div className="bs-wk-sound">
                <AmbientSoundBar />
              </div>
            )}
          </div>
        </div>
      </section>
    </>
  );
}

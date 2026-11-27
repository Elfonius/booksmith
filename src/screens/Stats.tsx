/**
 * Statistics screen: last-12-months summary,
 * ember map (days of the year), duration chart of the last 12 weeks, genres read and
 * a book table.
 *
 * Data comes only from IPC: a single `sessions_summary` range (365 days), `book_totals`
 * and a paged `library_books` for book type/status. There is no streak counter.
 * Visuals use only `--bs-*` tokens and
 * `calc(var(--bs-px) * n)` (`stats.css`, ember sprites `stats-art.css`);
 * in Smithy labels are uppercase (`Intl`, no CSS text-transform: Turkish İ/I).
 *
 * Ember map: in Smithy each day is an ember grain sprite (4, 6 or
 * 8 art pixels; `heatFit`); no reading = resting coal, red only on a day that was read.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

import { getLanguage, subscribeLanguage, t, type Language } from '../i18n';
import {
  LIBRARY_PAGE_MAX,
  type BookTotalSummary,
  type DailyReadingSummary,
  type Ipc,
} from '../ipc';
import { artPx } from '../shell/layout';
import { ThemedIcon } from '../shell/icons';
import { PageHead } from '../shell/PageHead';
import { EmptySprite } from '../shell/sprites';
import { TopBarSlot } from '../shell/slots';
import type { Navigate } from '../shell/types';
import { formatPercent, fromSummary, SUPPORTED_KINDS, type BookKind } from './libraryData';
import '../styles/stats.css';
import '../styles/stats-art.css';

export interface StatsProps {
  ipc: Ipc;
  navigate: Navigate;
}

/** Ember map and summary: the last 365 days including today (a single `sessions_summary` range). */
const YEAR_DAYS = 365;
/** Weekly chart: the last 12 weeks (including this week). */
const WEEKS_SHOWN = 12;
/** Full cycle (ms) of the level 3-4 ember glow: very slow, two frames; reads the CSS `--bs-ember-cycle`. */
export const EMBER_CYCLE_MS = 3200;
/** Smithy ember sprite sizes (art pixels; `art-v2/<theme>/ember-<size>.png`). */
const EMBER_SIZES = [8, 6, 4] as const;
const HEAT_LEVELS = ['stats.lv.0', 'stats.lv.1', 'stats.lv.2', 'stats.lv.3', 'stats.lv.4'] as const;
const KINDS: readonly BookKind[] = ['book', 'manga', 'comic', 'article'];

interface StatsData {
  /** `YYYY-MM-DD` (local day); the anchor of the query range and the grid. */
  today: string;
  /** First day of the year range (365 days including today). */
  yearStart: string;
  days: readonly DailyReadingSummary[];
  books: readonly BookTotalSummary[];
  titles: ReadonlyMap<string, string>;
  kinds: ReadonlyMap<string, BookKind>;
  finished: number;
}

type StatsState =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: StatsData };

function useLanguage(): Language {
  const [language, setCurrent] = useState<Language>(() => getLanguage());
  useEffect(() => subscribeLanguage(() => setCurrent(getLanguage())), []);
  return language;
}

/** Active visual language: `smithy` (Smithy) or `minimal` (Minimal); redraws when `data-style` changes. */
function useStyleKind(): 'smithy' | 'minimal' {
  const read = (): 'smithy' | 'minimal' =>
    document.documentElement.dataset.style === 'smithy' ? 'smithy' : 'minimal';
  const [kind, setKind] = useState(read);
  useEffect(() => {
    setKind(read());
    const observer = new MutationObserver(() => setKind(read()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-style'],
    });
    return () => observer.disconnect();
  }, []);
  return kind;
}

/** Local day key (`YYYY-MM-DD`); same offset rule as `sessions_summary` and the Notebook journal. */
export function localDayString(date: Date, utcOffsetMinutes: number): string {
  return new Date(date.getTime() + utcOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

/** UTC date string for pure calendar-day (`YYYY-MM-DD`) arithmetic. */
function dayString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  const copy = new Date(date.getTime());
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

function dayDate(day: string): Date {
  return new Date(`${day}T12:00:00Z`);
}

function shiftDay(day: string, delta: number): string {
  return dayString(addDays(dayDate(day), delta));
}

function daysBetween(from: string, to: string): number {
  return Math.round((dayDate(to).getTime() - dayDate(from).getTime()) / 86_400_000);
}

/** Monday = 0 (UTC); heatmap weeks start on Monday (prototype). */
function weekdayIndex(day: string): number {
  return (dayDate(day).getUTCDay() + 6) % 7;
}

/** Full date; used in the ember cell's accessible name. */
function fullDate(day: string, language: Language): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'full', timeZone: 'UTC' }).format(
    dayDate(day),
  );
}

/**
 * Writes a duration with `Intl` units: 45 min, 1 hr 30 min. The hour/minute unit is
 * abbreviated per language (EN "hr/min", TR "sa./dk.").
 */
function duration(seconds: number, language: Language): string {
  const totalMinutes = Math.max(0, Math.round(seconds / 60));
  const minute = new Intl.NumberFormat(language, {
    style: 'unit',
    unit: 'minute',
    unitDisplay: 'short',
  });
  const hour = new Intl.NumberFormat(language, {
    style: 'unit',
    unit: 'hour',
    unitDisplay: 'short',
  });
  if (totalMinutes < 60) return minute.format(totalMinutes);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (minutes === 0) return hour.format(hours);
  return `${hour.format(hours)} ${minute.format(minutes)}`;
}

/**
 * Ember map cell size (`c`) and gap (`g`), in art pixels.
 * Smithy: only sprite sizes (8, 6, 4; the largest that fits), gap 2 if there is room.
 * Minimal: continuous 4-11 (flat squares). `avail` is the cell area's width in art pixels.
 */
export function heatFit(avail: number, columns: number, smithy: boolean): { c: number; g: number } {
  if (smithy) {
    const c = EMBER_SIZES.find((size) => columns * size + (columns - 1) <= avail) ?? 4;
    return { c, g: columns * c + (columns - 1) * 2 <= avail ? 2 : 1 };
  }
  let g = 1;
  if (Math.floor((avail - (columns - 1) * g) / columns) >= 7) g = 2;
  const c = Math.max(4, Math.min(11, Math.floor((avail - (columns - 1) * g) / columns)));
  return { c, g };
}

/** Duration -> 5 levels (0 = not read). Thresholds are the same as the prototype's `lvl()`. */
function heatLevel(seconds: number): number {
  if (seconds <= 0) return 0;
  if (seconds < 15 * 60) return 1;
  if (seconds < 30 * 60) return 2;
  if (seconds < 60 * 60) return 3;
  return 4;
}

async function loadLibrary(
  ipc: Ipc,
): Promise<{ titles: Map<string, string>; kinds: Map<string, BookKind>; finished: number }> {
  const titles = new Map<string, string>();
  const kinds = new Map<string, BookKind>();
  let finished = 0;
  let offset = 0;
  let total = Number.POSITIVE_INFINITY;
  while (offset < total) {
    const page = await ipc.call('library_books', { offset, limit: LIBRARY_PAGE_MAX });
    for (const item of page.items) {
      const book = fromSummary(item);
      titles.set(book.id, book.title);
      if (book.kind !== null) kinds.set(book.id, book.kind);
      if (book.progress !== null && book.progress >= 1) finished += 1;
    }
    total = page.total;
    if (page.items.length === 0) break;
    offset += page.items.length;
  }
  return { titles, kinds, finished };
}

async function loadStats(ipc: Ipc): Promise<StatsData> {
  const now = new Date();
  const utcOffsetMinutes = -now.getTimezoneOffset();
  const today = localDayString(now, utcOffsetMinutes);
  const yearStart = shiftDay(today, -(YEAR_DAYS - 1));
  const [days, books, library] = await Promise.all([
    ipc.call('sessions_summary', {
      fromDay: yearStart,
      toDay: today,
      utcOffsetMinutes,
    }),
    ipc.call('book_totals'),
    loadLibrary(ipc),
  ]);
  return {
    today,
    yearStart,
    days,
    books,
    titles: library.titles,
    kinds: library.kinds,
    finished: library.finished,
  };
}

/* ---------------------------------------------------------------- derived data */

interface HeatCell {
  day: string;
  seconds: number;
  sessions: number;
}

interface Derived {
  total: number;
  sessions: number;
  byDay: ReadonlyMap<string, DailyReadingSummary>;
  /** Ember map columns (week × 7 days); days outside the year and future days are empty (`null`). */
  weeks: (HeatCell | null)[][];
  /** Last 12 weeks, old -> new. */
  recent: { start: string; seconds: number; current: boolean }[];
  kindSeconds: ReadonlyMap<BookKind, number>;
  kindTotal: number;
  topKind: BookKind | null;
}

function heatGrid(
  start: string,
  today: string,
  byDay: ReadonlyMap<string, DailyReadingSummary>,
): (HeatCell | null)[][] {
  const first = shiftDay(start, -weekdayIndex(start));
  const columns = Math.floor(daysBetween(first, today) / 7) + 1;
  const weeks: (HeatCell | null)[][] = [];
  for (let week = 0; week < columns; week += 1) {
    const column: (HeatCell | null)[] = [];
    for (let row = 0; row < 7; row += 1) {
      const day = shiftDay(first, week * 7 + row);
      if (day < start || day > today) {
        column.push(null);
        continue;
      }
      const found = byDay.get(day);
      column.push({ day, seconds: found?.total_seconds ?? 0, sessions: found?.sessions ?? 0 });
    }
    weeks.push(column);
  }
  return weeks;
}

function derive(data: StatsData): Derived {
  const byDay = new Map(data.days.map((row) => [row.day, row]));
  let total = 0;
  let sessions = 0;
  for (const row of data.days) {
    total += row.total_seconds;
    sessions += row.sessions;
  }
  const thisMonday = shiftDay(data.today, -weekdayIndex(data.today));
  const recent = Array.from({ length: WEEKS_SHOWN }, (_, index) => {
    const offset = WEEKS_SHOWN - 1 - index;
    const start = shiftDay(thisMonday, -7 * offset);
    let seconds = 0;
    for (let day = 0; day < 7; day += 1) {
      seconds += byDay.get(shiftDay(start, day))?.total_seconds ?? 0;
    }
    return { start, seconds, current: offset === 0 };
  });
  const kindSeconds = new Map<BookKind, number>();
  for (const book of data.books) {
    const kind = data.kinds.get(book.book_id);
    if (kind === undefined) continue;
    kindSeconds.set(kind, (kindSeconds.get(kind) ?? 0) + book.total_seconds);
  }
  const kindTotal = [...kindSeconds.values()].reduce((sum, value) => sum + value, 0);
  const topKind =
    kindTotal === 0
      ? null
      : KINDS.reduce<BookKind>(
          (best, kind) =>
            (kindSeconds.get(kind) ?? 0) > (kindSeconds.get(best) ?? 0) ? kind : best,
          KINDS[0] ?? 'book',
        );
  return {
    total,
    sessions,
    byDay,
    weeks: heatGrid(data.yearStart, data.today, byDay),
    recent,
    kindSeconds,
    kindTotal,
    topKind,
  };
}

/* ---------------------------------------------------------------- summary */

/** In Smithy pixel labels are UPPERCASE (`toLocaleUpperCase`, İ/I correct; no CSS text-transform). */
function labelText(text: string, smithy: boolean, language: Language): string {
  return smithy ? text.toLocaleUpperCase(language) : text;
}

/**
 * Tile value: number parts (`bs-stats-num`; pixel + ember color in Smithy) and unit parts
 * (`bs-stats-unit`). If there is no number (genre name, "—") all of it is in number style. The text does not change ("4 hr 5 min").
 */
function ValueText({ text }: { text: string }): ReactNode {
  const parts = text.split(/(\d[\d.,]*)/);
  if (parts.length === 1) return <span className="bs-stats-num">{text}</span>;
  return parts.map((part, index) =>
    part === '' ? null : (
      <span key={index} className={index % 2 === 1 ? 'bs-stats-num' : 'bs-stats-unit'}>
        {part}
      </span>
    ),
  );
}

function StatTile({
  label: name,
  value,
  caption,
}: {
  label: string;
  value: string;
  caption: string;
}): ReactNode {
  return (
    <div className="bs-stats-tile bs-plate">
      <p className="bs-stats-tile-label">{name}</p>
      <p className="bs-stats-tile-value">
        <ValueText text={value} />
      </p>
      <p className="bs-stats-tile-caption">{caption}</p>
    </div>
  );
}

function StatTiles({
  data,
  derived,
  language,
  smithy,
}: {
  data: StatsData;
  derived: Derived;
  language: Language;
  smithy: boolean;
}): ReactNode {
  const lab = (text: string): string => labelText(text, smithy, language);
  const topShare =
    derived.topKind === null
      ? 0
      : (derived.kindSeconds.get(derived.topKind) ?? 0) / Math.max(1, derived.total);
  return (
    <section className="bs-stats-tiles" aria-label={t('stats.tiles')}>
      <StatTile
        label={lab(t('stats.t.time'))}
        value={duration(derived.total, language)}
        caption={t('stats.t.time.c')}
      />
      <StatTile
        label={lab(t('stats.t.fin'))}
        value={new Intl.NumberFormat(language).format(data.finished)}
        caption={t('stats.t.fin.c')}
      />
      <StatTile
        label={lab(t('stats.t.top'))}
        value={derived.topKind === null ? '—' : t(`lib.kind.${derived.topKind}`)}
        caption={
          derived.topKind === null
            ? t('stats.t.top.none')
            : t('stats.t.top.c', { pct: formatPercent(topShare, language) })
        }
      />
    </section>
  );
}

/* ---------------------------------------------------------------- ember map */

/** Ember map: 12 months × 7 days; cell size and gap fit the area through `--c`/`--g`. */
function ReadingHeatmap({
  weeks,
  language,
  smithy,
}: {
  weeks: (HeatCell | null)[][];
  language: Language;
  smithy: boolean;
}): ReactNode {
  const flat = useMemo(
    () => weeks.flatMap((column) => column.filter((cell): cell is HeatCell => cell !== null)),
    [weeks],
  );
  const today = flat[flat.length - 1]?.day ?? '';
  const [focusDay, setFocusDay] = useState(today);
  const [tip, setTip] = useState<{ text: string; left: number; top: number } | null>(null);
  const [size, setSize] = useState({ c: 7, g: 2 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!flat.some((cell) => cell.day === focusDay)) setFocusDay(today);
  }, [flat, focusDay, today]);

  useEffect(() => {
    const host = wrapRef.current;
    if (host === null) return;
    const fit = (): void => {
      // The left column (day names), inner padding and ember bed take ~16 (Minimal) / ~24 (Smithy) art pixels.
      const avail = host.clientWidth / artPx() - (smithy ? 24 : 16);
      const { c, g } = heatFit(avail, weeks.length, smithy);
      setSize((current) => (current.c === c && current.g === g ? current : { c, g }));
    };
    fit();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => fit());
    observer?.observe(host);
    window.addEventListener('resize', fit);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [smithy, weeks.length]);

  // While the tab is hidden the ember glow stops (CSS `data-paused`); it continues when visible.
  useEffect(() => {
    const sync = (): void => {
      if (wrapRef.current !== null) {
        wrapRef.current.dataset.paused = document.hidden ? 'true' : 'false';
      }
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);

  const monthFormat = useMemo(
    () => new Intl.DateTimeFormat(language, { month: 'short', timeZone: 'UTC' }),
    [language],
  );
  const mediumDate = useMemo(
    () => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' }),
    [language],
  );
  const weekdayFormat = useMemo(
    () => new Intl.DateTimeFormat(language, { weekday: 'short', timeZone: 'UTC' }),
    [language],
  );
  const weekLabels = useMemo(
    () =>
      weeks.map((column) => {
        const first = column.find((cell): cell is HeatCell => cell !== null);
        return first === undefined
          ? ''
          : t('stats.heat.week', { date: mediumDate.format(dayDate(first.day)) });
      }),
    [mediumDate, weeks],
  );
  const monthLabels = useMemo(() => {
    let lastMonth = '';
    let lastIndex = -9;
    return weeks.map((column, index) => {
      const first = column.find((cell): cell is HeatCell => cell !== null);
      if (first === undefined) return '';
      const month = first.day.slice(0, 7);
      if (month !== lastMonth && index - lastIndex >= 3) {
        lastMonth = month;
        lastIndex = index;
        return monthFormat.format(dayDate(first.day));
      }
      return '';
    });
  }, [monthFormat, weeks]);
  const weekdayLabels = useMemo(() => {
    // 2026-10-26 is a Monday: the short names of the Mon, Wed, Fri rows.
    const base = dayDate('2026-10-26').getTime();
    return [0, 2, 4].map((row) => ({
      row,
      text: weekdayFormat.format(new Date(base + row * 86_400_000)),
    }));
  }, [weekdayFormat]);

  const focusCell = useCallback((day: string): void => {
    setFocusDay(day);
    const node = gridRef.current?.querySelector<HTMLElement>(`[data-day="${day}"]`);
    node?.focus();
  }, []);

  const showTip = useCallback(
    (node: HTMLElement, cell: HeatCell): void => {
      const host = bodyRef.current;
      if (host === null) return;
      const rect = node.getBoundingClientRect();
      const origin = host.getBoundingClientRect();
      setTip({
        text: heatSummary(cell, language),
        left: rect.left - origin.left + rect.width / 2,
        top: rect.top - origin.top,
      });
    },
    [language],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>): void => {
      const target = event.target as HTMLElement | null;
      if (target === null || !target.classList.contains('bs-heat-cell')) return;
      const day = target.getAttribute('data-day');
      if (day === null) return;
      let weekIndex = -1;
      let rowIndex = -1;
      for (let week = 0; week < weeks.length && weekIndex < 0; week += 1) {
        const column = weeks[week];
        if (column === undefined) continue;
        for (let row = 0; row < column.length; row += 1) {
          if (column[row]?.day === day) {
            weekIndex = week;
            rowIndex = row;
            break;
          }
        }
      }
      if (weekIndex < 0 || rowIndex < 0) return;
      let nextWeek = weekIndex;
      let nextRow = rowIndex;
      if (event.key === 'ArrowRight') nextWeek += 1;
      else if (event.key === 'ArrowLeft') nextWeek -= 1;
      else if (event.key === 'ArrowDown') nextRow += 1;
      else if (event.key === 'ArrowUp') nextRow -= 1;
      else if (event.key === 'Home') {
        event.preventDefault();
        const first = flat[0];
        if (first !== undefined) focusCell(first.day);
        return;
      } else if (event.key === 'End') {
        event.preventDefault();
        const last = flat[flat.length - 1];
        if (last !== undefined) focusCell(last.day);
        return;
      } else return;
      event.preventDefault();
      const next = weeks[nextWeek]?.[nextRow];
      if (next === null || next === undefined) return;
      focusCell(next.day);
    },
    [flat, focusCell, weeks],
  );

  return (
    <section className="bs-stats-card bs-stats-heat bs-plate" aria-labelledby="bs-stats-heat-title">
      <div className="bs-stats-card-head">
        <h2 id="bs-stats-heat-title" className="bs-stats-card-title">
          {labelText(t('stats.heat.h'), smithy, language)}
        </h2>
        <div className="bs-stats-legend" role="group" aria-label={t('stats.legend')}>
          <span className="bs-stats-legend-edge">{t('stats.less')}</span>
          {HEAT_LEVELS.map((key, level) => (
            <span className="bs-stats-legend-item" key={key}>
              <span className="bs-heat-cell bs-heat-legend" data-level={level} aria-hidden="true" />
              <span>{t(key)}</span>
            </span>
          ))}
          <span className="bs-stats-legend-edge">{t('stats.more')}</span>
        </div>
      </div>
      <div
        ref={wrapRef}
        className="bs-stats-heat-wrap"
        data-ember={smithy ? size.c : undefined}
        style={
          {
            '--c': size.c,
            '--g': size.g,
            '--bs-ember-cycle': `${EMBER_CYCLE_MS}ms`,
          } as CSSProperties
        }
      >
        <div className="bs-stats-heat-months" aria-hidden="true">
          {monthLabels.map((text, index) => (
            <span
              className="bs-stats-heat-month"
              key={`month-${index}`}
              style={{ '--i': index } as CSSProperties}
            >
              {text}
            </span>
          ))}
        </div>
        <div ref={bodyRef} className="bs-stats-heat-body">
          <div className="bs-stats-heat-wd" aria-hidden="true">
            {weekdayLabels.map((item) => (
              <span key={`wd-${item.row}`} style={{ '--r': item.row } as CSSProperties}>
                {item.text}
              </span>
            ))}
          </div>
          <div
            ref={gridRef}
            className="bs-stats-heat-grid"
            role="grid"
            aria-label={t('stats.heat.label')}
            aria-describedby="bs-stats-heat-d"
            onKeyDown={onKeyDown}
            onMouseLeave={() => setTip(null)}
          >
            {weeks.map((column, weekIndex) => (
              <div
                className="bs-stats-heat-week"
                role="row"
                aria-label={weekLabels[weekIndex] === '' ? undefined : weekLabels[weekIndex]}
                key={`week-${weekIndex}`}
              >
                {column.map((cell, rowIndex) =>
                  cell === null ? (
                    <span
                      className="bs-heat-cell bs-heat-void"
                      aria-hidden="true"
                      role="presentation"
                      key={`void-${rowIndex}`}
                    />
                  ) : (
                    <div
                      className="bs-heat-cell"
                      role="gridcell"
                      data-day={cell.day}
                      data-level={heatLevel(cell.seconds)}
                      tabIndex={cell.day === focusDay ? 0 : -1}
                      aria-label={heatSummary(cell, language)}
                      key={cell.day}
                      onFocus={(event) => {
                        setFocusDay(cell.day);
                        showTip(event.currentTarget, cell);
                      }}
                      onBlur={() => setTip(null)}
                      onMouseEnter={(event) => showTip(event.currentTarget, cell)}
                    />
                  ),
                )}
              </div>
            ))}
          </div>
          {tip === null ? null : (
            <div
              className="bs-stats-heat-tip"
              aria-hidden="true"
              style={{ '--tx': `${tip.left}px`, '--ty': `${tip.top}px` } as CSSProperties}
            >
              {tip.text}
            </div>
          )}
        </div>
      </div>
      <p className="bs-stats-note" id="bs-stats-heat-d">
        {t('stats.heat.d')}
      </p>
    </section>
  );
}

function heatSummary(cell: HeatCell, language: Language): string {
  const date = fullDate(cell.day, language);
  return cell.seconds > 0
    ? t('stats.cell', { date, time: duration(cell.seconds, language) })
    : t('stats.cell.none', { date });
}

/* ---------------------------------------------------------------- weekly chart and genres */

function WeeklyChart({
  recent,
  language,
}: {
  recent: Derived['recent'];
  language: Language;
}): ReactNode {
  const max = Math.max(60 * 60, ...recent.map((week) => week.seconds));
  // The upper bound is rounded up to a whole hour (e.g. 6 h); axes are 0, half, top.
  const top = Math.ceil(max / 3600) * 3600;
  const hourFormat = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const dateFormat = new Intl.DateTimeFormat(language, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  const heaviest = recent.reduce((best, week) => (week.seconds > best.seconds ? week : best));
  const current = recent[recent.length - 1];
  const description = t('stats.weeks.desc', {
    max: duration(heaviest.seconds, language),
    date: dateFormat.format(dayDate(heaviest.start)),
    cur: duration(current?.seconds ?? 0, language),
  });
  return (
    <div className="bs-stats-wk" role="img" aria-label={description}>
      <div className="bs-stats-wk-plot">
        {[1, 0.5, 0].map((share) => (
          <span
            key={share}
            className={share === 0 ? 'bs-stats-wk-axis' : 'bs-stats-wk-grid'}
            style={{ '--y': String(1 - share) } as CSSProperties}
            aria-hidden="true"
          >
            <span className="bs-stats-wk-y">
              {share === 0
                ? hourFormat.format(0)
                : `${hourFormat.format((top * share) / 3600)} ${t('stats.hu')}`}
            </span>
          </span>
        ))}
        <div className="bs-stats-wk-bars" aria-hidden="true">
          {recent.map((week) => (
            <span
              key={week.start}
              className="bs-stats-wk-col"
              data-current={week.current ? '1' : undefined}
              title={t('stats.week.tip', {
                date: dateFormat.format(dayDate(week.start)),
                time: duration(week.seconds, language),
              })}
            >
              <span
                className="bs-stats-wk-bar"
                style={{ '--bs-stats-bar': `${(week.seconds / top) * 100}%` } as CSSProperties}
              />
            </span>
          ))}
        </div>
      </div>
      <div className="bs-stats-wk-x" aria-hidden="true">
        {recent.map((week) => (
          <span key={week.start} className="bs-stats-wk-label">
            {week.current ? t('stats.week.this') : dateFormat.format(dayDate(week.start))}
          </span>
        ))}
      </div>
    </div>
  );
}

function WhatYouRead({ derived, language }: { derived: Derived; language: Language }): ReactNode {
  return (
    <ul className="bs-stats-types" aria-label={t('stats.types.h')}>
      {SUPPORTED_KINDS.slice()
        .sort((a, b) => (derived.kindSeconds.get(b) ?? 0) - (derived.kindSeconds.get(a) ?? 0))
        .map((kind) => {
          const seconds = derived.kindSeconds.get(kind) ?? 0;
          const share = derived.total === 0 ? 0 : seconds / derived.total;
          return (
            <li className="bs-stats-type" key={kind}>
              <span className="bs-stats-type-name">{t(`lib.kind.${kind}`)}</span>
              <span className="bs-stats-type-bar" aria-hidden="true">
                <i style={{ '--f': String(share) } as CSSProperties} />
              </span>
              <span className="bs-stats-type-value">
                {`${duration(seconds, language)} · ${formatPercent(share, language)}`}
              </span>
            </li>
          );
        })}
    </ul>
  );
}

function StatsBooks({
  data,
  language,
  smithy,
}: {
  data: StatsData;
  language: Language;
  smithy: boolean;
}): ReactNode {
  const rows = [...data.books].sort((a, b) => b.total_seconds - a.total_seconds);
  return (
    <section className="bs-stats-card bs-plate" aria-labelledby="bs-stats-books-title">
      <h2 id="bs-stats-books-title" className="bs-stats-card-title">
        {labelText(t('stats.books.title'), smithy, language)}
      </h2>
      {rows.length === 0 ? (
        <p className="bs-stats-note">{t('stats.books.empty')}</p>
      ) : (
        <table className="bs-stats-table">
          <caption className="bs-stats-caption">{t('stats.books.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('stats.books.book')}</th>
              <th scope="col">{t('stats.books.time')}</th>
              <th scope="col">{t('stats.books.pages')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((book) => (
              <tr key={book.book_id}>
                <th scope="row">{data.titles.get(book.book_id) ?? t('stats.books.unknown')}</th>
                <td>{duration(book.total_seconds, language)}</td>
                <td>{t('stats.pages', { count: book.total_pages })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- body */

function StatsBody({
  data,
  language,
  navigate,
}: {
  data: StatsData;
  language: Language;
  navigate: Navigate;
}): ReactNode {
  const derived = useMemo(() => derive(data), [data]);
  const smithy = useStyleKind() === 'smithy';
  const empty = derived.total === 0;
  // Only the genre rows of supported formats are shown; if a single genre remains the section is
  // hidden and the weekly chart uses the room of two columns (no gap left).
  const showKinds = SUPPORTED_KINDS.length > 1;
  return (
    <div className="bs-stats-case bs-frame" data-empty={empty ? '' : undefined}>
      {empty ? (
        <div className="bs-stats-empty bs-plate" role="status">
          <span className="bs-stats-empty-art bs-empty-host" aria-hidden="true">
            <EmptySprite name="stats" />
            <span className="bs-empty-icon">
              <ThemedIcon name="stats" />
            </span>
          </span>
          <div className="bs-stats-empty-text">
            <h2>{t('stats.empty.title')}</h2>
            <p>{t('stats.empty.body')}</p>
            <button
              type="button"
              className="bs-btn bs-btn-primary"
              onClick={() => navigate('library')}
            >
              {t('stats.empty.open')}
            </button>
          </div>
        </div>
      ) : (
        <StatTiles data={data} derived={derived} language={language} smithy={smithy} />
      )}
      {empty ? (
        // With no reading, 365 empty cells are not drawn: one faded line, a gentle message.
        <p className="bs-stats-heat-quiet">{t('stats.heat.quiet')}</p>
      ) : (
        <ReadingHeatmap weeks={derived.weeks} language={language} smithy={smithy} />
      )}
      {empty ? null : (
        <>
          <div className={showKinds ? 'bs-stats-pair' : 'bs-stats-pair bs-stats-pair-single'}>
            <section
              className="bs-stats-card bs-stats-weeks bs-plate"
              aria-labelledby="bs-stats-weeks-title"
            >
              <h2 id="bs-stats-weeks-title" className="bs-stats-card-title">
                {labelText(t('stats.weeks.h'), smithy, language)}
              </h2>
              <WeeklyChart recent={derived.recent} language={language} />
            </section>
            {showKinds ? (
              <section
                className="bs-stats-card bs-stats-typec bs-plate"
                aria-labelledby="bs-stats-types-title"
              >
                <h2 id="bs-stats-types-title" className="bs-stats-card-title">
                  {labelText(t('stats.types.h'), smithy, language)}
                </h2>
                <WhatYouRead derived={derived} language={language} />
              </section>
            ) : null}
          </div>
          <StatsBooks data={data} language={language} smithy={smithy} />
        </>
      )}
      <p className="bs-stats-foot">{t('stats.foot')}</p>
    </div>
  );
}

function StatsSkeleton(): ReactNode {
  return (
    <div className="bs-stats-skeleton" aria-busy="true">
      <p className="bs-sr" role="status">
        {t('stats.loading')}
      </p>
      <div className="bs-stats-skeleton-tiles" aria-hidden="true">
        {[0, 1, 2, 3].map((index) => (
          <span className="bs-stats-skeleton-block" key={index} />
        ))}
      </div>
      <span className="bs-stats-skeleton-block bs-stats-skeleton-heat" aria-hidden="true" />
      <span className="bs-stats-skeleton-block bs-stats-skeleton-chart" aria-hidden="true" />
    </div>
  );
}

function StatsError({ onRetry }: { onRetry: () => void }): ReactNode {
  return (
    <div className="bs-stats-state" role="alert">
      <h2 className="bs-stats-state-title">{t('stats.error.title')}</h2>
      <p className="bs-stats-state-body">{t('stats.error.body')}</p>
      <button type="button" className="bs-btn" onClick={onRetry}>
        {t('stats.retry')}
      </button>
    </div>
  );
}

export function Stats({ ipc, navigate }: StatsProps): ReactNode {
  const language = useLanguage();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<StatsState>({ status: 'loading' });

  useEffect(() => {
    let active = true;
    setState({ status: 'loading' });
    void loadStats(ipc).then(
      (data) => {
        if (active) setState({ status: 'ready', data });
      },
      () => {
        if (active) setState({ status: 'error' });
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, attempt]);

  const retry = useCallback((): void => {
    setAttempt((value) => value + 1);
  }, []);

  return (
    <>
      <TopBarSlot>
        <div className="bs-stats-top">
          <PageHead title={t('stats.title')} titleId="bs-stats-title" sub={t('stats.sub')} />
        </div>
      </TopBarSlot>
      <section className="bs-stats" aria-labelledby="bs-stats-title">
        {state.status === 'loading' ? <StatsSkeleton /> : null}
        {state.status === 'error' ? <StatsError onRetry={retry} /> : null}
        {state.status === 'ready' ? (
          <StatsBody data={state.data} language={language} navigate={navigate} />
        ) : null}
      </section>
    </>
  );
}

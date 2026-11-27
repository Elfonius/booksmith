/**
 * Text (TXT/MD) locator schema and selection helpers.
 *
 * Envelope: `{ v: 1, type: 'text', page, start, end, quote, ratio? }`. `start`/`end`
 * are **in-page UTF-16 character offsets** (the engine's `pageText()` output);
 * `quote` is the selected text (anchor repair), `ratio` is the in-page ratio only in the progress
 * locator. Validation is in Rust (`validate_locator_json`).
 *
 * This module knows nothing about DOM/PDF.js; with the `TextSpan` mapping `markdown.ts` produces it
 * converts a DOM selection to offsets.
 */
import type { TextSpan } from './markdown';

export interface TextLocator {
  v: 1;
  type: 'text';
  /** 1-based physical page (slice). */
  page: number;
  /** UTF-16 start in the page text (inclusive). */
  start: number;
  /** UTF-16 end in the page text (exclusive). */
  end: number;
  /** The selected text; for anchor repair. */
  quote: string;
  /** In-page ratio in the progress locator (0..1). */
  ratio?: number;
}

/** Narrows an unknown value to a text locator (for highlight specs). */
export function textLocatorFromValue(value: unknown): TextLocator | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== 1 || raw.type !== 'text') return null;
  const page = raw.page;
  const start = raw.start;
  const end = raw.end;
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) return null;
  if (typeof start !== 'number' || !Number.isInteger(start) || start < 0) return null;
  if (typeof end !== 'number' || !Number.isInteger(end) || end < start) return null;
  return {
    v: 1,
    type: 'text',
    page,
    start,
    end,
    quote: typeof raw.quote === 'string' ? raw.quote : '',
  };
}

/** Validates JSON from the store; `null` if it is not a text locator. */
export function parseTextLocatorJson(json: string): TextLocator | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  return textLocatorFromValue(value);
}

/**
 * Converts a DOM point to a page-plain-text offset. In the `start` direction it lands on the node
 * start, in the `end` direction on the node end; `null` if outside the page.
 */
export function offsetAtBoundary(
  spans: readonly TextSpan[],
  node: Node,
  offset: number,
  direction: 'start' | 'end',
): number | null {
  if (node.nodeType === Node.TEXT_NODE) {
    const span = spans.find((candidate) => candidate.node === node);
    if (span === undefined) return null;
    const local = Math.min(Math.max(0, offset), span.end - span.start);
    return span.start + local;
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const children = Array.from(node.childNodes);
    if (children.length === 0) return null;
    const clamped = Math.min(Math.max(0, offset), children.length);
    const pickStart = direction === 'start' ? clamped : clamped - 1;
    const child = children[Math.min(Math.max(0, pickStart), children.length - 1)];
    if (child === undefined) return null;
    const nested = direction === 'start' ? firstTextSpan(spans, child) : lastTextSpan(spans, child);
    if (nested !== null) return direction === 'start' ? nested.start : nested.end;
    for (const candidate of children) {
      const span =
        direction === 'start' ? firstTextSpan(spans, candidate) : lastTextSpan(spans, candidate);
      if (span !== null) return direction === 'start' ? span.start : span.end;
    }
  }
  return null;
}

function firstTextSpan(spans: readonly TextSpan[], root: Node): TextSpan | null {
  for (const span of spans) {
    if (root.contains(span.node)) return span;
  }
  return null;
}

function lastTextSpan(spans: readonly TextSpan[], root: Node): TextSpan | null {
  for (let index = spans.length - 1; index >= 0; index -= 1) {
    const span = spans[index];
    if (span !== undefined && root.contains(span.node)) return span;
  }
  return null;
}

/**
 * Converts a DOM range to a text locator. `null` if the range spills outside the page,
 * is empty or the offset cannot be resolved (no made-up locator).
 */
export function textLocatorFromRange(
  range: Range | null,
  page: number,
  spans: readonly TextSpan[],
  quote: string,
): TextLocator | null {
  if (range === null || quote.length === 0) return null;
  const start = offsetAtBoundary(spans, range.startContainer, range.startOffset, 'start');
  const end = offsetAtBoundary(spans, range.endContainer, range.endOffset, 'end');
  if (start === null || end === null || end <= start) return null;
  return { v: 1, type: 'text', page, start, end, quote };
}

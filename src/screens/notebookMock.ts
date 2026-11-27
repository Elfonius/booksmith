/**
 * Apprentice notebook seed for the `?mock=1` design preview.
 *
 * The sample page and suggestion texts are in `notebookMock.json`: this file
 * carries no visible data, it only converts to the mock IPC types. Not used in real mode,
 * contains no personal data.
 */

import type {
  MemBackupTrace,
  MemCitationSummary,
  MemLineInput,
  MemLineSummary,
  MemPageDetail,
  MemSuggestionSummary,
  MockIpcSeed,
} from '../ipc';
import sample from './notebookMock.json';

interface SampleCitation {
  source_kind: string;
  book_id?: string;
  annotation_id?: string;
  page?: number;
  quote?: string;
}

interface SampleLine {
  id: string;
  author: string;
  text: string;
  citations: SampleCitation[];
}

interface SamplePage {
  id: string;
  kind: string;
  subkind: string | null;
  title: string;
  slug: string;
  aliases: string[];
  book_ids: string[];
  created_at: string;
  updated_at: string;
  lines: SampleLine[];
}

interface SampleSuggestion {
  id: string;
  kind: string;
  page_id: string | null;
  base_rev: number | null;
  created_at: string;
  ops: Record<string, unknown>;
  manifest: Record<string, unknown>;
}

interface NotebookSample {
  pages: SamplePage[];
  suggestions: SampleSuggestion[];
  backups: MemBackupTrace[];
}

const DATA = sample as NotebookSample;

function bodyOf(page: SamplePage): string {
  const header = [`bs_id: ${page.id}`, `kind: ${page.kind}`, `title: ${page.title}`];
  return ['---', ...header, '---', ...page.lines.map((line) => `- ${line.text}`)].join('\n') + '\n';
}

function locatorFor(page: number | undefined): string | null {
  return page === undefined ? null : JSON.stringify({ v: 1, type: 'epub', page });
}

function citationOf(citation: SampleCitation, index: number): MemCitationSummary {
  const sourceId =
    citation.source_kind === 'book'
      ? (citation.book_id ?? null)
      : citation.source_kind === 'annotation'
        ? (citation.annotation_id ?? null)
        : null;
  return {
    key: `c${index + 1}`,
    source_kind: citation.source_kind,
    source_id: sourceId,
    locator_json: locatorFor(citation.page),
    quote: citation.quote ?? null,
    quote_hash: null,
    reveals_ord: citation.page ?? null,
    verified: true,
  };
}

function lineOf(line: SampleLine, ord: number): MemLineSummary {
  return {
    line_id: line.id,
    ord,
    author: line.author,
    user_edited: false,
    text: line.text,
    citations: line.citations.map(citationOf),
  };
}

function pageOf(page: SamplePage): MemPageDetail {
  return {
    id: page.id,
    kind: page.kind,
    title: page.title,
    slug: page.slug,
    subkind: page.subkind,
    aliases: [...page.aliases],
    book_ids: [...page.book_ids],
    body_md: bodyOf(page),
    rev: page.lines.length + 1,
    created_at: page.created_at,
    updated_at: page.updated_at,
    rel_path: null,
    sync_state: 'in_sync',
    lines: page.lines.map(lineOf),
    backlinks: [],
    outgoing: [],
  };
}

function diffOf(suggestion: SampleSuggestion): string {
  const op = suggestion.ops;
  if (op.op === 'edit_line') {
    return `- ${String(op.before ?? '')}\n+ ${String(op.text ?? '')}`;
  }
  if (op.op === 'append_line') {
    const line = op.line as Record<string, unknown> | undefined;
    return `+ ${String(line?.text ?? '')}`;
  }
  if (op.op === 'create_page') {
    const lines = Array.isArray(op.lines) ? op.lines : [];
    const texts = lines.map((line) => `+ ${String((line as Record<string, unknown>).text ?? '')}`);
    return [`+ ${String(op.title ?? '')}`, ...texts].join('\n');
  }
  return '';
}

/**
 * Converts the citations in suggestion actions into the `mem_line_add` input format: an accepted
 * line is written to the real command with the same sources.
 */
function inputCitations(value: unknown): MemLineInput['citations'] {
  if (!Array.isArray(value)) return [];
  const out: MemLineInput['citations'] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.source_kind !== 'string') continue;
    out.push({
      source_kind: row.source_kind,
      book_id: typeof row.book_id === 'string' ? row.book_id : null,
      annotation_id: typeof row.annotation_id === 'string' ? row.annotation_id : null,
      locator_json: typeof row.locator_json === 'string' ? row.locator_json : null,
      quote: typeof row.quote === 'string' ? row.quote : null,
      quote_hash: typeof row.quote_hash === 'string' ? row.quote_hash : null,
      anchored_hash: null,
      reveals_ord: null,
    });
  }
  return out;
}

function opsForMock(suggestion: SampleSuggestion): Record<string, unknown> {
  const op = suggestion.ops;
  if (op.op === 'append_line' && typeof op.line === 'object' && op.line !== null) {
    const line = op.line as Record<string, unknown>;
    return {
      ...op,
      line: {
        text: typeof line.text === 'string' ? line.text : '',
        citations: inputCitations(line.citations),
      },
    };
  }
  if (op.op === 'create_page' && Array.isArray(op.lines)) {
    return {
      ...op,
      lines: op.lines.map((line) => {
        const row = (typeof line === 'object' && line !== null ? line : {}) as Record<
          string,
          unknown
        >;
        return {
          text: typeof row.text === 'string' ? row.text : '',
          citations: inputCitations(row.citations),
        };
      }),
    };
  }
  return op;
}

function suggestionOf(suggestion: SampleSuggestion): MemSuggestionSummary {
  return {
    id: suggestion.id,
    kind: suggestion.kind,
    page_id: suggestion.page_id,
    base_rev: suggestion.base_rev,
    ops_json: JSON.stringify(opsForMock(suggestion)),
    diff_md: diffOf(suggestion),
    status: 'pending',
    produced_by_json: JSON.stringify({ sample: true }),
    created_at: suggestion.created_at,
    decided_at: null,
  };
}

export function notebookMockSeed(): MockIpcSeed {
  return {
    memoryPages: DATA.pages.map(pageOf),
    memorySuggestions: DATA.suggestions.map(suggestionOf),
    memoryBackupTraces: DATA.backups.map((trace) => ({ ...trace })),
  };
}

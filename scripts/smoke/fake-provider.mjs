#!/usr/bin/env node
// Fake OpenAI-compatible provider (only for the real-exe Apprentice smoke run). Plain Node, only 127.0.0.1,
// a random free port. No real network, real key or personal data.
//
// Endpoints: POST /v1/chat/completions, GET /v1/models, GET /__stats, POST /__reset,
// POST /__mode?mode=ok|unauthorized|slow|notfound&delay=MS (control endpoints do not count toward the counter).
//
// Recording: for every request the path, header NAMES, body size, Authorization present/absent, the sha256 prefix of the
// key (first 4 digits; the key itself is NEVER stored/logged), the source blocks in the prompt and the
// "page markers" (pageMarkerRe) in them are kept in memory and served through /__stats.
//
// Reply (chat mode): the tagged sections read by the Rust parser (crates/booksmith-ai/src/cite.rs):
// `<text>` (from the book text source, `[n: "quote"]`), `<memory>` (if there is a memory source), `<view>`, `<background>`, `<ask>`.
// The quote is taken as a real substring from the first of the `<<SRC-token id="n" kind=".." label=".." position="..">>` blocks in the
// prompt (it appears in the chunk text after `fold()` and whitespace collapsing, <= 15 words). The `realistic` mode also includes a
// sourceless text sentence (for the "Doğrulanamadı" view, i.e. "Could not be verified"); the `notfound` mode continues the chat after the NOT_FOUND line.
//
// Usage (CLI): node scripts/smoke/fake-provider.mjs  → the first line is `{"port":N,"url":"http://127.0.0.1:N/v1"}`.
import crypto from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

export const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const KEEP_REQUESTS = 200;
const MODES = ['ok', 'unauthorized', 'slow', 'notfound', 'realistic'];

/**
 * `<<SRC-token id="n" kind="text|notebook|highlight|other-book" label=".." position="..">>\ntext\n<</SRC-token>>` blocks
 * (prompt.rs `source_blocks`). If `kind` and `label` are missing (old format), `kind` counts as "text".
 */
export function parseSourceBlocks(userContent) {
  const blocks = [];
  const re =
    /<<SRC-([0-9a-f]+) id="(\d+)"(?: kind="([^"]*)")?(?: label="([^"]*)")? position="([^"]*)">>\n([\s\S]*?)\n<<\/SRC-\1>>/g;
  let match = re.exec(userContent);
  while (match !== null) {
    blocks.push({
      id: Number(match[2]),
      kind: match[3] ?? 'text',
      label: match[4] ?? null,
      position: match[5],
      text: match[6],
    });
    match = re.exec(userContent);
  }
  return blocks;
}

/** Chat mode reply: tagged sections (page/book independent, tied only to the blocks in the prompt). */
export function taggedReply(blocks, { rich = false } = {}) {
  const texts = blocks.filter((b) => b.kind === 'text');
  const memory = blocks.filter((b) => b.kind !== 'text');
  const first = texts[0];
  const second = texts[1];
  const parts = [];
  if (first !== undefined) {
    const quote = pickQuote(first.text);
    if (quote !== null) {
      const echo =
        rich && second !== undefined
          ? ` It is echoed a little later [${first.id}, ${second.id}].`
          : '';
      const mark = rich ? `[${first.id}: \u201C${quote}\u201D]` : `[${first.id}: "${quote}"]`;
      parts.push(`<text>The passage states this directly ${mark}.${echo}</text>`);
    } else {
      parts.push('NOT_FOUND');
    }
  } else {
    parts.push('NOT_FOUND');
  }
  if (rich && first !== undefined) {
    // A text sentence with no source: the verifier does not delete it, it marks it as "Doğrulanamadı" ("Could not be verified").
    parts.push('<text>He never trusted anyone in the village.</text>');
  }
  const other = memory.find((b) => b.kind === 'other-book');
  const own = memory.find((b) => b.kind !== 'other-book');
  const lines = [];
  if (other !== undefined) {
    lines.push(`In ${other.label ?? 'another book'} you marked a similar idea [${other.id}].`);
  }
  if (own !== undefined) {
    lines.push(`You noted something close to this yourself [${own.id}].`);
  }
  if (lines.length > 0) parts.push(`<memory>${lines.join(' ')}</memory>`);
  parts.push(
    '<view>I think that detail matters more than it first seems: it quietly sets up what the reader is meant to doubt.</view>',
  );
  if (rich) {
    parts.push(
      '<background>Authors of this period often let a small domestic detail carry the weight of a theme.</background>',
    );
  }
  parts.push('<ask>What did you make of it: a clue, or just atmosphere?</ask>');
  return parts.join('\n');
}

/**
 * A quote from the text that the verifier will accept: at most `maxWords` consecutive letter words.
 * It contains no square brackets, quotes or `:` (so it does not break the citation format); joined with plain spaces.
 */
export function pickQuote(text, maxWords = 6) {
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ w: m[0], at: m.index }));
  if (words.length === 0) return null;
  const start = Math.min(words.length - 1, Math.floor(words.length / 3));
  let quote = words[start].w;
  let end = words[start].at + quote.length;
  for (let i = start + 1; i < words.length && i < start + maxWords; i += 1) {
    // Only words adjacent by a single space: if punctuation intervenes, the quote ends there.
    if (words[i].at !== end + 1 || text[end] !== ' ') break;
    quote += ` ${words[i].w}`;
    end = words[i].at + words[i].w.length;
  }
  return quote;
}

function lastUserContent(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user' && typeof messages[i].content === 'string') {
      return messages[i].content;
    }
  }
  return '';
}

function sha4(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 4);
}

function json(res, status, value) {
  const text = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    connection: 'close',
  });
  res.end(text);
}

/**
 * Starts the fake server. `pageMarkerRe`: a regex that captures the page marker in the prompt body (first group =
 * page number); default `ZQPAGE(\d+)ZQ`.
 */
export async function startFakeProvider({ port = 0, pageMarkerRe = /ZQPAGE(\d+)ZQ/g } = {}) {
  const state = { mode: 'ok', delayMs: 0, requests: [], total: 0, aborted: 0 };
  const markerRe = new RegExp(
    pageMarkerRe.source,
    pageMarkerRe.flags.includes('g') ? pageMarkerRe.flags : `${pageMarkerRe.flags}g`,
  );

  const record = (entry) => {
    state.total += 1;
    state.requests.push(entry);
    if (state.requests.length > KEEP_REQUESTS) state.requests.shift();
  };

  const stats = () => {
    const chat = state.requests.filter((r) => r.kind === 'chat');
    const test = state.requests.filter((r) => r.kind === 'test');
    return {
      mode: state.mode,
      total: state.total,
      chat: chat.length,
      test: test.length,
      withAuth: state.requests.filter((r) => r.hasAuth).length,
      withoutAuth: state.requests.filter((r) => !r.hasAuth).length,
      aborted: state.aborted,
      requests: state.requests.map((r) => ({ ...r })),
    };
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${HOST}`);
    const route = url.pathname;

    // Control endpoints: not counted toward the counter.
    if (route === '/__stats') return json(res, 200, stats());
    if (route === '/__reset') {
      state.requests = [];
      state.total = 0;
      state.aborted = 0;
      return json(res, 200, { ok: true });
    }
    if (route === '/__mode') {
      const mode = url.searchParams.get('mode') ?? 'ok';
      if (!MODES.includes(mode)) return json(res, 400, { error: 'bad mode' });
      state.mode = mode;
      state.delayMs = Number(url.searchParams.get('delay') ?? state.delayMs) || 0;
      return json(res, 200, { mode: state.mode, delayMs: state.delayMs });
    }

    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) over = true;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      const auth = req.headers.authorization;
      const entry = {
        method: req.method,
        path: route,
        headerNames: Object.keys(req.headers).sort(),
        bodyBytes: size,
        hasAuth: typeof auth === 'string' && auth.length > 0,
        // Not the key itself: the sha256 prefix (4 digits) of the part after "Bearer ".
        keyHash4: typeof auth === 'string' ? sha4(auth.replace(/^Bearer\s+/i, '')) : null,
        kind: 'other',
        model: null,
        stream: null,
        sources: 0,
        positions: [],
        memoryBlocks: 0,
        kinds: [],
        labels: [],
        history: 0,
        bookChars: 0,
        pageMarkers: [],
        mode: state.mode,
      };

      if (req.method === 'GET' && route === '/v1/models') {
        record(entry);
        return json(res, 200, { object: 'list', data: [{ id: 'test-model', object: 'model' }] });
      }
      if (req.method !== 'POST' || route !== '/v1/chat/completions') {
        record(entry);
        return json(res, 404, { error: { message: 'not found' } });
      }

      let body = null;
      if (!over) {
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          body = null;
        }
      }
      const user = lastUserContent(body);
      entry.history = Array.isArray(body?.messages)
        ? body.messages.filter((m) => m?.role === 'assistant').length
        : 0;
      const blocks = parseSourceBlocks(user);
      entry.kind = blocks.length > 0 ? 'chat' : 'test';
      entry.model = typeof body?.model === 'string' ? body.model : null;
      entry.stream = body?.stream ?? null;
      entry.sources = blocks.length;
      entry.memoryBlocks = blocks.filter((b) => b.kind !== 'text').length;
      entry.kinds = blocks.map((b) => b.kind);
      entry.labels = blocks.filter((b) => b.label !== null).map((b) => b.label);
      entry.positions = blocks.map((b) => b.position);
      entry.bookChars = blocks.reduce((sum, b) => sum + Array.from(b.text).length, 0);
      const markers = new Set();
      for (const b of blocks) {
        for (const m of b.text.matchAll(markerRe)) markers.add(Number(m[1]));
      }
      entry.pageMarkers = [...markers].sort((a, b) => a - b);
      record(entry);

      if (over || body === null) return json(res, 400, { error: { message: 'bad request' } });

      if (state.mode === 'unauthorized') {
        return json(res, 401, {
          error: { message: 'Incorrect API key provided: FAKE-RAW-BODY-MARKER', type: 'auth' },
        });
      }

      const reply = () => {
        let content;
        if (entry.kind === 'test') content = 'ok';
        else if (state.mode === 'notfound' || blocks.length === 0) {
          // NOT_FOUND on a text question; the chat then continues.
          content =
            'NOT_FOUND\n<view>The text you have read does not say, but I would guess pride is part of it.</view>\n<ask>What do you think holds him back?</ask>';
        } else content = taggedReply(blocks, { rich: state.mode === 'realistic' });
        json(res, 200, {
          id: 'chatcmpl-fake',
          object: 'chat.completion',
          model: entry.model ?? 'test-model',
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: Math.ceil(size / 4), completion_tokens: 12 },
        });
      };

      if (state.mode === 'slow') {
        let closed = false;
        const timer = setTimeout(() => {
          if (!closed) reply();
        }, state.delayMs || 8000);
        res.on('close', () => {
          if (!res.writableEnded) {
            closed = true;
            clearTimeout(timer);
            state.aborted += 1;
          }
        });
        return undefined;
      }
      return reply();
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, resolve);
  });
  const address = server.address();
  const boundPort = typeof address === 'object' && address !== null ? address.port : port;

  return {
    host: HOST,
    port: boundPort,
    url: `http://${HOST}:${boundPort}/v1`,
    stats,
    setMode(mode, delayMs = 0) {
      if (!MODES.includes(mode)) throw new Error(`bilinmeyen kip: ${mode}`);
      state.mode = mode;
      state.delayMs = delayMs;
    },
    reset() {
      state.requests = [];
      state.total = 0;
      state.aborted = 0;
    },
    close() {
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const provider = await startFakeProvider();
  console.log(JSON.stringify({ port: provider.port, url: provider.url }));
  const stop = () => {
    void provider.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

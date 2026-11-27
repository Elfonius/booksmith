// Unit test of the fake provider (only 127.0.0.1; no external network).
import assert from 'node:assert/strict';
import test from 'node:test';

import { HOST, parseSourceBlocks, pickQuote, startFakeProvider } from './fake-provider.mjs';

const TOKEN = '0123456789ab';
const PAGE_5 = 'ZQPAGE5ZQ Kuzey rüzgarı eski kalenin duvarlarında uzun uzun esti. Sonra sustu.';
const PAGE_6 = 'ZQPAGE6ZQ Gelecek sayfanın sırrı burada saklı.';

function userMessage(blocks, question = 'What happens?') {
  const body = blocks
    .map(
      (b, i) =>
        `<<SRC-${TOKEN} id="${i + 1}" position="${b.position}">>\n${b.text}\n<</SRC-${TOKEN}>>\n`,
    )
    .join('');
  return `SOURCES\n${body}\nQUESTION\n${question}`;
}

async function post(provider, content, { key = 'sk-synthetic-AAAA1111', stream = false } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (key !== null) headers.authorization = `Bearer ${key}`;
  return fetch(`${provider.url}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: 'test-model',
      stream,
      messages: [
        { role: 'system', content: 'rules' },
        { role: 'user', content },
      ],
    }),
  });
}

const stats = async (provider) => (await fetch(`http://${HOST}:${provider.port}/__stats`)).json();

test('binds to 127.0.0.1 only, on a random free port', async () => {
  const provider = await startFakeProvider();
  try {
    assert.equal(provider.host, '127.0.0.1');
    assert.ok(provider.port > 0);
    assert.match(provider.url, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  } finally {
    await provider.close();
  }
});

test('parseSourceBlocks reads the prompt.rs block format', () => {
  const blocks = parseSourceBlocks(
    userMessage([
      { position: 'p. 5', text: PAGE_5 },
      { position: 'p. 6', text: PAGE_6 },
    ]),
  );
  assert.equal(blocks.length, 2);
  assert.deepEqual(
    blocks.map((b) => [b.id, b.position]),
    [
      [1, 'p. 5'],
      [2, 'p. 6'],
    ],
  );
  assert.equal(blocks[0].text, PAGE_5);
});

test('pickQuote returns a real substring of at most 6 words', () => {
  const quote = pickQuote(PAGE_5);
  assert.ok(quote.length > 0);
  assert.ok(PAGE_5.includes(quote), quote);
  assert.ok(quote.split(' ').length <= 6);
  assert.doesNotMatch(quote, /[\[\]":]/);
  assert.equal(pickQuote('...'), null);
});

test('pickQuote uses the real position when the first word repeats earlier in the text', () => {
  const text = 'counted a b. later the keeper counted 51 copper rings on the south wall today';
  const quote = pickQuote(text);
  assert.ok(text.includes(quote), quote);
  assert.ok(quote.split(' ').length >= 3, quote);
});

test('a chat answer cites [1: "quote"] with a real substring of the first source', async () => {
  const provider = await startFakeProvider();
  try {
    const response = await post(provider, userMessage([{ position: 'p. 5', text: PAGE_5 }]));
    assert.equal(response.status, 200);
    const value = await response.json();
    const content = value.choices[0].message.content;
    const match = /\[1: "([^"]+)"\]/.exec(content);
    assert.ok(match, content);
    assert.ok(PAGE_5.includes(match[1]), match[1]);
    assert.equal(value.model, 'test-model');
  } finally {
    await provider.close();
  }
});

test('stats record path, header names, body size, auth presence and a key hash prefix only', async () => {
  const provider = await startFakeProvider();
  try {
    await post(provider, userMessage([{ position: 'p. 5', text: PAGE_5 }]));
    await post(provider, 'Reply with the single word: ok', { key: null });
    const value = await stats(provider);
    assert.equal(value.total, 2);
    assert.equal(value.chat, 1);
    assert.equal(value.test, 1);
    assert.equal(value.withAuth, 1);
    assert.equal(value.withoutAuth, 1);
    const [chat, test] = value.requests;
    assert.equal(chat.path, '/v1/chat/completions');
    assert.ok(chat.headerNames.includes('authorization'));
    assert.ok(chat.bodyBytes > 100);
    assert.equal(chat.keyHash4.length, 4);
    assert.equal(test.hasAuth, false);
    assert.equal(test.keyHash4, null);
    // The key itself must not appear anywhere.
    assert.doesNotMatch(JSON.stringify(value), /AAAA1111|sk-synthetic/);
  } finally {
    await provider.close();
  }
});

test('page markers are collected from source blocks only', async () => {
  const provider = await startFakeProvider();
  try {
    await post(
      provider,
      `${userMessage([{ position: 'p. 5', text: PAGE_5 }], 'ZQPAGE9ZQ in the question')}`,
    );
    await post(
      provider,
      userMessage([
        { position: 'p. 5', text: PAGE_5 },
        { position: 'p. 6', text: PAGE_6 },
      ]),
    );
    const value = await stats(provider);
    assert.deepEqual(value.requests[0].pageMarkers, [5]);
    assert.deepEqual(value.requests[1].pageMarkers, [5, 6]);
    assert.equal(value.requests[1].sources, 2);
    assert.deepEqual(value.requests[1].positions, ['p. 5', 'p. 6']);
  } finally {
    await provider.close();
  }
});

test('unauthorized mode returns 401 with a body the app must never show', async () => {
  const provider = await startFakeProvider();
  try {
    provider.setMode('unauthorized');
    const response = await post(provider, userMessage([{ position: 'p. 5', text: PAGE_5 }]));
    assert.equal(response.status, 401);
    assert.match(await response.text(), /FAKE-RAW-BODY-MARKER/);
    assert.equal((await stats(provider)).total, 1);
  } finally {
    await provider.close();
  }
});

test('notfound mode answers NOT_FOUND and then keeps the conversation going', async () => {
  const provider = await startFakeProvider();
  try {
    provider.setMode('notfound');
    const response = await post(provider, userMessage([{ position: 'p. 5', text: PAGE_5 }]));
    const content = (await response.json()).choices[0].message.content;
    assert.ok(content.startsWith('NOT_FOUND\n'), content);
    assert.match(content, /<view>[^<]+<\/view>/);
    assert.match(content, /<ask>[^<]+<\/ask>/);
  } finally {
    await provider.close();
  }
});

test('slow mode delays the answer and counts an aborted client', async () => {
  const provider = await startFakeProvider();
  try {
    provider.setMode('slow', 5000);
    const controller = new AbortController();
    const pending = fetch(`${provider.url}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'test-model',
        messages: [{ role: 'user', content: userMessage([{ position: 'p. 5', text: PAGE_5 }]) }],
      }),
      signal: controller.signal,
    }).catch((error) => error);
    await new Promise((resolve) => setTimeout(resolve, 300));
    controller.abort();
    const outcome = await pending;
    assert.equal(outcome.name, 'AbortError');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const value = await stats(provider);
    assert.equal(value.total, 1);
    assert.equal(value.aborted, 1);
  } finally {
    await provider.close();
  }
});

test('realistic mode produces paragraph-end citation, curly-quoted quote, and [1, 2]', async () => {
  const provider = await startFakeProvider();
  try {
    provider.setMode('realistic');
    const response = await post(
      provider,
      userMessage([
        { position: 'p. 5', text: PAGE_5 },
        { position: 'p. 6', text: PAGE_6 },
      ]),
    );
    assert.equal(response.status, 200);
    const content = (await response.json()).choices[0].message.content;
    assert.match(content, /\[1: “[^”]+”\]/);
    assert.match(content, /\[1, 2\]/);
    // Chat mode: tagged sections, a text sentence with no source, and general knowledge.
    for (const tag of ['text', 'view', 'background', 'ask']) {
      assert.match(content, new RegExp(`<${tag}>[^<]+</${tag}>`), tag);
    }
    assert.match(content, /<text>He never trusted anyone in the village\.<\/text>/);
  } finally {
    await provider.close();
  }
});

test('__mode, __reset and /v1/models control endpoints work and are not counted', async () => {
  const provider = await startFakeProvider();
  try {
    const set = await fetch(`http://${HOST}:${provider.port}/__mode?mode=unauthorized`, {
      method: 'POST',
    });
    assert.equal((await set.json()).mode, 'unauthorized');
    const bad = await fetch(`http://${HOST}:${provider.port}/__mode?mode=nope`, { method: 'POST' });
    assert.equal(bad.status, 400);
    assert.equal((await stats(provider)).total, 0);
    const models = await fetch(`${provider.url}/models`);
    assert.equal(models.status, 200);
    assert.equal((await stats(provider)).total, 1);
    await fetch(`http://${HOST}:${provider.port}/__reset`, { method: 'POST' });
    assert.equal((await stats(provider)).total, 0);
  } finally {
    await provider.close();
  }
});

function memoryMessage() {
  const text = `<<SRC-${TOKEN} id="1" kind="text" position="p. 5">>\n${PAGE_5}\n<</SRC-${TOKEN}>>\n`;
  const other = `<<SRC-${TOKEN} id="2" kind="other-book" label="Othello" position="5">>\nJealousy poisons the mind.\n<</SRC-${TOKEN}>>\n`;
  const note = `<<SRC-${TOKEN} id="3" kind="notebook" label="Moby-Dick" position="1">>\nMy own line.\n<</SRC-${TOKEN}>>\n`;
  return `SOURCES\n${text}${other}${note}\nQUESTION\nWhy?`;
}

test('parseSourceBlocks reads kind and label of memory blocks (ADR-069)', () => {
  const blocks = parseSourceBlocks(memoryMessage());
  assert.deepEqual(
    blocks.map((b) => [b.id, b.kind, b.label, b.position]),
    [
      [1, 'text', null, 'p. 5'],
      [2, 'other-book', 'Othello', '5'],
      [3, 'notebook', 'Moby-Dick', '1'],
    ],
  );
});

test('a chat answer cites the memory sources it was given and stats record kinds, labels and history', async () => {
  const provider = await startFakeProvider();
  try {
    const response = await fetch(`${provider.url}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer sk-synthetic-AAAA1111',
      },
      body: JSON.stringify({
        model: 'test-model',
        messages: [
          { role: 'user', content: 'first' },
          { role: 'assistant', content: '<view>earlier</view>' },
          { role: 'user', content: memoryMessage() },
        ],
      }),
    });
    const content = (await response.json()).choices[0].message.content;
    assert.match(
      content,
      /<memory>In Othello you marked a similar idea \[2\]\. You noted something close to this yourself \[3\]\.<\/memory>/,
    );
    const [entry] = (await stats(provider)).requests;
    assert.equal(entry.memoryBlocks, 2);
    assert.deepEqual(entry.kinds, ['text', 'other-book', 'notebook']);
    assert.deepEqual(entry.labels, ['Othello', 'Moby-Dick']);
    assert.equal(entry.history, 1);
  } finally {
    await provider.close();
  }
});

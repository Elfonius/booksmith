// `vite preview` launcher: pure argument builder and ready-wait (no network, vite or browser needed).
import assert from 'node:assert/strict';
import test from 'node:test';

import * as preview from './preview.mjs';

test('previewCommand builds the vite preview argv on a strict local port', () => {
  const cmd = preview.previewCommand({ root: 'C:/repo', port: 4310 });
  assert.equal(cmd.args[0].replaceAll('\\', '/'), 'C:/repo/node_modules/vite/bin/vite.js');
  assert.deepEqual(cmd.args.slice(1), [
    'preview',
    '--port',
    '4310',
    '--strictPort',
    '--host',
    '127.0.0.1',
  ]);
  assert.equal(cmd.base, 'http://127.0.0.1:4310/');
  assert.equal(cmd.command, process.execPath);
});

test('startPreview waits until the server answers and returns a stop function', async () => {
  let calls = 0;
  const killed = [];
  const fake = {
    kill: () => killed.push('kill'),
  };
  const result = await preview.startPreview({
    root: 'C:/repo',
    port: 4311,
    spawnImpl: () => fake,
    existsImpl: () => true,
    fetchImpl: async () => {
      calls += 1;
      if (calls < 3) throw new Error('not ready');
      return { ok: true };
    },
    intervalMs: 1,
  });
  assert.equal(calls, 3);
  assert.equal(result.base, 'http://127.0.0.1:4311/');
  assert.equal(result.server, fake);
  result.stop();
  assert.deepEqual(killed, ['kill']);
});

test('startPreview kills the child and throws when the server never answers', async () => {
  const killed = [];
  await assert.rejects(
    preview.startPreview({
      root: 'C:/repo',
      port: 4312,
      spawnImpl: () => ({ kill: () => killed.push('kill') }),
      existsImpl: () => true,
      fetchImpl: async () => {
        throw new Error('down');
      },
      attempts: 3,
      intervalMs: 1,
    }),
    /vite preview did not start/,
  );
  assert.deepEqual(killed, ['kill']);
});

test('startPreview refuses to start without dist/index.html and says to run pnpm build', async () => {
  let spawned = 0;
  const seen = [];
  await assert.rejects(
    preview.startPreview({
      root: 'C:/repo',
      port: 4313,
      spawnImpl: () => {
        spawned += 1;
        return { kill() {} };
      },
      existsImpl: (file) => {
        seen.push(String(file).replaceAll('\\', '/'));
        return false;
      },
    }),
    /pnpm build/,
  );
  assert.equal(spawned, 0);
  assert.deepEqual(seen, ['C:/repo/dist/index.html']);
});

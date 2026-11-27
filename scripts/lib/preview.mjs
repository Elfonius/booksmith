// `vite preview` launcher: shared by ui-shot.mjs and the real-mode matrix's `--target mock` path (no copy).
// Node built-ins only; vite runs from the repo root's node_modules. `pnpm build` must run first (dist/).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Command line: `node <root>/node_modules/vite/bin/vite.js preview --port <p> --strictPort --host 127.0.0.1`.
 * @param {{ root: string; port: number; host?: string }} o
 */
export function previewCommand({ root, port, host = '127.0.0.1' }) {
  return {
    command: process.execPath,
    args: [
      join(root, 'node_modules', 'vite', 'bin', 'vite.js'),
      'preview',
      '--port',
      String(port),
      '--strictPort',
      '--host',
      host,
    ],
    base: `http://${host}:${port}/`,
  };
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Starts the server and waits until it responds (default 60 x 250 ms). If there is no response the child process
 * is killed and an error is thrown. Returns: `{ server, base, stop }`.
 * @param {{ root: string; port: number; host?: string; attempts?: number; intervalMs?: number; spawnImpl?: Function; fetchImpl?: Function; existsImpl?: Function }} o
 */
export async function startPreview({
  root,
  port,
  host,
  attempts = 60,
  intervalMs = 250,
  spawnImpl = spawn,
  fetchImpl = fetch,
  existsImpl = existsSync,
}) {
  // If there is no production build, do not wait 60 x 250 ms for nothing: give an explicit instruction.
  if (!existsImpl(join(root, 'dist', 'index.html'))) {
    throw new Error(
      'dist/index.html not found: run `pnpm build` first (vite preview serves dist/)',
    );
  }
  const { command, args, base } = previewCommand({ root, port, host });
  const server = spawnImpl(command, args, { cwd: root, stdio: 'ignore' });
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetchImpl(base);
      if (response.ok) return { server, base, stop: () => server.kill() };
    } catch {
      // The server is not ready yet.
    }
    await wait(intervalMs);
  }
  server.kill();
  throw new Error('vite preview did not start');
}

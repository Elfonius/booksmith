import react from '@vitejs/plugin-react';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  test: {
    exclude: [...configDefaults.exclude, '**/target/**'],
    // Wall-clock budgets under load (see src/test/setup.ts); passing tests still finish immediately.
    setupFiles: ['./src/test/setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  server: {
    host: 'localhost',
    port: 1420,
    strictPort: true,
  },
  build: {
    target: 'chrome105',
  },
});

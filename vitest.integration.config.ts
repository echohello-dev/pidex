import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    name: 'integration',
    environment: 'jsdom',
    include: ['tests/integration/**/*.test.tsx', 'tests/integration/**/*.test.ts'],
    globals: false,
    setupFiles: ['./tests/integration/setup.ts'],
    // Rendering the workbench in jsdom is fast on an idle machine and slow
    // on a loaded one. The budget keeps a slow render from reading as a
    // failure.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
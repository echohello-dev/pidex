import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'unit',
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
    globals: false,
    // The workbench tests build real Git repositories in temporary folders and
    // spawn around a dozen Git processes per case. Vitest's five second
    // default fails them on a loaded machine, so the lane carries the same
    // budget as the Electron e2e lane.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    passWithNoTests: true,
    // Property tests sign with real crypto; the 5 s default fails when the whole repo runs in parallel.
    testTimeout: 30_000,
  },
});

import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    passWithNoTests: true,
    // Real signatures and real file stores: the 5 s default is too tight when the whole repo runs in parallel.
    testTimeout: 60_000,
  },
});

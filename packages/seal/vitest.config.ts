import { defineConfig } from 'vitest/config';
import { PROPERTY_TIMEOUT_MS } from './src/testing/config.ts';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    passWithNoTests: true,
    testTimeout: PROPERTY_TIMEOUT_MS,
  },
});

import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const alias = {
  '@registry-test': fileURLToPath(new URL('../registry/src', import.meta.url)),
};
const common = {
  setupFiles: ['./src/testing/setup.ts'],
  testTimeout: 30_000,
  passWithNoTests: true,
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          ...common,
          name: 'node',
          environment: 'node',
          include: ['src/**/*.test.ts', 'src/**/*.property.test.ts', 'build/**/*.test.ts'],
        },
      },
      {
        resolve: { alias },
        test: {
          ...common,
          name: 'jsdom',
          environment: 'jsdom',
          include: ['src/**/*.test.tsx'],
        },
      },
    ],
  },
});

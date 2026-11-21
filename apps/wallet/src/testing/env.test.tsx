import { expect, it } from 'vitest';

it('runs *.test.tsx under jsdom', () => {
  expect(typeof document).toBe('object');
});

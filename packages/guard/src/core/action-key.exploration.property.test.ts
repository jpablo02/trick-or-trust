// Bug condition exploration for H31 (task 1 of guard-retry-key-bind-fixes).
// These properties encode the EXPECTED behavior and are meant to FAIL on unfixed code.
// The action-key module does not exist yet, so they go through `actionHash` in `../cooldown.ts`.
// Validates: Requirements 1.1, 1.2 (defect), 2.1, 2.2 (expected)
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { actionHash } from '../cooldown.js';

describe('H31 exploration: action hash covers only executed content', () => {
  it('ignores the descriptive `explanation` field (any two strings)', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        expect(actionHash('executeBash', { command: 'echo a', explanation: a })).toBe(
          actionHash('executeBash', { command: 'echo a', explanation: b }),
        );
      }),
      { numRuns: 25 },
    );
  });

  it('ignores whitespace around and inside a shell command', () => {
    expect(actionHash('executeBash', { command: 'echo  a ' })).toBe(actionHash('executeBash', { command: 'echo a' }));
  });

  it('treats Crew-style shell calls (tool_name is the command text) as the same action', () => {
    expect(actionHash('echo prueba negada', { command: 'echo prueba negada', explanation: 'x' })).toBe(
      actionHash('echo  prueba negada ', { command: ' echo  prueba negada', explanation: 'y' }),
    );
  });
});

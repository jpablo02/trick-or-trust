import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseStatusOutput } from './agent-status.js';

describe('parseStatusOutput shape property', () => {
  // Feature: doctor-command, Property 16: Agent status parsing (output shape)
  it('output holds only enumerations and a date, never line content', () => {
    // **Validates: Requirements 8.7**
    fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 8 }), (lines) => {
        const status = parseStatusOutput(0, lines);
        expect(Object.keys(status).every((k) => ['keyReadable', 'protection', 'binding', 'expires'].includes(k))).toBe(true);
        expect(['valid', 'not-valid', 'none', 'unreadable', 'unknown']).toContain(status.binding);
        if (status.expires !== undefined) expect(status.expires).toMatch(/^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/);
      }),
      { numRuns: 100 },
    );
  });
});

// Feature: doctor-command, Property 16: Agent status parsing
// **Validates: Requirements 8.3, 8.4, 8.5, 8.6, 8.8**
import fc from 'fast-check';
import { STATUS_MESSAGES } from '@trick-or-trust/guard';
import { describe, expect, it } from 'vitest';
import { parseStatusOutput } from './agent-status.js';

const fill = (t: string, v: Record<string, string>): string => t.replace(/\{(\w+)\}/g, (w, n: string) => v[n] ?? w);

const word = fc.stringMatching(/^[a-z]{1,10}$/);
const reason = fc.array(word, { minLength: 1, maxLength: 4 }).map((w) => w.join(' '));
const level = fc.constantFrom('strong', 'weak', 'mode-only');
const expiry = fc
  .date({ min: new Date('2000-01-01T00:00:00.000Z'), max: new Date('2100-01-01T00:00:00.000Z'), noInvalidDate: true })
  .map((d) => d.toISOString());

type Binding = 'valid' | 'not-valid' | 'none' | 'unreadable';

const bindingCase = fc.oneof(
  fc.constant({ binding: 'valid' as Binding, lines: [STATUS_MESSAGES.valid] }),
  reason.map((r) => ({ binding: 'not-valid' as Binding, lines: [fill(STATUS_MESSAGES.notValid, { reason: r })] })),
  fc.constant({
    binding: 'none' as Binding,
    lines: [STATUS_MESSAGES.noBinding, fill(STATUS_MESSAGES.notValid, { reason: 'no binding' })],
  }),
  word.map((p) => ({
    binding: 'unreadable' as Binding,
    lines: [fill(STATUS_MESSAGES.bindingUnreadable, { path: p })],
  })),
);

describe('agent status parsing', () => {
  it('Property 16: parses protection, binding and expiry; keyReadable iff exit is 0', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -2, max: 3 }),
        word,
        level,
        bindingCase,
        fc.option(expiry, { nil: undefined }),
        (exit, didSuffix, lvl, b, exp) => {
          const lines = [
            fill(STATUS_MESSAGES.agentDid, { did: `did:jwk:${didSuffix}` }),
            fill(STATUS_MESSAGES.protection, { level: lvl }),
            ...(exp !== undefined ? [fill(STATUS_MESSAGES.expires, { date: exp })] : []),
            ...b.lines,
          ];
          const status = parseStatusOutput(exit, lines);
          expect(status.keyReadable).toBe(exit === 0);
          if (exit === 0) {
            expect(status.protection).toBe(lvl);
            expect(status.binding).toBe(b.binding);
            expect(status.expires).toBe(exp);
          } else {
            expect(status.binding).toBe('unknown');
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { HOME, makeCtx } from '../testing/checks.js';
import { payChecks } from './pay.js';

const store = path.win32.join(HOME, '.trick-or-trust', 'agent');
const files = (text: string): Record<string, string> => ({
  [path.win32.join(store, 'pay-key.json')]: text,
  [path.win32.join(store, 'mandates.json')]: text,
  [path.win32.join(store, 'payment-spend.json')]: text,
  [path.win32.join('C:\\repo', '.kiro/settings/mcp.json')]: text,
  [path.win32.join(HOME, '.kiro/settings/mcp.json')]: text,
});

describe('pay checks on arbitrary file text', () => {
  it('never throw, never leak the text, and never fail a data check', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 6, maxLength: 60 }), async (text) => {
        const { ctx } = makeCtx({ files: files(text) });
        for (const c of payChecks.filter((x) => x.id !== 'pay.hooks.intact')) {
          const out = await c.run(ctx);
          expect(['ok', 'warn', 'skip', 'fail']).toContain(out.status);
          if (c.severity === 'warning') expect(out.status).not.toBe('fail');
          expect(JSON.stringify(out)).not.toContain(JSON.stringify(text).slice(1, -1));
        }
      }),
      { numRuns: 100 },
    );
  });
});
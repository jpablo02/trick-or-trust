// Feature: agent-key-store-protection, Property 8: DPAPI failures carry only a fixed code
// **Validates: Requirements 5.7**
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ProcessRunner } from './deps.js';
import { createDpapi } from './dpapi.js';

const CODES = ['dpapi_unsupported', 'dpapi_failed', 'dpapi_timeout', 'dpapi_bad_output'];
const MAX = 64 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const base64Text = fc
  .uint8Array({ minLength: 1, maxLength: 96 })
  .map((b) => Buffer.from(b).toString('base64'));

const stdoutText = fc.oneof(
  { weight: 3, arbitrary: base64Text },
  { weight: 3, arbitrary: fc.string({ maxLength: 120 }) },
  { weight: 2, arbitrary: fc.tuple(base64Text, fc.constantFrom('\n', ' ', '\r\n', '')).map(([a, w]) => w + a + w) },
  { weight: 1, arbitrary: fc.constantFrom('', '   ', '\n', 'QUJD=', '=QUJD', 'QU JD', 'SECRET key material') },
  { weight: 1, arbitrary: fc.integer({ min: MAX - 2, max: MAX + 4 }).map((n) => 'A'.repeat(n)) },
);

const runnerResult = fc.record({
  code: fc.oneof(fc.constant(0), fc.integer({ min: -2, max: 300 })),
  timedOut: fc.boolean(),
  stdout: stdoutText,
});

function runnerOf(res: { code: number; timedOut: boolean; stdout: string }): ProcessRunner {
  return { run: async () => res };
}

describe('Property 8: DPAPI failures carry only a fixed code', () => {
  it('succeeds only for exit 0 with valid base64 within 64 KiB; failures hold only a fixed code', async () => {
    await fc.assert(
      fc.asyncProperty(
        runnerResult,
        fc.constantFrom('protect', 'unprotect' as const),
        async (res, method) => {
          const dpapi = createDpapi(runnerOf(res), 'C:\\Windows');
          const out = await dpapi[method as 'protect' | 'unprotect']('QUJD');
          const trimmed = res.stdout.trim();
          const shouldSucceed =
            res.code === 0 &&
            !res.timedOut &&
            trimmed.length > 0 &&
            trimmed.length <= MAX &&
            BASE64_RE.test(trimmed);

          expect(out.ok).toBe(shouldSucceed);
          if (out.ok) {
            expect(out.value).toBe(trimmed);
          } else {
            expect(Object.keys(out).sort()).toEqual(['code', 'ok']);
            expect(CODES).toContain(out.code);
            const serialized = JSON.stringify(out);
            if (trimmed.length > 0) {
              // Every failure value is exactly a fixed code, so no child output can be inside.
              expect(CODES.some((c) => serialized === JSON.stringify({ ok: false, code: c }))).toBe(true);
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('never leaks a unique marker from stdout into a failure value', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 8, maxLength: 24 }).filter((s) => s.trim().length >= 8),
        fc.integer({ min: 1, max: 255 }),
        fc.boolean(),
        async (marker, code, timedOut) => {
          const stdout = `LEAK<${marker}>`;
          const dpapi = createDpapi(runnerOf({ code, timedOut, stdout }), 'C:\\Windows');
          for (const out of [await dpapi.protect('QUJD'), await dpapi.unprotect('QUJD')]) {
            expect(out.ok).toBe(false);
            expect(JSON.stringify(out)).not.toContain(marker);
            expect(JSON.stringify(out)).not.toContain('LEAK');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('maps a throwing runner and a missing system root to fixed codes', async () => {
    const throwing: ProcessRunner = {
      run: async () => {
        throw new Error('child said SECRET');
      },
    };
    const a = await createDpapi(throwing, 'C:\\Windows').protect('QUJD');
    expect(a).toEqual({ ok: false, code: 'dpapi_failed' });
    const b = await createDpapi(runnerOf({ code: 0, timedOut: false, stdout: 'QUJD' }), undefined).protect('QUJD');
    expect(b).toEqual({ ok: false, code: 'dpapi_unsupported' });
  });
});

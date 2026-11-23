// Feature: agent-key-store-protection, Property 7: DPAPI data travels only on stdin
// **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.6**
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ProcessRunner } from './deps.js';
import { createDpapi } from './dpapi.js';

interface Call {
  file: string;
  args: readonly string[];
  opts: { input?: string; timeoutMs: number };
}

function fakeRunner(calls: Call[]): ProcessRunner {
  return {
    run: async (file, args, opts) => {
      calls.push({ file, args: [...args], opts: { ...opts } });
      return { code: 0, stdout: 'QUJD', timedOut: false };
    },
  };
}

const SYSTEM_ROOT = 'C:\\Windows';
const EXPECTED_FILE = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

// Non-empty plaintext bytes, long enough that an accidental substring match is negligible.
const plainBase64 = fc
  .uint8Array({ minLength: 24, maxLength: 256 })
  .map((bytes) => Buffer.from(bytes).toString('base64'));

describe('Property 7: DPAPI data travels only on stdin', () => {
  it('protect and unprotect use fixed args, absolute PowerShell, timeout 20000 and data only in input', async () => {
    const refCalls: Call[] = [];
    const ref = createDpapi(fakeRunner(refCalls), SYSTEM_ROOT);
    await ref.protect('AAAA');
    await ref.unprotect('AAAA');
    const [refProtect, refUnprotect] = refCalls;

    await fc.assert(
      fc.asyncProperty(plainBase64, async (data) => {
        const calls: Call[] = [];
        const dpapi = createDpapi(fakeRunner(calls), SYSTEM_ROOT);
        await dpapi.protect(data);
        await dpapi.unprotect(data);
        expect(calls).toHaveLength(2);

        const [protect, unprotect] = calls;
        expect(protect!.args).toEqual(refProtect!.args);
        expect(unprotect!.args).toEqual(refUnprotect!.args);

        for (const call of calls) {
          expect(call.file).toBe(EXPECTED_FILE);
          expect(call.args).toContain('-NoProfile');
          expect(call.args).toContain('-NonInteractive');
          expect(call.opts.timeoutMs).toBe(20000);
          expect(call.opts.input).toBe(data);
          expect(call.file.includes(data)).toBe(false);
          for (const arg of call.args) expect(arg.includes(data)).toBe(false);
        }
      }),
      { numRuns: 100 },
    );
  });
});

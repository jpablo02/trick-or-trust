import { describe, expect, it } from 'vitest';
import { createDpapi, DPAPI_TIMEOUT_MS } from './dpapi.js';
import { createFakeRunner, createVirtualClock, measureElapsed } from './testing/index.js';

const EXPECTED_FILE = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

describe('createDpapi', () => {
  it('runs absolute Windows PowerShell with fixed arguments and data only on stdin', async () => {
    const runner = createFakeRunner(() => ({ code: 0, stdout: 'QUJD\r\n', timedOut: false }));
    const dpapi = createDpapi(runner, 'C:\\Windows\\');
    expect(await dpapi.protect('c2VjcmV0')).toEqual({ ok: true, value: 'QUJD' });
    expect(await dpapi.unprotect('YmxvYg==')).toEqual({ ok: true, value: 'QUJD' });

    const [p, u] = runner.calls;
    for (const call of [p!, u!]) {
      expect(call.file).toBe(EXPECTED_FILE);
      expect(call.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand']);
      expect(call.args).toHaveLength(4);
      expect(call.timeoutMs).toBe(DPAPI_TIMEOUT_MS);
    }
    expect(p!.input).toBe('c2VjcmV0');
    expect(u!.input).toBe('YmxvYg==');

    const script = (args: readonly string[]): string => Buffer.from(args[3]!, 'base64').toString('utf16le');
    expect(script(p!.args)).toContain('ProtectedData]::Protect(');
    expect(script(u!.args)).toContain('ProtectedData]::Unprotect(');
    expect(script(p!.args)).toContain('CurrentUser');
  });

  it('maps timeout, non-zero exit, thrown runner and bad output to fixed codes', async () => {
    const run = (r: { code: number | null; stdout: string; timedOut: boolean }) =>
      createDpapi(createFakeRunner(() => r), 'C:\\Windows').unprotect('QUJD');
    expect(await run({ code: null, stdout: '', timedOut: true })).toEqual({ ok: false, code: 'dpapi_timeout' });
    expect(await run({ code: 1, stdout: 'QUJD', timedOut: false })).toEqual({ ok: false, code: 'dpapi_failed' });
    expect(await run({ code: 0, stdout: 'not base64!', timedOut: false })).toEqual({ ok: false, code: 'dpapi_bad_output' });
    expect(await createDpapi(createFakeRunner(), undefined).protect('QUJD')).toEqual({ ok: false, code: 'dpapi_unsupported' });
  });

  it('measures the DPAPI step with an injected clock and with performance.now', async () => {
    const clock = createVirtualClock(1000, false);
    const runner = createFakeRunner(async () => {
      await clock.advance(350); // stands in for the PowerShell start-up time
      return { code: 0, stdout: 'QUJD', timedOut: false };
    });
    const virtual = await measureElapsed(() => createDpapi(runner, 'C:\\Windows').unprotect('QUJD'), () => clock.now());
    expect(virtual.value.ok).toBe(true);
    expect(virtual.elapsedMs).toBe(350);

    const real = await measureElapsed(() => createDpapi(createFakeRunner(() => ({ code: 0, stdout: 'QUJD', timedOut: false })), 'C:\\Windows').unprotect('QUJD'));
    expect(real.elapsedMs).toBeGreaterThanOrEqual(0);
  });
});

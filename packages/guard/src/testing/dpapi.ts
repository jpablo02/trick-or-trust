// Test support only. Reversible fake `Dpapi` that records calls. The "blob" is the plain base64
// wrapped in a fixed marker, so `unprotect(protect(x)) === x` and foreign input is rejected.
import type { Dpapi, DpapiErrorCode, DpapiResult } from '../deps.js';

export const FAKE_DPAPI_PREFIX = 'RFBBUEk6'; // base64("DPAPI:")

export interface FakeDpapi extends Dpapi {
  readonly protectCalls: readonly string[];
  readonly unprotectCalls: readonly string[];
  /** Makes later calls fail with `code` (all, or only `times`). `undefined` restores normal behavior. */
  failWith(code: DpapiErrorCode | undefined, times?: number): void;
}

export function createFakeDpapi(): FakeDpapi {
  const protectCalls: string[] = [];
  const unprotectCalls: string[] = [];
  let failure: { code: DpapiErrorCode; times: number } | undefined;

  const takeFailure = (): DpapiResult | undefined => {
    if (failure === undefined) return undefined;
    const { code } = failure;
    if (failure.times !== Infinity && --failure.times <= 0) failure = undefined;
    return { ok: false, code };
  };

  return {
    protectCalls,
    unprotectCalls,
    failWith(code, times = Infinity) {
      failure = code === undefined ? undefined : { code, times };
    },
    async protect(plainBase64) {
      protectCalls.push(plainBase64);
      const failed = takeFailure();
      if (failed !== undefined) return failed;
      return { ok: true, value: FAKE_DPAPI_PREFIX + plainBase64 };
    },
    async unprotect(blobBase64) {
      unprotectCalls.push(blobBase64);
      const failed = takeFailure();
      if (failed !== undefined) return failed;
      if (!blobBase64.startsWith(FAKE_DPAPI_PREFIX)) return { ok: false, code: 'dpapi_failed' };
      return { ok: true, value: blobBase64.slice(FAKE_DPAPI_PREFIX.length) };
    },
  };
}

// Test support only. Reversible fake `Dpapi` that records its calls (the Guard's fake is not exported).
import type { Dpapi, DpapiErrorCode, DpapiResult } from '@trick-or-trust/guard';

export const FAKE_DPAPI_PREFIX = 'RFBBUEk6'; // base64("DPAPI:")

export interface FakeDpapi extends Dpapi {
  readonly protectCalls: number;
  readonly unprotectCalls: number;
  /** Makes later calls fail with `code`. `undefined` restores normal behavior. */
  failWith(code: DpapiErrorCode | undefined): void;
}

export function createFakeDpapi(): FakeDpapi {
  let protects = 0;
  let unprotects = 0;
  let failure: DpapiErrorCode | undefined;
  return {
    get protectCalls() {
      return protects;
    },
    get unprotectCalls() {
      return unprotects;
    },
    failWith(code) {
      failure = code;
    },
    async protect(plainBase64): Promise<DpapiResult> {
      protects += 1;
      if (failure !== undefined) return { ok: false, code: failure };
      return { ok: true, value: FAKE_DPAPI_PREFIX + plainBase64 };
    },
    async unprotect(blobBase64): Promise<DpapiResult> {
      unprotects += 1;
      if (failure !== undefined) return { ok: false, code: failure };
      if (!blobBase64.startsWith(FAKE_DPAPI_PREFIX)) return { ok: false, code: 'dpapi_failed' };
      return { ok: true, value: blobBase64.slice(FAKE_DPAPI_PREFIX.length) };
    },
  };
}

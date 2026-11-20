import { describe, expect, it } from 'vitest';
import { guard } from './guard.js';
import { MAX_INPUT_BYTES } from './validate.js';

const ok = { ok: true, value: 1 } as const;

describe('guard', () => {
  it('passes through the result of fn', async () => {
    const f = guard(async (_s: string) => ok);
    expect(await f('x')).toEqual(ok);
  });

  it('rejects null and undefined without calling fn', async () => {
    let calls = 0;
    const f = guard((_a: unknown) => {
      calls++;
      return ok;
    });
    expect(await f(null)).toEqual({ ok: false, reason: 'invalid_input' });
    expect(await f(undefined)).toEqual({ ok: false, reason: 'invalid_input' });
    expect(calls).toBe(0);
  });

  it('rejects input over 64 KiB without calling fn', async () => {
    let calls = 0;
    const f = guard((_a: unknown) => {
      calls++;
      return ok;
    });
    expect(await f('a'.repeat(MAX_INPUT_BYTES + 1))).toEqual({ ok: false, reason: 'invalid_input' });
    expect(await f({ p: 'a'.repeat(MAX_INPUT_BYTES + 1) })).toEqual({ ok: false, reason: 'invalid_input' });
    expect(calls).toBe(0);
  });

  it('accepts input of exactly 64 KiB', async () => {
    const f = guard((_a: string) => ok);
    expect(await f('a'.repeat(MAX_INPUT_BYTES))).toEqual(ok);
  });

  it('converts a synchronous throw into verification_error', async () => {
    const f = guard((_a: string): never => {
      throw new Error('secret detail');
    });
    expect(await f('x')).toEqual({ ok: false, reason: 'verification_error' });
  });

  it('converts a rejection into verification_error', async () => {
    const f = guard(async (_a: string): Promise<never> => {
      throw new Error('boom');
    });
    expect(await f('x')).toEqual({ ok: false, reason: 'verification_error' });
  });

  it('converts a thrown non-Error value into verification_error', async () => {
    const f = guard((_a: string): never => {
      throw 'nope';
    });
    expect(await f('x')).toEqual({ ok: false, reason: 'verification_error' });
  });
});

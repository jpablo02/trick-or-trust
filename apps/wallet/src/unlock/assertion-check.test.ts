import { describe, expect, it } from 'vitest';
import { assertionCheck, type AssertionInput, type ExpectedAssertion } from './assertion-check';

const enc = new TextEncoder();
const b64u = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const expected: ExpectedAssertion = {
  credentialId: new Uint8Array([1, 2, 3]),
  challenge: new Uint8Array(32).fill(7),
  origin: 'https://wallet.example',
  rpId: 'wallet.example',
};

async function build(
  over: { type?: string; origin?: string; flags?: number; rpId?: string; credentialId?: Uint8Array } = {},
): Promise<AssertionInput> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(over.rpId ?? expected.rpId)));
  const authenticatorData = new Uint8Array(37);
  authenticatorData.set(hash, 0);
  authenticatorData[32] = over.flags ?? 0x05;
  return {
    credentialId: over.credentialId ?? expected.credentialId,
    clientDataJSON: enc.encode(
      JSON.stringify({
        type: over.type ?? 'webauthn.get',
        challenge: b64u(expected.challenge),
        origin: over.origin ?? expected.origin,
      }),
    ),
    authenticatorData,
  };
}

describe('assertionCheck', () => {
  it('accepts a fully matching assertion', async () => {
    expect(await assertionCheck(await build(), expected)).toEqual({ ok: true });
  });

  it.each([
    [{ type: 'webauthn.create' }, 'wrong_type'],
    [{ origin: 'https://evil.example' }, 'origin_mismatch'],
    [{ flags: 0x01 }, 'not_user_verified'],
    [{ rpId: 'other.example' }, 'rp_mismatch'],
    [{ credentialId: new Uint8Array([9]) }, 'credential_mismatch'],
  ] as const)('rejects %j', async (over, reason) => {
    expect(await assertionCheck(await build(over), expected)).toEqual({ ok: false, reason });
  });

  it('rejects a different challenge', async () => {
    const r = await assertionCheck(await build(), { ...expected, challenge: new Uint8Array(32).fill(8) });
    expect(r).toEqual({ ok: false, reason: 'challenge_mismatch' });
  });

  it('rejects malformed bytes without throwing', async () => {
    const good = await build();
    const cases: AssertionInput[] = [
      { ...good, clientDataJSON: new Uint8Array([0xff, 0xfe]) },
      { ...good, clientDataJSON: enc.encode('[]') },
      { ...good, authenticatorData: new Uint8Array(10) },
      { ...good, authenticatorData: new Uint8Array(0) },
      { credentialId: undefined, clientDataJSON: undefined, authenticatorData: undefined } as unknown as AssertionInput,
    ];
    for (const c of cases) expect((await assertionCheck(c, expected)).ok).toBe(false);
  });
});

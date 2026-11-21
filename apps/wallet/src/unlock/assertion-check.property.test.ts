import * as fc from 'fast-check';
import { describe, it } from 'vitest';
import { assertionCheck, type AssertionInput, type ExpectedAssertion } from './assertion-check';

const RUNS = 100;
const enc = new TextEncoder();
const b64u = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

interface Parts {
  readonly expected: ExpectedAssertion;
  readonly type: string;
  readonly challenge: Uint8Array;
  readonly origin: string;
  readonly rpIdForHash: string;
  readonly flags: number;
  readonly credentialId: Uint8Array;
  readonly tail: Uint8Array;
}

async function build(p: Parts): Promise<AssertionInput> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(p.rpIdForHash)));
  const authenticatorData = new Uint8Array(37 + p.tail.length);
  authenticatorData.set(hash, 0);
  authenticatorData[32] = p.flags;
  authenticatorData.set(p.tail, 37);
  return {
    credentialId: p.credentialId,
    clientDataJSON: enc.encode(JSON.stringify({ type: p.type, challenge: b64u(p.challenge), origin: p.origin })),
    authenticatorData,
  };
}

const bytes = (min: number, max: number) => fc.uint8Array({ minLength: min, maxLength: max });
const host = fc.domain();

const scenario = fc
  .record({
    credentialId: bytes(1, 64),
    challenge: bytes(32, 64),
    rpId: host,
    otherFlagBits: fc.integer({ min: 0, max: 0xff }),
    tail: bytes(0, 16),
  })
  .map(({ credentialId, challenge, rpId, otherFlagBits, tail }) => {
    const expected: ExpectedAssertion = { credentialId, challenge, origin: `https://${rpId}`, rpId };
    const parts: Parts = {
      expected,
      type: 'webauthn.get',
      challenge,
      origin: expected.origin,
      rpIdForHash: rpId,
      flags: otherFlagBits | 0x04,
      credentialId,
      tail,
    };
    return parts;
  });

const flip = (b: Uint8Array, i: number): Uint8Array => {
  const out = new Uint8Array(b);
  const idx = i % out.length;
  out[idx] = (out[idx] as number) ^ 0x01;
  return out;
};

describe('Feature: wallet, Property 14: The Assertion_Check accepts only a fully matching assertion', () => {
  it('accepts every fully matching assertion', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (p) => {
        const r = await assertionCheck(await build(p), p.expected);
        return r.ok === true;
      }),
      { numRuns: RUNS },
    );
  });

  it('rejects any single mutation of credential id, type, challenge, origin, rp hash or UV flag', async () => {
    const mutation = fc.constantFrom(
      'credentialId',
      'type',
      'challenge',
      'origin',
      'rpHash',
      'uvFlag',
    );
    await fc.assert(
      fc.asyncProperty(scenario, mutation, fc.nat(), async (p, m, n) => {
        let q: Parts = p;
        switch (m) {
          case 'credentialId':
            q = { ...p, credentialId: flip(p.credentialId, n) };
            break;
          case 'type':
            q = { ...p, type: 'webauthn.create' };
            break;
          case 'challenge':
            q = { ...p, challenge: flip(p.challenge, n) };
            break;
          case 'origin':
            q = { ...p, origin: `${p.origin}.evil.example` };
            break;
          case 'rpHash':
            q = { ...p, rpIdForHash: `x${p.expected.rpId}` };
            break;
          case 'uvFlag':
            q = { ...p, flags: p.flags & ~0x04 };
            break;
        }
        const r = await assertionCheck(await build(q), p.expected);
        return r.ok === false;
      }),
      { numRuns: RUNS },
    );
  });

  it('never throws on arbitrary bytes and rejects them', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, bytes(0, 128), bytes(0, 128), bytes(0, 128), async (p, id, cd, ad) => {
        const r = await assertionCheck(
          { credentialId: id, clientDataJSON: cd, authenticatorData: ad },
          p.expected,
        );
        return r.ok === false;
      }),
      { numRuns: RUNS },
    );
  });
});

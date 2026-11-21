import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  issueBinding,
  issueMandate,
  signChallenge,
  signProofJwt,
  type Did,
  type Signer,
} from '@trick-or-trust/seal';
import { createOwnerSigner } from './signer';
import { GRANT_TTL_MS, GrantLedger, type Grant, type GrantPurpose } from './unlock/grant-ledger';
import { RUNS } from './testing/constants';
import { generateTestKey } from './testing/keys';

// Feature: wallet, Property 5: Signer failure is fail-closed through the Seal
// **Validates: Requirements 4.6, 4.7, 4.8**

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;

type SealFn = 'issueBinding' | 'issueMandate' | 'signChallenge' | 'signProofJwt';
type Failure =
  | 'no_grant'
  | 'forged_grant'
  | 'grant_consumed'
  | 'grant_expired'
  | 'wrong_step'
  | 'key_missing'
  | 'sign_throws'
  | 'wrong_length';

const STEP_OF: Record<SealFn, GrantPurpose> = {
  issueBinding: 'binding',
  issueMandate: 'mandate',
  signChallenge: 'challenge',
  signProofJwt: 'proof',
};
const ALL_STEPS: GrantPurpose[] = ['proof', 'binding', 'challenge', 'mandate', 'revoke'];

const sealFn = fc.constantFrom<SealFn>('issueBinding', 'issueMandate', 'signChallenge', 'signProofJwt');
const failure = fc.constantFrom<Failure>(
  'no_grant',
  'forged_grant',
  'grant_consumed',
  'grant_expired',
  'wrong_step',
  'key_missing',
  'sign_throws',
  'wrong_length',
);
const badLength = fc.integer({ min: 0, max: 200 }).filter((n) => n !== 64);
const extraAge = fc.integer({ min: 0, max: 10 * HOUR });
const wrongStepPick = fc.nat({ max: ALL_STEPS.length - 1 });

async function build(fn: SealFn, kind: Failure, n: number, age: number, pick: number, owner: Awaited<ReturnType<typeof generateTestKey>>) {
  const step = STEP_OF[fn];
  const ledger = new GrantLedger();
  let grant: Grant | undefined;
  let clockValue = NOW;
  let mode: 'policy' | 'prf' = 'policy';
  let subtle: Pick<SubtleCrypto, 'sign'> | undefined;

  switch (kind) {
    case 'no_grant':
      grant = undefined;
      break;
    case 'forged_grant':
      grant = Object.freeze({ id: 'forged', steps: Object.freeze([step]) as never, issuedAt: NOW });
      break;
    case 'grant_consumed':
      grant = ledger.mint([step], NOW);
      ledger.release(grant);
      break;
    case 'grant_expired':
      grant = ledger.mint([step], NOW);
      clockValue = NOW + GRANT_TTL_MS + age;
      break;
    case 'wrong_step': {
      const others = ALL_STEPS.filter((s) => s !== step);
      grant = ledger.mint([others[pick % others.length] as GrantPurpose], NOW);
      break;
    }
    case 'key_missing':
      mode = 'prf';
      grant = ledger.mint([step], NOW);
      break;
    case 'sign_throws':
      grant = ledger.mint([step], NOW);
      subtle = {
        sign: async () => {
          throw new Error('boom');
        },
      };
      break;
    case 'wrong_length':
      grant = ledger.mint([step], NOW);
      subtle = { sign: async () => new Uint8Array(n).buffer };
      break;
  }

  const record =
    mode === 'policy'
      ? { mode: 'policy' as const, privateKey: owner.privateKey, publicJwk: owner.publicJwk, did: owner.did as Did, createdAt: 0 }
      : {
          mode: 'prf' as const,
          wrapped: new Uint8Array(0),
          iv: new Uint8Array(0),
          publicJwk: owner.publicJwk,
          did: owner.did as Did,
          createdAt: 0,
        };
  const signer = await createOwnerSigner({
    grant,
    step,
    ledger,
    store: { getOwner: async () => record },
    clock: () => clockValue,
    ...(subtle === undefined ? {} : { subtle }),
  });
  return signer;
}

function callSeal(fn: SealFn, signer: Signer, agentDid: string) {
  const ctx = { clock: () => NOW };
  switch (fn) {
    case 'issueBinding':
      return issueBinding({ ownerKey: signer, agentDid, expiresAt: NOW + HOUR }, ctx);
    case 'issueMandate':
      return issueMandate(
        {
          ownerKey: signer,
          agentDid,
          limits: {
            action: 'book',
            counterparty: 'clinic',
            maxDurationMinutes: 60,
            notBefore: NOW,
            notAfter: NOW + 24 * HOUR,
          },
          expiresAt: NOW + HOUR,
        },
        ctx,
      );
    case 'signChallenge':
      return signChallenge({
        ownerKey: signer,
        challenge: { nonce: 'n-1', audience: 'clinic', purpose: 'book', expiresAt: NOW + 60_000 },
      });
    case 'signProofJwt':
      return signProofJwt({ signer, audience: 'https://issuer.example', nonce: 'n-1' }, ctx);
  }
}

describe('Feature: wallet, Property 5: Signer failure is fail-closed through the Seal', () => {
  it('every Signer failure makes every Seal signing function return invalid_signature and no credential', async () => {
    const owner = await generateTestKey();
    const agent = await generateTestKey();
    await fc.assert(
      fc.asyncProperty(sealFn, failure, badLength, extraAge, wrongStepPick, async (fn, kind, n, age, pick) => {
        const signer = await build(fn, kind, n, age, pick, owner);
        const result = await callSeal(fn, signer, agent.did);
        expect(result).toEqual({ ok: false, reason: 'invalid_signature' });
        expect('value' in result).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });

  it('control: with a valid grant and no fault the Seal succeeds', async () => {
    const owner = await generateTestKey();
    const agent = await generateTestKey();
    for (const fn of ['issueBinding', 'issueMandate', 'signChallenge', 'signProofJwt'] as const) {
      const ledger = new GrantLedger();
      const grant = ledger.mint([STEP_OF[fn]], NOW);
      const signer = await createOwnerSigner({
        grant,
        step: STEP_OF[fn],
        ledger,
        store: {
          getOwner: async () => ({
            mode: 'policy' as const,
            privateKey: owner.privateKey,
            publicJwk: owner.publicJwk,
            did: owner.did as Did,
            createdAt: 0,
          }),
        },
        clock: () => NOW,
      });
      const result = await callSeal(fn, signer, agent.did);
      expect(result.ok).toBe(true);
    }
  });
});

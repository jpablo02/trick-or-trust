// Smoke test for the Relay-chaos generator, the oracle and the chaos runner (task 11.1).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { APPROVED_LINE } from '../guard.js';
import {
  arbBody,
  arbChaosAnswer,
  arbDelayMs,
  arbStatus,
  expectedAllow,
  MAX_CHAOS_BODY_BYTES,
  MAX_CHAOS_DELAY_MS,
  runGuardWithChaos,
} from './index.js';

describe('relay chaos arbitraries', () => {
  it('stay inside the documented ranges', () => {
    fc.assert(
      fc.property(arbStatus, arbBody, arbDelayMs, (status, body, delay) => {
        expect(status).toBeGreaterThanOrEqual(100);
        expect(status).toBeLessThanOrEqual(599);
        expect(body.length).toBeLessThanOrEqual(MAX_CHAOS_BODY_BYTES);
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThanOrEqual(MAX_CHAOS_DELAY_MS);
      }),
      { numRuns: 50 },
    );
  });

  it('produce every answer kind', () => {
    const kinds = new Set(fc.sample(arbChaosAnswer, 300).map((a) => a.kind));
    expect([...kinds].sort()).toEqual(['drop', 'embed', 'forged', 'raw', 'signed']);
  });
});

describe('runGuardWithChaos and the oracle', () => {
  it('allows an owner signature over the posted Challenge, as the oracle says', async () => {
    const run = await runGuardWithChaos({ script: [{ kind: 'signed', signer: 'owner', target: 'posted', delayMs: 0 }] });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toEqual([]);
    expect(run.stderr).toEqual([`${APPROVED_LINE}\n`]);
    expect(run.log).toMatchObject([{ decision: 'allow' }]);
    expect(run.requests.some((r) => r.url.endsWith('/response'))).toBe(true);
    const expected = await expectedAllow({
      answers: run.delivered,
      posted: run.posted!,
      ownerKey: run.keys.owner.publicJwk,
    });
    expect(expected).toBe(true);
  });

  it('denies a signature from another key, as the oracle says', async () => {
    const run = await runGuardWithChaos({ script: [{ kind: 'signed', signer: 'attacker', target: 'posted', delayMs: 0 }] });
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toHaveLength(1);
    expect(run.stdout).toEqual([]);
    expect(
      await expectedAllow({ answers: run.delivered, posted: run.posted!, ownerKey: run.keys.owner.publicJwk }),
    ).toBe(false);
  });

  it('denies a body that embeds another Challenge and the owner key', async () => {
    const run = await runGuardWithChaos({
      script: [{ kind: 'embed', status: 200, embed: 'both', withJws: 'owner-other', delayMs: 0 }],
    });
    expect(run.exitCode).toBe(2);
    expect(
      await expectedAllow({ answers: run.delivered, posted: run.posted!, ownerKey: run.keys.owner.publicJwk }),
    ).toBe(false);
  });

  it('retries after a dropped connection, then allows', async () => {
    const run = await runGuardWithChaos({
      script: [{ kind: 'drop' }, { kind: 'signed', signer: 'owner', target: 'posted', delayMs: 0 }],
    });
    expect(run.exitCode).toBe(0);
    expect(run.delivered.map((d) => d.status)).toEqual([0, 200]);
    expect(run.clock.sleeps).toContain(1000);
  });

  it('oracle rejects a valid signature delivered at or after expiry and a reused nonce', async () => {
    const run = await runGuardWithChaos({ script: [{ kind: 'signed', signer: 'owner', target: 'posted', delayMs: 0 }] });
    const base = { answers: run.delivered, posted: run.posted!, ownerKey: run.keys.owner.publicJwk };
    expect(await expectedAllow({ ...base, usedNonces: new Set([run.posted!.nonce]) })).toBe(false);
    const late = run.delivered.map((d) => ({ ...d, at: run.posted!.expiresAt }));
    expect(await expectedAllow({ ...base, answers: late })).toBe(false);
  });
});

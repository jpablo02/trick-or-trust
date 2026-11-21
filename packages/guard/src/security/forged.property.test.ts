// Feature: guard, Property 15
// Property 15: Forged responses are denied.
// **Validates: Requirements 7.2, 20.2**
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { runGuardWithChaos } from '../testing/index.js';

const NUM_RUNS = 100;

/** A valid owner response to the Guard's own Challenge. The virtual clock and nonce source are
 * deterministic, so a later run posts the same Challenge and the same JWS payload. */
let validJws = '';

beforeAll(async () => {
  const run = await runGuardWithChaos({
    script: [{ kind: 'signed', signer: 'owner', target: 'posted', delayMs: 0 }],
  });
  expect(run.exitCode).toBe(0);
  validJws = (JSON.parse(run.delivered[0]!.body) as { jws: string }).jws;
});

/** Flips one bit of the decoded bytes of a base64url segment, so the bytes always change. */
function alterSegment(segment: string, index: number, bit: number): string {
  const bytes = Buffer.from(segment, 'base64url');
  const i = index % bytes.length;
  bytes[i] = (bytes[i] as number) ^ (1 << bit);
  return bytes.toString('base64url');
}

const arbBytes = fc.uint8Array({ minLength: 0, maxLength: 4096 });

const expectDenied = (run: Awaited<ReturnType<typeof runGuardWithChaos>>): void => {
  expect(run.exitCode).toBe(2);
  expect(run.stdout).toEqual([]);
  expect(run.log).toMatchObject([{ decision: 'deny' }]);
};

describe('Property 15: Forged responses are denied', () => {
  it('denies an arbitrary byte string as the whole response body', async () => {
    await fc.assert(
      fc.asyncProperty(arbBytes, async (bytes) => {
        const body = Buffer.from(bytes).toString('latin1');
        expectDenied(
          await runGuardWithChaos({ script: [{ kind: 'raw', status: 200, body, delayMs: 0 }] }),
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('denies an arbitrary byte string offered as the jws', async () => {
    await fc.assert(
      fc.asyncProperty(arbBytes, fc.constantFrom('latin1', 'base64url'), async (bytes, enc) => {
        const jws = Buffer.from(bytes).toString(enc as 'latin1' | 'base64url');
        expectDenied(await runGuardWithChaos({ script: [{ kind: 'forged', jws, delayMs: 0 }] }));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('denies a valid response with at least one altered payload byte', async () => {
    await fc.assert(
      fc.asyncProperty(fc.nat(), fc.integer({ min: 0, max: 7 }), async (index, bit) => {
        const [h, p, s] = validJws.split('.') as [string, string, string];
        const jws = [h, alterSegment(p, index, bit), s].join('.');
        expectDenied(
          await runGuardWithChaos({
            script: [{ kind: 'raw', status: 200, body: JSON.stringify({ jws }), delayMs: 0 }],
          }),
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('denies a valid response with at least one altered signature byte', async () => {
    await fc.assert(
      fc.asyncProperty(fc.nat(), fc.integer({ min: 0, max: 7 }), async (index, bit) => {
        const [h, p, s] = validJws.split('.') as [string, string, string];
        const jws = [h, p, alterSegment(s, index, bit)].join('.');
        expectDenied(
          await runGuardWithChaos({
            script: [{ kind: 'raw', status: 200, body: JSON.stringify({ jws }), delayMs: 0 }],
          }),
        );
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

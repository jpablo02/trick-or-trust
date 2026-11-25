// Property 4: a fingerprint passed to --owner gets a hint; other invalid values keep ownerInvalid.
// **Validates: Requirements 2.7, 3.7**
import { didToJwk } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { agentKey, attackerKey, createFakeTty, createTestWorld, ownerKey } from '../testing/index.js';
import { bindMessages as m } from './bind-messages.js';
import { runBind } from './bind.js';

const RELAY = 'https://relay.example';
const FINGERPRINT_RE = /^[0-9A-Fa-f]{4}(-[0-9A-Fa-f]{4}){3}$/;

const arbGroup = fc.stringMatching(/^[0-9a-fA-F]{4}$/);
const arbPad = fc.stringMatching(/^[ \t\n]{0,3}$/);
const arbFingerprint = fc.tuple(arbPad, fc.array(arbGroup, { minLength: 4, maxLength: 4 }), arbPad).map(([a, g, b]) => `${a}${g.join('-')}${b}`);

const run = async (owner: string) => {
  const world = createTestWorld();
  const tty = createFakeTty();
  const code = await runBind({ ...world.deps, tty }, { relayOrigin: RELAY, storeDir: '/s', owner });
  return { code, errors: tty.errors.join(''), written: tty.written.join(''), requests: world.net.requests.length };
};

let dids: string[];
beforeAll(async () => {
  dids = (await Promise.all([ownerKey(), agentKey(), attackerKey()])).map((k) => k.did);
});

describe('Property 4: --owner shape', () => {
  it('a fingerprint in any case with surrounding whitespace prints the hint, exits 1 and makes no network call', async () => {
    await fc.assert(
      fc.asyncProperty(arbFingerprint, async (owner) => {
        const r = await run(owner);
        expect(r.code).toBe(1);
        expect(r.errors).toContain(m.ownerIsFingerprint);
        expect(r.errors).not.toContain(m.ownerInvalid);
        expect(r.written).toBe('');
        expect(r.requests).toBe(0);
      }),
      { numRuns: 50 },
    );
  });

  it('any string that is neither a fingerprint nor a valid DID prints ownerInvalid', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ maxLength: 40 }).filter((s) => !FINGERPRINT_RE.test(s.trim()) && !didToJwk(s).ok),
        async (owner) => {
          const r = await run(owner);
          expect(r.code).toBe(1);
          expect(r.errors).toContain(m.ownerInvalid);
          expect(r.errors).not.toContain(m.ownerIsFingerprint);
          expect(r.requests).toBe(0);
        },
      ),
      { numRuns: 50 },
    );
  });

  it('a valid did:jwk is never classified as a fingerprint', async () => {
    for (const did of dids) {
      expect(FINGERPRINT_RE.test(did.trim())).toBe(false);
      const r = await run(did);
      expect(r.errors).not.toContain(m.ownerIsFingerprint);
      expect(r.errors).not.toContain(m.ownerInvalid);
    }
  });
});

import { generateKeyPairSync } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FAILURE_REASONS, jwkToDid, PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import { ExpiringNonceStore, NonceBook } from './challenge.js';
import { AcceptedPayloads } from './gatekeeper/accepted.js';
import { createVerifier } from './gatekeeper/verify.js';
import { GATEKEEPER_CAUSES, rejectionFor } from './reject.js';
import type { RejectionCause } from './reject.js';
import { priceTable } from './x402.js';
import {
  buildRig,
  firstRequest,
  fixturePages,
  NOW,
  nonceOf,
  ORIGIN,
  PAY_TO,
  paidRequest,
  REVIEWED_PAGE_PATH,
  REVIEWED_PAGE_TEXT,
  NOTEBOOK_PATH,
} from './x402.fixture.js';

// Feature: gatekeeper, Property 6: Nothing settles on rejection
// **Validates: Requirements 3.2, 3.3, 3.4, 3.6, 3.7, 3.8, 3.9, 6.1, 6.2, 6.10, 6.12**

const RUNS = { numRuns: 100 };
const CAUSES = [...FAILURE_REASONS, ...GATEKEEPER_CAUSES] as readonly string[];
const PATHS = [REVIEWED_PAGE_PATH, NOTEBOOK_PATH] as const;

const TOKEN = fc.stringMatching(/^[A-Za-z0-9_.~-]{0,200}$/);

function registryDid(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const j = privateKey.export({ format: 'jwk' });
  const pub = { kty: 'EC', crv: 'P-256', x: j.x as string, y: j.y as string } as PublicJwk;
  const did = jwkToDid(pub);
  if (!did.ok) throw new Error('did');
  return did.value;
}

function expectNothingSettled(rig: ReturnType<typeof buildRig>): void {
  expect(rig.facilitator.calls.verify).toBe(0);
  expect(rig.facilitator.calls.settle).toBe(0);
}

describe('Feature: gatekeeper, Property 6: Nothing settles on rejection', () => {
  it('a rejection by the pipeline never reaches the facilitator and never serves content', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...CAUSES), fc.constantFrom(...PATHS), async (cause, path) => {
        const rig = buildRig({
          verifier: {
            verify: () => Promise.resolve({ ok: false, cause: cause as RejectionCause, rejection: rejectionFor(cause) }),
          },
        });
        const first = await firstRequest(rig.app, path);
        const res = await paidRequest(rig.app, path, first.accepted, { 'TTT-Chain': 'v=1' });
        const { code, message } = rejectionFor(cause);

        expect(res.status).toBe(402);
        expect(res.headers.get('TTT-Rejection')).toBe(code);
        expect(nonceOf(res.headers.get('TTT-Challenge'))).not.toBe(nonceOf(first.challenge));
        expect(res.headers.get('Content-Type')).not.toContain('markdown');
        const text = await res.text();
        expect((JSON.parse(text) as { error: string }).error).toBe(`${code}: ${message}`);
        expect(text).not.toContain(REVIEWED_PAGE_TEXT);
        expectNothingSettled(rig);
      }),
      RUNS,
    );
  });

  it('the real pipeline rejects any garbled TTT-Chain or TTT-Approval before the facilitator', async () => {
    const reg = registryDid();
    const header = fc.oneof(
      fc.constant(undefined),
      fc.string({ maxLength: 300 }),
      fc.tuple(TOKEN, TOKEN, TOKEN).map(([p, b, a]) => ({ p, b, a })),
    );
    await fc.assert(
      fc.asyncProperty(
        header,
        fc.option(fc.string({ maxLength: 300 }), { nil: undefined }),
        fc.constantFrom(...PATHS),
        async (chain, approval, path) => {
          const nonces = new NonceBook({ clock: () => NOW });
          const accepted = new AcceptedPayloads({ clock: () => NOW });
          const table = priceTable(fixturePages());
          const verifier = createVerifier({
            clock: () => NOW,
            config: {
              origin: ORIGIN,
              payTo: PAY_TO,
              network: PAYMENT_NETWORK,
              asset: PAYMENT_ASSET,
              scheme: 'exact',
              registryDid: reg,
            },
            nonces,
            revocations: { get: () => Promise.resolve({ ok: false as const, code: 'revocation_unavailable' as const }) },
            ledger: { record: () => Promise.resolve({ ok: false as const, reason: 'ledger_unavailable' as const }) },
            approvalNonces: new ExpiringNonceStore({ clock: () => NOW, ttlSeconds: 60 }),
            accepted,
            priceOf: (p) => table.get(p)?.price,
          });
          const rig = buildRig({ verifier, nonces, accepted });
          const first = await firstRequest(rig.app, path);
          const nonce = nonceOf(first.challenge);
          const chainHeader =
            chain === undefined
              ? undefined
              : typeof chain === 'string'
                ? chain
                : `v=1; nonce=${nonce}; person=${chain.p}; binding=${chain.b}; agent=${chain.a}`;
          const headers: Record<string, string> = {};
          if (chainHeader !== undefined && !/[^\x20-\x7e]/.test(chainHeader)) headers['TTT-Chain'] = chainHeader;
          if (approval !== undefined && !/[^\x20-\x7e]/.test(approval)) headers['TTT-Approval'] = approval;

          const res = await paidRequest(rig.app, path, first.accepted, headers);
          expect(res.status).toBe(402);
          expect(res.headers.get('TTT-Rejection')).not.toBeNull();
          expect(res.headers.get('TTT-Challenge')).not.toBeNull();
          expect(await res.text()).not.toContain(REVIEWED_PAGE_TEXT);
          expectNothingSettled(rig);
          expect(accepted.size).toBe(0);
        },
      ),
      RUNS,
    );
  });

  it('a payment without any TTT header never reaches the facilitator', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...PATHS), async (path) => {
        const rig = buildRig({
          verifier: createVerifier({
            clock: () => NOW,
            config: {
              origin: ORIGIN,
              payTo: PAY_TO,
              network: PAYMENT_NETWORK,
              asset: PAYMENT_ASSET,
              scheme: 'exact',
              registryDid: registryDid(),
            },
            nonces: new NonceBook({ clock: () => NOW }),
            revocations: { get: () => Promise.reject(new Error('down')) },
            ledger: { record: () => Promise.reject(new Error('down')) },
            approvalNonces: new ExpiringNonceStore({ clock: () => NOW, ttlSeconds: 60 }),
            accepted: new AcceptedPayloads({ clock: () => NOW }),
            priceOf: () => undefined,
          }),
        });
        const first = await firstRequest(rig.app, path);
        const res = await paidRequest(rig.app, path, first.accepted);
        expect(res.status).toBe(402);
        expect(res.headers.get('TTT-Rejection')).toBe('no_letter');
        expectNothingSettled(rig);
      }),
      RUNS,
    );
  });
});

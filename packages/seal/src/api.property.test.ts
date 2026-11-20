// Cross-API property tests: every public function of the Seal, called through `index.ts` only.
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  FAILURE_REASONS,
  InMemoryNonceStore,
  authorize,
  createChallenge,
  createPersonPresentation,
  createPresentation,
  didToJwk,
  emptyRevocationList,
  isPublicJwk,
  isRevoked,
  issueBinding,
  issueMandate,
  issuePersonCredential,
  jwkToDid,
  parseRevocationList,
  revoke,
  serializeRevocationList,
  signChallenge,
  verifyBinding,
  verifyChain,
  verifyChallengeResponse,
  verifyMandate,
  verifyPersonPresentation,
  verifyPresentation,
} from './index.js';
import type { NonceStore, RevocationList } from './index.js';
import { arbChain, arbGarbage, initKeyPool, realChainIssuers, type ChainBundle } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { SpyNonceStore, ThrowingNonceStore } from './testing/doubles.js';

beforeAll(async () => {
  await initKeyPool();
}, 60_000);

const HUGE = 'z'.repeat(64 * 1024 + 1);
const KNOWN = new Set<string>(FAILURE_REASONS);
const DAY = 86_400_000;

type AnyFn = (...args: never[]) => unknown;

/** Every public function that returns a Result (sync or async), called with two arguments. */
const RESULT_APIS: ReadonlyArray<readonly [string, AnyFn]> = [
  ['jwkToDid', jwkToDid],
  ['didToJwk', didToJwk],
  ['revoke', revoke],
  ['parseRevocationList', parseRevocationList],
  ['authorize', authorize],
  ['issuePersonCredential', issuePersonCredential],
  ['createPersonPresentation', createPersonPresentation],
  ['verifyPersonPresentation', verifyPersonPresentation],
  ['issueBinding', issueBinding],
  ['verifyBinding', verifyBinding],
  ['issueMandate', issueMandate],
  ['verifyMandate', verifyMandate],
  ['createChallenge', createChallenge],
  ['signChallenge', signChallenge],
  ['verifyChallengeResponse', verifyChallengeResponse],
  ['createPresentation', createPresentation],
  ['verifyPresentation', verifyPresentation],
  ['verifyChain', verifyChain],
];

async function run(fn: AnyFn, args: unknown[]): Promise<{ threw: boolean; value: unknown }> {
  try {
    return { threw: false, value: await (fn as (...a: unknown[]) => unknown)(...args) };
  } catch {
    return { threw: true, value: undefined };
  }
}

function isFailure(v: unknown): v is { ok: false; reason: string } {
  return typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false;
}

/** A closed-set failure: exactly `ok` and `reason`, reason from FAILURE_REASONS. */
function expectClosedFailure(v: unknown): void {
  expect(isFailure(v)).toBe(true);
  const f = v as { ok: false; reason: string };
  expect(Object.keys(f).sort()).toEqual(['ok', 'reason']);
  expect(KNOWN.has(f.reason)).toBe(true);
}

/** Any Result: success or a closed-set failure. */
function expectResult(v: unknown): void {
  expect(typeof v).toBe('object');
  expect(v).not.toBeNull();
  const r = v as { ok?: unknown };
  expect(typeof r.ok).toBe('boolean');
  if (r.ok === false) expectClosedFailure(v);
}

/** Functions whose design contract names a specific reason for bad input (design.md, API tables). */
const SPECIFIC: Record<string, readonly string[]> = {
  jwkToDid: ['invalid_jwk'],
  didToJwk: ['invalid_did'],
  revoke: ['invalid_identifier', 'invalid_input'],
  parseRevocationList: ['invalid_revocation_list'],
};

function expectBadInput(name: string, value: unknown): void {
  const allowed = SPECIFIC[name] ?? ['invalid_input'];
  expectClosedFailure(value);
  expect(allowed, name).toContain((value as { reason: string }).reason);
}

/** evoke takes a typed list as first argument; a non-list first argument is covered by its own test. */
const argsFor = (name: string, args: unknown[]): unknown[] =>
  name === 'revoke' ? [emptyRevocationList(), ...args.slice(1)] : args;

const mustBeInvalidInput = (g: unknown): boolean =>
  g === null || g === undefined || (typeof g === 'string' && g.length > 64 * 1024);

const validCtx = () => ({ clock: () => Date.now(), nonceStore: new InMemoryNonceStore() });

const mandateOf = (b: ChainBundle): string => {
  const p = b.args.agentPresentation;
  return p.slice(0, p.lastIndexOf('~') + 1);
};

const throwingRevocations = {
  get ids(): readonly string[] {
    throw new Error('revocation list unavailable');
  },
} as unknown as RevocationList;

const throwingClock = (): number => {
  throw new Error('clock unavailable');
};

describe('api cross-cutting properties', () => {
  // Feature: seal, Property 21: Closed failure set, fail closed, never throws
  // **Validates: Requirements 9.12, 11.1, 11.2, 11.3, 11.6, 12.9**
  it('Property 21: garbage and oversized input never throws and fails with a known reason', async () => {
    await fc.assert(
      fc.asyncProperty(arbGarbage, arbGarbage, async (a, b) => {
        for (const [name, fn] of RESULT_APIS) {
          for (const args of [[a, b], [a, validCtx()], [a], [undefined, undefined]]) {
            const eff = argsFor(name, args);
            const { threw, value } = await run(fn, eff);
            expect(threw, `${name} threw`).toBe(false);
            expectResult(value);
            if (eff.some(mustBeInvalidInput)) {
              expectBadInput(name, value);
            }
          }
        }
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 21: Closed failure set, fail closed, never throws
  // **Validates: Requirements 11.1, 11.2**
  it('Property 21: null, undefined and oversized strings always give invalid_input', async () => {
    const bad = fc.constantFrom<unknown>(null, undefined, HUGE, 'q'.repeat(100_000));
    await fc.assert(
      fc.asyncProperty(bad, arbGarbage, async (x, other) => {
        for (const [name, fn] of RESULT_APIS) {
          for (const args of [[x, other], [other, x], [x, validCtx()], [x, x]]) {
            const eff = argsFor(name, args);
            const { threw, value } = await run(fn, eff);
            expect(threw, `${name} threw`).toBe(false);
            if (eff.some(mustBeInvalidInput)) expectBadInput(name, value);
            else expectResult(value);
          }
        }
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 21: Closed failure set, fail closed, never throws
  // **Validates: Requirements 9.12, 11.2**
  it('Property 21: an oversized field inside otherwise valid input gives invalid_input', async () => {
    await fc.assert(
      fc.asyncProperty(arbChain(realChainIssuers), async (c) => {
        const b = await c.build();
        const ctx = () => ({ clock: () => b.now, nonceStore: new InMemoryNonceStore() });
        for (const key of [
          'personPresentation',
          'binding',
          'agentPresentation',
          'registryIssuer',
          'expectedAudience',
          'expectedNonce',
        ] as const) {
          const r = await verifyChain(
            { ...b.args, [key]: HUGE, revocations: emptyRevocationList() },
            ctx(),
          );
          expect(r, key).toEqual({ ok: false, reason: 'invalid_input' });
        }
        expect(
          await verifyBinding({ credential: HUGE, revocations: undefined }, ctx()),
        ).toEqual({ ok: false, reason: 'invalid_input' });
        expect(
          await verifyMandate({ credential: HUGE, revocations: undefined }, ctx()),
        ).toEqual({ ok: false, reason: 'invalid_input' });
        expect(
          await verifyPresentation(
            {
              presentation: HUGE,
              expectedAudience: b.args.expectedAudience,
              expectedNonce: b.args.expectedNonce,
              revocations: undefined,
            },
            ctx(),
          ),
        ).toEqual({ ok: false, reason: 'invalid_input' });
        expect(
          await verifyPersonPresentation(
            {
              presentation: HUGE,
              registryKey: b.args.registryKey,
              registryIssuer: b.args.registryIssuer,
              revocations: undefined,
            },
            ctx(),
          ),
        ).toEqual({ ok: false, reason: 'invalid_input' });
        expect(didToJwk(HUGE)).toEqual({ ok: false, reason: 'invalid_did' });
        expect(parseRevocationList(HUGE)).toEqual({ ok: false, reason: expect.any(String) });
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 21: Closed failure set, fail closed, never throws
  // **Validates: Requirements 11.1, 11.3**
  it('Property 21: revoke with a non-list first argument never throws', () => {
    fc.assert(
      fc.property(arbGarbage, (list) => {
        let out: unknown;
        expect(() => {
          out = revoke(list as RevocationList, 'some-id');
        }).not.toThrow();
        expectResult(out);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 21: Closed failure set, fail closed, never throws
  // **Validates: Requirements 11.1, 11.3**
  it('Property 21: non-Result helpers never throw on garbage', () => {
    fc.assert(
      fc.property(arbGarbage, arbGarbage, (a, b) => {
        expect(() => isPublicJwk(a)).not.toThrow();
        expect(() => isRevoked(emptyRevocationList(), b as string)).not.toThrow();
        expect(() => serializeRevocationList(emptyRevocationList())).not.toThrow();
        void a;
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 21: Closed failure set, fail closed, never throws
  // **Validates: Requirements 9.12, 11.3, 11.6**
  it('Property 21: a throwing Clock, revocation list or nonce store fails closed', async () => {
    await fc.assert(
      fc.asyncProperty(arbChain(realChainIssuers), async (c) => {
        const b = await c.build();
        const store = (): NonceStore => new InMemoryNonceStore();
        const checks: Array<[string, () => Promise<unknown>]> = [];
        for (const clock of [throwingClock, () => Number.NaN, () => 'now' as unknown as number]) {
          const ctx = { clock, nonceStore: store() };
          checks.push(
            ['chain/clock', () => verifyChain({ ...b.args, revocations: undefined }, ctx)],
            ['binding/clock', () => verifyBinding({ credential: b.args.binding, revocations: undefined }, ctx)],
            ['mandate/clock', () => verifyMandate({ credential: mandateOf(b), revocations: undefined }, ctx)],
            [
              'presentation/clock',
              () =>
                verifyPresentation(
                  {
                    presentation: b.args.agentPresentation,
                    expectedAudience: b.args.expectedAudience,
                    expectedNonce: b.args.expectedNonce,
                    revocations: undefined,
                  },
                  ctx,
                ),
            ],
          );
        }
        const okCtx = () => ({ clock: () => b.now, nonceStore: store() });
        checks.push(
          ['chain/revocations', () => verifyChain({ ...b.args, revocations: throwingRevocations }, okCtx())],
          [
            'binding/revocations',
            () => verifyBinding({ credential: b.args.binding, revocations: throwingRevocations }, okCtx()),
          ],
          [
            'mandate/revocations',
            () => verifyMandate({ credential: mandateOf(b), revocations: throwingRevocations }, okCtx()),
          ],
          [
            'chain/store',
            () =>
              verifyChain(
                { ...b.args, revocations: undefined },
                { clock: () => b.now, nonceStore: new ThrowingNonceStore() },
              ),
          ],
          [
            'presentation/store',
            () =>
              verifyPresentation(
                {
                  presentation: b.args.agentPresentation,
                  expectedAudience: b.args.expectedAudience,
                  expectedNonce: b.args.expectedNonce,
                  revocations: undefined,
                },
                { clock: () => b.now, nonceStore: new ThrowingNonceStore() },
              ),
          ],
        );
        for (const [name, call] of checks) {
          const { threw, value } = await run(call, []);
          expect(threw, `${name} threw`).toBe(false);
          expectClosedFailure(value);
        }
      }),
      { numRuns: Math.min(RUNS, 25) },
    );
  });

  // Feature: seal, Property 22: Verification is deterministic
  // **Validates: Requirements 1.7, 11.8**
  it('Property 22: two verifications with cloned state return deeply equal results', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbChain(realChainIssuers),
        fc.integer({ min: -2 * DAY, max: 400 * DAY }),
        async (c, offset) => {
          const b = await c.build();
          const call = () =>
            verifyChain(
              { ...b.args, revocations: emptyRevocationList() },
              { clock: () => b.now + offset, nonceStore: new SpyNonceStore() },
            );
          expect(await call()).toEqual(await call());
        },
      ),
      { numRuns: Math.min(RUNS, 50) },
    );
  });

  // Feature: seal, Property 23: Failures leak no secrets
  // **Validates: Requirements 11.7**
  it('Property 23: failures carry only ok and reason and leak no key, claim or nonce', async () => {
    await fc.assert(
      fc.asyncProperty(arbChain(realChainIssuers), fc.constantFrom(1, 2, 3, 4) as fc.Arbitrary<1 | 2 | 3 | 4>, async (c, link) => {
        const built = await c.build();
        const broken = await built.breakLink(link);
        const results = [
          await verifyChain(
            { ...broken.args, revocations: emptyRevocationList() },
            { clock: () => broken.now, nonceStore: new SpyNonceStore() },
          ),
          await verifyChain(
            { ...built.args, revocations: emptyRevocationList() },
            { clock: () => built.now + 400 * DAY, nonceStore: new SpyNonceStore() },
          ),
          await verifyChain(
            { ...built.args, revocations: emptyRevocationList() },
            { clock: () => built.now, nonceStore: new ThrowingNonceStore() },
          ),
          await verifyChain(
            { ...built.args, revocations: emptyRevocationList() },
            { clock: throwingClock, nonceStore: new SpyNonceStore() },
          ),
        ];
        const secrets = [
          built.keys.owner.privateJwk.d,
          built.keys.agent.privateJwk.d,
          built.args.expectedNonce,
          ...Object.values(built.claims).filter((v): v is string => typeof v === 'string' && v.length >= 8),
        ];
        for (const r of results) {
          expectClosedFailure(r);
          const json = JSON.stringify(r);
          for (const s of secrets) expect(json.includes(s)).toBe(false);
          expect(json).not.toContain('"d"');
        }
      }),
      { numRuns: Math.min(RUNS, 25) },
    );
  });
});

// fast-check generators for the Seal's tests. Test support only: never imported by production code.
import fc from 'fast-check';
import { base64url, exportJWK, generateKeyPair } from 'jose';
import { issueBinding } from '../binding.js';
import { didToJwk, jwkToDid } from '../did.js';
import { MANDATE_VCT, issueMandate } from '../mandate.js';
import { createPersonPresentation, issuePersonCredential } from '../person.js';
import { createPresentation } from '../presentation.js';
import { parseRevocationList } from '../revocation.js';
import { issueCredential } from '../sdjwt.js';
import type {
  ActionRequest,
  Instant,
  ActionMandateLimits,
  PrivateJwk,
  PublicJwk,
  Result,
  RevocationList,
} from '../types.js';

// ---------------------------------------------------------------------------
// Key pool
// ---------------------------------------------------------------------------

export interface KeyPair {
  readonly privateJwk: PrivateJwk;
  readonly publicJwk: PublicJwk;
}

const DEFAULT_POOL_SIZE = 8;
let pool: readonly KeyPair[] | undefined;
let poolPending: Promise<readonly KeyPair[]> | undefined;

async function generatePair(): Promise<KeyPair> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const { kty, crv, x, y, d } = jwk;
  if (kty !== 'EC' || crv !== 'P-256' || !x || !y || !d) throw new Error('unexpected JWK shape');
  return {
    privateJwk: { kty: 'EC', crv: 'P-256', x, y, d },
    publicJwk: { kty: 'EC', crv: 'P-256', x, y },
  };
}

/**
 * Generates the key pool once (idempotent). Key generation is the slow part of
 * the signature tests, so call this in `beforeAll` and let `arbKeyPair` draw from it.
 */
export function initKeyPool(size: number = DEFAULT_POOL_SIZE): Promise<readonly KeyPair[]> {
  if (pool !== undefined && pool.length >= size) return Promise.resolve(pool);
  poolPending ??= Promise.all(Array.from({ length: Math.max(size, 5) }, generatePair)).then((p) => {
    pool = p;
    return p;
  });
  return poolPending;
}

/** The ready key pool. Throws if `initKeyPool()` has not completed. */
export function keyPool(): readonly KeyPair[] {
  if (pool === undefined) throw new Error('key pool not ready: await initKeyPool() in beforeAll');
  return pool;
}

/** A key pair drawn from the pre-generated pool. Requires `initKeyPool()` first. */
export const arbKeyPair: fc.Arbitrary<KeyPair> = fc
  .nat(1_000_000)
  .map((i) => keyPool()[i % keyPool().length] as KeyPair);

/** Random syntactically valid public P-256 JWK (coordinates are not guaranteed to be on the curve). */
export const arbPublicJwk: fc.Arbitrary<PublicJwk> = fc
  .tuple(fc.uint8Array({ minLength: 32, maxLength: 32 }), fc.uint8Array({ minLength: 32, maxLength: 32 }))
  .map(([x, y]) => ({ kty: 'EC', crv: 'P-256', x: base64url.encode(x), y: base64url.encode(y) }));

// ---------------------------------------------------------------------------
// Malformed identifiers and garbage
// ---------------------------------------------------------------------------

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const didOf = (text: string): string => `did:jwk:${base64url.encode(utf8(text))}`;

/** Strings that are never a well-formed Did_Jwk. */
export const arbMalformedDid: fc.Arbitrary<string> = fc.oneof(
  fc.constant(''),
  fc.constant('did:jwk:'),
  fc.constant('did:jwk:!!not base64url!!'),
  fc.string({ maxLength: 40 }).filter((s) => !s.startsWith('did:jwk:')),
  fc.constant('did:key:z6Mkabc'),
  // valid base64url, not JSON
  fc.string({ minLength: 1, maxLength: 30 }).filter((s) => !isJson(s)).map(didOf),
  // JSON but not an object
  fc.constantFrom('[]', 'null', '42', '"text"', 'true').map(didOf),
  // object that is not a public P-256 JWK
  fc.constantFrom('{}', '{"kty":"EC"}', '{"kty":"RSA","crv":"P-256","x":"a","y":"b"}').map(didOf),
  // well-formed JWK that carries a private member
  fc
    .tuple(arbPublicJwk, fc.uint8Array({ minLength: 32, maxLength: 32 }))
    .map(([jwk, d]) => didOf(JSON.stringify({ ...jwk, d: base64url.encode(d) }))),
  // over 4096 characters
  fc.integer({ min: 4097, max: 5000 }).map((n) => `did:jwk:${'A'.repeat(n)}`),
);

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

const HUGE_LENGTH = 64 * 1024 + 1;

/** Anything a caller might wrongly pass to a public function, including strings over 64 KiB. */
export const arbGarbage: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(null),
  fc.constant(undefined),
  fc.double({ noDefaultInfinity: false }),
  fc.integer(),
  fc.boolean(),
  fc.string({ maxLength: 200 }),
  fc.constant('x'.repeat(HUGE_LENGTH)),
  fc.integer({ min: HUGE_LENGTH, max: HUGE_LENGTH + 4096 }).map((n) => 'y'.repeat(n)),
  fc.array(fc.anything(), { maxLength: 5 }),
  fc.object({ maxDepth: 2, maxKeys: 5 }),
  fc.constant({}),
  fc.constant(() => 1),
  fc.constant(Symbol('garbage')),
);

// ---------------------------------------------------------------------------
// Claims, limits, requests, revocation lists
// ---------------------------------------------------------------------------

/** Person claims: a `name` plus extra claims whose keys cannot collide with JWT or SD-JWT members. */
export const arbClaims: fc.Arbitrary<{ name: string } & Record<string, unknown>> = fc
  .tuple(
    fc.string({ minLength: 1, maxLength: 40 }),
    fc.dictionary(
      fc.stringMatching(/^[a-z]{1,12}$/).map((k) => `x_${k}`),
      fc.oneof(fc.string({ maxLength: 40 }), fc.integer(), fc.boolean()),
      { maxKeys: 4 },
    ),
  )
  .map(([name, extras]) => ({ ...extras, name }));

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** Valid Mandate_Limits (5.3 to 5.6): whole-millisecond window, `notAfter > notBefore`. */
export const arbLimits: fc.Arbitrary<ActionMandateLimits> = fc
  .record({
    action: fc.string({ minLength: 1, maxLength: 60 }),
    counterparty: fc.string({ minLength: 1, maxLength: 60 }),
    maxDurationMinutes: fc.integer({ min: 1, max: 1440 }),
    notBefore: fc.integer({ min: 1_600_000_000_000, max: 2_000_000_000_000 }),
    windowMs: fc.integer({ min: 1, max: 30 * DAY_MS }),
  })
  .map(({ windowMs, notBefore, ...rest }) => ({ ...rest, notBefore, notAfter: notBefore + windowMs }));

type Perturbation =
  | 'none'
  | 'startMinus1ms'
  | 'startMinus1min'
  | 'startPlus1ms'
  | 'startPlus1min'
  | 'durationPlus1'
  | 'durationZero'
  | 'durationFraction'
  | 'otherAction'
  | 'otherCounterparty';

/**
 * Requests against `limits`: random in-window requests, exact boundaries, and
 * values 1 ms or 1 minute beyond each bound. Some are authorized and some are
 * not; use an independent reference predicate to decide which.
 */
export function arbActionRequest(limits: ActionMandateLimits): fc.Arbitrary<ActionRequest> {
  return fc
    .record({
      duration: fc.oneof(
        fc.constant(1),
        fc.constant(limits.maxDurationMinutes),
        fc.integer({ min: 1, max: limits.maxDurationMinutes }),
      ),
      anchor: fc.constantFrom<'notBefore' | 'notAfter' | 'random'>('notBefore', 'notAfter', 'random'),
      fraction: fc.double({ min: 0, max: 1, noNaN: true }),
      perturbation: fc.constantFrom<Perturbation>(
        'none', 'none', 'none',
        'startMinus1ms', 'startMinus1min', 'startPlus1ms', 'startPlus1min',
        'durationPlus1', 'durationZero', 'durationFraction',
        'otherAction', 'otherCounterparty',
      ),
    })
    .map(({ duration, anchor, fraction, perturbation }): ActionRequest => {
      const durationMs = duration * MINUTE_MS;
      const latestStart = limits.notAfter - durationMs;
      let start: Instant;
      if (anchor === 'notBefore') start = limits.notBefore;
      else if (anchor === 'notAfter') start = latestStart;
      else start = limits.notBefore + Math.floor(fraction * Math.max(0, latestStart - limits.notBefore));
      let request: ActionRequest = {
        action: limits.action,
        counterparty: limits.counterparty,
        start,
        durationMinutes: duration,
      };
      switch (perturbation) {
        case 'startMinus1ms': request = { ...request, start: start - 1 }; break;
        case 'startMinus1min': request = { ...request, start: start - MINUTE_MS }; break;
        case 'startPlus1ms': request = { ...request, start: start + 1 }; break;
        case 'startPlus1min': request = { ...request, start: start + MINUTE_MS }; break;
        case 'durationPlus1': request = { ...request, durationMinutes: limits.maxDurationMinutes + 1 }; break;
        case 'durationZero': request = { ...request, durationMinutes: 0 }; break;
        case 'durationFraction': request = { ...request, durationMinutes: duration + 0.5 }; break;
        case 'otherAction': request = { ...request, action: `${limits.action}x` }; break;
        case 'otherCounterparty': request = { ...request, counterparty: `${limits.counterparty}x` }; break;
        case 'none': break;
      }
      return request;
    });
}

/** A request that is inside `limits` on every axis (for building valid chains). */
export function arbValidActionRequest(limits: ActionMandateLimits): fc.Arbitrary<ActionRequest> {
  const maxDuration = Math.min(
    limits.maxDurationMinutes,
    Math.floor((limits.notAfter - limits.notBefore) / MINUTE_MS),
  );
  if (maxDuration < 1) throw new Error('limits window shorter than one minute');
  return fc
    .record({
      duration: fc.integer({ min: 1, max: maxDuration }),
      fraction: fc.double({ min: 0, max: 1, noNaN: true }),
    })
    .map(({ duration, fraction }) => {
      const latestStart = limits.notAfter - duration * MINUTE_MS;
      return {
        action: limits.action,
        counterparty: limits.counterparty,
        start: limits.notBefore + Math.floor(fraction * (latestStart - limits.notBefore)),
        durationMinutes: duration,
      };
    });
}

const MAX_REVOCATION_IDS = 1000;

/** Revocation lists of 0 to 1,000 ids, normalized (sorted, unique) through the Seal's own parser. */
export const arbRevocationList: fc.Arbitrary<RevocationList> = fc
  .uniqueArray(fc.string({ minLength: 1, maxLength: 48 }), { maxLength: MAX_REVOCATION_IDS })
  .map((ids) => {
    const parsed = parseRevocationList(JSON.stringify({ v: 1, ids }));
    if (!parsed.ok) throw new Error('generator produced an invalid revocation list');
    return parsed.value;
  });

// ---------------------------------------------------------------------------
// Chains
// ---------------------------------------------------------------------------
//
// arbChain depends on the credential modules (person, binding, mandate,
// presentation), which are built in later tasks. To keep this file compiling
// without them, the chain is built through injected issuer functions
// (`ChainIssuers`) whose signatures mirror the public API in design.md and are
// declared structurally here. Nothing is imported from those modules.
//
// To complete it once they exist, in a test file:
//
//   import { issuePersonCredential, createPersonPresentation } from './person.js';
//   import { issueBinding } from './binding.js';
//   import { issueMandate } from './mandate.js';
//   import { createPresentation } from './presentation.js';
//   const issuers: ChainIssuers = {
//     issuePersonCredential, createPersonPresentation, issueBinding, issueMandate, createPresentation,
//   };
//   fc.assert(fc.asyncProperty(arbChain(issuers), async (c) => {
//     const chain = await c.build();          // valid chain
//     const broken = await chain.breakLink(1); // exactly one link altered
//     ...
//   }));
//
// If a real signature differs slightly, adjust the structural types below; no
// other file depends on them. Link 3 (binding cnf vs mandate cnf) cannot be
// produced by honest issuers, so it needs the optional `forgeMandateWithCnf`
// hook (a test-only issuer that signs a mandate with a chosen `cnf`).

export interface IssuedCredential {
  readonly credential: string;
  readonly id: string;
}
interface ClockCtx {
  readonly clock: () => Instant;
}

export interface ChainIssuers {
  issuePersonCredential(
    args: {
      registryKey: PrivateJwk;
      ownerDid: string;
      claims: { name: string } & Record<string, unknown>;
      expiresAt: Instant;
      registryIssuer?: string;
    },
    ctx: ClockCtx,
  ): Promise<Result<IssuedCredential>>;
  createPersonPresentation(args: { credential: string }): Promise<Result<{ presentation: string }>>;
  issueBinding(
    args: { ownerKey: PrivateJwk; agentDid: string; expiresAt: Instant },
    ctx: ClockCtx,
  ): Promise<Result<IssuedCredential>>;
  issueMandate(
    args: { ownerKey: PrivateJwk; agentDid: string; limits: ActionMandateLimits; expiresAt: Instant },
    ctx: ClockCtx,
  ): Promise<Result<IssuedCredential>>;
  createPresentation(
    args: { holderKey: PrivateJwk; credential: string; claims: readonly string[]; nonce: string; audience: string },
    ctx: ClockCtx,
  ): Promise<Result<{ presentation: string }>>;
  /** Optional test-only hook: a mandate signed by `ownerKey` whose `cnf.jwk` is `cnf` instead of the agent key. */
  forgeMandateWithCnf?(
    args: { ownerKey: PrivateJwk; agentDid: string; limits: ActionMandateLimits; expiresAt: Instant; cnf: PublicJwk },
    ctx: ClockCtx,
  ): Promise<Result<IssuedCredential>>;
}

/** The real Seal issuers, plus a test-only forged mandate (signed honestly, but with a chosen `cnf`). */
export const realChainIssuers: ChainIssuers = {
  issuePersonCredential,
  createPersonPresentation,
  issueBinding,
  issueMandate,
  createPresentation,
  async forgeMandateWithCnf(args, ctx) {
    const owner = jwkToDid({ kty: args.ownerKey.kty, crv: args.ownerKey.crv, x: args.ownerKey.x, y: args.ownerKey.y });
    if (!owner.ok || !didToJwk(args.agentDid).ok) return { ok: false, reason: 'invalid_input' };
    const issued = await issueCredential({
      issuerKey: args.ownerKey,
      vct: MANDATE_VCT,
      iss: owner.value,
      sub: args.agentDid,
      issuedAt: ctx.clock(),
      expiresAt: args.expiresAt,
      cnf: args.cnf,
      claims: { limits: args.limits },
    });
    return { ok: true, value: issued };
  },
};

/** Everything `verifyChain` needs, plus the clock instant the chain was built for. */
export interface ChainFixtureArgs {
  readonly personPresentation: string;
  readonly binding: string;
  readonly agentPresentation: string;
  readonly registryKey: PublicJwk;
  readonly registryIssuer: string;
  readonly action: ActionRequest;
  readonly expectedAudience: string;
  readonly expectedNonce: string;
}

/** Link numbers accepted by `breakLink`. */
export type ChainLink = 1 | 2 | 3 | 4;

export interface ChainBundle {
  readonly now: Instant;
  readonly args: ChainFixtureArgs;
  readonly ids: { readonly person: string; readonly binding: string; readonly mandate: string };
  readonly limits: ActionMandateLimits;
  readonly claims: { name: string } & Record<string, unknown>;
  readonly keys: { readonly owner: KeyPair; readonly agent: KeyPair };
  /**
   * Rebuilds the chain with exactly one link altered:
   * 1 person subject vs binding issuer, 2 binding subject vs mandate subject,
   * 3 binding cnf vs mandate cnf (needs `forgeMandateWithCnf`), 4 mandate issuer vs binding issuer.
   */
  breakLink(n: ChainLink): Promise<ChainBundle>;
}

/** Plain-data description of a chain; keys are pool indices so the spec is shrinkable and printable. */
export interface ChainSpec {
  readonly nowSeconds: number;
  readonly keyIndexes: readonly number[];
  readonly claims: { name: string } & Record<string, unknown>;
  readonly limits: ActionMandateLimits;
  readonly action: ActionRequest;
  readonly registryIssuer: string;
  readonly audience: string;
  readonly nonce: string;
  readonly personTtlSeconds: number;
  readonly bindingTtlSeconds: number;
}

export interface ChainCase {
  readonly spec: ChainSpec;
  build(): Promise<ChainBundle>;
}

const MAX_BINDING_SECONDS = 30 * 86_400;

/** Generates `ChainSpec`s: whole-second times, a window starting at or after `now`, an in-limits action. */
export const arbChainSpec: fc.Arbitrary<ChainSpec> = fc
  .record({
    nowSeconds: fc.integer({ min: 1_700_000_000, max: 2_000_000_000 }),
    keyIndexes: fc.shuffledSubarray([0, 1, 2, 3, 4], { minLength: 5, maxLength: 5 }),
    claims: arbClaims,
    action: fc.string({ minLength: 1, maxLength: 40 }),
    counterparty: fc.string({ minLength: 1, maxLength: 40 }),
    maxDurationMinutes: fc.integer({ min: 1, max: 1440 }),
    startOffsetMinutes: fc.integer({ min: 0, max: 600 }),
    windowMinutes: fc.integer({ min: 1500, max: 7 * 1440 }),
    registryIssuer: fc.stringMatching(/^[a-z]{3,12}$/).map((s) => `https://${s}.example`),
    nonce: fc.uint8Array({ minLength: 16, maxLength: 32 }).map((b) => base64url.encode(b)),
    personTtlSeconds: fc.integer({ min: 3600, max: 365 * 86_400 }),
    bindingTtlSeconds: fc.integer({ min: 3600, max: MAX_BINDING_SECONDS }),
    pick: fc.double({ min: 0, max: 1, noNaN: true }),
  })
  .chain((s) => {
    const nowMs = s.nowSeconds * 1000;
    const notBefore = nowMs + s.startOffsetMinutes * MINUTE_MS;
    const limits: ActionMandateLimits = {
      action: s.action,
      counterparty: s.counterparty,
      maxDurationMinutes: s.maxDurationMinutes,
      notBefore,
      notAfter: notBefore + s.windowMinutes * MINUTE_MS,
    };
    return arbValidActionRequest(limits).map((action) => ({
      nowSeconds: s.nowSeconds,
      keyIndexes: s.keyIndexes,
      claims: s.claims,
      limits,
      action,
      registryIssuer: s.registryIssuer,
      // The audience is the counterparty the mandate is issued for.
      audience: s.counterparty,
      nonce: s.nonce,
      personTtlSeconds: s.personTtlSeconds,
      bindingTtlSeconds: s.bindingTtlSeconds,
    }));
  });

function unwrap<T>(what: string, result: Result<T>): T {
  if (!result.ok) throw new Error(`chain fixture: ${what} failed with ${result.reason}`);
  return result.value;
}

/**
 * Builds a valid chain from `spec` using `issuers` (see the comment above).
 * Key indexes: 0 registry, 1 owner, 2 agent, 3 other owner, 4 other agent.
 */
export async function buildChain(spec: ChainSpec, issuers: ChainIssuers): Promise<ChainBundle> {
  const keys = keyPool();
  const pick = (i: number): KeyPair => keys[spec.keyIndexes[i] ?? i] as KeyPair;
  const [registry, owner, agent, otherOwner, otherAgent] = [pick(0), pick(1), pick(2), pick(3), pick(4)];
  const now = spec.nowSeconds * 1000;
  const ctx: ClockCtx = { clock: () => now };
  const didOfKey = (k: KeyPair): string => unwrap('did', jwkToDid(k.publicJwk));

  async function assemble(variant: ChainLink | 0): Promise<ChainBundle> {
    // Which keys sign which credential, per variant.
    const bindingOwner = variant === 1 ? otherOwner : owner;
    const mandateOwner = variant === 1 || variant === 4 ? otherOwner : owner;
    const mandateAgent = variant === 2 ? otherAgent : agent;
    const bindingExpiry = now + spec.bindingTtlSeconds * 1000;

    const person = unwrap(
      'person credential',
      await issuers.issuePersonCredential(
        {
          registryKey: registry.privateJwk,
          ownerDid: didOfKey(owner),
          claims: spec.claims,
          registryIssuer: spec.registryIssuer,
          expiresAt: now + spec.personTtlSeconds * 1000,
        },
        ctx,
      ),
    );
    const personPresentation = unwrap(
      'person presentation',
      await issuers.createPersonPresentation({ credential: person.credential }),
    );
    const binding = unwrap(
      'binding',
      await issuers.issueBinding(
        { ownerKey: bindingOwner.privateJwk, agentDid: didOfKey(agent), expiresAt: bindingExpiry },
        ctx,
      ),
    );
    const mandateArgs = {
      ownerKey: mandateOwner.privateJwk,
      agentDid: didOfKey(mandateAgent),
      limits: spec.limits,
      expiresAt: spec.limits.notAfter - (spec.limits.notAfter % 1000),
    };
    let mandate: IssuedCredential;
    if (variant === 3) {
      if (!issuers.forgeMandateWithCnf) {
        throw new Error('breakLink(3) needs the optional ChainIssuers.forgeMandateWithCnf hook');
      }
      mandate = unwrap(
        'forged mandate',
        await issuers.forgeMandateWithCnf({ ...mandateArgs, cnf: otherAgent.publicJwk }, ctx),
      );
    } else {
      mandate = unwrap('mandate', await issuers.issueMandate(mandateArgs, ctx));
    }
    const agentPresentation = unwrap(
      'agent presentation',
      await issuers.createPresentation(
        {
          holderKey: (variant === 2 ? otherAgent : agent).privateJwk,
          credential: mandate.credential,
          claims: [],
          nonce: spec.nonce,
          audience: spec.audience,
        },
        ctx,
      ),
    );

    const bundle: ChainBundle = {
      now,
      args: {
        personPresentation: personPresentation.presentation,
        binding: binding.credential,
        agentPresentation: agentPresentation.presentation,
        registryKey: registry.publicJwk,
        registryIssuer: spec.registryIssuer,
        action: spec.action,
        expectedAudience: spec.audience,
        expectedNonce: spec.nonce,
      },
      ids: { person: person.id, binding: binding.id, mandate: mandate.id },
      limits: spec.limits,
      claims: spec.claims,
      keys: { owner, agent },
      breakLink: (n) => assemble(n),
    };
    return bundle;
  }

  return assemble(0);
}

/**
 * Generates chain cases. `case.build()` returns a valid chain; `bundle.breakLink(n)`
 * returns the same chain with exactly one link altered. Requires `initKeyPool()`.
 */
export function arbChain(issuers: ChainIssuers): fc.Arbitrary<ChainCase> {
  return arbChainSpec.map((spec) => ({ spec, build: () => buildChain(spec, issuers) }));
}

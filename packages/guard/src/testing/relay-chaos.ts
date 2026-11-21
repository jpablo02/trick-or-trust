// Test support only. fast-check arbitraries for what a hostile or broken Relay can answer to the
// Guard's `GET /v1/challenges/:id/response` poll. An answer is data: `chaos-run.ts` turns it into
// a real HTTP-like reply, signing with the real Seal `signChallenge` where the answer says so.
import fc from 'fast-check';

export const MAX_CHAOS_BODY_BYTES = 16 * 1024;
export const MAX_CHAOS_DELAY_MS = 120_000;

/** Which key signs, and over which Challenge. `other` is a Challenge the Guard never posted. */
export type ChaosSigner = 'owner' | 'attacker';
export type ChaosTarget = 'posted' | 'other';

export type ChaosAnswer =
  /** The connection is dropped. */
  | { readonly kind: 'drop' }
  /** Any status with any body. */
  | { readonly kind: 'raw'; readonly status: number; readonly body: string; readonly delayMs: number }
  /** A 200 `{ jws }` whose JWS is random text that was never signed by anyone. */
  | { readonly kind: 'forged'; readonly jws: string; readonly delayMs: number }
  /** A 200 `{ jws }` signed with the real Seal `signChallenge`. */
  | { readonly kind: 'signed'; readonly signer: ChaosSigner; readonly target: ChaosTarget; readonly delayMs: number }
  /**
   * A body that embeds another Challenge and/or the owner's public key. `withJws` adds a `jws`
   * member: none, signed by the attacker over the posted Challenge, or signed by the owner over
   * the embedded other Challenge.
   */
  | {
      readonly kind: 'embed';
      readonly status: number;
      readonly embed: 'challenge' | 'ownerKey' | 'both';
      readonly withJws: 'none' | 'attacker-posted' | 'owner-other';
      readonly delayMs: number;
    };

export type ChaosScript = readonly ChaosAnswer[];

/** HTTP status from 100 to 599. */
export const arbStatus: fc.Arbitrary<number> = fc.integer({ min: 100, max: 599 });

/** Delay before the Relay answers, 0 to 120 s, in milliseconds. Small values are favored. */
export const arbDelayMs: fc.Arbitrary<number> = fc.oneof(
  { weight: 3, arbitrary: fc.constant(0) },
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 5000 }) },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: MAX_CHAOS_DELAY_MS }) },
);

/** Body of 0 to 16 KiB (ASCII, so characters equal bytes): free text, JSON text or a huge blob. */
export const arbBody: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: fc.string({ maxLength: 64 }) },
  { weight: 3, arbitrary: fc.jsonValue().map((v) => JSON.stringify(v)).filter((s) => s.length <= MAX_CHAOS_BODY_BYTES) },
  { weight: 1, arbitrary: fc.string({ maxLength: MAX_CHAOS_BODY_BYTES }) },
  { weight: 1, arbitrary: fc.integer({ min: 0, max: MAX_CHAOS_BODY_BYTES }).map((n) => 'x'.repeat(n)) },
);

const b64 = fc.stringMatching(/^[A-Za-z0-9_-]{0,200}$/);

/** Three dot-separated base64url parts, shaped like a JWS but never signed. */
export const arbForgedJws: fc.Arbitrary<string> = fc.tuple(b64, b64, b64).map((p) => p.join('.'));

export const arbSigner: fc.Arbitrary<ChaosSigner> = fc.constantFrom('owner', 'attacker');
export const arbTarget: fc.Arbitrary<ChaosTarget> = fc.constantFrom('posted', 'other');

const arbDrop: fc.Arbitrary<ChaosAnswer> = fc.constant({ kind: 'drop' });

const arbRaw: fc.Arbitrary<ChaosAnswer> = fc.record({
  kind: fc.constant('raw' as const),
  status: arbStatus,
  body: arbBody,
  delayMs: arbDelayMs,
});

const arbForged: fc.Arbitrary<ChaosAnswer> = fc.record({
  kind: fc.constant('forged' as const),
  jws: arbForgedJws,
  delayMs: arbDelayMs,
});

const arbSignedAny: fc.Arbitrary<ChaosAnswer> = fc.record({
  kind: fc.constant('signed' as const),
  signer: arbSigner,
  target: arbTarget,
  delayMs: arbDelayMs,
});

const arbEmbed: fc.Arbitrary<ChaosAnswer> = fc.record({
  kind: fc.constant('embed' as const),
  status: fc.oneof(fc.constant(200), arbStatus),
  embed: fc.constantFrom('challenge', 'ownerKey', 'both'),
  withJws: fc.constantFrom('none', 'attacker-posted', 'owner-other'),
  delayMs: arbDelayMs,
});

/** The one answer that should open the door: the owner signed the posted Challenge. */
export const arbValidAnswer: fc.Arbitrary<ChaosAnswer> = arbDelayMs.map((delayMs) => ({
  kind: 'signed',
  signer: 'owner',
  target: 'posted',
  delayMs,
}));

/** Any single Relay answer. */
export const arbChaosAnswer: fc.Arbitrary<ChaosAnswer> = fc.oneof(
  { weight: 2, arbitrary: arbDrop },
  { weight: 3, arbitrary: arbRaw },
  { weight: 2, arbitrary: arbForged },
  { weight: 3, arbitrary: arbSignedAny },
  { weight: 2, arbitrary: arbEmbed },
);

/** A script of 1 to `maxLength` answers. The last answer repeats when the Guard polls again. */
export function arbChaosScript(maxLength = 6): fc.Arbitrary<ChaosScript> {
  return fc.array(arbChaosAnswer, { minLength: 1, maxLength });
}

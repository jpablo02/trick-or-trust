// Test support only. The expected-outcome oracle, written without the Seal verifier so the two
// can disagree:
//   expected = signed by ownerKey ∧ matches posted Challenge ∧ before expiresAt ∧ nonce unused
import type { Challenge, PublicJwk } from '@trick-or-trust/seal';
import { compactVerify, importJWK } from 'jose';

const CHALLENGE_JWS_TYP = 'ttt-challenge+jws';

/** One reply the Relay handed to the Guard, with the clock reading at that moment. */
export interface DeliveredAnswer {
  /** HTTP status, or 0 for a dropped connection. */
  readonly status: number;
  readonly body: string;
  readonly at: number;
}

export interface OracleCase {
  readonly jws: string;
  readonly posted: Challenge;
  readonly ownerKey: PublicJwk;
  /** The Guard's clock when it checks the response. */
  readonly now: number;
  /** Nonces already consumed. */
  readonly usedNonces?: ReadonlySet<string>;
}

/** The four conjuncts for a single response. */
export async function expectedAccept(c: OracleCase): Promise<boolean> {
  const decoded = await decodeSigned(c.jws, c.ownerKey);
  if (decoded === undefined) return false; // not signed by ownerKey
  const matches =
    decoded['nonce'] === c.posted.nonce &&
    decoded['aud'] === c.posted.audience &&
    decoded['purpose'] === c.posted.purpose;
  const before = c.now < c.posted.expiresAt;
  const unused = !(c.usedNonces?.has(c.posted.nonce) ?? false);
  return matches && before && unused;
}

async function decodeSigned(jws: string, ownerKey: PublicJwk): Promise<Record<string, unknown> | undefined> {
  try {
    const key = await importJWK(ownerKey, 'ES256');
    const { payload, protectedHeader } = await compactVerify(jws, key, { algorithms: ['ES256'] });
    if (protectedHeader.typ !== CHALLENGE_JWS_TYP) return undefined;
    const value: unknown = JSON.parse(new TextDecoder().decode(payload));
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function jwsOf(body: string): string | undefined {
  try {
    const value: unknown = JSON.parse(body);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const jws = (value as Record<string, unknown>)['jws'];
    return typeof jws === 'string' && jws !== '' ? jws : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the Guard must allow, given every answer it was handed in order. 204, 429, 5xx and dropped
 * connections make the Guard ask again; the first other answer is final. A 200 allows only when it
 * carries a `jws` that passes `expectedAccept` at the moment it was delivered. No decisive answer
 * means deny.
 */
export async function expectedAllow(args: {
  readonly answers: readonly DeliveredAnswer[];
  readonly posted: Challenge;
  readonly ownerKey: PublicJwk;
  readonly usedNonces?: ReadonlySet<string>;
}): Promise<boolean> {
  for (const a of args.answers) {
    const retry = a.status === 0 || a.status === 204 || a.status === 429 || a.status >= 500;
    if (retry) continue;
    if (a.status !== 200) return false;
    const jws = jwsOf(a.body);
    if (jws === undefined) return false;
    return expectedAccept({
      jws,
      posted: args.posted,
      ownerKey: args.ownerKey,
      now: a.at,
      ...(args.usedNonces === undefined ? {} : { usedNonces: args.usedNonces }),
    });
  }
  return false;
}

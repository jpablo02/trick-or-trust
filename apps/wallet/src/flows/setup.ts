import type { Did } from '@trick-or-trust/seal';
import { checkPlatform, generateProtectedKey, ownerDidFromJwk } from '../key-protection.js';
import type { MissingCapability, PlatformCheck } from '../key-protection.js';
import type { KeyStore, OwnerKeyRecord, PasskeyRecord } from '../store/types.js';
import { assertionCheck } from '../unlock/assertion-check.js';
import { WebAuthnError } from '../unlock/webauthn-port.js';
import type { WebAuthnPort } from '../unlock/webauthn-port.js';

/**
 * First-run setup. Order: platform check, Passkey registration, user-verified assertion
 * with a PRF evaluation (decides the mode), key generation, DID derivation, and one
 * transaction that stores the key and the Passkey record. Nothing is stored before the
 * last step, so a failure never leaves a partial setup and the Owner can retry.
 */

export interface SetupDeps {
  port: WebAuthnPort;
  store: Pick<KeyStore, 'getOwner' | 'createOwnerIfAbsent'>;
  clock: () => number;
  /** The Wallet origin the assertion must carry. */
  origin: string;
  /** The WebAuthn relying party id. */
  rpId: string;
  /** Injectable platform check; defaults to the real one. */
  checkPlatform?: () => Promise<PlatformCheck>;
  /** Test seam; defaults to crypto.getRandomValues. */
  randomBytes?: (length: number) => Uint8Array;
}

export type SetupErrorCode =
  | 'missing_capability'
  | 'passkey_not_registered'
  | 'passkey_check_failed'
  | 'setup_failed';

export type SetupError =
  | { code: 'missing_capability'; capability: MissingCapability; message: string }
  | { code: 'passkey_not_registered' | 'passkey_check_failed' | 'setup_failed'; message: string };

export type SetupResult =
  | { ok: true; owner: OwnerKeyRecord; /** false when an existing owner was returned unchanged. */ created: boolean }
  | { ok: false; error: SetupError };

const CHALLENGE_BYTES = 32;
const SALT_BYTES = 32;
const USER_ID_BYTES = 16;

/** Challenges issued by this Wallet instance (Requirement 2.5). */
const usedChallenges = new Set<string>();

function hex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

const fail = (code: Exclude<SetupErrorCode, 'missing_capability'>, message: string): SetupResult => ({
  ok: false,
  error: { code, message },
});

export async function runSetup(deps: SetupDeps): Promise<SetupResult> {
  const random = deps.randomBytes ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));

  function freshChallenge(): Uint8Array | undefined {
    for (let attempt = 0; attempt < 8; attempt++) {
      const challenge = random(CHALLENGE_BYTES);
      if (challenge.length < CHALLENGE_BYTES) return undefined;
      const key = hex(challenge);
      if (!usedChallenges.has(key)) {
        usedChallenges.add(key);
        return challenge;
      }
    }
    return undefined;
  }

  // An existing owner is returned unchanged, before anything else runs (Requirement 1.8).
  let existing: OwnerKeyRecord | undefined;
  try {
    existing = await deps.store.getOwner();
  } catch {
    return fail('setup_failed', 'Setup failed. Try again.');
  }
  if (existing !== undefined) return { ok: true, owner: existing, created: false };

  try {
    const platform = await (deps.checkPlatform ?? checkPlatform)();
    if (!platform.ok) {
      return { ok: false, error: { code: 'missing_capability', capability: platform.reason, message: platform.message } };
    }

    // 1. Register the Passkey (user verification required, platform, PRF requested).
    const createChallenge = freshChallenge();
    const prfSalt = random(SALT_BYTES);
    const hkdfSalt = random(SALT_BYTES);
    const userId = random(USER_ID_BYTES);
    if (createChallenge === undefined || prfSalt.length < SALT_BYTES || hkdfSalt.length < SALT_BYTES) {
      return fail('setup_failed', 'Setup failed. Try again.');
    }
    let created;
    try {
      created = await deps.port.create({ challenge: createChallenge, rpId: deps.rpId, userId });
    } catch {
      return fail('passkey_not_registered', 'The passkey was not registered. Try again.');
    }

    // 2. User-verified assertion with a PRF evaluation on the random salt decides the mode.
    const getChallenge = freshChallenge();
    if (getChallenge === undefined) return fail('setup_failed', 'Setup failed. Try again.');
    let assertion;
    try {
      try {
        assertion = await deps.port.get({ challenge: getChallenge, credentialId: created.credentialId, prfSalt });
      } catch (err) {
        // An authenticator that rejects the PRF request still gets a plain assertion: Policy_Mode.
        if (!(err instanceof WebAuthnError) || err.code !== 'unsupported') throw err;
        assertion = await deps.port.get({ challenge: getChallenge, credentialId: created.credentialId });
      }
    } catch {
      return fail('passkey_check_failed', 'The passkey check did not pass. Try again.');
    }
    const check = await assertionCheck(assertion, {
      credentialId: created.credentialId,
      challenge: getChallenge,
      origin: deps.origin,
      rpId: deps.rpId,
    });
    if (!check.ok) return fail('passkey_check_failed', 'The passkey check did not pass. Try again.');

    const prfOutput =
      assertion.prfOutput !== undefined && assertion.prfOutput.length > 0 ? assertion.prfOutput : undefined;

    // 3. Generate the protected key, derive the DID, build both records.
    const createdAt = deps.clock();
    let owner: OwnerKeyRecord;
    let passkey: PasskeyRecord;
    if (prfOutput !== undefined) {
      const key = await generateProtectedKey('prf', prfOutput, hkdfSalt);
      const did: Did = ownerDidFromJwk(key.publicJwk);
      owner = { mode: 'prf', wrapped: key.wrapped, iv: key.iv, publicJwk: key.publicJwk, did, createdAt };
      passkey = {
        credentialId: created.credentialId,
        rpId: deps.rpId,
        mode: 'prf',
        prfSupported: true,
        prfSalt,
        hkdfSalt,
      };
    } else {
      const key = await generateProtectedKey('policy');
      const did: Did = ownerDidFromJwk(key.publicJwk);
      owner = { mode: 'policy', privateKey: key.privateKey, publicJwk: key.publicJwk, did, createdAt };
      passkey = {
        credentialId: created.credentialId,
        rpId: deps.rpId,
        mode: 'policy',
        prfSupported: false,
        prfSalt,
      };
    }

    // 4. One transaction stores key and Passkey record together.
    const outcome = await deps.store.createOwnerIfAbsent(owner, passkey);
    if (outcome === 'exists') {
      const current = await deps.store.getOwner();
      if (current === undefined) return fail('setup_failed', 'Setup failed. Try again.');
      return { ok: true, owner: current, created: false };
    }
    return { ok: true, owner, created: true };
  } catch {
    return fail('setup_failed', 'Setup failed. Try again.');
  }
}

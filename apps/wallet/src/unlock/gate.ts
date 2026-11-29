import { unwrapOwnerKey } from '../key-protection.js';
import type { KeyStore, UnlockMode } from '../store/types.js';
import { assertionCheck } from './assertion-check.js';
import { GRANT_TTL_MS } from './grant-ledger.js';
import type { Grant, GrantLedger, GrantPurpose, GrantSteps } from './grant-ledger.js';
import { WebAuthnError } from './webauthn-port.js';
import type { WebAuthnPort } from './webauthn-port.js';

export type UnlockDenial =
  | 'cancelled'
  | 'verification_failed'
  | 'timeout'
  | 'no_passkey'
  | 'prf_missing'
  | 'unwrap_failed'
  | 'invalid_steps';

export type UnlockResult = { ok: true; grant: Grant } | { ok: false; reason: UnlockDenial };

export interface UnlockGate {
  /** The Passkey record's mode, or undefined when there is no Passkey (signing is then disabled). */
  mode(): Promise<UnlockMode | undefined>;
  /** One Passkey prompt, 60 s timeout, fresh challenge of at least 32 bytes on each call. */
  request(steps: GrantSteps): Promise<UnlockResult>;
}

export interface UnlockGateDeps {
  port: WebAuthnPort;
  store: Pick<KeyStore, 'getPasskey' | 'getOwner'>;
  ledger: GrantLedger;
  clock: () => number;
  /** The Wallet origin the assertion must carry. */
  origin: string;
  /** Test seam; defaults to crypto.getRandomValues. */
  randomBytes?: (length: number) => Uint8Array;
  /** Defaults to 60 s. */
  timeoutMs?: number;
}

const CHALLENGE_BYTES = 32;
const PURPOSES: readonly GrantPurpose[] = ['proof', 'binding', 'challenge', 'mandate', 'revoke'];

function validSteps(steps: unknown): steps is GrantSteps {
  if (!Array.isArray(steps)) return false;
  if (steps.length === 1) return PURPOSES.includes(steps[0] as GrantPurpose);
  if (steps.length === 3) {
    return steps[0] === 'binding' && steps[1] === 'mandate' && steps[2] === 'revocation-list';
  }
  if (steps.length !== 2) return false;
  return (
    (steps[0] === 'binding' && steps[1] === 'mandate') ||
    (steps[0] === 'challenge' && steps[1] === 'mandate') ||
    (steps[0] === 'mandate' && steps[1] === 'revocation-list') ||
    (steps[0] === 'revoke' && steps[1] === 'revocation-list')
  );
}

function hex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

function denialFor(err: unknown): UnlockDenial {
  if (err instanceof WebAuthnError) {
    if (err.code === 'cancelled') return 'cancelled';
    if (err.code === 'timeout') return 'timeout';
  }
  return 'verification_failed';
}

export function createUnlockGate(deps: UnlockGateDeps): UnlockGate {
  const { port, store, ledger, clock, origin } = deps;
  const timeoutMs = deps.timeoutMs ?? GRANT_TTL_MS;
  const random = deps.randomBytes ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const usedChallenges = new Set<string>();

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

  async function run(steps: GrantSteps, isLive: () => boolean): Promise<UnlockResult> {
    const deny = (reason: UnlockDenial): UnlockResult => ({ ok: false, reason });
    try {
      const passkey = await store.getPasskey();
      if (passkey === undefined) return deny('no_passkey');

      const signs = !(steps.length === 1 && steps[0] === 'revoke');
      const prf = passkey.mode === 'prf' && signs;
      if (prf && passkey.prfSalt === undefined) return deny('prf_missing');

      const challenge = freshChallenge();
      if (challenge === undefined) return deny('verification_failed');

      let result;
      try {
        result = await port.get({
          challenge,
          credentialId: passkey.credentialId,
          ...(prf && passkey.prfSalt !== undefined ? { prfSalt: passkey.prfSalt } : {}),
        });
      } catch (err) {
        return deny(denialFor(err));
      }

      const check = await assertionCheck(result, {
        credentialId: passkey.credentialId,
        challenge,
        origin,
        rpId: passkey.rpId,
      });
      if (!check.ok) return deny('verification_failed');

      let key: CryptoKey | undefined;
      if (prf) {
        if (result.prfOutput === undefined || result.prfOutput.length === 0) return deny('prf_missing');
        const owner = await store.getOwner();
        if (owner === undefined || owner.mode !== 'prf' || passkey.hkdfSalt === undefined) {
          return deny('unwrap_failed');
        }
        try {
          key = await unwrapOwnerKey(owner, result.prfOutput, passkey.hkdfSalt);
        } catch {
          return deny('unwrap_failed');
        }
      }

      if (!isLive()) return deny('timeout');
      const grant = ledger.mint(steps, clock(), key);
      return { ok: true, grant };
    } catch {
      return deny('verification_failed');
    }
  }

  return {
    async mode() {
      try {
        return (await store.getPasskey())?.mode;
      } catch {
        return undefined;
      }
    },

    async request(steps) {
      if (!validSteps(steps)) return { ok: false, reason: 'invalid_steps' };
      let live = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<UnlockResult>((resolve) => {
        timer = setTimeout(() => {
          live = false;
          resolve({ ok: false, reason: 'timeout' });
        }, timeoutMs);
      });
      try {
        return await Promise.race([run(steps, () => live), timeout]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
  };
}

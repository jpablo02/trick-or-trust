// Agent_CLI `bind` (Requirements 16 and 23.1). The agent shows a QR code, the Owner signs the binding
// in the Wallet, the Relay carries the Binding_Credential back, and this command verifies and stores it.
// The pairing code lives in memory only. `binding.json` is written in the final success step.
import {
  didToJwk,
  emptyRevocationList,
  jwkToDid,
  ownerFingerprint,
  verifyBinding,
  type BindingClaims,
} from '@trick-or-trust/seal';
import QRCode from 'qrcode';
import type { Clock, Dpapi, Fs, Network, Process, ProcessRunner, Tty } from '../deps.js';
import { BINDING_FILE, joinPath, readAgentIdentity, STORE_FORMAT_VERSION, type BindingFile } from '../keystore.js';
import { encodeBindPayload, isOfferId, isRelayOrigin } from '../wire/index.js';
import { bindMessages as m } from './bind-messages.js';
import { resolveAgentDpapi } from './dpapi-wiring.js';

export const BIND_POLL_INTERVAL_MS = 2000;
export const BIND_TIMEOUT_MS = 300_000;
export const BIND_CONFIRM_TIMEOUT_MS = 60_000;
const POST_TIMEOUT_MS = 5000;
const POLL_REQUEST_TIMEOUT_MS = 5000;
const PAIRING_CODE_BYTES = 32;
const BINDING_FILE_MODE = 0o600;
/** The short Owner fingerprint shown in the Wallet (XXXX-XXXX-XXXX-XXXX). It is not a DID. */
const FINGERPRINT_RE = /^[0-9A-Fa-f]{4}(-[0-9A-Fa-f]{4}){3}$/;

export interface BindDeps {
  readonly clock: Clock;
  readonly net: Network;
  readonly fs: Fs;
  readonly tty: Tty;
  readonly random: (bytes: number) => Uint8Array;
  /** Needed to read a protected (v2) key on Windows. */
  readonly runner?: ProcessRunner | undefined;
  readonly proc?: Process | undefined;
}

export interface BindOptions {
  /** Relay_Origin, for example `https://relay.example`. */
  readonly relayOrigin: string;
  /** Agent_Key_Store directory. */
  readonly storeDir: string;
  /** `--owner <did:jwk>`: the Pinned_Owner. */
  readonly owner?: string | undefined;
  /** Test seam. Defaults to the Windows DPAPI built from `runner`. */
  readonly dpapi?: Dpapi | undefined;
}

type Verified = { ok: true; claims: BindingClaims } | { ok: false; reason: string };

const fail = (deps: BindDeps, text: string): 1 => {
  deps.tty.writeError(`${text}\n`);
  return 1;
};

const canonicalDid = (did: string): string | undefined => {
  const jwk = didToJwk(did);
  if (!jwk.ok) return undefined;
  const back = jwkToDid(jwk.value);
  return back.ok ? back.value : undefined;
};

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}

async function postOffer(
  deps: BindDeps,
  relay: string,
  agentDid: string,
  pairingCode: string,
): Promise<string | undefined> {
  try {
    const res = await deps.net.request({
      method: 'POST',
      url: `${relay}/v1/bindings`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentDid, pairingCode }),
      timeoutMs: POST_TIMEOUT_MS,
    });
    if (res.status !== 201) return undefined;
    const id = field(parseJson(res.body), 'id');
    return isOfferId(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Polls every 2 s until a credential arrives or 300 s have passed since the offer was posted. */
async function pollCredential(
  deps: BindDeps,
  relay: string,
  offerId: string,
  pairingCode: string,
  postedAt: number,
): Promise<string | undefined> {
  const deadline = postedAt + BIND_TIMEOUT_MS;
  while (deps.clock.now() < deadline) {
    try {
      const res = await deps.net.request({
        method: 'GET',
        url: `${relay}/v1/bindings/${offerId}/credential`,
        headers: { 'x-pairing-code': pairingCode },
        timeoutMs: POLL_REQUEST_TIMEOUT_MS,
      });
      if (res.status === 200) {
        const credential = field(parseJson(res.body), 'credential');
        if (typeof credential === 'string' && credential.length > 0) return credential;
      }
    } catch {
      // A transport failure is retried on the next tick.
    }
    const remaining = deadline - deps.clock.now();
    if (remaining <= 0) break;
    await deps.clock.sleep(Math.min(BIND_POLL_INTERVAL_MS, remaining));
  }
  return undefined;
}

async function verify(deps: BindDeps, credential: string): Promise<Verified> {
  try {
    const r = await verifyBinding(
      { credential, revocations: emptyRevocationList() },
      { clock: deps.clock.now },
    );
    return r.ok ? { ok: true, claims: r.value } : { ok: false, reason: r.reason };
  } catch {
    return { ok: false, reason: 'verification_failed' };
  }
}

/** Asks for `y` within 60 s. EOF, any other answer and a timeout all mean "not confirmed". */
async function confirm(deps: BindDeps): Promise<boolean> {
  const abort = new AbortController();
  void deps.clock.sleep(BIND_CONFIRM_TIMEOUT_MS, abort.signal).then(
    () => abort.abort(),
    () => undefined,
  );
  try {
    const answer = await deps.tty.readLine(m.confirmPrompt, abort.signal);
    return answer !== undefined && /^[yY]$/.test(answer.trim());
  } catch {
    return false;
  } finally {
    abort.abort();
  }
}

/** Runs the binding step. Returns the process exit code: 0 on success, 1 otherwise. */
export async function runBind(deps: BindDeps, options: BindOptions): Promise<0 | 1> {
  // 1. Validate input before any network call (16.14).
  let pinned: string | undefined;
  if (options.owner !== undefined) {
    if (FINGERPRINT_RE.test(options.owner.trim())) return fail(deps, m.ownerIsFingerprint);
    pinned = canonicalDid(options.owner);
    if (pinned === undefined) return fail(deps, m.ownerInvalid);
  }
  const relay = options.relayOrigin;
  if (!isRelayOrigin(relay)) return fail(deps, m.relayInvalid);

  const identity = await readAgentIdentity(deps.fs, options.storeDir, resolveAgentDpapi(deps, options.dpapi));
  if (!identity.ok) {
    const text =
      identity.reason === 'missing'
        ? m.keyMissing
        : identity.reason === 'undecryptable'
          ? m.keyUndecryptable
          : m.keyUnreadable;
    return fail(deps, text);
  }
  const { agentDid, publicJwk } = identity.value;

  // Compute the Agent fingerprint before posting, so a failure leaves no offer behind (8.2).
  const agentFp = await ownerFingerprint(agentDid);
  if (!agentFp.ok) return fail(deps, m.keyUnreadable);

  // 2. Post the Binding_Offer. The pairing code stays in memory (design: Pairing code).
  const pairingCode = Buffer.from(deps.random(PAIRING_CODE_BYTES)).toString('base64url');
  const offerId = await postOffer(deps, relay, agentDid, pairingCode);
  if (offerId === undefined) return fail(deps, m.offerFailed);
  const postedAt = deps.clock.now();

  // 3. Show the QR code and the same Bind_Text as one line (8.1, 8.3).
  const bindText = encodeBindPayload({ did: agentDid, relay, id: offerId });
  let qr: string;
  try {
    qr = await QRCode.toString(bindText, { type: 'terminal', small: true });
  } catch {
    return fail(deps, m.offerFailed);
  }
  deps.tty.write(
    `${m.scanIntro}\n${qr}\n${m.scanFallback}\n${bindText}\n${m.agentFingerprint(agentFp.value)}\n${m.waiting}\n`,
  );

  // 4. Poll (16.4, 16.15).
  const credential = await pollCredential(deps, relay, offerId, pairingCode, postedAt);
  if (credential === undefined) return fail(deps, m.timedOut);

  // 5. Verify (16.5 to 16.7) and check the credential is for this key.
  const verified = await verify(deps, credential);
  if (!verified.ok) return fail(deps, m.rejected(verified.reason));
  const { claims } = verified;
  const cnfDid = jwkToDid(claims.cnf.jwk);
  const subjectOk =
    claims.sub === agentDid &&
    cnfDid.ok &&
    cnfDid.value === agentDid &&
    jwkToDid(publicJwk).ok &&
    canonicalDid(claims.iss) !== undefined;
  if (!subjectOk) return fail(deps, m.subjectMismatch);
  const ownerDid = canonicalDid(claims.iss) as string;

  const received = await ownerFingerprint(ownerDid);
  if (!received.ok) return fail(deps, m.rejected(received.reason));

  // 6. Pin or interactive confirmation (16.9 to 16.13).
  if (pinned !== undefined) {
    if (pinned !== ownerDid) {
      const pinnedFp = await ownerFingerprint(pinned);
      deps.tty.writeError(
        `${m.ownerMismatch}\n${m.pinnedFingerprint(pinnedFp.ok ? pinnedFp.value : '?')}\n${m.receivedFingerprint(received.value)}\n`,
      );
      return 1;
    }
    deps.tty.write(`${m.ownerFingerprint(received.value)}\n`);
  } else {
    if (!deps.tty.isInteractive()) return fail(deps, m.needOwnerFlag);
    deps.tty.write(`${m.ownerFingerprint(received.value)}\n`);
    if (!(await confirm(deps))) return fail(deps, m.notConfirmed);
  }

  // 7. Final step: store the credential, owner-only (16.8).
  const file: BindingFile = { v: STORE_FORMAT_VERSION, credential };
  try {
    await deps.fs.writeFileAtomic(
      joinPath(deps.fs, options.storeDir, BINDING_FILE),
      `${JSON.stringify(file)}\n`,
      BINDING_FILE_MODE,
    );
  } catch {
    return fail(deps, m.storeFailed);
  }
  deps.tty.write(`${m.success(new Date(claims.exp * 1000).toISOString())}\n`);
  return 0;
}

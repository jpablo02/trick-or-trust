/**
 * The verification pipeline (design "The verification pipeline", steps 1 to 12).
 *
 * Plain code: no LLM, no network of its own. Every dependency is injected (clock, nonce book, revocation
 * verifier, ledger, approval nonces, accepted marker), so the whole decision is testable.
 *
 * Fail closed: any thrown error becomes `internal`; the reservation of the Library_Nonce is released on
 * every rejection that happens before its commit; `verify` never throws.
 */
import type { RevocationVerifier } from '@trick-or-trust/revocation';
import { didToJwk, isPaymentLimits, PAYMENT_ACTION, verifyChain, verifyChainParts } from '@trick-or-trust/seal';
import type {
  Clock,
  Instant,
  NonceStore,
  PaymentRequest,
  PublicJwk,
  RevocationList,
  VerifyChainArgs,
} from '@trick-or-trust/seal';
import type { NonceBook } from '../challenge.js';
import { rejectionFor } from '../reject.js';
import type { Rejection, RejectionCause } from '../reject.js';
import type { AcceptedPayloads } from './accepted.js';
import { checkApproval } from './approval.js';
import type { ApprovalRequest } from './approval.js';
import type { DailyLedger } from './ledger.js';
import { MAX_APPROVAL_BYTES, MAX_CHAIN_BYTES, parseApprovalHeader, parseChainHeader } from './message.js';
import type { ParsedApproval, ParsedChain } from './message.js';
import { readPayloadFacts } from './payload.js';

export interface VerifyConfig {
  /** Canonical origin of the Library: the audience of every chain. */
  readonly origin: string;
  readonly payTo: string;
  readonly network: string;
  readonly asset: string;
  readonly scheme: string;
  /** did:jwk of the Registry that issues person credentials. */
  readonly registryDid: string;
}

export interface VerifyDeps {
  readonly clock: Clock;
  readonly config: VerifyConfig;
  readonly nonces: Pick<NonceBook, 'reserve' | 'commit' | 'release' | 'expiresAt' | 'reservedStore'>;
  readonly revocations: Pick<RevocationVerifier, 'get'>;
  readonly ledger: Pick<DailyLedger, 'record'>;
  readonly approvalNonces: NonceStore;
  readonly accepted: Pick<AcceptedPayloads, 'mark'>;
  /** Price in base units of the paid route at `path`, or `undefined` when there is none. */
  readonly priceOf: (path: string) => number | undefined;
}

export interface VerifyRequest {
  /** Path of the request, used only to look up the price. */
  readonly path: string;
  readonly chainHeader: string | undefined;
  readonly approvalHeader: string | undefined;
  /** The x402 PaymentPayload as received (`accepted` and `payload`). Untrusted. */
  readonly paymentPayload: unknown;
  /** The PaymentRequirements the Library asked for. */
  readonly requirements: unknown;
}

export type VerifyOutcome =
  | {
      readonly ok: true;
      /** True when the purchase went over a mandate limit on the strength of the Owner's approval. */
      readonly approved: boolean;
      readonly amount: number;
      readonly mandateId: string;
    }
  | { readonly ok: false; readonly cause: RejectionCause; readonly rejection: Rejection };

const reject = (cause: RejectionCause): VerifyOutcome => ({ ok: false, cause, rejection: rejectionFor(cause) });

const own = (rec: object, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(rec, key) ? (rec as Record<string, unknown>)[key] : undefined;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const sameHex = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

interface Requirements {
  readonly scheme: string;
  readonly network: string;
  readonly asset: string;
  readonly payTo: string;
  readonly amount: number;
}

const AMOUNT_RE = /^[1-9][0-9]{0,15}$/;

function readRequirements(value: unknown): Requirements | undefined {
  if (!isRecord(value)) return undefined;
  const scheme = own(value, 'scheme');
  const network = own(value, 'network');
  const asset = own(value, 'asset');
  const payTo = own(value, 'payTo');
  const amountText = own(value, 'amount');
  if (typeof scheme !== 'string' || typeof network !== 'string' || typeof asset !== 'string') return undefined;
  if (typeof payTo !== 'string' || typeof amountText !== 'string' || !AMOUNT_RE.test(amountText)) return undefined;
  const amount = Number(amountText);
  if (!Number.isSafeInteger(amount)) return undefined;
  return { scheme, network, asset, payTo, amount };
}

/** The EIP-3009 authorization nonce. Called only after `readPayloadFacts` accepted the payload. */
function eip3009Nonce(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;
  const auth = own(payload, 'authorization');
  if (!isRecord(auth)) return undefined;
  const nonce = own(auth, 'nonce');
  return typeof nonce === 'string' ? nonce : undefined;
}

/** `iss` of an SD-JWT or JWT credential without verifying it. The result is only a lookup key. */
function unverifiedIssuer(credential: string): string | undefined {
  try {
    const jwt = credential.split('~')[0] ?? '';
    const parts = jwt.split('.');
    if (parts.length !== 3) return undefined;
    const json: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(parts[1] as string, 'base64url')),
    );
    if (!isRecord(json)) return undefined;
    const iss = own(json, 'iss');
    return typeof iss === 'string' && iss.length > 0 && iss.length <= 2100 ? iss : undefined;
  } catch {
    return undefined;
  }
}

interface RunState {
  reserved: string | undefined;
  committed: boolean;
}

export interface Verifier {
  /** Decides one paid retry. Never throws. */
  verify(request: VerifyRequest): Promise<VerifyOutcome>;
}

export function createVerifier(deps: VerifyDeps): Verifier {
  const registryKey = didToJwk(deps.config.registryDid);
  if (!registryKey.ok) throw new TypeError('invalid registry did');
  const registry: PublicJwk = registryKey.value;

  async function run(req: VerifyRequest, state: RunState): Promise<VerifyOutcome> {
    const { config } = deps;

    // 1. Headers.
    if (req.chainHeader === undefined) return reject('no_presentation');
    if (req.chainHeader.length > MAX_CHAIN_BYTES) return reject('oversized_message');
    if (req.approvalHeader !== undefined && req.approvalHeader.length > MAX_APPROVAL_BYTES) {
      return reject('oversized_message');
    }

    // 2. Parse.
    const chainParsed = parseChainHeader(req.chainHeader);
    if (!chainParsed.ok) return reject('malformed_message');
    const chain: ParsedChain = chainParsed.value;
    let approval: ParsedApproval | undefined;
    if (req.approvalHeader !== undefined) {
      const parsed = parseApprovalHeader(req.approvalHeader);
      if (!parsed.ok) return reject('malformed_message');
      approval = parsed.value;
    }

    // 3. Requirement match.
    const needs = readRequirements(req.requirements);
    if (needs === undefined) return reject('payload_unreadable');
    if (needs.network !== config.network) return reject('network_not_allowed');
    if (!sameHex(needs.asset, config.asset)) return reject('asset_not_allowed');
    if (needs.scheme !== config.scheme || !sameHex(needs.payTo, config.payTo)) return reject('price_mismatch');
    const price = deps.priceOf(req.path);
    if (price === undefined || price !== needs.amount) return reject('price_mismatch');
    if (!isRecord(req.paymentPayload)) return reject('payload_unreadable');
    const accepted = own(req.paymentPayload, 'accepted');
    if (accepted !== undefined) {
      const claimed = readRequirements(accepted);
      if (
        claimed === undefined ||
        claimed.scheme !== needs.scheme ||
        claimed.network !== needs.network ||
        !sameHex(claimed.asset, needs.asset) ||
        !sameHex(claimed.payTo, needs.payTo) ||
        claimed.amount !== needs.amount
      ) {
        return reject('price_mismatch');
      }
    }

    // 4. Payload facts.
    const inner = own(req.paymentPayload, 'payload');
    const facts = readPayloadFacts(inner);
    if (!facts.ok) return reject('payload_unreadable');
    const { payer, value, to } = facts.value;
    const eipNonce = eip3009Nonce(inner);
    if (eipNonce === undefined) return reject('payload_unreadable');
    if (value !== String(needs.amount) || !sameHex(to, needs.payTo)) return reject('price_mismatch');

    // 5. Reserve the Library_Nonce.
    const reserved = deps.nonces.reserve(chain.nonce);
    if (reserved === 'unknown') return reject('challenge_unknown');
    if (reserved === 'used') return reject('challenge_used');
    state.reserved = chain.nonce;

    // 6. Owner DID from the unverified binding. It is only the key for the list lookup; the chain
    //    check below proves that the binding was signed by that very DID.
    const ownerDid = unverifiedIssuer(chain.binding);
    if (ownerDid === undefined) return reject('malformed_message');

    // 7. Verified revocation list for that owner.
    let list: RevocationList;
    try {
      const got = await deps.revocations.get(ownerDid);
      if (!got.ok) return reject('revocation_unavailable');
      list = got.value.list;
    } catch {
      return reject('revocation_unavailable');
    }

    const start: Instant = deps.clock();
    const action: PaymentRequest = {
      action: PAYMENT_ACTION,
      counterparty: config.origin,
      start,
      payment: { network: needs.network, asset: needs.asset, amount: needs.amount, payer },
    };
    const chainArgs: VerifyChainArgs = {
      personPresentation: chain.person,
      binding: chain.binding,
      agentPresentation: chain.agent,
      registryKey: registry,
      registryIssuer: config.registryDid,
      action,
      revocations: list,
      expectedAudience: config.origin,
      expectedNonce: chain.nonce,
    };

    const approvalRequest: ApprovalRequest = {
      origin: config.origin,
      payTo: config.payTo,
      amount: needs.amount,
      asset: needs.asset,
      network: needs.network,
      payer,
    };
    // Steps 1 to 6 of the chain without the limits and without any nonce use (design step 8).
    let partsOnce: ReturnType<typeof verifyChainParts> | undefined;
    const getParts = () =>
      (partsOnce ??= verifyChainParts(chainArgs, {
        clock: deps.clock,
        nonceStore: deps.nonces.reservedStore(chain.nonce),
      }));
    const checkApprovalFor = async (): Promise<RejectionCause | undefined> => {
      if (approval === undefined) return 'approval_unavailable';
      const parts = await getParts();
      if (!parts.ok) return parts.reason;
      const checked = await checkApproval(
        {
          approval,
          request: approvalRequest,
          libraryNonce: chain.nonce,
          libraryNonceExpiresAt: deps.nonces.expiresAt(chain.nonce) ?? Number.NaN,
          parts: parts.value,
        },
        { clock: deps.clock, approvalNonces: deps.approvalNonces },
      );
      return checked.ok ? undefined : checked.cause;
    };

    // 8. The chain, against the mandate limits. The nonce store hands out the one reserved nonce.
    const full = await verifyChain(chainArgs, {
      clock: deps.clock,
      nonceStore: deps.nonces.reservedStore(chain.nonce),
    });
    let overPayment = false;
    let source: { mandateId: string; limits: unknown };
    if (full.ok) {
      source = full.value;
    } else {
      if (full.reason !== 'amount_exceeded' || approval === undefined) return reject(full.reason);
      overPayment = true;
      const fault = await checkApprovalFor();
      if (fault !== undefined) return reject(fault);
      const parts = await getParts();
      if (!parts.ok) return reject(parts.reason);
      source = parts.value;
    }
    const { limits } = source;
    if (!isPaymentLimits(limits)) return reject('internal_error');
    const { mandateId } = source;
    const maxPerDay = limits.maxAmountPerDay;

    // 9 to 11. Daily check, approval for a daily overage, and the commit, all inside the ledger lock.
    //     The ledger asks the approval callback only when the daily total is passed.
    let dailyFault = undefined as RejectionCause | undefined;

    const recorded = await deps.ledger.record({
      mandateId,
      amount: needs.amount,
      maxAmountPerDay: maxPerDay,
      approve: overPayment
        ? () => true
        : async () => {
            if (approval === undefined) return false;
            dailyFault = await checkApprovalFor();
            return dailyFault === undefined;
          },
      commit: () => {
        const ok = deps.nonces.commit(chain.nonce);
        if (ok) state.committed = true;
        return ok;
      },
    });
    if (!recorded.ok) {
      if (recorded.reason === 'daily_limit_exceeded') return reject(dailyFault ?? 'daily_limit_exceeded');
      return reject('ledger_unavailable');
    }

    // 12. Mark the payload so `onBeforeSettle` lets exactly this one through.
    deps.accepted.mark(eipNonce, payer);
    return { ok: true, approved: overPayment || recorded.overDailyLimit, amount: needs.amount, mandateId };
  }

  return {
    async verify(request) {
      const state: RunState = { reserved: undefined, committed: false };
      let outcome: VerifyOutcome;
      try {
        outcome = await run(request, state);
      } catch {
        outcome = reject('internal_error');
      }
      if (!outcome.ok && state.reserved !== undefined && !state.committed) {
        try {
          deps.nonces.release(state.reserved);
        } catch {
          // The book is in memory; a failed release leaves the nonce reserved until it expires.
        }
      }
      return outcome;
    },
  };
}

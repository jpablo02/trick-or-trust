// Payment orchestration (Requirements 7.5, 9.1, 9.2, 9.10; design, "The x402 client"). One call of `pay` is one GET
// of one URL. The official `@x402/fetch` client does the HTTP work; every decision is made in its
// `onBeforePaymentCreation` hook, after the seller's 402 is parsed and before anything is signed:
//   binding, revocations, mandates, ledger lock, `decidePayment`, then allow / ask the Owner / deny.
// The hook never throws and aborts on any error. The whole payment runs inside the approval deadline.
import { createDpapi, loadBinding, resolveStoreDir, type AskEvidence, type Dpapi } from '@trick-or-trust/guard';
import { PAYMENT_NETWORK } from '@trick-or-trust/seal';
import type { ClientEvmSigner } from '@x402/evm';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { decodePaymentResponseHeader, ResponseBodyTooLargeError, wrapFetchWithPayment, x402Client } from '@x402/fetch';
import { requestApproval } from './approval.js';
import type { PayConfig } from './config.js';
import { decidePayment, type Decision } from './decide.js';
import type { PayDeps } from './deps.js';
import { payCodeFromDeny, payError, type PayError, type PayErrorCode } from './errors.js';
import { createGuardedFetch, GuardedFetchError, wasCapped } from './fetch.js';
import { requestGatekeeperApproval } from './gatekeeper/approval.js';
import { buildChain, type BuiltChain } from './gatekeeper/chain.js';
import { checkChallenge, parseChallengeHeader, type ParsedChallenge } from './gatekeeper/challenge.js';
import { rejectionCodeOf } from './gatekeeper/rejection.js';
import { checkStoredPerson, findMandateCredential, prepareRevocations, type Prepared } from './gatekeeper/session.js';
import { appendSpend, transactLedger, type LedgerDeps } from './ledger.js';
import { loadVerifiedMandates } from './mandates.js';
import { deliverPaidNotice } from './notify.js';
import { appendPayLog, type AllowWhy, type PayLogFacts } from './pay-log.js';
import { parseRequirement, type PaymentRequirement } from './requirement.js';
import { sanitizeBody } from './response.js';
import { PaySignerError } from './signer.js';
import { validatePayUrl } from './url.js';

/** The second layer of the per-payment cap of the x402 client: never more permissive than the Seal's own bound. */
export const CLIENT_SPEND_CAP = '$1000';

/** The overall timer runs this long after the approval deadline, so the ask path ends first with its own code. */
export const DEADLINE_GRACE_MS = 5000;

/** The result of a payment call. `body` starts with the untrusted banner and is at most 16000 characters for a settled paid result and at most 2000 for unpaid responses and Gatekeeper rejection text. */
export interface PayResult {
  readonly ok: true;
  readonly status: number;
  readonly paid: boolean;
  /** Present when a payment was signed and settled. `amount` is a whole number of USDC base units. */
  readonly payment?: { readonly amount: string; readonly network: string; readonly payTo: string; readonly txHash?: string };
  readonly untrusted: true;
  readonly body: string;
}

export type PayOutput = PayResult | PayError;

export interface PayToolDeps {
  /** Clock, network (Telegram and Relay), file system, random bytes, process and DPAPI: all injected. */
  readonly deps: PayDeps;
  readonly config: PayConfig;
  /** The lazy signer of the Pay_Key. Its `address` is the Payer_Address. */
  readonly signer: ClientEvmSigner;
  /** Test seam: the fetch that reaches the seller. Defaults to the global `fetch`. */
  readonly fetchImpl?: typeof fetch;
  /** Test seam: limits of the guarded fetch. */
  readonly fetchLimits?: { readonly timeoutMs?: number; readonly maxBytes?: number };
}

export interface PayTool {
  /** Pays `input` (a URL) if the decision allows it. Never throws and never rejects. */
  pay(input: unknown): Promise<PayOutput>;
  /** Resolves when every Owner notice started so far has finished (tests; the tool result never waits for them). */
  settled(): Promise<void>;
}

interface Chosen {
  readonly path: 'allow' | 'approved';
  readonly requirement: PaymentRequirement;
  readonly mandateId: string | null;
  readonly spentAfter: number;
  readonly maxAmountPerDay: number;
}

interface CallState {
  closed: boolean;
  hookCalls: number;
  logged: boolean;
  saw402: boolean;
  signed: boolean;
  abortCode: PayErrorCode | undefined;
  failure: unknown;
  chosen: Chosen | undefined;
  facts: PayLogFacts;
  /** The Gatekeeper challenge of the seller's first 402. `undefined` until a 402 was seen. */
  challenge: ParsedChallenge | undefined;
  /** Header values of the paid retry. Memory only: never logged, stored or returned. */
  chain: Extract<BuiltChain, { ok: true }>['headers'] | undefined;
  chainSent: boolean;
  /** `TTT-Rejection` of the answer to the retry, when it is in the closed list. */
  rejection: string | undefined;
}

/** Response headers of a Gatekeeper shop that the guarded fetch lets through. */
const GATEKEEPER_RESPONSE_HEADERS = ['ttt-challenge', 'ttt-rejection'] as const;

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

const newState = (origin: string | undefined): CallState => ({
  closed: false,
  hookCalls: 0,
  logged: false,
  saw402: false,
  signed: false,
  abortCode: undefined,
  failure: undefined,
  chosen: undefined,
  facts: origin === undefined ? {} : { origin },
  challenge: undefined,
  chain: undefined,
  chainSent: false,
  rejection: undefined,
});

function factsOf(origin: string, requirement: PaymentRequirement, mandate: string | null): PayLogFacts {
  return { origin, payTo: requirement.payTo, amount: requirement.amount, network: requirement.network, mandate };
}

function dpapiOf(deps: PayDeps): Dpapi | undefined {
  if (deps.dpapi !== undefined) return deps.dpapi;
  return deps.runner === undefined ? undefined : createDpapi(deps.runner, deps.proc.env('SystemRoot'));
}

/** Builds the pay tool. Everything it needs is in `PayToolDeps`; nothing is read from the process. */
export function createPayTool(tool: PayToolDeps): PayTool {
  const { deps, config, signer } = tool;
  const { clock, fs } = deps;
  const storeDir = resolveStoreDir(fs, config.base.agentStore);
  const dpapi = dpapiOf(deps);
  const ledger: LedgerDeps = { fs, clock, storeDir, random: deps.random };
  const logDeps = { fs, now: () => clock.now(), config };
  const pending = new Set<Promise<unknown>>();

  /** One decision log entry per payment attempt. Returns false when it could not be written. */
  async function logOnce(state: CallState, entry: Parameters<typeof appendPayLog>[1]): Promise<boolean> {
    if (state.logged) return true;
    state.logged = true;
    const written = await appendPayLog(logDeps, entry, state.facts);
    return written.ok;
  }

  async function deny(state: CallState, code: PayErrorCode, challengeId = ''): Promise<PayErrorCode> {
    await logOnce(state, { kind: 'deny', code, challengeId });
    return code;
  }

  /** Allows the payment: the entry is logged first, and an entry that cannot be logged stops the payment. */
  async function permit(state: CallState, chosen: Chosen, why: AllowWhy, challengeId: string): Promise<PayErrorCode | undefined> {
    state.chosen = chosen;
    state.facts = factsOf(state.facts.origin ?? '', chosen.requirement, chosen.mandateId);
    return (await logOnce(state, { kind: 'allow', why, challengeId })) ? undefined : 'log_unavailable';
  }

  /** The pre-signature decision. Returns the code to abort with, or `undefined` to let the client sign. */
  async function decide(state: CallState, origin: string, selected: unknown, deadlineAt: number): Promise<PayErrorCode | undefined> {
    if (state.closed) return 'timeout';
    state.hookCalls += 1;
    if (state.hookCalls > 1) return 'payment_failed';
    const parsed = parseRequirement(selected);
    if (parsed.ok) state.facts = factsOf(origin, parsed.value, null);
    const now = clock.now();
    // Gatekeeper mode runs only when the seller's 402 carried a challenge. A malformed one is a fixed deny.
    if (state.challenge?.kind === 'invalid') return deny(state, 'challenge_invalid');
    const challenge = state.challenge?.kind === 'challenge' ? state.challenge.challenge : undefined;
    if (challenge !== undefined) {
      const checked = checkChallenge(challenge, origin, Math.floor(now / 1000));
      if (!checked.ok) return deny(state, checked.code);
    }
    const bound = await loadBinding({
      clock,
      fs,
      agentStore: config.base.agentStore,
      revocationsPath: config.base.revocationsPath,
      dpapi,
    });
    if (!bound.ok) return deny(state, payCodeFromDeny(bound.code));
    let prepared: Extract<Prepared, { ok: true }> | undefined;
    if (challenge !== undefined) {
      const revocations = await prepareRevocations({ deps, config, storeDir, binding: bound.value });
      if (!revocations.ok) return deny(state, revocations.code);
      prepared = revocations;
      const personCode = await checkStoredPerson({
        fs,
        storeDir,
        registryDid: config.registryDid,
        revocations: revocations.union,
        now,
        binding: bound.value,
      });
      if (personCode !== undefined) return deny(state, personCode);
    }
    const mandates = await loadVerifiedMandates({
      fs,
      agentStore: config.base.agentStore,
      revocationsPath: config.base.revocationsPath,
      ...(prepared !== undefined ? { verifiedList: prepared.verifiedList } : {}),
      now,
      binding: bound.value,
      payerAddress: signer.address,
    });
    if (!mandates.ok) return deny(state, mandates.code);
    const locked = await transactLedger<Decision>(ledger, (entries, at) => {
      const decision = decidePayment({
        requirement: selected,
        origin,
        now: at,
        payerAddress: signer.address,
        candidates: mandates.verified,
        ledgerEntries: entries,
      });
      return decision.kind === 'allow'
        ? { value: decision, append: { amount: decision.requirement.amount, mandateId: decision.mandate.id } }
        : { value: decision };
    });
    if (!locked.ok) return deny(state, locked.code);
    const decision: Decision = locked.value;
    if (decision.kind === 'deny') return deny(state, decision.code);
    /**
     * Gatekeeper mode only: builds the headers of the paid retry once the decision allowed (or the Owner approved) and the
     * ledger recorded the amount. A chain that cannot be built denies before anything is signed.
     */
    const finish = async (chosen: Chosen, why: AllowWhy, challengeId: string, evidence?: AskEvidence): Promise<PayErrorCode | undefined> => {
      if (challenge !== undefined && prepared !== undefined) {
        const credential =
          chosen.mandateId === null
            ? undefined
            : await findMandateCredential({
                fs,
                storeDir,
                mandateId: chosen.mandateId,
                revocations: prepared.union,
                now,
                binding: bound.value,
                payerAddress: signer.address,
              });
        if (credential === undefined) return deny(state, 'chain_unavailable', challengeId);
        const built = await buildChain({
          fs,
          storeDir,
          ...(dpapi !== undefined ? { dpapi } : {}),
          clock: () => clock.now(),
          challenge: { nonce: challenge.nonce, audience: challenge.audience },
          mandateCredential: credential,
          registryDid: config.registryDid,
          revocations: prepared.union,
          ...(evidence !== undefined
            ? {
                approval: {
                  challenge: { nonce: evidence.challenge.nonce, audience: evidence.challenge.audience, purpose: evidence.challenge.purpose },
                  jws: evidence.jws,
                },
              }
            : {}),
        });
        if (!built.ok) return deny(state, built.code, challengeId);
        state.chain = built.headers;
      }
      return permit(state, chosen, why, challengeId);
    };
    if (decision.kind === 'allow') {
      return finish(
        {
          path: 'allow',
          requirement: decision.requirement,
          mandateId: decision.mandate.id,
          spentAfter: decision.spentAfter,
          maxAmountPerDay: decision.mandate.limits.maxAmountPerDay,
        },
        'within_mandate',
        '',
      );
    }
    state.facts = factsOf(origin, decision.requirement, decision.mandate?.id ?? null);
    if (challenge !== undefined) {
      // Requirement 22: only a limit can be approved; anything else is `gatekeeper_requires_mandate`.
      const asked = await requestGatekeeperApproval(
        { deps, config, binding: bound.value, storeDir, deadlineAt, isClosed: () => state.closed },
        { origin, requirement: decision.requirement, reason: decision.reason, challenge },
      );
      if (!asked.ok) return deny(state, asked.code, asked.challengeId);
      const recorded = await appendSpend(ledger, decision.requirement.amount, decision.mandate?.id ?? null);
      if (!recorded.ok) return deny(state, recorded.code, asked.challengeId);
      return finish(
        { path: 'approved', requirement: decision.requirement, mandateId: decision.mandate?.id ?? null, spentAfter: 0, maxAmountPerDay: 0 },
        'owner_approved',
        asked.challengeId,
        asked.evidence,
      );
    }
    const approval = await requestApproval(
      { deps, config, binding: bound.value, storeDir, ledger, deadlineAt, isClosed: () => state.closed },
      { origin, requirement: decision.requirement, reason: decision.reason, mandateId: decision.mandate?.id },
    );
    if (!approval.ok) return deny(state, approval.code, approval.challengeId);
    return permit(
      state,
      {
        path: 'approved',
        requirement: decision.requirement,
        mandateId: decision.mandate?.id ?? null,
        spentAfter: 0,
        maxAmountPerDay: 0,
      },
      'owner_approved',
      approval.challengeId,
    );
  }

  /** The error code of a failed call. Never the text of an exception: those can hold seller data. */
  function codeOf(error: unknown, state: CallState): PayErrorCode {
    if (state.abortCode !== undefined) return state.abortCode;
    if (error instanceof GuardedFetchError) return error.code;
    if (error instanceof ResponseBodyTooLargeError) return 'response_too_large';
    if (state.failure instanceof PaySignerError) return state.failure.code;
    const message = error instanceof Error ? error.message : '';
    if (state.failure === undefined && (message.startsWith('Failed to create payment payload') || message.startsWith('Failed to parse payment requirements'))) {
      return 'requirements_unsupported';
    }
    return 'payment_failed';
  }

  async function failure(state: CallState, code: PayErrorCode): Promise<PayError> {
    if (!state.logged && (state.saw402 || state.hookCalls > 0 || code === 'url_invalid')) {
      await logOnce(state, { kind: 'deny', code, challengeId: '' });
    }
    return payError(code);
  }

  function settlementOf(response: Response): { success: boolean; transaction: string | undefined } | undefined {
    try {
      const header = response.headers.get('payment-response') ?? response.headers.get('x-payment-response');
      if (header === null) return undefined;
      const settled = decodePaymentResponseHeader(header);
      const transaction = typeof settled.transaction === 'string' && TX_HASH.test(settled.transaction) ? settled.transaction : undefined;
      return { success: settled.success === true, transaction };
    } catch {
      return undefined;
    }
  }

  function startNotice(state: CallState, origin: string): void {
    const chosen = state.chosen;
    if (chosen === undefined || chosen.path !== 'allow') return;
    const done = deliverPaidNotice(
      { deps, config },
      {
        amount: chosen.requirement.amount,
        origin,
        payTo: chosen.requirement.payTo,
        spentAfter: chosen.spentAfter,
        maxAmountPerDay: chosen.maxAmountPerDay,
      },
      factsOf(origin, chosen.requirement, chosen.mandateId),
    ).then(
      () => undefined,
      () => undefined,
    );
    pending.add(done);
    void done.then(() => pending.delete(done));
  }

  async function resultOf(response: Response, state: CallState, origin: string): Promise<PayOutput> {
    let bytes = new Uint8Array(0);
    try {
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch {
      return failure(state, 'fetch_failed');
    }
    const status = response.status;
    const bodyInput = { bytes, contentType: response.headers.get('content-type') ?? undefined, capped: wasCapped(response) };
    if (!state.signed || state.chosen === undefined) return { ok: true, status, paid: false, untrusted: true, body: sanitizeBody(bodyInput) };
    const settlement = settlementOf(response);
    const settled = status >= 200 && status < 300 && settlement?.success === true;
    if (!settled) return payError('payment_failed');
    const body = sanitizeBody({ ...bodyInput, paid: true });
    const requirement = state.chosen.requirement;
    startNotice(state, origin);
    return {
      ok: true,
      status,
      paid: true,
      payment: {
        amount: String(requirement.amount),
        network: requirement.network,
        payTo: requirement.payTo,
        ...(settlement.transaction !== undefined ? { txHash: settlement.transaction } : {}),
      },
      untrusted: true,
      body,
    };
  }

  async function run(input: unknown, state: CallState, deadlineAt: number): Promise<PayOutput> {
    const checked = validatePayUrl(input);
    if (!checked.ok) return failure(state, checked.code);
    const { url, origin } = checked.value;
    state.facts = { origin };
    const guarded = createGuardedFetch({
      ...(tool.fetchImpl !== undefined ? { fetchImpl: tool.fetchImpl } : {}),
      ...(tool.fetchLimits?.timeoutMs !== undefined ? { timeoutMs: tool.fetchLimits.timeoutMs } : {}),
      ...(tool.fetchLimits?.maxBytes !== undefined ? { maxBytes: tool.fetchLimits.maxBytes } : {}),
      extraResponseHeaders: GATEKEEPER_RESPONSE_HEADERS,
    });
    /**
     * The presentation goes only on the paid retry (it carries the payment header) and only to the asked origin.
     * Without a chain in memory the request is passed on untouched.
     */
    const withChain = (input: Parameters<typeof fetch>[0], init: RequestInit | undefined): [Parameters<typeof fetch>[0], RequestInit | undefined] => {
      const chain = state.chain;
      if (chain === undefined) return [input, init];
      let request: Request;
      try {
        request = new Request(input, init);
      } catch {
        return [input, init];
      }
      if (!request.headers.has('payment-signature') && !request.headers.has('x-payment')) return [input, init];
      if (new URL(request.url).origin !== origin) return [input, init];
      const headers = new Headers(request.headers);
      headers.set('ttt-chain', chain.chain);
      if (chain.approval !== undefined) headers.set('ttt-approval', chain.approval);
      state.chainSent = true;
      return [new Request(request, { headers }), undefined];
    };
    const observed: typeof fetch = async (request, init) => {
      const [input, outgoing] = withChain(request, init);
      const response = await guarded(input, outgoing);
      if (response.status === 402) {
        state.saw402 = true;
        if (state.chainSent) state.rejection = rejectionCodeOf(response.headers.get('ttt-rejection'));
        else if (state.challenge === undefined) state.challenge = parseChallengeHeader(response.headers.get('ttt-challenge'));
      }
      return response;
    };
    const client = new x402Client()
      .register(PAYMENT_NETWORK, new ExactEvmScheme(signer))
      .setSpendControls({ maxAmountPerPayment: CLIENT_SPEND_CAP })
      .onBeforePaymentCreation(async ({ selectedRequirements }) => {
        try {
          const code = await decide(state, origin, selectedRequirements, deadlineAt);
          if (code === undefined) return undefined;
          state.abortCode = code;
          return { abort: true as const, reason: code };
        } catch {
          state.abortCode = 'internal_error';
          return { abort: true as const, reason: 'internal_error' };
        }
      })
      .onAfterPaymentCreation(async () => {
        state.signed = true;
      })
      .onPaymentCreationFailure(async ({ error }) => {
        state.failure = error;
      });
    const payFetch = wrapFetchWithPayment(observed, client);
    let response: Response;
    try {
      response = await payFetch(url, { method: 'GET' });
    } catch (error: unknown) {
      return failure(state, codeOf(error, state));
    }
    // One challenge is answered once: a 402 after the chain was sent ends the call (Requirement 17.8, 17.9).
    if (state.chainSent && response.status === 402) return rejectedResult(response, state);
    return resultOf(response, state, origin);
  }

  /** The Gatekeeper said no. The code is the closed-list one only; the shop's text is untrusted, bounded and marked. */
  async function rejectedResult(response: Response, state: CallState): Promise<PayOutput> {
    let bytes = new Uint8Array(0);
    try {
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch {
      bytes = new Uint8Array(0);
    }
    const body = sanitizeBody({ bytes, contentType: response.headers.get('content-type') ?? undefined, capped: wasCapped(response) });
    return { ...payError('gatekeeper_rejected'), ...(state.rejection !== undefined ? { rejection: state.rejection } : {}), body };
  }

  return {
    async pay(input) {
      const state = newState(undefined);
      const abort = new AbortController();
      const deadlineAt = clock.now() + config.deadlineSeconds * 1000;
      const expired = clock.sleep(Math.max(0, config.deadlineSeconds * 1000) + DEADLINE_GRACE_MS, abort.signal).then(
        () => 'deadline' as const,
        (): Promise<never> => new Promise<never>(() => {}),
      );
      const work = run(input, state, deadlineAt).catch((): Promise<PayOutput> => failure(state, 'internal_error'));
      try {
        const outcome = await Promise.race([work, expired]);
        if (outcome !== 'deadline') return outcome;
        state.closed = true;
        return await failure(state, 'timeout');
      } catch {
        return payError('internal_error');
      } finally {
        state.closed = true;
        abort.abort();
      }
    },
    async settled() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}

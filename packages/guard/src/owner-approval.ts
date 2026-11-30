// Owner approval flow shared by the Guard and the pay tool (agent-payments design, Decision 6).
// Moved unchanged from guard.ts: create the Challenge, post it, tell the Owner, wait, verify.
import {
  createChallenge,
  InMemoryNonceStore,
  verifyChallengeDecline,
  verifyChallengeResponse,
  type Challenge,
  type PublicJwk,
} from '@trick-or-trust/seal';
import type { LoadedBinding } from './binding.js';
import type { GuardConfig } from './config/index.js';
import { MAX_BUDGET_SECONDS, MIN_BUDGET_SECONDS } from './core/budget.js';
import { answerKind } from './core/answer.js';
import { denyCodeForSealFailure, type DenyCode } from './core/deny.js';
import { nextPollAction, type ErrorWindow } from './core/poll.js';
import type { GuardDeps } from './deps.js';
import {
  buildApprovalText,
  buildHistoryText,
  sendApproval,
  sendHistory,
  type HistoryDecision,
} from './notifier.js';
import {
  FALLBACK_NOTICE,
  PUSH_TIMEOUT_MS,
  buildPushPayload,
  chooseTelegram,
  pushTtl,
  type PushDeps,
  type PushResult,
} from './push-alert.js';
import { POLL_TIMEOUT_MS, pollResponse, postChallenge } from './relay-client.js';
import { buildApprovalLink } from './wire/index.js';
import { within } from './within.js';

/** `verifyChallengeResponse` must answer within this time (Requirement 11). */
export const VERIFY_TIMEOUT_MS = 5000;
/** The history line delays the result by at most this time (wallet-push Requirement 6.3). */
export const HISTORY_TIMEOUT_MS = 3000;
/** Smallest request timeout for a poll near the deadline (milliseconds). */
export const MIN_POLL_TIMEOUT_MS = 50;

/** Exit 0: the Owner's answer verified. Exit 2: denied with a code. */
export type AskOutcome =
  | { readonly exit: 0 }
  | { readonly exit: 2; readonly code: DenyCode; readonly names?: readonly string[] | undefined };

export interface AskOwnerRequest {
  /** The text the Owner signs. The caller redacts it. */
  readonly purpose: string;
  /** Absolute instant (epoch ms) by which the whole flow must be over. */
  readonly deadlineAt: number;
  /** Called as soon as the Relay accepted the Challenge, so a caller cut short by a watchdog can still log the id. */
  readonly onChallengeId?: ((id: string) => void) | undefined;
}

export interface AskOwnerResult {
  readonly outcome: AskOutcome;
  /** Empty until the Relay accepted the Challenge. */
  readonly challengeId: string;
  /** Present only on exit 0: the Challenge and the Owner's verified answer. The Guard ignores it; the pay tool keeps it in memory. */
  readonly evidence?: AskEvidence;
}

export interface AskEvidence {
  readonly challenge: Challenge;
  readonly jws: string;
}

type Step<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly outcome: AskOutcome };
type AskOwnerDeps = Pick<GuardDeps, 'clock' | 'net' | 'push'>;
/** `AskOwnerDeps` after a push factory was resolved with the merged config. */
type OwnerDeps = Pick<GuardDeps, 'clock' | 'net'> & { readonly push?: PushDeps | undefined };

const ALLOW: AskOutcome = { exit: 0 };
const deny = (code: DenyCode, names?: readonly string[]): AskOutcome => ({ exit: 2, code, names });
const stop = <T>(code: DenyCode, names?: readonly string[]): Step<T> => ({ ok: false, outcome: deny(code, names) });
const proceed = <T>(value: T): Step<T> => ({ ok: true, value });

function makeChallenge(deps: OwnerDeps, binding: LoadedBinding, request: AskOwnerRequest): Step<Challenge> {
  const { clock } = deps;
  const budget = Math.max(0, Math.min(MAX_BUDGET_SECONDS, (request.deadlineAt - clock.now()) / 1000));
  if (budget < MIN_BUDGET_SECONDS) return stop('time_budget');
  const created = createChallenge(
    { audience: binding.agentDid, purpose: request.purpose, lifetimeSeconds: Math.floor(budget) },
    { clock: () => clock.now() },
  );
  return created.ok ? proceed(created.value) : stop('internal_error');
}

/** Posts the Challenge and tells the Owner. Returns the Challenge_Id. */
async function publish(
  deps: OwnerDeps,
  config: GuardConfig,
  challenge: Challenge,
  deadlineAt: number,
  onPosted: (id: string) => void,
): Promise<Step<string>> {
  const { net } = deps;
  const posted = await postChallenge(net, config.relayOrigin, challenge);
  if (!posted.ok) return stop(posted.code);
  onPosted(posted.id);
  const link = buildApprovalLink(config.walletUrl, { relay: config.relayOrigin, id: posted.id });
  const windowSeconds = Math.floor((Math.min(challenge.expiresAt, deadlineAt) - deps.clock.now()) / 1000);
  const pushResult = await tryPush(deps, link, windowSeconds);
  const choice = chooseTelegram(pushResult);
  if (!choice.approval) return proceed(posted.id);
  const telegram = { botToken: config.telegramBotToken, chatId: config.telegramChatId };
  const text = buildApprovalText(challenge.purpose, link, windowSeconds);
  const sent = await sendApproval(net, { ...telegram, text });
  if (choice.fallbackNotice) await finishGone(deps, telegram);
  return sent === 'sent' ? proceed(posted.id) : stop(sent.code);
}

/** Sends the Web Push when a subscription is stored. Never throws; every failure is `failed`. */
async function tryPush(deps: OwnerDeps, link: string, windowSeconds: number): Promise<PushResult | 'absent'> {
  const push = deps.push;
  if (push === undefined) return 'absent';
  try {
    const stored = await push.config();
    if (stored === undefined) return 'absent';
    const result = await within(deps.clock, PUSH_TIMEOUT_MS, () =>
      push.sender.send({
        subscription: stored.subscription,
        vapid: stored.vapid,
        payload: buildPushPayload(link),
        ttlSeconds: pushTtl(windowSeconds),
      }),
    );
    return result.done ? result.value : 'failed';
  } catch {
    return 'failed';
  }
}

/** After a `gone` push: tell the Owner once, then delete the subscription. Both failures are ignored. */
async function finishGone(
  deps: OwnerDeps,
  telegram: { readonly botToken: string; readonly chatId: string },
): Promise<void> {
  await sendApproval(deps.net, { ...telegram, text: FALLBACK_NOTICE }).catch(() => undefined);
  await Promise.resolve(deps.push?.forget()).catch(() => undefined);
}

/** Waits for the Owner's answer. The first well-formed body is final (Requirement 11.8). */
async function awaitResponse(
  deps: OwnerDeps,
  config: GuardConfig,
  id: string,
  challenge: Challenge,
  deadlineAt: number,
): Promise<Step<string>> {
  const { clock, net } = deps;
  const deadline = Math.min(challenge.expiresAt, deadlineAt);
  let window: ErrorWindow = { errorSince: undefined };
  for (;;) {
    if (clock.now() >= deadline) return stop('owner_no_answer');
    const timeoutMs = Math.max(MIN_POLL_TIMEOUT_MS, Math.min(POLL_TIMEOUT_MS, deadline - clock.now()));
    const answer = await pollResponse(net, config.relayOrigin, id, timeoutMs);
    // A poll cut at the deadline (timeout or abort) is "nobody answered", not a Relay fault.
    if (answer.kind === 'transport_error' && clock.now() >= deadline) return stop('owner_no_answer');
    const next = nextPollAction(answer, window, clock.now());
    if (next.action === 'deny') return stop(next.code);
    if (next.action === 'verify') {
      return answer.jws === undefined ? stop('relay_bad_answer') : proceed(answer.jws);
    }
    window = next.errorWindow;
    if (next.action === 'pause') await clock.sleep(next.ms);
  }
}

/** Verifies with the caller's own Challenge, Owner_Key and Nonce_Store only (Requirement 7). */
async function verifyAnswer(deps: OwnerDeps, jws: string, challenge: Challenge, ownerKey: PublicJwk): Promise<AskOutcome> {
  const { clock } = deps;
  const nonceStore = new InMemoryNonceStore();
  const verified = await within(clock, VERIFY_TIMEOUT_MS, () =>
    verifyChallengeResponse({ response: { jws }, challenge, ownerKey }, { clock: () => clock.now(), nonceStore }),
  );
  if (!verified.done) return deny('internal_timeout');
  return verified.value.ok ? ALLOW : deny(denyCodeForSealFailure(verified.value.reason));
}

/** Verifies a decline. A valid one denies at once. Anything else is ignored and the wait runs out. */
async function verifyDecline(
  deps: OwnerDeps,
  jws: string,
  challenge: Challenge,
  ownerKey: PublicJwk,
  deadlineAt: number,
): Promise<AskOutcome> {
  const { clock } = deps;
  const nonceStore = new InMemoryNonceStore();
  const verified = await within(clock, VERIFY_TIMEOUT_MS, () =>
    verifyChallengeDecline({ response: { jws }, challenge, ownerKey }, { clock: () => clock.now(), nonceStore }),
  ).catch(() => undefined);
  if (verified !== undefined && verified.done && verified.value.ok) return deny('owner_declined');
  const wait = Math.min(challenge.expiresAt, deadlineAt) - clock.now();
  if (wait > 0) await clock.sleep(wait);
  return deny('owner_no_answer');
}

/** Asks the Owner to approve `request.purpose`. Never throws on its own; the caller guards the rest. */
export async function askOwner(
  askDeps: AskOwnerDeps,
  config: GuardConfig,
  binding: LoadedBinding,
  request: AskOwnerRequest,
): Promise<AskOwnerResult> {
  const { push } = askDeps;
  const deps: OwnerDeps = {
    clock: askDeps.clock,
    net: askDeps.net,
    push: typeof push === 'function' ? push(config.agentStore) : push,
  };
  const result = await decide(deps, config, binding, request);
  if (result.challengeId !== '') {
    // Awaited, capped at HISTORY_TIMEOUT_MS, so no request is in flight when the hook process exits.
    // Errors and timeout are swallowed; the Decision never changes (Requirement 6.2, 6.3).
    const decision = historyDecision(result.outcome);
    const text = buildHistoryText(decision, request.purpose);
    try {
      await within(deps.clock, HISTORY_TIMEOUT_MS, () =>
        sendHistory(deps.net, { botToken: config.telegramBotToken, chatId: config.telegramChatId, text }),
      );
    } catch {
      // Ignored: the history line is best effort.
    }
  }
  return result;
}

function historyDecision(outcome: AskOutcome): HistoryDecision {
  if (outcome.exit === 0) return 'approved';
  if (outcome.code === 'owner_declined') return 'denied';
  return outcome.code === 'owner_no_answer' ? 'no_answer' : 'error';
}

async function decide(
  deps: OwnerDeps,
  config: GuardConfig,
  binding: LoadedBinding,
  request: AskOwnerRequest,
): Promise<AskOwnerResult> {
  let challengeId = '';
  const done = (outcome: AskOutcome): AskOwnerResult => ({ outcome, challengeId });
  const challenge = makeChallenge(deps, binding, request);
  if (!challenge.ok) return done(challenge.outcome);
  const id = await publish(deps, config, challenge.value, request.deadlineAt, (posted) => {
    challengeId = posted;
    request.onChallengeId?.(posted);
  });
  if (!id.ok) return done(id.outcome);
  const jws = await awaitResponse(deps, config, id.value, challenge.value, request.deadlineAt);
  if (!jws.ok) return done(jws.outcome);
  if (answerKind(jws.value) === 'decline') {
    return done(await verifyDecline(deps, jws.value, challenge.value, binding.ownerKey, request.deadlineAt));
  }
  const outcome = await verifyAnswer(deps, jws.value, challenge.value, binding.ownerKey);
  if (outcome.exit !== 0) return done(outcome);
  return { outcome, challengeId, evidence: { challenge: challenge.value, jws: jws.value } };
}

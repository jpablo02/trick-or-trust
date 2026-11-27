// Owner notification of a payment made inside a mandate (Requirement 19). The text is a fixed template over five
// verified facts. The send goes through the Guard's notifier (Telegram) and never delays or changes the tool result:
// the caller starts it and does not wait. Its outcome is one log entry: `notified`, `notify_failed` or `notify_skipped`.
import { NOTIFY_TIMEOUT_MS, sendApproval, type Clock, type GuardConfig, type Network, type NotifyError } from '@trick-or-trust/guard';
import { canonicalOrigin, formatUsdc } from '@trick-or-trust/seal';
import type { PayConfig } from './config.js';
import type { PayDeps } from './deps.js';
import { appendPayLog, type NoticeWhy, type PayLogFacts } from './pay-log.js';

/** The five facts of a notice. Amounts are USDC base units. */
export interface PaidNoticeFacts {
  /** The amount that was checked and signed. */
  readonly amount: number;
  /** Counterparty_Key: the canonical origin of the URL the agent asked for. */
  readonly origin: string;
  /** The `payTo` of the signed requirement. */
  readonly payTo: string;
  /** The total spent in the Spend_Window including this payment. */
  readonly spentAfter: number;
  /** The mandate's `maxAmountPerDay`. */
  readonly maxAmountPerDay: number;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const isUnits = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

/** True when every fact has the shape the template expects (so no free text can enter). */
export function isPaidNoticeFacts(f: PaidNoticeFacts): boolean {
  try {
    if (!isUnits(f.amount) || !isUnits(f.spentAfter) || !isUnits(f.maxAmountPerDay)) return false;
    if (typeof f.payTo !== 'string' || !ADDRESS.test(f.payTo) || typeof f.origin !== 'string') return false;
    const origin = canonicalOrigin(f.origin);
    return origin.ok && origin.value === f.origin;
  } catch {
    return false;
  }
}

/**
 * `Paid 0.01 USDC to https://shop.example within your mandate. Spent in the last 24 h: 0.03 of 0.2 USDC.`, a line
 * break, then `Paid to: 0x...`. Amounts go through the Seal's `formatUsdc`. Nothing else is read.
 */
export function buildPaidNotice(f: PaidNoticeFacts): string {
  const amount = formatUsdc(f.amount);
  const spent = formatUsdc(f.spentAfter);
  const max = formatUsdc(f.maxAmountPerDay);
  return `Paid ${amount} USDC to ${f.origin} within your mandate. Spent in the last 24 h: ${spent} of ${max} USDC.\nPaid to: ${f.payTo}`;
}

/**
 * Sends the text to the Owner with the Guard's notifier. Gives up after 5 s even when the network adapter does not.
 * Never throws: every failure is `{ code: 'notify_failed', detail }` with a short fixed word.
 */
export async function sendPaidNotice(
  deps: { readonly net: Network; readonly clock: Clock },
  owner: Pick<GuardConfig, 'telegramBotToken' | 'telegramChatId'>,
  text: string,
): Promise<'sent' | NotifyError> {
  const abort = new AbortController();
  const timedOut: NotifyError = { code: 'notify_failed', detail: 'timeout' };
  const timer = deps.clock.sleep(NOTIFY_TIMEOUT_MS, abort.signal).then(
    () => timedOut,
    (): Promise<never> => new Promise<never>(() => {}),
  );
  try {
    const sent = sendApproval(deps.net, { botToken: owner.telegramBotToken, chatId: owner.telegramChatId, text });
    return await Promise.race([sent, timer]);
  } catch {
    return { code: 'notify_failed', detail: 'unexpected' };
  } finally {
    abort.abort();
  }
}

export interface NoticeContext {
  readonly deps: Pick<PayDeps, 'clock' | 'net' | 'fs'>;
  readonly config: PayConfig;
}

/**
 * Sends the notice (or skips it) and appends exactly one log entry with the outcome. Never throws and never rejects.
 * Missing owner settings, or facts that do not fit the template, give `notify_skipped` and send nothing.
 */
export async function deliverPaidNotice(ctx: NoticeContext, facts: PaidNoticeFacts, logFacts: PayLogFacts): Promise<NoticeWhy> {
  let outcome: NoticeWhy = 'notify_skipped';
  try {
    const owner = ctx.config.owner;
    if (owner !== undefined && isPaidNoticeFacts(facts)) {
      const sent = await sendPaidNotice(ctx.deps, owner, buildPaidNotice(facts));
      outcome = sent === 'sent' ? 'notified' : 'notify_failed';
    }
  } catch {
    outcome = 'notify_failed';
  }
  await appendPayLog({ fs: ctx.deps.fs, now: () => ctx.deps.clock.now(), config: ctx.config }, { kind: 'notice', why: outcome }, logFacts).catch(
    () => undefined,
  );
  return outcome;
}

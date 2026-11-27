// Decision log of the pay tool (Requirement 11.10). One entry per payment attempt, written to the Guard's log with the
// Guard's `detail` field: origin, payTo, amount, network, the reason code and the mandate id. Never a key, a response
// text, a credential, a token or a chat id (the Guard's formatter redacts the secrets it is given).
import { appendDecisionLog, resolveLogPath, type Fs, type LogResult } from '@trick-or-trust/guard';
import type { PayConfig } from './config.js';
import { payErrorMessage, type PayErrorCode } from './errors.js';

/** The `tool` field of every entry. */
export const PAY_LOG_TOOL = 'pay_x402';

/** Words of a decision that was allowed. Fixed. */
export type AllowWhy = 'within_mandate' | 'owner_approved';
/** Words of a notice entry. Fixed. */
export type NoticeWhy = 'notified' | 'notify_failed' | 'notify_skipped';

/** What is known about the payment when the entry is written. Anything unknown is left out of `detail`. */
export interface PayLogFacts {
  readonly origin?: string | undefined;
  readonly payTo?: string | undefined;
  readonly amount?: number | undefined;
  readonly network?: string | undefined;
  /** The mandate the payment was counted on. `undefined` or `null` is written as an empty string. */
  readonly mandate?: string | null | undefined;
}

export interface PayLogDeps {
  readonly fs: Fs;
  readonly now: () => number;
  readonly config: Pick<PayConfig, 'base' | 'secrets'>;
}

export type PayLogEntry =
  | { readonly kind: 'allow'; readonly why: AllowWhy; readonly challengeId: string }
  | { readonly kind: 'deny'; readonly code: PayErrorCode; readonly challengeId: string }
  | { readonly kind: 'notice'; readonly why: NoticeWhy };

function detailOf(facts: PayLogFacts, why: string): Record<string, string | number> {
  const detail: Record<string, string | number> = { why };
  if (facts.origin !== undefined) detail['origin'] = facts.origin;
  if (facts.payTo !== undefined) detail['payTo'] = facts.payTo;
  if (facts.amount !== undefined) detail['amount'] = facts.amount;
  if (facts.network !== undefined) detail['network'] = facts.network;
  detail['mandate'] = facts.mandate ?? '';
  return detail;
}

/** Appends one entry. A failure returns `log_unavailable` (the caller decides what it means). Never throws. */
export async function appendPayLog(deps: PayLogDeps, entry: PayLogEntry, facts: PayLogFacts): Promise<LogResult> {
  try {
    const path = resolveLogPath({ logPath: deps.config.base.logPath, agentStore: deps.config.base.agentStore }, deps.fs);
    const at = deps.now();
    if (entry.kind === 'allow') {
      return await appendDecisionLog(
        deps.fs,
        path,
        { at, decision: 'allow', tool: PAY_LOG_TOOL, challengeId: entry.challengeId, reason: '', detail: detailOf(facts, entry.why) },
        deps.config.secrets,
      );
    }
    if (entry.kind === 'deny') {
      return await appendDecisionLog(
        deps.fs,
        path,
        {
          at,
          decision: 'deny',
          tool: PAY_LOG_TOOL,
          challengeId: entry.challengeId,
          reason: payErrorMessage(entry.code),
          detail: detailOf(facts, entry.code),
        },
        deps.config.secrets,
      );
    }
    return await appendDecisionLog(
      deps.fs,
      path,
      { at, decision: 'allow', tool: PAY_LOG_TOOL, challengeId: '', reason: entry.why, detail: detailOf(facts, entry.why) },
      deps.config.secrets,
    );
  } catch {
    return { ok: false, code: 'log_unavailable' };
  }
}

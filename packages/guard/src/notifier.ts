import { NetworkError, type Network } from './deps.js';
import { redact, type DenyCode } from './core/deny.js';
import { escapeHidden, stripControls } from './wire/index.js';

/** The send attempt must complete within this time (Requirement 10.5). */
export const NOTIFY_TIMEOUT_MS = 5000;
const TELEGRAM_ORIGIN = 'https://api.telegram.org';

export interface ApprovalMessage {
  readonly botToken: string;
  readonly chatId: string;
  readonly text: string;
}

/** Coded failure. `detail` is a short fixed word with every secret redacted; the raw exception is dropped. */
export interface NotifyError {
  readonly code: Extract<DenyCode, 'notify_failed'>;
  readonly detail: string;
}

/**
 * Shows the time left, rounded down to a multiple of 10 s so it never claims more than remains.
 * A multiple of 60 s reads "about N min", anything else "about N s". Non-finite or negative gives "about 0 s".
 */
export function formatApprovalWindow(seconds: number): string {
  const floored = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds / 10) * 10 : 0;
  return floored > 0 && floored % 60 === 0 ? `about ${floored / 60} min` : `about ${floored} s`;
}

/** Notice that starts every Telegram approval message, with the real remaining window. */
export function approvalNoticePrefix(seconds: number): string {
  return `🔔 Your agent is waiting for your signature (${formatApprovalWindow(seconds)}): `;
}

/** Plain-text message (no markup): notice, purpose without control characters and with hidden characters escaped (no length cut), a newline, the link. */
export function buildApprovalText(purpose: string, link: string, windowSeconds: number): string {
  return `${approvalNoticePrefix(windowSeconds)}${escapeHidden(stripControls(purpose))}\n${link}`;
}
/** The outcome of one approval, as shown in the history line. */
export type HistoryDecision = 'approved' | 'denied' | 'no_answer' | 'error';

const HISTORY_LABEL: Readonly<Record<HistoryDecision, string>> = {
  approved: '✅ Approved',
  denied: '❌ Denied',
  no_answer: '⏳ No answer',
  error: '⚠️ Stopped (error)',
};

/** One plain line: outcome and purpose (control characters removed, hidden characters escaped). */
export function buildHistoryText(decision: HistoryDecision, purpose: string): string {
  return `${HISTORY_LABEL[decision]}: ${escapeHidden(stripControls(purpose))}`;
}

function fail(detail: string, secrets: readonly string[]): NotifyError {
  return { code: 'notify_failed', detail: redact(detail, secrets) };
}

/** Sends one Telegram message to the Owner. Never throws and never returns the raw exception. */
export const sendApproval = sendTelegram;

/** Sends the history line. Same transport and redaction as the approval message. */
export const sendHistory = sendTelegram;

async function sendTelegram(net: Network, msg: ApprovalMessage): Promise<'sent' | NotifyError> {
  const secrets = [msg.botToken, msg.chatId];
  try {
    const res = await net.request({
      method: 'POST',
      url: `${TELEGRAM_ORIGIN}/bot${msg.botToken}/sendMessage`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: msg.chatId, text: msg.text, disable_web_page_preview: true }),
      timeoutMs: NOTIFY_TIMEOUT_MS,
    });
    if (res.status >= 200 && res.status < 300) return 'sent';
    return fail(`http_${Number.isInteger(res.status) ? res.status : 0}`, secrets);
  } catch (error: unknown) {
    return fail(error instanceof NetworkError ? error.kind : 'unexpected', secrets);
  }
}

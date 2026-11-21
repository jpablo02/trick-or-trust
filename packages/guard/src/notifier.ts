import { NetworkError, type Network } from './deps.js';
import { redact, type DenyCode } from './core/deny.js';

/** The send attempt must complete within this time (Requirement 10.5). */
export const NOTIFY_TIMEOUT_MS = 5000;
const PURPOSE_MAX_LENGTH = 256;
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

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

/** Plain-text message (no markup): purpose without control characters, cut at 256 characters with `…`. */
export function buildApprovalText(purpose: string, approvalLink: string): string {
  let clean = purpose.replace(CONTROL_CHARS, '');
  if (clean.length > PURPOSE_MAX_LENGTH) clean = `${clean.slice(0, PURPOSE_MAX_LENGTH - 1)}…`;
  return `Trick or treat? Your agent wants to: ${clean}\nApprove or decline in your Wallet: ${approvalLink}`;
}

function fail(detail: string, secrets: readonly string[]): NotifyError {
  return { code: 'notify_failed', detail: redact(detail, secrets) };
}

/** Sends one Telegram message to the Owner. Never throws and never returns the raw exception. */
export async function sendApproval(net: Network, msg: ApprovalMessage): Promise<'sent' | NotifyError> {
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

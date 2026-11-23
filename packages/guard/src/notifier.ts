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

/** Fixed notice that starts every Telegram approval message. */
export const APPROVAL_NOTICE_PREFIX = '🔔 Your agent is waiting for your signature (about 4 min): ';

/** Plain-text message (no markup): notice, purpose without control characters and with hidden characters escaped (no length cut), a newline, the link. */
export function buildApprovalText(purpose: string, link: string): string {
  return `${APPROVAL_NOTICE_PREFIX}${escapeHidden(stripControls(purpose))}\n${link}`;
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

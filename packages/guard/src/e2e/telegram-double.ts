// Test support only. A local stand-in for the Telegram Bot API. It records every `sendMessage` body
// and lets the test read the Approval_Link out of the text, exactly as the Owner would.
import type { LocalService } from './loopback-network.js';

export interface TelegramMessage {
  readonly token: string;
  readonly chatId: string;
  readonly text: string;
}

export interface TelegramDouble extends LocalService {
  /** Approval messages and notices. The decision history lines are kept apart in history. */
  readonly messages: TelegramMessage[];
  /** Decision history lines (wallet-push, Requirement 6). */
  readonly history: TelegramMessage[];
  /** The Approval_Link in the n-th message (default: the last one), or undefined. */
  link(index?: number): string | undefined;
}

const LINK_PATTERN = /\S+#\/approve\?\S+/;
const HISTORY_PATTERN = /^(✅ Approved|❌ Denied|⏳ No answer|⚠️ Stopped \(error\)): /;
const SEND_PATH = /^\/bot([^/]+)\/sendMessage$/;

export function createTelegramDouble(onMessage?: (message: TelegramMessage) => void): TelegramDouble {
  const messages: TelegramMessage[] = [];
  const history: TelegramMessage[] = [];
  return {
    messages,
    history,
    link(index = messages.length - 1) {
      const text = messages[index]?.text;
      return text === undefined ? undefined : LINK_PATTERN.exec(text)?.[0];
    },
    async fetch(request) {
      const match = SEND_PATH.exec(new URL(request.url).pathname);
      if (request.method !== 'POST' || match === null) return Response.json({ ok: false }, { status: 404 });
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return Response.json({ ok: false }, { status: 400 });
      }
      const record = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
      if (typeof record['text'] !== 'string') return Response.json({ ok: false }, { status: 400 });
      const message: TelegramMessage = {
        token: decodeURIComponent(match[1] ?? ''),
        chatId: String(record['chat_id'] ?? ''),
        text: record['text'],
      };
      if (HISTORY_PATTERN.test(message.text)) {
        history.push(message);
        return Response.json({ ok: true, result: { message_id: messages.length + history.length } });
      }
      messages.push(message);
      onMessage?.(message);
      return Response.json({ ok: true, result: { message_id: messages.length } });
    },
  };
}

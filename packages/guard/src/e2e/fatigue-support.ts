// Test support only. Shared helpers for the approval fatigue exploration tests.
import type { E2eHarness, GuardRun } from './harness.js';

export const ASSUME = ['--assume-sensitive'];
export const RETRY_HINT = 'Do not retry on your own';
export const REASON_MAX = 160;
export const NO_ANSWER_DEADLINE_MS = 270_000;

/** The exact texts the fix must produce (design, items 11 and 12). Literal on purpose: unfixed code lacks the codes. */
export const PAUSED_TEXT =
  'Denied: your owner declined several requests in a row, so new requests are paused for a few minutes. Do not retry on your own; ask your owner first.';

export const stderrOf = (run: Pick<GuardRun, 'stderr'>): string => run.stderr.join('');

export const callJson = (toolName: string, toolInput: unknown): string =>
  JSON.stringify({ tool_name: toolName, tool_input: toolInput });

/** Challenge creations on the Relay (POST /v1/challenges) since the harness started. */
export function relayPosts(h: E2eHarness): number {
  return h.net.requests.filter((r) => r.method === 'POST' && new URL(r.url).pathname === '/v1/challenges').length;
}

export const ownerMessages = (h: E2eHarness): number => h.telegram.messages.length;

/** Waits (real time) until the Telegram double has received `count` messages, then returns the last link. */
export async function waitForLink(h: E2eHarness, count = 1): Promise<string> {
  for (let i = 0; i < 400; i += 1) {
    if (h.telegram.messages.length >= count) {
      const link = h.telegram.link();
      if (link !== undefined) return link;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('no approval message arrived');
}

/** Seeds `retry-denials.json` in the format of the design: `{"version":1,"entries":[{h,at}]}`. */
export function seedDenials(h: E2eHarness, store: string, entries: readonly { h: string; at: number }[]): void {
  h.fs.seedFile(`${store}/retry-denials.json`, JSON.stringify({ version: 1, entries }), 0o600);
}

export const fakeHash = (n: number): string => n.toString(16).padStart(64, '0');

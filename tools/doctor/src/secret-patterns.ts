/**
 * Secret detectors shared by the repository scan and the Doctor-source guard test.
 * They return kinds only: never the matched text and never a position.
 */

import { parseP256PrivateJwk } from './formats.js';

export type SecretKind = 'p256-private-jwk' | 'github-client-secret' | 'telegram-bot-token';

const MAX_SPAN = 1000;
const BRACE_SPAN = /\{[^{}]*\}/g;
const GITHUB_SECRET = /client[_-]?secret["']?\s*[:=]\s*["']?[0-9a-f]{40}(?![0-9a-f])/i;
const TELEGRAM_TOKEN = /(?<![A-Za-z0-9_-])\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/;

function hasPrivateJwk(text: string): boolean {
  // Check the text as is and with escaped quotes unescaped (JWK inside a JSON string).
  const variants = text.includes('\\"') ? [text, text.replaceAll('\\"', '"')] : [text];
  for (const variant of variants) {
    for (const match of variant.matchAll(BRACE_SPAN)) {
      const span = match[0];
      if (span.length > MAX_SPAN) continue;
      if (parseP256PrivateJwk(span).ok) return true;
    }
  }
  return false;
}

export function detectSecretKinds(text: string): readonly SecretKind[] {
  const kinds: SecretKind[] = [];
  if (hasPrivateJwk(text)) kinds.push('p256-private-jwk');
  if (GITHUB_SECRET.test(text)) kinds.push('github-client-secret');
  if (TELEGRAM_TOKEN.test(text)) kinds.push('telegram-bot-token');
  return kinds;
}

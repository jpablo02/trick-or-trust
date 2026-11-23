import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  isGithubClientId,
  isGithubClientSecret,
  isTelegramChatId,
  isTelegramToken,
  parseOrigin,
  parseOriginList,
} from './formats.js';
import { githubSecretArb, telegramTokenArb } from './testing/secrets.js';

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

const clientIdArb = fc.array(fc.constantFrom(...ALNUM.split('')), { minLength: 20, maxLength: 20 }).map((a) => a.join(''));
const chatIdArb = fc.tuple(fc.boolean(), fc.stringMatching(/^[0-9]{1,18}$/)).map(([neg, d]) => (neg ? '-' : '') + d);
const labelArb = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/);
const originArb = fc
  .tuple(
    fc.constantFrom('http', 'https'),
    fc.array(labelArb, { minLength: 1, maxLength: 3 }),
    fc.option(fc.integer({ min: 1000, max: 9999 }), { nil: undefined }),
  )
  .map(([scheme, labels, port]) => `${scheme}://${labels.join('.')}${port === undefined ? '' : `:${port}`}`);
const pathArb = fc.stringMatching(/^[a-z0-9]{1,8}$/);
const hexCharArb = fc.constantFrom(...'0123456789abcdef'.split(''));
const letterArb = fc.constantFrom(...'abcxyz'.split(''));

describe('formats: setting validators', () => {
  // Feature: doctor-command, Property 9: Setting format validators
  // **Validates: Requirements 4.5, 4.6, 4.7, 7.4, 7.5, 7.6, 7.7**
  it('accepts every well-formed setting and rejects each single-edit mutation', () => {
    fc.assert(
      fc.property(
        telegramTokenArb,
        githubSecretArb,
        chatIdArb,
        clientIdArb,
        originArb,
        pathArb,
        hexCharArb,
        letterArb,
        fc.nat(),
        (token, secret, chatId, clientId, origin, path, hex, letter, at) => {
          // Accepted forms.
          expect(isTelegramToken(token)).toBe(true);
          expect(isGithubClientSecret(secret)).toBe(true);
          expect(isTelegramChatId(chatId)).toBe(true);
          expect(isGithubClientId(clientId)).toBe(true);
          expect(parseOrigin(origin)).toBe(true);
          expect(parseOriginList(`${origin}, ${origin}`)).toBe(true);

          // Extra character.
          expect(isTelegramToken(token + 'a')).toBe(false);
          expect(isGithubClientSecret(secret + hex)).toBe(false);
          expect(isGithubClientId(clientId + 'a')).toBe(false);

          // Wrong length (one character dropped).
          const drop = (s: string): string => s.slice(0, at % s.length) + s.slice((at % s.length) + 1);
          expect(isTelegramToken(token.slice(0, -1))).toBe(false);
          expect(isGithubClientSecret(drop(secret))).toBe(false);
          expect(isGithubClientId(drop(clientId))).toBe(false);

          // Non-numeric chat id.
          const pos = at % (chatId.length + 1);
          expect(isTelegramChatId(chatId.slice(0, pos) + letter + chatId.slice(pos))).toBe(false);
          expect(isTelegramChatId('')).toBe(false);

          // Origin with trailing slash or path.
          expect(parseOrigin(origin + '/')).toBe(false);
          expect(parseOrigin(`${origin}/${path}`)).toBe(false);
          expect(parseOriginList(`${origin},${origin}/`)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});

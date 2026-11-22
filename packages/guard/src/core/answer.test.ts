import { describe, expect, it } from 'vitest';
import { answerKind, DECLINE_TYP } from './answer.js';

const b64 = (text: string): string => Buffer.from(text).toString('base64url');
const jwsWith = (header: unknown): string => `${b64(JSON.stringify(header))}.${b64('{}')}.c2ln`;

describe('answerKind', () => {
  it('returns decline for the decline typ', () => {
    expect(answerKind(jwsWith({ alg: 'ES256', typ: DECLINE_TYP }))).toBe('decline');
    expect(DECLINE_TYP).toBe('ttt-challenge-decline+jws');
  });

  it('returns approval for the approval typ, another typ and a missing typ', () => {
    expect(answerKind(jwsWith({ alg: 'ES256', typ: 'ttt-challenge+jws' }))).toBe('approval');
    expect(answerKind(jwsWith({ alg: 'ES256', typ: 'JWT' }))).toBe('approval');
    expect(answerKind(jwsWith({ alg: 'ES256' }))).toBe('approval');
    expect(answerKind(jwsWith({ typ: ['ttt-challenge-decline+jws'] }))).toBe('approval');
  });

  it.each(['', '.', 'garbage', '!!!.x.y', b64('null'), b64('"str"'), b64('[1]'), `${b64('{bad')}.x.y`])(
    'returns approval for garbage %j',
    (text) => {
      expect(answerKind(text)).toBe('approval');
    },
  );

  it('accepts base64url padding-free input with url-safe characters', () => {
    const header = { alg: 'ES256', typ: DECLINE_TYP, extra: '??>>' };
    expect(answerKind(jwsWith(header))).toBe('decline');
  });
});

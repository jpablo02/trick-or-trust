// **Validates: Requirements 2.7, 2.9**
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { answerKind, DECLINE_TYP } from './answer.js';

const b64 = (text: string): string => Buffer.from(text).toString('base64url');

describe('answerKind properties', () => {
  it('never throws, for any string, and only returns the two kinds', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.string({ unit: 'binary' }), fc.base64String()), (text) => {
        expect(['decline', 'approval']).toContain(answerKind(text));
      }),
    );
  });

  it('is decline exactly when the header typ is the decline typ', () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.stringMatching(/^[a-z]{1,6}$/), fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null))),
        fc.oneof(fc.constant(DECLINE_TYP), fc.string(), fc.constant(undefined)),
        fc.string(),
        (rest, typ, tail) => {
          const header = typ === undefined ? { ...rest, typ: undefined } : { ...rest, typ };
          const jws = `${b64(JSON.stringify(header))}.${b64(tail)}.sig`;
          expect(answerKind(jws)).toBe(typ === DECLINE_TYP ? 'decline' : 'approval');
        },
      ),
    );
  });
});

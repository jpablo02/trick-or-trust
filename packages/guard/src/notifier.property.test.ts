import fc from 'fast-check';
import { describe, it } from 'vitest';
import { approvalNoticePrefix, buildApprovalText } from './notifier.js';
import { escapeHidden, stripControls } from './wire/index.js';

const RUNS = { numRuns: 100 };

const pieces = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 12 }),
  fc.constantFrom('\n', '\r', '\u0007', '\u0085', '\u202e', '\ufeff', '\u200b', '\u{e0041}', '\ud800', 'ñ', '😀'),
  fc.string({ unit: 'grapheme-ascii', minLength: 100, maxLength: 300 }),
);
const purposes = fc.array(pieces, { maxLength: 8 }).map((p) => p.join(''));
const links = fc.webUrl({ withFragments: true });

// Independent oracles
const hasControl = (s: string) => /[\p{Cc}]/u.test(s);
const hasCf = (s: string) => /\p{Cf}/u.test(s);

describe('notifier properties', () => {
  // Feature: wallet-approval-flow-ux, Property 8: The Telegram text carries the purpose intact and clean
  // **Validates: Requirements 6.11, 7.9, 12.1, 12.3, 12.4, 16.3**
  it('Property 8: The Telegram text carries the purpose intact and clean', () => {
    fc.assert(
      fc.property(purposes, links, fc.integer({ min: 20, max: 600 }), (purpose, link, windowSeconds) => {
        const prefix = approvalNoticePrefix(windowSeconds);
        const out = buildApprovalText(purpose, link, windowSeconds);
        const expectedPurpose = escapeHidden(stripControls(purpose));
        if (out !== `${prefix}${expectedPurpose}\n${link}`) return false;
        // Exactly one line break, and it separates the purpose from the link.
        const lines = out.split('\n');
        if (lines.length !== 2 || lines[1] !== link || !lines[0]!.startsWith(prefix)) return false;
        // No control or invisible format character survives in the purpose part.
        const body = lines[0]!.slice(prefix.length);
        if (hasControl(body) || hasCf(body)) return false;
        // No length cut: a purpose without controls or hidden characters appears whole.
        if (!hasControl(purpose) && !hasCf(purpose) && !/[\ud800-\udfff]/.test(purpose.replace(/[\ud800-\udbff][\udc00-\udfff]/g, ''))) {
          if (body !== purpose) return false;
        }
        return true;
      }),
      RUNS,
    );
  });
});

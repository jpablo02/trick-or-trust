// Message catalog test (Requirement 19). Covers the Guard deny reasons and every Agent_CLI message.
// The Wallet catalog has its own tests in apps/wallet.
import { describe, expect, it } from 'vitest';
import { HELP_LINES, HELP_TEXT, CLI_MESSAGES, INIT_MESSAGES, STATUS_MESSAGES, bindMessages } from './agent-cli/messages.js';
import { DENY_CODES, DENY_REASON_MAX_LENGTH, denyReason } from './core/deny.js';
import { APPROVED_LINE } from './guard.js';
import { buildApprovalText } from './notifier.js';

const MAX_MESSAGE_LENGTH = 120;
// Whole words only (with simple suffixes), so "impact" or "demonstrate" do not match.
const BANNED =
  /\b(demon|devil|satan|possession|pact|summon|spell|witchcraft|ritual|curse)(s|ed|ic|ing)?\b/i;
const CEREMONY = /\bceremon(y|ies)\b/i;
const PLACEHOLDER = /\{\w+\}/g;
const INTERPOLATION_FREE = (text: string): string => text.replace(PLACEHOLDER, '');

// Function templates take their runtime values as arguments; an empty value leaves only the template.
const bindTemplates: Record<string, string> = Object.fromEntries(
  Object.entries(bindMessages).map(([key, value]) => [key, typeof value === 'function' ? value('') : value]),
);

const cliTemplates: Record<string, string> = {
  ...Object.fromEntries(Object.entries(CLI_MESSAGES).map(([k, v]) => [`cli.${k}`, v])),
  ...Object.fromEntries(Object.entries(INIT_MESSAGES).map(([k, v]) => [`init.${k}`, v])),
  ...Object.fromEntries(Object.entries(STATUS_MESSAGES).map(([k, v]) => [`status.${k}`, v])),
  ...Object.fromEntries(Object.entries(bindTemplates).map(([k, v]) => [`bind.${k}`, v])),
};

const denyTemplates: [string, string][] = DENY_CODES.flatMap((code) => {
  const plain = denyReason(code);
  const named = denyReason(code, ['SOME_NAME']);
  return named === plain ? [[code, plain]] : [[code, plain], [`${code} (named)`, named]];
});

describe('Guard deny reasons (Requirements 19.3, 19.4)', () => {
  it.each(denyTemplates)('%s: one plain sentence within the limit, no banned words', (_name, text) => {
    expect(text.length).toBeLessThanOrEqual(DENY_REASON_MAX_LENGTH);
    expect(text).not.toMatch(BANNED);
    expect(text).not.toMatch(CEREMONY);
    expect(text).not.toMatch(/[\r\n]/);
    // Plain outcome and a next step.
    expect(text).toMatch(/^Denied( again)?: /);
    expect(text).toMatch(/\.$/);
    // Never invites the agent to retry on its own (Property 3).
    expect(text).toContain('Do not retry on your own');
    expect(text).not.toMatch(/Ask again|Try again|try again/);
    // eslint-disable-next-line no-control-regex
    expect(text).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(text).toMatch(/\b(try|ask|fix|bind|run|set|move|check|remove)\b/i);
    // No stack trace, path or exception name.
    expect(text).not.toMatch(/\bat \S+:\d+/);
    expect(text).not.toMatch(/[A-Za-z]+(Error|Exception)\b/);
    expect(text).not.toMatch(/[A-Za-z]:[\\/]|\/[a-z]+\/|\.(ts|js|json)\b/);
  });

  it('has the specified texts for the cooldown, decline and pause codes', () => {
    expect(denyReason('retry_cooldown')).toMatch(/^Denied again: .*did not approve this exact action/);
    expect(denyReason('owner_declined')).toMatch(/^Denied: .*pressed Deny/);
    expect(denyReason('owner_paused')).toMatch(/^Denied: .*declined several requests in a row.*paused/);
  });

  it('has the key_store_off_limits text: names the store, no retry, no cooldown, within the limit', () => {
    const text = denyReason('key_store_off_limits');
    expect(DENY_CODES).toContain('key_store_off_limits');
    expect(text).toMatch(/^Denied: the agent key store is off limits to agent tools/);
    expect(text.length).toBeLessThanOrEqual(160);
    expect(text).toContain('Do not retry on your own');
    // Names are not interpolated: the text is the same with or without them.
    expect(denyReason('key_store_off_limits', ['SOME_NAME'])).toBe(text);
  });

  it('keeps the limit when names are long', () => {
    const names = Array.from({ length: 12 }, (_, i) => `A_VERY_LONG_SETTING_NAME_NUMBER_${i}`);
    for (const code of DENY_CODES) expect(denyReason(code, names).length).toBeLessThanOrEqual(DENY_REASON_MAX_LENGTH);
  });

  it('calls the binding step "binding" in every reason about it', () => {
    for (const code of DENY_CODES) {
      const text = denyReason(code);
      if (/\bbind/i.test(text)) expect(text).toMatch(/\bbind(ing|ings)?\b|\bbound\b/i);
    }
  });
});

describe('Agent_CLI messages (Requirements 19.1, 19.3, 19.5)', () => {
  it.each(Object.entries(cliTemplates))('%s: within the limit and no banned words', (_name, text) => {
    expect(INTERPOLATION_FREE(text).length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
    expect(text).not.toMatch(BANNED);
    expect(text).not.toMatch(CEREMONY);
  });

  it('keeps each help line within the limit and free of banned words', () => {
    for (const line of HELP_LINES) {
      expect(line.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
      expect(line).not.toMatch(BANNED);
      expect(line).not.toMatch(CEREMONY);
    }
    expect(HELP_TEXT).not.toMatch(BANNED);
  });

  it('calls the connecting step "binding" in the help text and the bind messages', () => {
    expect(HELP_TEXT).toMatch(/\bbinding\b/i);
    expect(bindTemplates['scanIntro']).toMatch(/\bbinding\b/);
    expect(bindTemplates['waiting']).toMatch(/\bbinding\b/);
    expect(bindTemplates['success']).toMatch(/^Binding stored/);
  });

  it('has the scan fallback and Agent fingerprint messages, each within the limit', () => {
    expect(bindTemplates['scanFallback']).toMatch(/one line/);
    expect(bindMessages.agentFingerprint('AAAA-BBBB-CCCC-DDDD')).toBe('Agent fingerprint: AAAA-BBBB-CCCC-DDDD');
    expect(bindMessages.ownerFingerprint('AAAA-BBBB-CCCC-DDDD')).toBe('Owner fingerprint: AAAA-BBBB-CCCC-DDDD');
    for (const key of ['scanFallback', 'agentFingerprint']) {
      expect(INTERPOLATION_FREE(bindTemplates[key] ?? '').length, key).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
      expect(bindTemplates[key], key).not.toMatch(/[\r\n]/);
    }
  });

  it('states a plain outcome on security messages', () => {
    for (const key of ['timedOut', 'rejected', 'subjectMismatch', 'ownerMismatch', 'notConfirmed', 'needOwnerFlag']) {
      expect(bindTemplates[key], key).toMatch(/Nothing was stored|No binding was stored/);
    }
    for (const key of ['ownerInvalid', 'relayInvalid', 'keyMissing', 'keyUnreadable', 'offerFailed', 'storeFailed']) {
      expect(bindTemplates[key], key).toMatch(/^Error: /);
    }
    expect(STATUS_MESSAGES.valid).toMatch(/valid/);
    expect(STATUS_MESSAGES.notValid).toMatch(/not valid/);
    expect(INIT_MESSAGES.gitRefused).toMatch(/no key was written/);
    expect(INIT_MESSAGES.invalidKey).toMatch(/not changed/);
  });
});

describe('Approval line on stderr (Requirement 12)', () => {
  it('is one short plain line without banned words', () => {
    expect(APPROVED_LINE).toBe('Approved in your Wallet. Go ahead.');
    expect(APPROVED_LINE.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
    expect(APPROVED_LINE).not.toMatch(BANNED);
    expect(APPROVED_LINE).not.toMatch(/[\r\n]/);
  });
});

describe('Telegram approval text (Requirements 19.1, 19.3)', () => {
  it('has a template within the limit and no banned words', () => {
    const text = buildApprovalText('', 'https://x.test/a', 240);
    const template = text.replace('https://x.test/a', '');
    expect(template.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
    expect(text).not.toMatch(BANNED);
  });
});

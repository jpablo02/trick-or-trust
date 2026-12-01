import { describe, expect, it } from 'vitest';
import {
  BANNED_WORDS,
  MAX_CHARS_GUARD,
  MAX_WORDS_LONG,
  bindScreen,
  ghostBubble,
  guardApproval,
  guardUi,
  MAX_WORDS_TEXT,
  errors,
  explanations,
  flatten,
  hostErrorMessage,
  labels,
  paymentUi,
  text,
} from './messages';

const words = (s: string): string[] => s.trim().split(/\s+/).filter(Boolean);

/** Word limit for the "What I do" card bodies (wallet-ghost-polish 8.5). Their copy is fixed by HOME.md. */
const MAX_WORDS_EXPLAIN_CARD = 40;

const short = [...flatten(labels, 'labels'), ...flatten(text, 'text')];
const long = [...flatten(explanations, 'explanations'), ...flatten(errors, 'errors')];
const all = [...short, ...long];

describe('messages', () => {
  it('has non-empty strings only', () => {
    for (const [path, s] of all) expect(s.trim().length, path).toBeGreaterThan(0);
  });

  it(`keeps labels and text within ${MAX_WORDS_TEXT} words`, () => {
    // The "What I do" card bodies are copied word for word from HOME.md, so they get their own limit.
    const isCardBody = (path: string): boolean => /^text\.explain\.card\d+Body$/.test(path);
    // Approved copy from docs/design/polish/POLISH.md (Scan, no-camera card). Its word count is pinned.
    const APPROVED_COPY_WORDS: Readonly<Record<string, number>> = { 'text.scan.blockedBody': 23, 'text.settings.lossWarning': 21 };
    for (const [path, s] of short) {
      const limit = APPROVED_COPY_WORDS[path] ?? (isCardBody(path) ? MAX_WORDS_EXPLAIN_CARD : MAX_WORDS_TEXT);
      expect(words(s).length, path).toBeLessThanOrEqual(limit);
    }
  });

  it(`keeps errors and explanations within ${MAX_WORDS_LONG} words`, () => {
    for (const [path, s] of long) expect(words(s).length, path).toBeLessThanOrEqual(MAX_WORDS_LONG);
  });

  it('contains no banned word', () => {
    const re = new RegExp(`\\b(${BANNED_WORDS.join('|')})(s|ed|ing)?\\b`, 'i');
    for (const [path, s] of all) expect(re.test(s), `${path}: ${s}`).toBe(false);
  });

  it('uses the word "binding" in every message about the agent step', () => {
    const aboutStep = (path: string, s: string) =>
      path.startsWith('text.binding.') ||
      path.startsWith('errors.binding.') ||
      /\bbind(s|ing|ings)?\b|\bbound\b/i.test(s);
    // "Bind" is the required primary button label (Requirement 14.10).
    const exempt = new Set(['labels.bind', 'labels.bindNewAgent', 'text.binding.list']);
    for (const [path, s] of all) {
      if (exempt.has(path) || !aboutStep(path, s)) continue;
      expect(/\bbindings?\b/i.test(s), `${path}: ${s}`).toBe(true);
    }
  });

  it('keeps guardUi messages within 120 characters, banned-word free and with a plain outcome', () => {
    const re = new RegExp(`\\b(${BANNED_WORDS.join('|')})(s|ed|ing)?\\b`, 'i');
    const outcome = /not |nothing|delivered|rejected|expired|failed|approved|signed|sent/i;
    for (const [path, s] of flatten(guardUi, 'guardUi')) {
      expect(s.length, path).toBeLessThanOrEqual(MAX_CHARS_GUARD);
      expect(re.test(s), path).toBe(false);
      expect(outcome.test(s), path).toBe(true);
      if (/\bbind(s|ing|ings)?\b|\bbound\b/i.test(s)) expect(/\bbindings?\b/i.test(s), path).toBe(true);
    }
    expect(guardUi.bindingDelivered).toMatch(/binding/i);
    expect(guardUi.qrNotValid).toMatch(/QR code is not valid/);
  });

  it('keeps guardApproval messages within 120 characters and banned-word free', () => {
    const re = new RegExp(`\\b(${BANNED_WORDS.join('|')})(s|ed|ing)?\\b`, 'i');
    const entries = flatten(guardApproval, 'guardApproval');
    expect(entries.length).toBe(16);
    for (const [path, s] of entries) {
      expect(s.trim().length, path).toBeGreaterThan(0);
      expect(s.length, path).toBeLessThanOrEqual(MAX_CHARS_GUARD);
      expect(re.test(s), path).toBe(false);
    }
  });

  it('defines the new approval-flow messages with the exact texts', () => {
    expect(guardUi.notFound).toBe(
      '⏰ This request expired or was already answered. If it was you, ask your agent to try again.',
    );
    expect(bindScreen.agentFingerprint).toBe('Agent fingerprint');
    expect(bindScreen.fingerprint).toBe('Owner fingerprint');
    expect(bindScreen.checkAgentFingerprint).toBe(
      'Check that the agent fingerprint matches the one in your terminal.',
    );
    expect(bindScreen.checkAgentFingerprint.length).toBeLessThanOrEqual(MAX_CHARS_GUARD);
    expect(labels.bindNewAgent).toBe('+ Connect');
    expect(labels.copy).toBe('Copy');
    expect(text.identity.didLabel).toBe('Your DID (owner)');
    expect(text.identity.fingerprintLabel).toBe('Owner fingerprint');
    expect(text.identity.copied).toBe('Copied to the clipboard.');
    expect(errors.identity.copyFailed).toBe('Could not copy. Select the DID and copy it by hand.');
    expect(text.credentials.issuedByRegistry).toBe('Issued by: Trick or Trust Registry');
    expect(text.credentials.issuedByUnknown).toBe('Issued by: Unknown issuer');
    expect(text.scan.pasteHelp).toBe('Paste the offer link or the agent binding text.');
  });

  it('keeps the PRF loss notice within 30 words and names the consequences', () => {
    const s = explanations.prfLossNotice;
    expect(words(s).length).toBeLessThanOrEqual(30);
    expect(s).toMatch(/passkey/i);
    expect(s).toMatch(/reset/i);
    expect(s).toMatch(/binding/i);
  });

  it('states in the Policy_Mode notice that only a device check protects the key', () => {
    const s = explanations.policyModeNotice;
    expect(s).toMatch(/device check only/i);
    expect(s).toMatch(/not with passkey encryption/i);
  });

  it('uses distinct labels for primary and secondary decision buttons', () => {
    expect(labels.approve).not.toBe(labels.deny);
    expect(labels.bind).not.toBe(labels.cancel);
    expect(labels.revoke).not.toBe(labels.cancel);
  });

  it('maps every host parse error code to a message', () => {
    for (const code of [
      'empty',
      'too_long',
      'invalid_url',
      'scheme_not_allowed',
      'has_credentials',
      'has_path',
      'has_query',
      'has_fragment',
    ]) {
      expect(hostErrorMessage(code).length).toBeGreaterThan(0);
    }
    expect(hostErrorMessage('empty')).toBe(errors.host.empty);
    expect(hostErrorMessage('other')).toBe(errors.host.invalid);
  });
});

describe('paymentUi (agent-payments copy)', () => {
  const entries = flatten(paymentUi, 'paymentUi');
  const re = new RegExp(`\\b(${BANNED_WORDS.join('|')})(s|ed|ing)?\\b`, 'i');
  it('is short, plain and free of banned words', () => {
    expect(entries.length).toBeGreaterThan(30);
    for (const [path, s] of entries) {
      expect(s.trim().length, path).toBeGreaterThan(0);
      expect(words(s).length, path).toBeLessThanOrEqual(MAX_WORDS_LONG);
      expect(re.test(s), `${path}: ${s}`).toBe(false);
    }
  });
  it('says "binding" wherever it talks about the agent step', () => {
    for (const [path, s] of entries) {
      if (/\bbind(s|ing|ings)?\b|\bbound\b/i.test(s)) expect(/\bbindings?\b/i.test(s), `${path}: ${s}`).toBe(true);
    }
  });
  it('names only the test network and never a main network', () => {
    for (const [path, s] of entries) {
      expect(/mainnet|main net|\bbase\b(?!\s+(sepolia|units))/i.test(s), `${path}: ${s}`).toBe(false);
    }
    expect(paymentUi.networkValue).toBe('Base Sepolia test network');
    expect(paymentUi.testOnly).toMatch(/test network only/i);
  });
  it('has the exact one-payment sentence and the not-on-the-test-network message', () => {
    expect(paymentUi.oneOnly).toBe('This approves this one payment. It does not raise any limit.');
    expect(paymentUi.notTestNetwork).toMatch(/not on the test network/i);
    expect(paymentUi.copyMandate).toBe('Copy mandate');
  });
});

describe('ghostBubble (speech bubble on the approval sheet, wallet-ghost-polish 7.4)', () => {
  const entries = Object.entries(ghostBubble).flatMap(([kind, lines]) =>
    lines.map((s) => [`ghostBubble.${kind}`, s] as const),
  );
  const re = new RegExp(`\\b(${BANNED_WORDS.join('|')})(s|ed|ing)?\\b`, 'i');

  it('has the exact denied and delivered lines', () => {
    expect([...ghostBubble.denied]).toEqual([
      "Blocked. That's what you pay me for, boss.",
      "Blocked. Didn't even ruffle my hair… oh wait, I'm bald.",
    ]);
    expect([...ghostBubble.delivered]).toEqual([
      "Express service. I'm a machine.",
      'Approved in style. As always, boss.',
      'Approved. About that raise, boss…',
    ]);
  });

  it('has a non-empty line for every kind', () => {
    expect(ghostBubble.denied.length).toBeGreaterThan(0);
    expect(ghostBubble.delivered.length).toBeGreaterThan(0);
    for (const [path, s] of entries) expect(s.trim().length, path).toBeGreaterThan(0);
  });

  it(`keeps every line within the ${MAX_CHARS_GUARD}-character guard`, () => {
    for (const [path, s] of entries) expect(s.length, path).toBeLessThanOrEqual(MAX_CHARS_GUARD);
  });

  it('uses the single ellipsis character U+2026 and never three dots', () => {
    for (const [path, s] of entries) {
      expect(s, path).not.toContain('...');
      expect([...s].filter((c) => c === '\u2026').length, path).toBeLessThanOrEqual(1);
    }
    // The two lines that trail off: "hair… oh wait" and "boss…".
    const withEllipsis = entries.filter(([, s]) => s.includes('\u2026')).map(([, s]) => s);
    expect(withEllipsis).toEqual([
      "Blocked. Didn't even ruffle my hair… oh wait, I'm bald.",
      'Approved. About that raise, boss…',
    ]);
  });

  it('contains no banned word', () => {
    for (const [path, s] of entries) expect(re.test(s), `${path}: ${s}`).toBe(false);
  });
});

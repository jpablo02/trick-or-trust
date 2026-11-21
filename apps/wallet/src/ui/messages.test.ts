import { describe, expect, it } from 'vitest';
import {
  BANNED_WORDS,
  MAX_WORDS_LONG,
  MAX_WORDS_TEXT,
  errors,
  explanations,
  flatten,
  hostErrorMessage,
  labels,
  text,
} from './messages';

const words = (s: string): string[] => s.trim().split(/\s+/).filter(Boolean);

const short = [...flatten(labels, 'labels'), ...flatten(text, 'text')];
const long = [...flatten(explanations, 'explanations'), ...flatten(errors, 'errors')];
const all = [...short, ...long];

describe('messages', () => {
  it('has non-empty strings only', () => {
    for (const [path, s] of all) expect(s.trim().length, path).toBeGreaterThan(0);
  });

  it(`keeps labels and text within ${MAX_WORDS_TEXT} words`, () => {
    for (const [path, s] of short) expect(words(s).length, path).toBeLessThanOrEqual(MAX_WORDS_TEXT);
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
    const exempt = new Set(['labels.bind']);
    for (const [path, s] of all) {
      if (exempt.has(path) || !aboutStep(path, s)) continue;
      expect(/\bbindings?\b/i.test(s), `${path}: ${s}`).toBe(true);
    }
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

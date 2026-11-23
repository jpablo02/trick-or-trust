import { STATUS_MESSAGES } from '@trick-or-trust/guard';
import { describe, expect, it } from 'vitest';
import { parseStatusOutput } from './agent-status.js';

// Validates: Requirements 8.1, 8.3, 8.5, 8.6, 8.7

const fill = (t: string, v: Record<string, string>): string => t.replace(/\{(\w+)\}/g, (w, n: string) => v[n] ?? w);
const did = (s: string): string => fill(STATUS_MESSAGES.agentDid, { did: `did:jwk:${s}` });
const EXP = '2030-01-02T03:04:05.000Z';

describe('parseStatusOutput', () => {
  it('parses a strong, valid binding with expiry', () => {
    const status = parseStatusOutput(0, [
      did('abc'),
      fill(STATUS_MESSAGES.protection, { level: 'strong' }),
      fill(STATUS_MESSAGES.expires, { date: EXP }),
      STATUS_MESSAGES.valid,
    ]);
    expect(status).toEqual({ keyReadable: true, protection: 'strong', binding: 'valid', expires: EXP });
  });

  it('reports no binding', () => {
    const status = parseStatusOutput(0, [
      did('abc'),
      fill(STATUS_MESSAGES.protection, { level: 'mode-only' }),
      STATUS_MESSAGES.noBinding,
      fill(STATUS_MESSAGES.notValid, { reason: 'no binding' }),
    ]);
    expect(status).toEqual({ keyReadable: true, protection: 'mode-only', binding: 'none' });
  });

  it('reports not valid and unreadable bindings', () => {
    expect(parseStatusOutput(0, [fill(STATUS_MESSAGES.notValid, { reason: 'expired' })]).binding).toBe('not-valid');
    expect(
      parseStatusOutput(0, [fill(STATUS_MESSAGES.bindingUnreadable, { path: 'C:\\x\\binding' })]).binding,
    ).toBe('unreadable');
  });

  it('reports an unreadable key on exit 1', () => {
    expect(parseStatusOutput(1, [fill(STATUS_MESSAGES.noKey, { path: 'p' })])).toEqual({
      keyReadable: false,
      binding: 'unknown',
    });
  });

  it.each(['strong', 'weak', 'mode-only'] as const)('parses protection level %s', (level) => {
    const status = parseStatusOutput(0, [fill(STATUS_MESSAGES.protection, { level })]);
    expect(status.protection).toBe(level);
    expect(status.keyReadable).toBe(true);
  });

  it('ignores an unknown protection level', () => {
    expect(parseStatusOutput(0, [fill(STATUS_MESSAGES.protection, { level: 'bogus' })]).protection).toBeUndefined();
  });

  it.each(['expired', 'revoked', 'bad signature'])('maps not valid (%s) to not-valid', (reason) => {
    const status = parseStatusOutput(0, [fill(STATUS_MESSAGES.notValid, { reason })]);
    expect(status.binding).toBe('not-valid');
    expect(JSON.stringify(status)).not.toContain(reason);
  });

  it('returns unknown binding and no expiry when no binding line is present', () => {
    expect(parseStatusOutput(0, [did('abc')])).toEqual({ keyReadable: true, binding: 'unknown' });
  });

  it('keeps the expiry date only', () => {
    expect(parseStatusOutput(0, [fill(STATUS_MESSAGES.expires, { date: EXP })]).expires).toBe(EXP);
    expect(parseStatusOutput(0, [fill(STATUS_MESSAGES.expires, { date: 'tomorrow' })]).expires).toBeUndefined();
  });

  it('never returns the Agent_Did, key text or token-like lines', () => {
    const token = ['aaa', 'bbb', 'ccc'].join('.') + '~disclosure~';
    const privateLine = `d: ${'q'.repeat(43)}`;
    const status = parseStatusOutput(0, [
      did('zzz-did-marker'),
      token,
      privateLine,
      fill(STATUS_MESSAGES.protection, { level: 'strong' }),
      STATUS_MESSAGES.valid,
    ]);
    const text = JSON.stringify(status);
    expect(text).not.toContain('zzz-did-marker');
    expect(text).not.toContain(token);
    expect(text).not.toContain(privateLine);
  });

  it('matches the exact STATUS_MESSAGES templates (drift guard)', () => {
    expect(STATUS_MESSAGES.protection).toBe('protection: {level}');
    expect(STATUS_MESSAGES.expires).toBe('Binding expires: {date}');
    expect(STATUS_MESSAGES.valid).toBe('Binding status: valid');
    expect(STATUS_MESSAGES.notValid).toBe('Binding status: not valid ({reason})');
    expect(STATUS_MESSAGES.bindingUnreadable).toBe(
      'The binding file in {path} could not be read. Status: not valid.',
    );
    expect(parseStatusOutput(0, [STATUS_MESSAGES.valid]).binding).toBe('valid');
  });
});

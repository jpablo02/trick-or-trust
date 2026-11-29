import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  approvalDeadlineSeconds,
  askAvailability,
  DEFAULT_TOOL_TIMEOUT_SECONDS,
  loadPayConfig,
  loadPayConfigFromSources,
  MIN_ASK_SECONDS,
} from './config.js';
import { createMemoryPayFs } from './testing/memory-fs.js';

const OWNER = {
  TTT_RELAY_ORIGIN: 'https://relay.example',
  TTT_WALLET_URL: 'https://wallet.example',
  TTT_TELEGRAM_BOT_TOKEN: '123456:secret-token',
  TTT_TELEGRAM_CHAT_ID: '42',
};

function ok(merged: Record<string, string>) {
  const result = loadPayConfig(merged);
  if (!result.ok) throw new Error(`config rejected: ${result.error.code}`);
  return result.value;
}

describe('approvalDeadlineSeconds', () => {
  it('is 290 with the default tool timeout of 305', () => {
    expect(DEFAULT_TOOL_TIMEOUT_SECONDS).toBe(305);
    expect(approvalDeadlineSeconds(305)).toBe(290);
  });

  it('is min(290, timeout - 10, approval) at the boundaries', () => {
    expect(approvalDeadlineSeconds(300)).toBe(290);
    expect(approvalDeadlineSeconds(299)).toBe(289);
    expect(approvalDeadlineSeconds(65)).toBe(55);
    expect(approvalDeadlineSeconds(305, 120)).toBe(120);
    expect(approvalDeadlineSeconds(305, 400)).toBe(290);
    expect(approvalDeadlineSeconds(30, 100)).toBe(20);
    expect(approvalDeadlineSeconds(10)).toBe(0);
    expect(approvalDeadlineSeconds(3)).toBe(0);
  });

  it('is never negative, never above 290, and handles non-finite input', () => {
    expect(approvalDeadlineSeconds(Number.NaN)).toBe(0);
    expect(approvalDeadlineSeconds(Number.POSITIVE_INFINITY)).toBe(290);
    expect(approvalDeadlineSeconds(Number.NEGATIVE_INFINITY)).toBe(0);
  });

  it('equals the minimum for any integers', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 86_400 }), fc.option(fc.integer({ min: 1, max: 3_600 }), { nil: undefined }), (tool, approval) => {
        const expected = Math.max(0, Math.min(290, tool - 10, approval ?? Number.POSITIVE_INFINITY));
        expect(approvalDeadlineSeconds(tool, approval)).toBe(expected);
      }),
      { numRuns: 200 },
    );
  });
});

describe('loadPayConfig: tiers', () => {
  it('accepts the base tier alone and leaves the owner tier absent', () => {
    const config = ok({});
    expect(config.owner).toBeUndefined();
    expect(config.ownerError?.code).toBe('config_missing');
    expect(config.ownerError?.names).toEqual(
      expect.arrayContaining(['TTT_RELAY_ORIGIN', 'TTT_WALLET_URL', 'TTT_TELEGRAM_BOT_TOKEN', 'TTT_TELEGRAM_CHAT_ID']),
    );
    expect(config.base.retryCooldownSeconds).toBe(600);
    expect(config.base.denialBurst).toBe(3);
    expect(config.toolTimeoutSeconds).toBe(305);
    expect(config.deadlineSeconds).toBe(290);
    expect(config.secrets).toEqual([]);
  });

  it('fills the owner tier when every owner setting is valid, and lists the secrets', () => {
    const config = ok({ ...OWNER });
    expect(config.owner?.relayOrigin).toBe('https://relay.example');
    expect(config.ownerError).toBeUndefined();
    expect(config.secrets).toEqual(['123456:secret-token', '42']);
  });

  it('keeps the base settings the Guard reads', () => {
    const config = ok({
      TTT_AGENT_STORE: '/store',
      TTT_GUARD_REVOCATIONS: '/store/rev.json',
      TTT_GUARD_LOG: '/store/log',
      TTT_GUARD_RETRY_COOLDOWN: '120',
      TTT_GUARD_DENIAL_BURST: '5',
    });
    expect(config.base).toEqual({
      agentStore: '/store',
      revocationsPath: '/store/rev.json',
      logPath: '/store/log',
      dev: false,
      retryCooldownSeconds: 120,
      denialBurst: 5,
    });
  });

  it('rejects an invalid base setting even when the owner tier is absent', () => {
    const result = loadPayConfig({ TTT_GUARD_RETRY_COOLDOWN: 'soon' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('config_invalid');
      expect(result.error.names).toContain('TTT_GUARD_RETRY_COOLDOWN');
    }
  });

  it('an invalid owner setting does not fail the base tier', () => {
    const config = ok({ ...OWNER, TTT_RELAY_ORIGIN: 'http://relay.example' });
    expect(config.owner).toBeUndefined();
    expect(config.ownerError?.code).toBe('relay_origin_insecure');
    expect(ok({ ...OWNER, TTT_TELEGRAM_CHAT_ID: 'abc' }).ownerError?.code).toBe('config_invalid');
  });

  it('reads the two pay variables and rejects bad values', () => {
    const config = ok({ TTT_PAY_TOOL_TIMEOUT_SECONDS: '65', TTT_PAY_APPROVAL_SECONDS: '30' });
    expect(config.toolTimeoutSeconds).toBe(65);
    expect(config.approvalSeconds).toBe(30);
    expect(config.deadlineSeconds).toBe(30);
    for (const [name, value] of [
      ['TTT_PAY_TOOL_TIMEOUT_SECONDS', '0'],
      ['TTT_PAY_TOOL_TIMEOUT_SECONDS', '12.5'],
      ['TTT_PAY_TOOL_TIMEOUT_SECONDS', '-5'],
      ['TTT_PAY_TOOL_TIMEOUT_SECONDS', '999999'],
      ['TTT_PAY_APPROVAL_SECONDS', 'abc'],
      ['TTT_PAY_APPROVAL_SECONDS', '0'],
    ] as const) {
      const result = loadPayConfig({ [name]: value });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.names).toContain(name);
    }
  });

  it('an empty pay variable counts as unset', () => {
    const config = ok({ TTT_PAY_TOOL_TIMEOUT_SECONDS: '', TTT_PAY_APPROVAL_SECONDS: '' });
    expect(config.toolTimeoutSeconds).toBe(305);
    expect(config.approvalSeconds).toBeUndefined();
  });
});

describe('askAvailability', () => {
  it('allows ask with owner settings and a deadline of 20 seconds or more', () => {
    const result = askAvailability(ok({ ...OWNER }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.deadlineSeconds).toBe(290);
    const edge = askAvailability(ok({ ...OWNER, TTT_PAY_APPROVAL_SECONDS: String(MIN_ASK_SECONDS) }));
    expect(edge.ok).toBe(true);
  });

  it('denies ask with time_budget under 20 seconds', () => {
    expect(askAvailability(ok({ ...OWNER, TTT_PAY_APPROVAL_SECONDS: '19' }))).toEqual({ ok: false, code: 'time_budget' });
    expect(askAvailability(ok({ ...OWNER, TTT_PAY_TOOL_TIMEOUT_SECONDS: '29' }))).toEqual({ ok: false, code: 'time_budget' });
    expect(askAvailability(ok({ ...OWNER, TTT_PAY_TOOL_TIMEOUT_SECONDS: '30' })).ok).toBe(true);
  });

  it('denies ask with config_missing when the owner settings are absent', () => {
    const result = askAvailability(ok({}));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('config_missing');
  });

  it('checks the owner settings before the time budget', () => {
    const result = askAvailability(ok({ TTT_PAY_APPROVAL_SECONDS: '5' }));
    expect(result.ok === false && result.code).toBe('config_missing');
  });

  it('reports an invalid owner setting by its own code', () => {
    const result = askAvailability(ok({ ...OWNER, TTT_RELAY_ORIGIN: 'http://relay.example' }));
    expect(result.ok === false && result.code).toBe('relay_origin_insecure');
  });
});

describe('loadPayConfigFromSources', () => {
  const proc = (env: Record<string, string>) => ({ env: (name: string) => env[name] });

  it('merges the Guard_Env_File with the environment, the environment wins', async () => {
    const fs = createMemoryPayFs();
    fs.seed('/home/bob/.trick-or-trust/guard.env', 'TTT_GUARD_DENIAL_BURST=7\nTTT_PAY_APPROVAL_SECONDS=100\n');
    const result = await loadPayConfigFromSources({ fs, proc: proc({ TTT_PAY_APPROVAL_SECONDS: '60' }) });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.base.denialBurst).toBe(7);
      expect(result.value.deadlineSeconds).toBe(60);
    }
  });

  it('reads TTT_SHOP_ORIGIN from the file, and the environment wins', async () => {
    const fs = createMemoryPayFs();
    fs.seed('/home/bob/.trick-or-trust/guard.env', 'TTT_SHOP_ORIGIN=https://File.Example/\n');
    const fromFile = await loadPayConfigFromSources({ fs, proc: proc({}) });
    expect(fromFile.ok && fromFile.value.shopOrigin).toBe('https://file.example');
    const fromEnv = await loadPayConfigFromSources({ fs, proc: proc({ TTT_SHOP_ORIGIN: 'https://env.example:8443' }) });
    expect(fromEnv.ok && fromEnv.value.shopOrigin).toBe('https://env.example:8443');
    const emptyEnv = await loadPayConfigFromSources({ fs, proc: proc({ TTT_SHOP_ORIGIN: '' }) });
    expect(emptyEnv.ok && emptyEnv.value.shopOrigin).toBe('https://file.example');
  });

  it('works with no settings file at all (base defaults, no owner tier)', async () => {
    const result = await loadPayConfigFromSources({ fs: createMemoryPayFs(), proc: proc({}) });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.owner).toBeUndefined();
  });

  it('fails closed on a settings file with a bad line', async () => {
    const fs = createMemoryPayFs();
    fs.seed('/home/bob/.trick-or-trust/guard.env', 'this is not a setting\n');
    const result = await loadPayConfigFromSources({ fs, proc: proc({}) });
    expect(result.ok).toBe(false);
  });
});

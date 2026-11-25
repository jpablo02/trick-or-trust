import { describe, expect, it } from 'vitest';
import { createCheckContext } from '../check-context.js';
import type { AgentStatus } from '../ports.js';
import { createFakeAgent, createFakeClock, createFakePorts } from '../testing/fakes.js';
import { agentBindingCheck, agentBindingExpiryCheck, agentChecks, agentKeyCheck, agentProtectionCheck } from './agent.js';

// Validates: Requirements 8.2-8.6

const secrets = { add: () => undefined, windows: () => new Set<string>() };
const ctx = (s: AgentStatus) =>
  createCheckContext({ root: 'C:\\repo', online: false, ports: createFakePorts({ agent: createFakeAgent(s) }), secrets });

describe('agent checks', () => {
  it('have the expected ids and severities', () => {
    expect(agentChecks.map((c) => [c.id, c.severity])).toEqual([
      ['agent.key', 'required'],
      ['agent.protection', 'warning'],
      ['agent.binding', 'required'],
      ['agent.binding.expiry', 'warning'],
    ]);
  });

  it('agent.key fails with init fix when unreadable', async () => {
    const r = await agentKeyCheck.run(ctx({ keyReadable: false, binding: 'unknown' }));
    expect(r.status).toBe('fail');
    expect(r.fix).toBe('Run "ttt-agent init".');
    expect((await agentKeyCheck.run(ctx({ keyReadable: true, binding: 'valid' }))).status).toBe('ok');
  });

  it('agent.protection warns on weak and mode-only, ok on strong', async () => {
    for (const level of ['weak', 'mode-only'] as const) {
      const r = await agentProtectionCheck.run(ctx({ keyReadable: true, protection: level, binding: 'valid' }));
      expect(r.status).toBe('warn');
      expect(r.detail).toContain(level);
      expect(r.fix).toBe('Run "ttt-agent protect".');
    }
    const ok = await agentProtectionCheck.run(ctx({ keyReadable: true, protection: 'strong', binding: 'valid' }));
    expect(ok.status).toBe('ok');
    expect(ok.detail).toContain('strong');
  });

  it('agent.binding prints the expiry date when valid', async () => {
    const r = await agentBindingCheck.run(
      ctx({ keyReadable: true, binding: 'valid', expires: '2030-01-02T03:04:05.000Z' }),
    );
    expect(r.status).toBe('ok');
    expect(r.detail).toContain('2030-01-02');
  });

  it('agent.protection is skipped when the key is unreadable or the level is unknown', async () => {
    expect((await agentProtectionCheck.run(ctx({ keyReadable: false, binding: 'unknown' }))).status).toBe('skip');
    expect((await agentProtectionCheck.run(ctx({ keyReadable: true, binding: 'valid' }))).status).toBe('skip');
  });

  it('agent.binding fails with init fix when the key is unreadable', async () => {
    const r = await agentBindingCheck.run(ctx({ keyReadable: false, binding: 'unknown' }));
    expect(r.status).toBe('fail');
    expect(r.fix).toBe('Run "ttt-agent init".');
  });

  it('agent.binding prints only the date, not the time', async () => {
    const r = await agentBindingCheck.run(
      ctx({ keyReadable: true, binding: 'valid', expires: '2030-01-02T03:04:05.000Z' }),
    );
    expect(r.detail).toBe('Binding is valid, expires 2030-01-02');
  });

  it('agent.binding hides a malformed expiry value', async () => {
    const r = await agentBindingCheck.run(ctx({ keyReadable: true, binding: 'valid', expires: 'not a date' }));
    expect(r.status).toBe('ok');
    expect(r.detail).toBe('Binding is valid');
  });

  it('agent.binding uses a distinct message for missing, unreadable and not valid', async () => {
    const detailOf = async (binding: AgentStatus['binding']) =>
      (await agentBindingCheck.run(ctx({ keyReadable: true, binding }))).detail;
    expect(await detailOf('none')).toBe('No binding found');
    expect(await detailOf('unreadable')).toBe('Binding cannot be read');
    expect(await detailOf('not-valid')).toBe('Binding is not valid');
  });

  it('no agent check output contains key or token material', async () => {
    const status: AgentStatus = {
      keyReadable: true,
      protection: 'weak',
      binding: 'valid',
      expires: '2030-01-02T03:04:05.000Z',
    };
    for (const check of agentChecks) {
      const r = await check.run(ctx(status));
      const text = JSON.stringify(r);
      expect(text).not.toMatch(/did:jwk|eyJ|~|"d"\s*:/);
    }
  });

  describe('agent.binding.expiry', () => {
    const DAY = 86_400_000;
    const NOW = Date.UTC(2030, 0, 1);
    const at = async (offsetMs: number | undefined) => {
      const status: AgentStatus = {
        keyReadable: true,
        binding: 'valid',
        ...(offsetMs === undefined ? {} : { expires: new Date(NOW + offsetMs).toISOString() }),
      };
      const ports = createFakePorts({ agent: createFakeAgent(status), clock: createFakeClock(NOW) });
      return agentBindingExpiryCheck.run(createCheckContext({ root: 'C:\\repo', online: false, ports, secrets }));
    };

    it('warns at exactly 7 days with the bind fix', async () => {
      const r = await at(7 * DAY);
      expect(r.status).toBe('warn');
      expect(r.fix).toBe('Run "ttt-agent bind" again.');
    });

    it('is ok at 7 days plus 1 second', async () => {
      const r = await at(7 * DAY + 1000);
      expect(r.status).toBe('ok');
      expect(r.fix).toBeUndefined();
    });

    it('warns for an already expired binding reported as valid', async () => {
      expect((await at(-DAY)).status).toBe('warn');
    });

    it('is ok when expires is absent', async () => {
      const r = await at(undefined);
      expect(r.status).toBe('ok');
      expect(r.detail).toBe('Binding has more than 7 days left or no expiry date');
    });

    it('is skipped when there is no valid binding or the key is unreadable', async () => {
      for (const s of [
        { keyReadable: true, binding: 'none' },
        { keyReadable: true, binding: 'not-valid' },
        { keyReadable: true, binding: 'unreadable' },
        { keyReadable: false, binding: 'unknown' },
      ] as const) {
        const r = await agentBindingExpiryCheck.run(ctx(s));
        expect(r.status).toBe('skip');
        expect(r.fix).toBeUndefined();
      }
    });

    it('agent.binding itself stays ok (never warns) when the binding is about to expire', async () => {
      const status: AgentStatus = {
        keyReadable: true,
        binding: 'valid',
        expires: new Date(NOW + DAY).toISOString(),
      };
      const ports = createFakePorts({ agent: createFakeAgent(status), clock: createFakeClock(NOW) });
      const r = await agentBindingCheck.run(createCheckContext({ root: 'C:\\repo', online: false, ports, secrets }));
      expect(r.status).toBe('ok');
      expect(r.fix).toBeUndefined();
    });

    it('shows only the date in the warning', async () => {
      const r = await at(3 * DAY);
      expect(r.detail).toContain('2030-01-04');
      expect(r.detail).not.toMatch(/\d{2}:\d{2}/);
    });
  });

  it('agent.binding fails with bind fix otherwise', async () => {
    for (const binding of ['none', 'not-valid', 'unreadable', 'unknown'] as const) {
      const r = await agentBindingCheck.run(ctx({ keyReadable: true, binding }));
      expect(r.status).toBe('fail');
      expect(r.fix).toBe('Run "ttt-agent bind".');
    }
  });
});

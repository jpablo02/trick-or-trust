// Preservation (task 2 of guard-retry-key-bind-fixes): agent.binding outside the 7-day window is unchanged.
// Passes on unfixed code and must keep passing after the fix.
// **Validates: Requirements 3.8**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createCheckContext } from '../check-context.js';
import type { AgentStatus } from '../ports.js';
import { createFakeAgent, createFakeClock, createFakePorts } from '../testing/fakes.js';
import { agentBindingCheck } from './agent.js';

const DAY = 86_400_000;
const secrets = { add: () => undefined, windows: () => new Set<string>() };

const run = (status: AgentStatus, now: number) =>
  agentBindingCheck.run(
    createCheckContext({
      root: 'C:\\repo',
      online: false,
      ports: createFakePorts({ agent: createFakeAgent(status), clock: createFakeClock(now) }),
      secrets,
    }),
  );

describe('agent.binding preservation outside the 7-day window', () => {
  it('a valid binding with more than 7 days left is ok and shows only the date', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: Date.UTC(2025, 0, 1), max: Date.UTC(2040, 0, 1) }),
        fc.integer({ min: 7 * DAY + 1000, max: 60 * DAY }),
        async (now, left) => {
          const expires = new Date(now + left).toISOString();
          const r = await run({ keyReadable: true, binding: 'valid', expires }, now);
          expect(r.status).toBe('ok');
          expect(r.detail).toBe(`Binding is valid, expires ${expires.slice(0, 10)}`);
          expect(r.fix).toBeUndefined();
        },
      ),
      { numRuns: 100 },
    );
  });

  it('expires absent or unparseable stays ok with the plain text', async () => {
    for (const expires of [undefined, 'not a date', '']) {
      const r = await run(
        expires === undefined ? { keyReadable: true, binding: 'valid' } : { keyReadable: true, binding: 'valid', expires },
        Date.UTC(2030, 0, 1),
      );
      expect(r.status).toBe('ok');
      expect(r.detail).toBe('Binding is valid');
    }
  });

  it('none, unreadable, not-valid and unknown still fail with the bind fix, whatever the expiry', async () => {
    const expected = { none: 'No binding found', unreadable: 'Binding cannot be read', 'not-valid': 'Binding is not valid' } as const;
    for (const binding of ['none', 'unreadable', 'not-valid', 'unknown'] as const) {
      const r = await run({ keyReadable: true, binding }, Date.UTC(2030, 0, 1));
      expect(r.status).toBe('fail');
      expect(r.fix).toBe('Run "ttt-agent bind".');
      if (binding !== 'unknown') expect(r.detail).toBe(expected[binding]);
    }
  });

  it('an unreadable key fails with the init fix', async () => {
    const r = await run({ keyReadable: false, binding: 'unknown' }, Date.UTC(2030, 0, 1));
    expect(r.status).toBe('fail');
    expect(r.fix).toBe('Run "ttt-agent init".');
  });
});

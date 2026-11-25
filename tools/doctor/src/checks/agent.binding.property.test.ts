// Property 5: agent.binding.expiry warns exactly when the binding expires within 7 days (already expired included).
// **Validates: Requirements 2.8, 2.9**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createCheckContext } from '../check-context.js';
import type { AgentStatus } from '../ports.js';
import { createFakeAgent, createFakeClock, createFakePorts } from '../testing/fakes.js';
import { agentBindingExpiryCheck } from './agent.js';

const DAY = 86_400_000;
const secrets = { add: () => undefined, windows: () => new Set<string>() };

const run = (status: AgentStatus, now: number) =>
  agentBindingExpiryCheck.run(
    createCheckContext({
      root: 'C:\\repo',
      online: false,
      ports: createFakePorts({ agent: createFakeAgent(status), clock: createFakeClock(now) }),
      secrets,
    }),
  );

const arbNow = fc.integer({ min: Date.UTC(2025, 0, 1), max: Date.UTC(2040, 0, 1) });
// Offsets cluster around the 7 day boundary and also cover expired (negative) and far future values.
const arbOffset = fc.oneof(
  fc.integer({ min: -400 * DAY, max: 400 * DAY }),
  fc.integer({ min: 7 * DAY - 5000, max: 7 * DAY + 5000 }),
);

describe('Property 5: agent.binding.expiry expiry window', () => {
  it('warns iff expires - now <= 7 days, with fixed text and an ISO date only', async () => {
    await fc.assert(
      fc.asyncProperty(arbNow, arbOffset, async (now, offset) => {
        const expires = new Date(now + offset).toISOString();
        const r = await run({ keyReadable: true, binding: 'valid', expires }, now);
        const date = expires.slice(0, 10);
        if (offset <= 7 * DAY) {
          expect(r.status).toBe('warn');
          expect(r.fix).toBe('Run "ttt-agent bind" again.');
          expect(r.detail).toBe(`Binding expires within 7 days, expires ${date}`);
        } else {
          expect(r.status).toBe('ok');
          expect(r.fix).toBeUndefined();
          expect(r.detail).toBe('Binding has more than 7 days left or no expiry date');
        }
        expect(r.detail).toMatch(/^[A-Za-z0-9 ,-]+$/);
      }),
      { numRuns: 200 },
    );
  });

  it('exactly 7 days warns and 7 days plus 1 ms does not', async () => {
    const now = Date.UTC(2030, 5, 1);
    expect((await run({ keyReadable: true, binding: 'valid', expires: new Date(now + 7 * DAY).toISOString() }, now)).status).toBe('warn');
    expect((await run({ keyReadable: true, binding: 'valid', expires: new Date(now + 7 * DAY + 1).toISOString() }, now)).status).toBe('ok');
  });
});

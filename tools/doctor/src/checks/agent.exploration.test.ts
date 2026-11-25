// Bug condition exploration for the doctor binding-expiry warning (task 1 of guard-retry-key-bind-fixes).
// Encodes the EXPECTED behavior and is meant to FAIL on unfixed code.
// Validates: Requirements 1.8 (defect), 2.8 (expected)
import { describe, expect, it } from 'vitest';
import { createCheckContext } from '../check-context.js';
import { createFakeAgent, createFakeClock, createFakePorts } from '../testing/fakes.js';
import { agentBindingExpiryCheck } from './agent.js';

const DAY = 86_400_000;
const secrets = { add: () => undefined, windows: () => new Set<string>() };

describe('doctor exploration: agent.binding.expiry expiry', () => {
  it('warns when the binding expires in exactly 7 days', async () => {
    const now = Date.UTC(2030, 0, 1);
    const ports = createFakePorts({
      agent: createFakeAgent({ keyReadable: true, binding: 'valid', expires: new Date(now + 7 * DAY).toISOString() }),
      clock: createFakeClock(now),
    });
    const ctx = createCheckContext({ root: 'C:\\repo', online: false, ports, secrets });
    const r = await agentBindingExpiryCheck.run(ctx);
    expect(r.status).toBe('warn');
    expect(r.fix).toBe('Run "ttt-agent bind" again.');
  });
});

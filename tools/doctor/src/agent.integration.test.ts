// guard-retry-key-bind-fixes, task 3.9: the doctor agent checks end to end through the fake ports,
// from the Guard's `status` output lines to the run result and exit code. Requirements 2.8, 3.8.
import { STATUS_MESSAGES } from '@trick-or-trust/guard';
import { describe, expect, it } from 'vitest';
import { parseStatusOutput } from './agent-status.js';
import { createCheckContext } from './check-context.js';
import { agentChecks } from './checks/agent.js';
import { exitCode, runChecks } from './runner.js';
import { createFakeAgent, createFakeClock, createFakePorts } from './testing/fakes.js';

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2030, 0, 1, 12, 0, 0);
const secrets = { add: () => undefined, windows: () => new Set<string>() };
const fill = (t: string, v: Record<string, string>): string => t.replace(/\{(\w+)\}/g, (w, n: string) => v[n] ?? w);

/** `ttt-agent status` output for a protected key and a valid binding that expires `daysLeft` days from NOW. */
function statusLines(daysLeft: number): string[] {
  return [
    fill(STATUS_MESSAGES.agentDid, { did: 'did:jwk:abc' }),
    fill(STATUS_MESSAGES.protection, { level: 'strong' }),
    STATUS_MESSAGES.valid,
    fill(STATUS_MESSAGES.expires, { date: new Date(NOW + daysLeft * DAY_MS).toISOString() }),
  ];
}

async function run(daysLeft: number) {
  const agent = createFakeAgent(parseStatusOutput(0, statusLines(daysLeft)));
  const ports = createFakePorts({ agent, clock: createFakeClock(NOW) });
  const ctx = createCheckContext({ root: 'C:\\repo', online: false, ports, secrets });
  const results = await runChecks(agentChecks, ctx);
  return { results, binding: results.find((r) => r.id === 'agent.binding'), expiry: results.find((r) => r.id === 'agent.binding.expiry'), exit: exitCode(results) };
}

describe('doctor: agent.binding.expiry through the runner', () => {
  it('a binding with 6 days left warns with the bind-again fix and does not fail the run', async () => {
    const { binding, expiry, exit } = await run(6);
    expect(binding?.status).toBe('ok');
    expect(expiry).toMatchObject({ status: 'warn', fix: 'Run "ttt-agent bind" again.' });
    expect(exit).toBe(0);
  });

  it('a binding with 30 days left is ok', async () => {
    const { binding, expiry, exit } = await run(30);
    expect(binding?.status).toBe('ok');
    expect(expiry?.status).toBe('ok');
    expect(exit).toBe(0);
  });
});

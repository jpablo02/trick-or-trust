import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lastDecisions } from './checks/decisions.js';
import { exitCode } from './runner.js';
import { FIXES, MESSAGES } from './safe.js';
import { makeCtx } from './testing/checks.js';
import type { CheckOutcome, CheckResult } from './types.js';

const LOG = 'C:\\logs\\guard.log';

function run(text?: string): Promise<CheckOutcome> {
  const files = text === undefined ? {} : { [LOG]: text };
  return lastDecisions.run(makeCtx({ files, env: { TTT_GUARD_LOG: LOG } }).ctx);
}

const line = (o: Record<string, unknown>): string => JSON.stringify(o);

describe('last decisions check', () => {
  let savedTz: string | undefined;
  beforeEach(() => {
    savedTz = process.env['TZ'];
  });
  afterEach(() => {
    if (savedTz === undefined) delete process.env['TZ'];
    else process.env['TZ'] = savedTz;
  });

  it('warns with the fixed Fix_Line when the log file is missing (11.1)', async () => {
    const r = await run();
    expect(r.status).toBe('warn');
    expect(r.detail).toBe(MESSAGES.decisionsNone);
    expect(r.fix).toBe(FIXES.logRun);
    expect(r.items).toBeUndefined();
  });

  it('warns when the file has no well-formed entry', async () => {
    const r = await run('not json\n{"at":"x"}\n');
    expect(r.status).toBe('warn');
    expect(r.fix).toBe(FIXES.logRun);
  });

  it('renders the time in the local time zone (11.2)', async () => {
    const at = Date.UTC(2026, 0, 15, 3, 4, 5);
    const text = line({ at, decision: 'allow', tool: 'execute_bash' });

    process.env['TZ'] = 'Asia/Tokyo';
    const tokyo = await run(text);
    expect(tokyo.items?.map(String)).toEqual(['12:04:05 allow execute_bash']);

    process.env['TZ'] = 'America/New_York';
    const ny = await run(text);
    expect(ny.items?.map(String)).toEqual(['22:04:05 allow execute_bash']);
  });

  it('shows the last three entries in file order (11.2)', async () => {
    process.env['TZ'] = 'UTC';
    const base = Date.UTC(2026, 0, 15, 10, 0, 0);
    const text = [0, 1, 2, 3]
      .map((i) => line({ at: base + i * 1000, decision: i % 2 ? 'deny' : 'allow', tool: `t${i}` }))
      .join('\n');
    const r = await run(text);
    expect(r.status).toBe('ok');
    expect(r.items?.map(String)).toEqual(['10:00:01 deny t1', '10:00:02 allow t2', '10:00:03 deny t3']);
  });

  it('cuts a tool name that is too long or unsafe to <other> (11.3)', async () => {
    process.env['TZ'] = 'UTC';
    const at = Date.UTC(2026, 0, 15, 10, 0, 0);
    const text = [
      line({ at, decision: 'allow', tool: 'a'.repeat(41) }),
      line({ at, decision: 'deny', tool: 'bad name; rm' }),
      line({ at, decision: 'allow', tool: 'g'.repeat(40) }),
    ].join('\n');
    const r = await run(text);
    expect(r.items?.map(String)).toEqual([
      '10:00:00 allow <other>',
      '10:00:00 deny <other>',
      `10:00:00 allow ${'g'.repeat(40)}`,
    ]);
  });

  it('never prints challengeId, reason or tool_input (11.4)', async () => {
    process.env['TZ'] = 'UTC';
    const at = Date.UTC(2026, 0, 15, 10, 0, 0);
    const text = line({
      at,
      decision: 'deny',
      tool: 'execute_bash',
      challengeId: 'chal-visible-marker',
      reason: 'reason-visible-marker',
      tool_input: { command: 'input-visible-marker' },
    });
    const r = await run(text);
    const out = JSON.stringify(r);
    for (const marker of ['chal-visible-marker', 'reason-visible-marker', 'input-visible-marker']) {
      expect(out).not.toContain(marker);
    }
    expect(out).not.toMatch(/challengeId|reason|tool_input/);
  });

  it('does not change the exit code: warn and ok both exit 0 (11.7, 15.7)', async () => {
    const results: CheckResult[] = [];
    for (const text of [undefined, line({ at: 1, decision: 'allow', tool: 'x' })]) {
      const outcome = await run(text);
      results.push({ ...outcome, id: lastDecisions.id, name: lastDecisions.name, severity: lastDecisions.severity });
    }
    expect(results.map((x) => x.status)).toEqual(['warn', 'ok']);
    expect(exitCode(results)).toBe(0);
  });
});

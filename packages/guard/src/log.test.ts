import { describe, expect, it } from 'vitest';
import { appendDecisionLog, formatLogLine, resolveLogPath } from './log.js';
import { createMemoryFs } from './testing/fs.js';

const entry = { at: 1767225600000, decision: 'deny' as const, tool: 'fs_write', challengeId: '', reason: 'No answer.' };

describe('resolveLogPath', () => {
  it('prefers TTT_GUARD_LOG', () => {
    expect(resolveLogPath({ logPath: '/l/x.log', agentStore: '/s' }, createMemoryFs())).toBe('/l/x.log');
  });
  it('uses <store>/guard.log', () => {
    expect(resolveLogPath({ agentStore: '/s' }, createMemoryFs())).toBe('/s/guard.log');
  });
  it('defaults to the home store dir on posix and win32', () => {
    expect(resolveLogPath({}, createMemoryFs())).toBe('/home/tester/.trick-or-trust/agent/guard.log');
    expect(resolveLogPath({}, createMemoryFs({ platform: 'win32' }))).toBe(
      'C:\\Users\\tester\\.trick-or-trust\\agent\\guard.log',
    );
  });
});

describe('formatLogLine', () => {
  it('writes the five fields and the field names as one line', () => {
    const line = formatLogLine(entry, []);
    expect(line.endsWith('\n')).toBe(true);
    expect(Object.keys(JSON.parse(line) as object)).toEqual(['at', 'decision', 'tool', 'challengeId', 'reason', 'fields']);
  });
  it('writes sorted, deduplicated, redacted and capped field names, and [] without fields', () => {
    const names = ['zeta', 'command', 'zeta', 'tok-SECRET123', 'n'.repeat(100)];
    const parsed = JSON.parse(formatLogLine({ ...entry, fields: names }, ['SECRET123'])) as { fields: string[] };
    expect(parsed.fields).toEqual([...parsed.fields].sort());
    expect(parsed.fields.filter((n) => n === 'zeta')).toHaveLength(1);
    expect(parsed.fields.join()).not.toContain('SECRET123');
    expect(parsed.fields.every((n) => n.length <= 64)).toBe(true);
    const many = Array.from({ length: 50 }, (_, i) => `f${String(i).padStart(2, '0')}`);
    expect((JSON.parse(formatLogLine({ ...entry, fields: many }, [])) as { fields: string[] }).fields).toHaveLength(32);
    expect((JSON.parse(formatLogLine(entry, [])) as { fields: string[] }).fields).toEqual([]);
  });
  it('never writes a planted tool_input value or a secret', () => {
    const input = { command: 'PLANTED_VALUE_42', token: 'SECRET123', nested: { k: 'PLANTED_NESTED' } };
    const line = formatLogLine({ ...entry, fields: Object.keys(input) }, ['SECRET123']);
    expect(line).not.toContain('PLANTED_VALUE_42');
    expect(line).not.toContain('PLANTED_NESTED');
    expect(line).not.toContain('SECRET123');
    expect((JSON.parse(line) as { fields: string[] }).fields).toEqual(['command', 'nested', 'token']);
  });
  it('redacts secrets and cuts the tool to 256 characters', () => {
    const parsed = JSON.parse(formatLogLine({ ...entry, tool: `curl SECRET123 ${'x'.repeat(400)}` }, ['SECRET123'])) as {
      tool: string;
    };
    expect(parsed.tool).not.toContain('SECRET123');
    expect(parsed.tool).toContain('[redacted]');
    expect(parsed.tool).toHaveLength(256);
  });
});

describe('appendDecisionLog', () => {
  it('appends JSON lines with mode 0600', async () => {
    const fs = createMemoryFs();
    expect(await appendDecisionLog(fs, '/s/guard.log', entry, [])).toEqual({ ok: true });
    expect(await appendDecisionLog(fs, '/s/guard.log', { ...entry, decision: 'allow', reason: '' }, [])).toEqual({
      ok: true,
    });
    const lines = (fs.read('/s/guard.log') ?? '').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1] as string)).toMatchObject({ decision: 'allow', reason: '' });
    expect(fs.modeOf('/s/guard.log')).toBe(0o600);
  });
  it('maps an append failure to log_unavailable', async () => {
    const fs = createMemoryFs();
    fs.fail('appendFile');
    expect(await appendDecisionLog(fs, '/s/guard.log', entry, [])).toEqual({ ok: false, code: 'log_unavailable' });
  });
  it('maps a directory creation failure to log_unavailable', async () => {
    const fs = createMemoryFs();
    fs.fail('mkdirp');
    expect(await appendDecisionLog(fs, '/s/guard.log', entry, [])).toEqual({ ok: false, code: 'log_unavailable' });
  });
});

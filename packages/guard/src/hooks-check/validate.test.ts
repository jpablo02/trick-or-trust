import { describe, expect, it } from 'vitest';
import { FORMATS, validateAgentSpec, validateCrewHooks, validateHookFile } from './index.js';

const ROOT = 'C:\\Users\\Ana Núñez\\trick-or-trust';
const GUARD = `node "${ROOT}\\packages\\guard\\dist\\bin\\guard.js"`;
const PROTECTED = ['fs_read', 'grep', 'glob'];
const flagFor = (matcher: string): string => (PROTECTED.includes(matcher) ? `--check-paths=${matcher}` : '--assume-sensitive');

function crewFile(): { hooks: Record<string, unknown>[] } {
  return {
    hooks: ['execute_bash', 'fs_write', '*trick-or-trust*', ...PROTECTED].map((matcher, i) => ({
      id: `ttt-${i}`,
      name: `Guard ${matcher}`,
      event: 'PreToolUse',
      matcher,
      command: `${GUARD} ${flagFor(matcher)}`,
      timeout: 300,
      enabled: true,
    })),
  };
}

describe('validateCrewHooks', () => {
  it('accepts a correct file (Windows and POSIX roots)', () => {
    expect(validateCrewHooks(crewFile(), ROOT)).toEqual([]);
    const posix = crewFile();
    for (const h of posix.hooks) {
      h['command'] = `node "/home/a b/ttt/packages/guard/dist/bin/guard.js" ${flagFor(String(h['matcher']))}`;
    }
    expect(validateCrewHooks(posix, '/home/a b/ttt')).toEqual([]);
  });

  it('reports bad JSON naming the format', () => {
    const v = validateCrewHooks('{nope', ROOT);
    expect(v).toHaveLength(1);
    expect(v[0]?.message).toContain('Kiro Crew hooks file');
  });

  it.each([
    ['event', (h: Record<string, unknown>) => (h['event'] = 'PostToolUse')],
    ['enabled', (h: Record<string, unknown>) => (h['enabled'] = false)],
    ['timeout 299', (h: Record<string, unknown>) => (h['timeout'] = 299)],
    ['timeout 301', (h: Record<string, unknown>) => (h['timeout'] = 301)],
    ['missing field', (h: Record<string, unknown>) => delete h['name']],
    ['missing flag', (h: Record<string, unknown>) => (h['command'] = String(h['command']).replace(' --assume-sensitive', ''))],
    ['relative path', (h: Record<string, unknown>) => (h['command'] = 'node "packages/guard/dist/bin/guard.js" --assume-sensitive')],
    ['operator', (h: Record<string, unknown>) => (h['command'] = `${String(h['command'])} & calc`)],
    ['redirect', (h: Record<string, unknown>) => (h['command'] = `${String(h['command'])} > x`)],
    ['assignment', (h: Record<string, unknown>) => (h['command'] = `A=1 ${String(h['command'])}`)],
    ['other matcher', (h: Record<string, unknown>) => (h['matcher'] = 'web_fetch')],
  ])('flags %s with format and hook id', (_n, mutate) => {
    const f = crewFile();
    mutate(f.hooks[0] as Record<string, unknown>);
    const v = validateCrewHooks(f, ROOT);
    expect(v.length).toBeGreaterThan(0);
    expect(v.some((x) => x.hookId === 'ttt-0' && x.message.includes('Kiro Crew hooks file'))).toBe(true);
  });

  it('flags a wrong hook count and a duplicated matcher', () => {
    const f = crewFile();
    f.hooks.pop();
    expect(validateCrewHooks(f, ROOT).length).toBeGreaterThan(0);
    const d = crewFile();
    (d.hooks[1] as Record<string, unknown>)['matcher'] = 'execute_bash';
    expect(validateCrewHooks(d, ROOT).length).toBeGreaterThan(0);
  });

  it('flags a command pointing outside the guard root', () => {
    const f = crewFile();
    for (const h of f.hooks) {
      h['command'] = `node "C:\\other\\packages\\guard\\dist\\bin\\guard.js" ${flagFor(String(h['matcher']))}`;
    }
    expect(validateCrewHooks(f, ROOT).length).toBe(6);
  });
});

describe('validateHookFile', () => {
  const ide = {
    version: 'v1',
    hooks: [
      {
        name: 'guard',
        trigger: 'PreToolUse',
        matcher: '.*',
        action: { type: 'command', command: 'node "/x/packages/guard/dist/bin/guard.js"' },
        timeout: 300,
      },
    ],
  };

  it('accepts IDE and CLI v3 files', () => {
    expect(validateHookFile('ide', ide)).toEqual([]);
    expect(validateHookFile('cli', JSON.stringify(ide))).toEqual([]);
  });

  it('rejects wrong trigger, timeout, version, missing command and the sensitive flag', () => {
    const bad = structuredClone(ide) as typeof ide & { version: string };
    bad.version = 'v2';
    bad.hooks[0]!.trigger = 'PostToolUse';
    bad.hooks[0]!.timeout = 299;
    bad.hooks[0]!.action.command = 'node guard.js --assume-sensitive';
    const msgs = validateHookFile('ide', bad).map((v) => v.message).join('\n');
    expect(msgs).toContain('version');
    expect(msgs).toContain('PreToolUse');
    expect(msgs).toContain('timeout');
    expect(msgs).toContain('--assume-sensitive');
    expect(validateHookFile('ide', { version: 'v1', hooks: [{ trigger: 'PreToolUse', matcher: '*', timeout: 300 }] }).length).toBeGreaterThan(0);
    expect(validateHookFile('ide', 'not json')[0]?.message).toContain('Kiro IDE hook file');
  });

  it('uses milliseconds for the CLI agent snippet', () => {
    const snippet = { hooks: { preToolUse: [{ command: 'node guard.js', timeout_ms: 300000 }] } };
    expect(validateHookFile('cliAgent', snippet)).toEqual([]);
    snippet.hooks.preToolUse[0]!.timeout_ms = 300;
    expect(validateHookFile('cliAgent', snippet)).toHaveLength(1);
    expect(FORMATS.cliAgent.unit).toBe('ms');
  });
});

describe('validateAgentSpec', () => {
  const ok = {
    allowedTools: [],
    mcpServers: { 'trick-or-trust': { command: 'node', args: ['x'] } },
  };

  it('accepts an empty allowedTools spec', () => {
    expect(validateAgentSpec(ok)).toEqual([]);
  });

  it.each(['web_fetch', 'web_search', 'send_message', '@kirocrew-core'])('rejects %s', (tool) => {
    expect(validateAgentSpec({ ...ok, allowedTools: [tool] })).toHaveLength(1);
  });

  it.each(['fs_read', 'grep', 'glob'])('rejects pre-approved protected tool %s', (tool) => {
    expect(validateAgentSpec({ ...ok, allowedTools: [tool] })).toHaveLength(1);
  });

  it('rejects autoApprove, even empty', () => {
    const spec = { ...ok, mcpServers: { s: { command: 'node', autoApprove: [] } } };
    expect(validateAgentSpec(spec)).toHaveLength(1);
  });
});

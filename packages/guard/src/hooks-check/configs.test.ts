import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FORMATS, validateCrewHooks, validateHookFile } from './index.js';

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string): string => readFileSync(resolve(PKG, rel), 'utf8');

const SAMPLE_ROOT = 'C:/dev/trick-or-trust';
const crewText = (): string => read('hooks/crew-hooks.json').replaceAll('{{GUARD_ROOT}}', SAMPLE_ROOT);
const crewJson = (): { hooks: Record<string, unknown>[] } => JSON.parse(crewText()) as { hooks: Record<string, unknown>[] };

type Hook = Record<string, unknown> & { action?: Record<string, unknown> };
const shipped = {
  ide: 'hooks/ide.json',
  cli: 'hooks/cli-v3.json',
  cliAgent: 'hooks/cli-agent-snippet.json',
} as const;

describe('shipped IDE, CLI and CLI agent configs', () => {
  it.each(Object.entries(shipped))('%s parses and is valid', (format, file) => {
    expect(validateHookFile(format as keyof typeof shipped, read(file))).toEqual([]);
  });

  it.each(['ide', 'cli'] as const)('%s uses PreToolUse, names the bin, has timeout 300 s and no flag', (format) => {
    const json = JSON.parse(read(shipped[format])) as { version: string; hooks: Hook[] };
    expect(json.version).toBe('v1');
    expect(json.hooks.length).toBeGreaterThan(0);
    for (const h of json.hooks) {
      expect(h['trigger']).toBe('PreToolUse');
      expect(String(h.action?.['command'])).toContain('ttt-guard');
      expect(String(h.action?.['command'])).not.toContain('--assume-sensitive');
      expect(h['timeout']).toBe(300);
    }
  });

  it('CLI agent snippet uses milliseconds and no flag', () => {
    const json = JSON.parse(read(shipped.cliAgent)) as { hooks: { preToolUse: Hook[] } };
    expect(FORMATS.cliAgent.unit).toBe('ms');
    for (const h of json.hooks.preToolUse) {
      expect(h['timeout_ms']).toBe(300_000);
      expect(String(h['command'])).toContain('ttt-guard');
      expect(String(h['command'])).not.toContain('--assume-sensitive');
    }
  });

  it('IDE and CLI v3 files are identical in content', () => {
    expect(JSON.parse(read(shipped.ide))).toEqual(JSON.parse(read(shipped.cli)));
  });

  it.each([
    ['bad JSON', () => '{nope', 'Kiro IDE hook file'],
    ['other trigger', () => read(shipped.ide).replace('PreToolUse', 'PostToolUse'), 'Kiro IDE hook file'],
    ['missing command', () => read(shipped.ide).replace('"command": "pnpm exec ttt-guard"', '"x": 1'), 'Kiro IDE hook file'],
    ['timeout 299', () => read(shipped.ide).replace('"timeout": 300', '"timeout": 299'), 'Kiro IDE hook file'],
    ['timeout 301', () => read(shipped.ide).replace('"timeout": 300', '"timeout": 301'), 'Kiro IDE hook file'],
    ['missing timeout', () => read(shipped.ide).replace(/,\s*"timeout": 300/, ''), 'Kiro IDE hook file'],
    ['sensitive flag', () => read(shipped.ide).replace('ttt-guard', 'ttt-guard --assume-sensitive'), 'Kiro IDE hook file'],
  ])('IDE negative: %s', (_n, make, label) => {
    const v = validateHookFile('ide', make());
    expect(v.length).toBeGreaterThan(0);
    expect(v.every((x) => x.message.includes(label))).toBe(true);
  });

  it('CLI agent negative: seconds instead of milliseconds', () => {
    const v = validateHookFile('cliAgent', read(shipped.cliAgent).replace('300000', '300'));
    expect(v.length).toBeGreaterThan(0);
    expect(v[0]?.message).toContain('Kiro CLI agent hook snippet');
  });
});

describe('shipped Crew hooks file', () => {
  it('has the placeholder and passes validateCrewHooks once rendered', () => {
    expect(read('hooks/crew-hooks.json')).toContain('{{GUARD_ROOT}}');
    expect(validateCrewHooks(crewText(), SAMPLE_ROOT)).toEqual([]);
    const win = 'C:\\Users\\Ana\\trick-or-trust';
    expect(validateCrewHooks(read('hooks/crew-hooks.json').replaceAll('{{GUARD_ROOT}}', win.replaceAll('\\', '/')), win)).toEqual([]);
  });

  it('has exact fields, PreToolUse, timeout 300, enabled and the flag on every hook', () => {
    const { hooks } = crewJson();
    expect(hooks.map((h) => h['matcher'])).toEqual(['execute_bash', 'fs_write', '*trick-or-trust*', 'fs_read', 'grep', 'glob']);
    for (const h of hooks) {
      expect(Object.keys(h).sort()).toEqual(['command', 'enabled', 'event', 'id', 'matcher', 'name', 'timeout']);
      expect(h['event']).toBe('PreToolUse');
      expect(h['timeout']).toBe(300);
      expect(h['enabled']).toBe(true);
      expect(String(h['command'])).toContain('packages/guard/dist/bin/guard.js');
      expect(String(h['command'])).toMatch(/ (?:--assume-sensitive|--check-paths=(?:fs_read|grep|glob))$/);
    }
  });

  it('commands pass the Crew shell deny list', () => {
    for (const h of crewJson().hooks) {
      const c = String(h['command']);
      expect(c).not.toMatch(/[&|;<>^%`]/);
      expect(c).not.toContain('$(');
      expect(c).not.toMatch(/^\s*[A-Za-z_][A-Za-z0-9_]*=/);
    }
  });

  it('unrendered placeholder fails validation', () => {
    expect(validateCrewHooks(read('hooks/crew-hooks.json'), SAMPLE_ROOT).length).toBeGreaterThan(0);
  });

  it.each([
    ['bad JSON', (_h: Record<string, unknown>[]) => undefined, true],
    ['other event', (h: Record<string, unknown>[]) => (h[0]!['event'] = 'PostToolUse'), false],
    ['missing command', (h: Record<string, unknown>[]) => delete h[0]!['command'], false],
    ['timeout 299', (h: Record<string, unknown>[]) => (h[0]!['timeout'] = 299), false],
    ['timeout 301', (h: Record<string, unknown>[]) => (h[0]!['timeout'] = 301), false],
    ['missing field', (h: Record<string, unknown>[]) => delete h[0]!['name'], false],
    ['missing flag', (h: Record<string, unknown>[]) => (h[0]!['command'] = String(h[0]!['command']).replace(/ --(?:assume-sensitive|check-paths=\w+)$/, '')), false],
  ])('negative: %s names the format', (_n, mutate, raw) => {
    const f = crewJson();
    const input = raw ? '{nope' : (mutate(f.hooks), f);
    const v = validateCrewHooks(input, SAMPLE_ROOT);
    expect(v.length).toBeGreaterThan(0);
    expect(v.every((x) => x.format === 'Kiro Crew hooks file' && x.message.includes('Kiro Crew hooks file'))).toBe(true);
  });

  it.each(['&', '|', ';', '<', '>', '^', '%', '`', '$(x)'])('rejects deny-list token %s', (tok) => {
    const f = crewJson();
    f.hooks[0]!['command'] = `${String(f.hooks[0]!['command'])} ${tok}`;
    expect(validateCrewHooks(f, SAMPLE_ROOT).length).toBeGreaterThan(0);
  });

  it('rejects a leading NAME=value', () => {
    const f = crewJson();
    f.hooks[0]!['command'] = `NAME=1 ${String(f.hooks[0]!['command'])}`;
    expect(validateCrewHooks(f, SAMPLE_ROOT).length).toBeGreaterThan(0);
  });
});

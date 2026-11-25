import { describe, expect, it } from 'vitest';
import { actionHash } from '../cooldown.js';
import { DEFAULT_POLICY } from '../policy/default.js';
import { actionKey, CWD_FIELDS, DESCRIPTIVE_FIELDS, isShellCall } from './action-key.js';

const P = DEFAULT_POLICY;
const sh = (input: unknown, name = 'executeBash'): string => actionHash(name, input);

describe('actionHash descriptive fields', () => {
  it.each(['explanation', 'Explanation', 'EXPLANATION', ...DESCRIPTIVE_FIELDS])('ignores %s', (field) => {
    expect(actionHash('grep', { query: 'x', [field]: 'a' })).toBe(actionHash('grep', { query: 'x', [field]: 'b' }));
    expect(actionHash('grep', { query: 'x', [field]: 'a' })).toBe(actionHash('grep', { query: 'x' }));
  });

  it('keeps nested values with a descriptive name', () => {
    expect(actionHash('tool', { a: { explanation: '1' } })).not.toBe(actionHash('tool', { a: { explanation: '2' } }));
  });

  it('is 64 lowercase hex characters', () => {
    expect(sh({ command: 'echo a' })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('shell detection', () => {
  it('detects shell by kind', () => {
    expect(isShellCall('executeBash', { command: 'ls' }, 'shell', P)).toBe(true);
  });

  it('detects shell by shape when tool_name is the command, with or without surrounding whitespace', () => {
    expect(isShellCall('echo hi', { command: 'echo hi' }, 'other', P)).toBe(true);
    expect(isShellCall('  echo hi ', { command: 'echo hi' }, 'other', P)).toBe(true);
    expect(isShellCall('echo hi', { command: ' echo hi  ' }, 'other', P)).toBe(true);
  });

  it('does not treat a command with another tool_name and a non-shell kind as shell', () => {
    expect(isShellCall('myTool', { command: 'echo hi' }, 'other', P)).toBe(false);
  });

  it('is not shell without a string command', () => {
    expect(isShellCall('executeBash', { command: 5 }, 'shell', P)).toBe(false);
    expect(isShellCall('executeBash', 'ls', 'shell', P)).toBe(false);
  });

  it('shell hash ignores tool_name and collapses whitespace', () => {
    expect(actionHash('executeBash', { command: 'echo  hola ' })).toBe(actionHash('bash', { command: 'echo hola' }));
    expect(actionHash('executeBash', { command: 'a\t\nb' })).toBe(actionHash('executeBash', { command: 'a b' }));
  });

  it('Crew-style calls hash the same across whitespace variations', () => {
    expect(actionHash('echo prueba negada', { command: 'echo prueba negada', explanation: 'x' })).toBe(
      actionHash('echo  prueba negada ', { command: ' echo  prueba negada', explanation: 'y' }),
    );
  });

  it('a non-shell tool with a command still hashes the tool name', () => {
    expect(actionHash('toolA', { command: 'x' })).not.toBe(actionHash('toolB', { command: 'x' }));
  });

  it('different commands differ', () => {
    expect(sh({ command: 'echo hola' })).not.toBe(sh({ command: 'echo adios' }));
  });

  it.each(CWD_FIELDS)('cwd spelling %s counts and differs by value', (field) => {
    expect(sh({ command: 'ls', [field]: '/a' })).not.toBe(sh({ command: 'ls', [field]: '/b' }));
    expect(sh({ command: 'ls', [field]: '/a' })).not.toBe(sh({ command: 'ls' }));
    expect(sh({ command: 'ls', [field]: ' /a ' })).toBe(sh({ command: 'ls', [field]: '/a' }));
  });

  it('actionKey for shell is { command, cwd } without the tool name', () => {
    expect(actionKey('executeBash', { command: ' ls  -la', cwd: ' /x ', explanation: 'e' }, 'shell', P)).toEqual({
      command: 'ls -la',
      cwd: '/x',
    });
  });

  it('malformed shell input falls back to the input and the tool name', () => {
    expect(actionHash('executeBash', { command: 5 })).not.toBe(actionHash('bash', { command: 5 }));
    expect(actionHash('executeBash', { command: 5 })).not.toBe(actionHash('executeBash', {}));
  });
});

describe('other tools', () => {
  it('fs_write hash varies with path, content and operation', () => {
    const base = { path: '/a', content: 'x', operation: 'create' };
    const h = actionHash('fs_write', base);
    expect(actionHash('fs_write', { ...base, path: '/b' })).not.toBe(h);
    expect(actionHash('fs_write', { ...base, content: 'y' })).not.toBe(h);
    expect(actionHash('fs_write', { ...base, operation: 'delete' })).not.toBe(h);
    expect(actionHash('fs_write', { ...base, summary: 'other text' })).toBe(h);
  });

  it('fs_read hash varies with path, offset and limit', () => {
    const h = actionHash('fs_read', { path: '/a', offset: 0, limit: 10 });
    expect(actionHash('fs_read', { path: '/b', offset: 0, limit: 10 })).not.toBe(h);
    expect(actionHash('fs_read', { path: '/a', offset: 10, limit: 10 })).not.toBe(h);
    expect(actionHash('fs_read', { path: '/a', offset: 0, limit: 20 })).not.toBe(h);
  });

  it('grep hash varies with the query and ignores key order', () => {
    expect(actionHash('grep', { query: 'x', explanation: 'a' })).toBe(actionHash('grep', { explanation: 'b', query: 'x' }));
    expect(actionHash('grep', { query: 'x' })).not.toBe(actionHash('grep', { query: 'y' }));
  });
});

import { describe, expect, it } from 'vitest';
import { actionHash, DENIALS_FILE, loadDenials, MAX_DENIALS_BYTES, recordDenial } from './cooldown.js';
import { createMemoryFs } from './testing/fs.js';

const STORE = '/store';
const FILE = `${STORE}/${DENIALS_FILE}`;
const NOW = 1_700_000_000_000;
const COOLDOWN = 600_000;
const hash = (n: number): string => n.toString(16).padStart(64, '0');

describe('actionHash', () => {
  it('is 64 lowercase hex characters', () => {
    expect(actionHash('Bash', { command: 'echo hola' })).toMatch(/^[0-9a-f]{64}$/);
  });

  it('ignores key order and differs by tool name or value', () => {
    expect(actionHash('Bash', { a: 1, b: { d: 1, c: 2 } })).toBe(actionHash('Bash', { b: { c: 2, d: 1 }, a: 1 }));
    expect(actionHash('Bash', { a: 1 })).not.toBe(actionHash('Sh', { a: 1 }));
    expect(actionHash('Bash', { a: 1 })).not.toBe(actionHash('Bash', { a: 2 }));
    expect(actionHash('Bash', { command: 'echo hola' })).not.toBe(actionHash('Bash', { command: 'echo adios' }));
  });

  it('collapses shell whitespace and ignores the shell tool name', () => {
    expect(actionHash('executeBash', { command: 'echo hola' })).toBe(actionHash('executeBash', { command: 'echo hola ' }));
    expect(actionHash('executeBash', { command: 'echo hola' })).toBe(actionHash('bash', { command: ' echo  hola' }));
    expect(actionHash('executeBash', { command: 'ls', cwd: '/a' })).not.toBe(actionHash('executeBash', { command: 'ls', cwd: '/b' }));
  });

  it('treats Crew-style calls (tool_name is the command) as the same action', () => {
    expect(actionHash('echo hola', { command: 'echo hola', explanation: 'a' })).toBe(
      actionHash(' echo  hola ', { command: 'echo  hola ', explanation: 'b' }),
    );
    expect(actionHash('echo hola', { command: 'echo hola' })).not.toBe(actionHash('echo adios', { command: 'echo adios' }));
  });

  it('ignores descriptive fields', () => {
    expect(actionHash('Bash', { a: 1, explanation: 'x' })).toBe(actionHash('Bash', { a: 1, explanation: 'y' }));
  });
});

describe('loadDenials', () => {
  it('returns [] when the file is missing', async () => {
    expect(await loadDenials(createMemoryFs(), STORE)).toEqual([]);
  });

  it('returns [] for a corrupt file', async () => {
    const fs = createMemoryFs();
    fs.seedFile(FILE, 'not json');
    expect(await loadDenials(fs, STORE)).toEqual([]);
  });

  it('returns [] for an oversized file, even when its content is valid', async () => {
    const fs = createMemoryFs();
    const pad = ' '.repeat(MAX_DENIALS_BYTES);
    fs.seedFile(FILE, `{"version":1,"entries":[{"h":"${hash(1)}","at":${NOW}}]}${pad}`);
    expect(await loadDenials(fs, STORE)).toEqual([]);
  });

  it('returns [] when the read fails', async () => {
    const fs = createMemoryFs();
    fs.seedFile(FILE, `{"version":1,"entries":[{"h":"${hash(1)}","at":${NOW}}]}`);
    fs.fail('readFile');
    expect(await loadDenials(fs, STORE)).toEqual([]);
  });
});

describe('recordDenial', () => {
  it('writes the record atomically with mode 0600', async () => {
    const fs = createMemoryFs();
    await recordDenial(fs, STORE, hash(1), NOW, COOLDOWN);
    expect(fs.calls['writeFileAtomic']).toBe(1);
    expect(fs.modeOf(FILE)).toBe(0o600);
    expect(await loadDenials(fs, STORE)).toEqual([{ h: hash(1), at: NOW }]);
  });

  it('creates the store folder with mode 0700 when it is missing', async () => {
    const fs = createMemoryFs();
    await recordDenial(fs, STORE, hash(1), NOW, COOLDOWN);
    expect(fs.modeOf(STORE)).toBe(0o700);
  });

  it('prunes expired entries and keeps active ones', async () => {
    const fs = createMemoryFs();
    fs.seedFile(
      FILE,
      JSON.stringify({ version: 1, entries: [{ h: hash(1), at: NOW - COOLDOWN }, { h: hash(2), at: NOW - 1000 }] }),
    );
    await recordDenial(fs, STORE, hash(3), NOW, COOLDOWN);
    expect((await loadDenials(fs, STORE)).map((r) => r.h)).toEqual([hash(2), hash(3)]);
  });

  it('replaces the entry of the same action instead of duplicating it', async () => {
    const fs = createMemoryFs();
    await recordDenial(fs, STORE, hash(1), NOW - 5000, COOLDOWN);
    await recordDenial(fs, STORE, hash(1), NOW, COOLDOWN);
    expect(await loadDenials(fs, STORE)).toEqual([{ h: hash(1), at: NOW }]);
  });

  it('starts over from a corrupt file', async () => {
    const fs = createMemoryFs();
    fs.seedFile(FILE, '}{');
    await recordDenial(fs, STORE, hash(1), NOW, COOLDOWN);
    expect(await loadDenials(fs, STORE)).toEqual([{ h: hash(1), at: NOW }]);
  });

  it.each(['mkdirp', 'writeFileAtomic', 'readFile'] as const)('does not throw when %s fails', async (method) => {
    const fs = createMemoryFs();
    fs.fail(method);
    await expect(recordDenial(fs, STORE, hash(1), NOW, COOLDOWN)).resolves.toBeUndefined();
  });
});

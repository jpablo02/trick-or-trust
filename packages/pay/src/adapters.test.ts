import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPayFs } from './adapters.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ttt-pay-fs-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('createPayFs (Node adapter)', () => {
  it('createExclusive creates the file once and then reports exists without touching it', async () => {
    const fs = createPayFs();
    const path = join(dir, 'lock');
    expect(await fs.createExclusive(path, 'first', 0o600)).toBe('created');
    expect(await fs.createExclusive(path, 'second', 0o600)).toBe('exists');
    expect(await readFile(path, 'utf8')).toBe('first');
  });

  it('only one of many concurrent createExclusive calls wins', async () => {
    const fs = createPayFs();
    const path = join(dir, 'race');
    const outcomes = await Promise.all(Array.from({ length: 20 }, (_, i) => fs.createExclusive(path, String(i), 0o600)));
    expect(outcomes.filter((o) => o === 'created')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'exists')).toHaveLength(19);
  });

  it('createExclusive rejects on an error other than EEXIST', async () => {
    const fs = createPayFs();
    await expect(fs.createExclusive(join(dir, 'missing-dir', 'lock'), 'x', 0o600)).rejects.toThrow();
  });

  it('remove deletes a file and accepts a file that is already gone', async () => {
    const fs = createPayFs();
    const path = join(dir, 'file');
    await writeFile(path, 'x');
    await fs.remove(path);
    expect(await fs.exists(path)).toBe(false);
    await expect(fs.remove(path)).resolves.toBeUndefined();
  });

  it('keeps the Guard file system operations', async () => {
    const fs = createPayFs();
    const path = join(dir, 'atomic.json');
    await fs.writeFileAtomic(path, '{"v":1}', 0o600);
    expect(await fs.readFile(path, 100)).toBe('{"v":1}');
    expect((await stat(path)).size).toBe(7);
    await expect(fs.readFile(path, 3)).rejects.toThrow();
    expect(fs.platform()).toBe(process.platform === 'win32' ? 'win32' : 'posix');
  });
});

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NetworkError } from '../deps.js';
import { createClock } from './clock.js';
import { createFs } from './fs.js';
import { createNetwork } from './network.js';
import { createStdin } from './process.js';
import { Readable } from 'node:stream';

describe('Fs adapter', () => {
  let dir = '';
  const fs = createFs();
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ttt-guard-fs-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes atomically, replaces content and leaves no temp file', async () => {
    const path = join(dir, 'a.json');
    await fs.writeFileAtomic(path, 'one', 0o600);
    await fs.writeFileAtomic(path, 'two', 0o600);
    expect(await readFile(path, 'utf8')).toBe('two');
    expect(await readdir(dir)).toEqual(['a.json']);
  });

  it('leaves no partial file when the write fails', async () => {
    const path = join(dir, 'missing-dir', 'x.json');
    await expect(fs.writeFileAtomic(path, 'x', 0o600)).rejects.toThrow();
    expect(await fs.exists(path)).toBe(false);
  });

  it('enforces the read limit', async () => {
    const path = join(dir, 'big.txt');
    await writeFile(path, 'abcdef');
    expect(await fs.readFile(path, 6)).toBe('abcdef');
    await expect(fs.readFile(path, 5)).rejects.toThrow();
  });

  it('appends, stats, creates directories and resolves symlinks', async () => {
    const log = join(dir, 'log.txt');
    await fs.appendFile(log, 'a\n', 0o600);
    await fs.appendFile(log, 'b\n', 0o600);
    expect(await fs.readFile(log, 100)).toBe('a\nb\n');
    expect((await fs.stat(log))?.size).toBe(4);
    expect(await fs.stat(join(dir, 'nope'))).toBeUndefined();
    await fs.mkdirp(join(dir, 'x', 'y'), 0o700);
    expect(await fs.isDirectory(join(dir, 'x', 'y'))).toBe(true);
    expect(await fs.isDirectory(log)).toBe(false);
    const link = join(dir, 'link');
    try {
      await symlink(join(dir, 'x'), link, 'junction');
    } catch {
      return; // symlinks not permitted here
    }
    expect(await fs.realpath(link)).toBe(await fs.realpath(join(dir, 'x')));
    expect(await fs.realpathNative(link)).toBe(await fs.realpathNative(join(dir, 'x')));
  });

  it('reports platform and homedir', () => {
    expect(['posix', 'win32']).toContain(fs.platform());
    expect(fs.homedir().length).toBeGreaterThan(0);
  });
});

describe('Network adapter', () => {
  let server: Server;
  let base = '';
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/slow') return; // never answers
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        res.writeHead(201, { 'x-test': 'yes' });
        res.end(`${req.method}:${body}`);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  it('returns status, body and lower-case headers', async () => {
    const res = await createNetwork().request({ method: 'POST', url: `${base}/x`, body: 'hi', timeoutMs: 2000 });
    expect(res).toMatchObject({ status: 201, body: 'POST:hi' });
    expect(res.headers['x-test']).toBe('yes');
  });

  it('maps a timeout to NetworkError(timeout)', async () => {
    const err = await createNetwork()
      .request({ method: 'GET', url: `${base}/slow`, timeoutMs: 50 })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect((err as NetworkError).kind).toBe('timeout');
  });

  it('maps a refused connection to NetworkError(connect)', async () => {
    const err = await createNetwork()
      .request({ method: 'GET', url: 'http://127.0.0.1:1/', timeoutMs: 2000 })
      .catch((e: unknown) => e);
    expect((err as NetworkError).kind).toBe('connect');
  });
});

describe('Clock and Stdin adapters', () => {
  it('sleep resolves, and rejects on abort', async () => {
    const clock = createClock();
    await clock.sleep(5);
    const abort = new AbortController();
    const pending = clock.sleep(10_000, abort.signal);
    abort.abort();
    await expect(pending).rejects.toThrow();
    expect(clock.now()).toBeGreaterThan(0);
  });

  it('yields stdin chunks as bytes', async () => {
    const out: number[] = [];
    for await (const c of createStdin(Readable.from([Buffer.from('ab')])).chunks()) out.push(...c);
    expect(out).toEqual([97, 98]);
  });
});

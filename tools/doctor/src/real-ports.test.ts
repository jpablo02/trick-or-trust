import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRealPorts } from './real-ports.js';

// Smoke tests for the real adapters. Local resources only; no external network.
// Validates: Requirements 10.7, 10.8, 10.9, 15.8

const ports = createRealPorts();

describe('real fs adapter', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'doctor-fs-'));
    await writeFile(join(dir, 'a.txt'), 'hello');
    await writeFile(join(dir, 'big.txt'), 'x'.repeat(100));
    await writeFile(join(dir, 'bad.bin'), Buffer.from([0xff, 0xfe, 0xfd]));
    await writeFile(join(dir, 'tail.txt'), 'abcdefghij');
    await mkdir(join(dir, 'sub'));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads text, and maps missing, too_large and not_utf8', async () => {
    expect(await ports.fs.readText(join(dir, 'a.txt'), 1000)).toEqual({ kind: 'ok', text: 'hello' });
    expect(await ports.fs.readText(join(dir, 'nope.txt'), 1000)).toEqual({ kind: 'missing' });
    expect(await ports.fs.readText(join(dir, 'big.txt'), 10)).toEqual({ kind: 'too_large' });
    expect(await ports.fs.readText(join(dir, 'bad.bin'), 1000)).toEqual({ kind: 'not_utf8' });
  });

  it('reads the tail with the truncated flag', async () => {
    expect(await ports.fs.readTail(join(dir, 'tail.txt'), 100)).toEqual({
      kind: 'ok',
      text: 'abcdefghij',
      truncated: false,
    });
    expect(await ports.fs.readTail(join(dir, 'tail.txt'), 4)).toEqual({
      kind: 'ok',
      text: 'ghij',
      truncated: true,
    });
    expect(await ports.fs.readTail(join(dir, 'nope.txt'), 4)).toEqual({ kind: 'missing' });
  });

  it('answers exists, isDirectory and mtimeMs', async () => {
    expect(await ports.fs.exists(join(dir, 'a.txt'))).toBe(true);
    expect(await ports.fs.exists(join(dir, 'nope.txt'))).toBe(false);
    expect(await ports.fs.isDirectory(join(dir, 'sub'))).toBe(true);
    expect(await ports.fs.isDirectory(join(dir, 'a.txt'))).toBe(false);
    expect(typeof (await ports.fs.mtimeMs(join(dir, 'a.txt')))).toBe('number');
    expect(await ports.fs.mtimeMs(join(dir, 'nope.txt'))).toBeUndefined();
  });

  it('reports platform and home directory', () => {
    expect(ports.fs.platform()).toBe(process.platform);
    expect(ports.fs.homedir().length).toBeGreaterThan(0);
  });
});

describe('real net adapter', () => {
  let server: Server;
  let base: string;
  const methods: string[] = [];
  const seenHeaders: Record<string, string | string[] | undefined>[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      methods.push(req.method ?? '');
      seenHeaders.push(req.headers);
      const url = req.url ?? '/';
      if (url === '/hang') return; // never answers
      if (url === '/redirect') {
        res.writeHead(302, { location: '/ok' });
        res.end();
        return;
      }
      if (url === '/missing') {
        res.writeHead(404);
        res.end('nope');
        return;
      }
      if (url === '/huge') {
        res.writeHead(200);
        res.end('y'.repeat(200 * 1024));
        return;
      }
      res.writeHead(200, { 'x-test': 'yes' });
      res.end('body-text');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('returns status and headers, without a body unless asked', async () => {
    const r = await ports.net.get(`${base}/ok`, { timeoutMs: 2000, readBody: false, headers: { 'x-probe': '1' } });
    expect(r.kind).toBe('response');
    if (r.kind !== 'response') return;
    expect(r.status).toBe(200);
    expect(r.headers.get('x-test')).toBe('yes');
    expect(r.body).toBeUndefined();
    expect(seenHeaders.at(-1)?.['x-probe']).toBe('1');
  });

  it('reads the body when asked and caps it', async () => {
    const r = await ports.net.get(`${base}/ok`, { timeoutMs: 2000, readBody: true });
    expect(r.kind === 'response' && r.body).toBe('body-text');
    const big = await ports.net.get(`${base}/huge`, { timeoutMs: 2000, readBody: true });
    expect(big.kind === 'response' && (big.body?.length ?? 0)).toBeLessThanOrEqual(64 * 1024);
  });

  it('maps non-2xx statuses and does not follow redirects', async () => {
    const nf = await ports.net.get(`${base}/missing`, { timeoutMs: 2000, readBody: false });
    expect(nf.kind === 'response' && nf.status).toBe(404);
    const rd = await ports.net.get(`${base}/redirect`, { timeoutMs: 2000, readBody: false });
    expect(rd.kind === 'response' && rd.status).toBe(302);
  });

  it('maps a stalled server to timeout', async () => {
    const r = await ports.net.get(`${base}/hang`, { timeoutMs: 150, readBody: false });
    expect(r).toEqual({ kind: 'timeout' });
  });

  it('maps a refused connection to error', async () => {
    const tmp = createServer();
    await new Promise<void>((r) => tmp.listen(0, '127.0.0.1', r));
    const port = (tmp.address() as AddressInfo).port;
    await new Promise<void>((r) => tmp.close(() => r()));
    const r = await ports.net.get(`http://127.0.0.1:${port}/`, { timeoutMs: 2000, readBody: false });
    expect(r).toEqual({ kind: 'error' });
  });

  it('only ever sends GET', async () => {
    await ports.net.get(`${base}/ok`, { timeoutMs: 2000, readBody: false });
    await ports.net.get(`${base}/ok`, { timeoutMs: 2000, readBody: true });
    expect(methods.length).toBeGreaterThan(0);
    expect(methods.every((m) => m === 'GET')).toBe(true);
  });
});

describe('real process adapter', () => {
  it('reports the current process as alive', async () => {
    expect(await ports.process.isAlive(process.pid)).toBe(true);
  });

  it('reports an unused pid as not alive', async () => {
    // Highest 32-bit pid is virtually never assigned.
    expect(await ports.process.isAlive(2 ** 22 + 12345)).not.toBe(true);
  });
});

describe('real clock and env adapters', () => {
  it('reads the clock and environment', () => {
    expect(Math.abs(ports.clock.now() - Date.now())).toBeLessThan(1000);
    expect(ports.env.get('TTT_DOCTOR_SURELY_UNSET_VARIABLE')).toBeUndefined();
    expect(ports.env.get('PATH') ?? ports.env.get('Path')).toBeDefined();
  });
});

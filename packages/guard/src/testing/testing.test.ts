import { describe, expect, it } from 'vitest';
import { NetworkError } from '../deps.js';
import {
  agentKey,
  attackerKey,
  createFakeDpapi,
  createFakeProcess,
  createFakeRunner,
  createFakeStdin,
  createFakeTty,
  createMemoryFs,
  createScriptedNetwork,
  createTestWorld,
  createVirtualClock,
  ExitSignal,
  ownerKey,
} from './index.js';

describe('virtual clock', () => {
  it('sleep advances the counter', async () => {
    const c = createVirtualClock(1000);
    await c.sleep(250);
    expect(c.now()).toBe(1250);
  });
  it('fires the earliest timer first', async () => {
    const c = createVirtualClock(0);
    const order: string[] = [];
    const long = c.sleep(288_000).then(() => order.push('long'));
    const short = c.sleep(1000).then(() => order.push('short'));
    await Promise.all([long, short]);
    expect(order).toEqual(['short', 'long']);
    expect(c.now()).toBe(288_000);
  });
  it('abort cancels the sleep without moving time', async () => {
    const c = createVirtualClock(0, false);
    const ac = new AbortController();
    const p = c.sleep(1000, ac.signal);
    ac.abort();
    await expect(p).rejects.toThrow('aborted');
    expect(c.pending()).toBe(0);
    expect(c.now()).toBe(0);
  });
  it('advance fires due timers only', async () => {
    const c = createVirtualClock(0, false);
    let fired = 0;
    void c.sleep(10).then(() => fired++);
    void c.sleep(100).then(() => fired++);
    await c.advance(50);
    expect(fired).toBe(1);
    expect(c.now()).toBe(50);
  });
});

describe('memory fs', () => {
  it('follows symbolic links and reports canonical paths', async () => {
    const fs = createMemoryFs();
    fs.seedFile('/real/a.txt', 'hi');
    fs.seedSymlink('/link', '/real');
    expect(await fs.realpath('/link/a.txt')).toBe('/real/a.txt');
    expect(await fs.readFile('/link/a.txt', 100)).toBe('hi');
  });
  it('detects symlink loops', async () => {
    const fs = createMemoryFs();
    fs.seedSymlink('/a', '/b');
    fs.seedSymlink('/b', '/a');
    await expect(fs.realpath('/a')).rejects.toMatchObject({ code: 'ELOOP' });
  });
  it('realpathNative expands symlinks, junctions and 8.3 aliases; realpath keeps the alias', async () => {
    const fs = createMemoryFs({ platform: 'win32' });
    fs.seedFile('C:\\Program Files\\App\\k.json', 'x');
    fs.seedShortName('C:\\PROGRA~1', 'C:\\Program Files');
    fs.seedJunction('C:\\J', 'C:\\Program Files\\App');
    fs.seedSymlink('C:\\S', 'C:\\J');
    expect(fs.platform()).toBe('win32');
    expect(await fs.realpathNative('C:\\PROGRA~1\\App\\k.json')).toBe('C:\\Program Files\\App\\k.json');
    expect(await fs.realpathNative('C:\\S\\k.json')).toBe('C:\\Program Files\\App\\k.json');
    expect(await fs.realpath('C:\\PROGRA~1\\App')).toBe('C:\\PROGRA~1\\App');
    await expect(fs.realpathNative('C:\\nope')).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('fake dpapi is reversible and fake runner records', async () => {
    const d = createFakeDpapi();
    const p = await d.protect('YWJj');
    expect(p.ok && (await d.unprotect(p.value))).toEqual({ ok: true, value: 'YWJj' });
    expect(await d.unprotect('zzz')).toEqual({ ok: false, code: 'dpapi_failed' });
    const r = createFakeRunner();
    expect(await r.run('x.exe', ['a'], { input: 'i', timeoutMs: 5 })).toEqual({ code: 0, stdout: '', timedOut: false });
    expect(r.calls).toEqual([{ file: 'x.exe', args: ['a'], input: 'i', timeoutMs: 5 }]);
  });
  it('handles drives and case on win32', async () => {
    const fs = createMemoryFs({ platform: 'win32', drives: ['C', 'D'] });
    fs.seedFile('D:\\Data\\File.txt', 'x');
    expect(await fs.realpath('d:/data/file.TXT')).toBe('D:\\Data\\File.txt');
    expect(await fs.exists('E:\\x')).toBe(false);
    expect(await fs.isDirectory('C:\\')).toBe(true);
  });
  it('stores modes, enforces maxBytes and appends', async () => {
    const fs = createMemoryFs();
    await fs.mkdirp('/d', 0o700);
    await fs.writeFileAtomic('/d/f', 'abc', 0o600);
    await fs.appendFile('/d/f', 'def', 0o600);
    expect(fs.modeOf('/d/f')).toBe(0o600);
    expect(fs.modeOf('/d')).toBe(0o700);
    expect((await fs.stat('/d/f'))?.size).toBe(6);
    await expect(fs.readFile('/d/f', 5)).rejects.toMatchObject({ code: 'EFBIG' });
    await expect(fs.writeFileAtomic('/nope/f', 'x', 0o600)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('fault switch fails one method only, optionally a limited number of times', async () => {
    const fs = createMemoryFs();
    fs.seedFile('/f', 'x');
    fs.fail('readFile', undefined, 1);
    await expect(fs.readFile('/f', 10)).rejects.toMatchObject({ code: 'EIO' });
    expect(await fs.readFile('/f', 10)).toBe('x');
    fs.fail('exists');
    await expect(fs.exists('/f')).rejects.toBeDefined();
    expect(await fs.isDirectory('/')).toBe(true);
    fs.clearFaults();
    expect(await fs.exists('/f')).toBe(true);
  });
});

describe('scripted network', () => {
  it('returns scripted statuses in order, repeating the last', async () => {
    const c = createVirtualClock(0);
    const n = createScriptedNetwork(c);
    n.script('https://r/x', [{ status: 204 }, { status: 200, body: 'ok' }]);
    const req = { method: 'GET', url: 'https://r/x', timeoutMs: 5000 } as const;
    expect((await n.request(req)).status).toBe(204);
    expect((await n.request(req)).body).toBe('ok');
    expect((await n.request(req)).status).toBe(200);
    expect(n.requests).toHaveLength(3);
  });
  it('drop timeout waits on the clock then rejects', async () => {
    const c = createVirtualClock(0);
    const n = createScriptedNetwork(c);
    n.script(/./, { drop: 'timeout' });
    await expect(n.request({ method: 'POST', url: 'https://r', timeoutMs: 5000 })).rejects.toBeInstanceOf(NetworkError);
    expect(c.now()).toBe(5000);
  });
  it('a delay longer than the timeout is a timeout; unmatched is connect', async () => {
    const c = createVirtualClock(0);
    const n = createScriptedNetwork(c);
    n.script('https://slow', { status: 200, delayMs: 9000 });
    await expect(n.request({ method: 'GET', url: 'https://slow', timeoutMs: 5000 })).rejects.toMatchObject({ kind: 'timeout' });
    await expect(n.request({ method: 'GET', url: 'https://other', timeoutMs: 5000 })).rejects.toMatchObject({ kind: 'connect' });
  });
});

describe('io fakes', () => {
  it('stdin yields chunks as bytes', async () => {
    const parts: string[] = [];
    for await (const b of createFakeStdin(['ab', new Uint8Array([99])]).chunks()) parts.push(Buffer.from(b).toString());
    expect(parts).toEqual(['ab', 'c']);
  });
  it('tty returns scripted lines, then EOF on abort', async () => {
    const t = createFakeTty({ lines: ['yes'] });
    const ac = new AbortController();
    expect(await t.readLine('? ', ac.signal)).toBe('yes');
    const p = t.readLine('? ', ac.signal);
    ac.abort();
    expect(await p).toBeUndefined();
    expect(t.prompts).toHaveLength(2);
  });
  it('process records output, exits by throwing and runs fatal handlers', () => {
    const p = createFakeProcess({ env: { A: '1' }, argv: ['--x'] });
    expect(p.env('A')).toBe('1');
    expect(p.argv()).toEqual(['--x']);
    let seen: unknown;
    p.onFatal((e) => (seen = e));
    p.triggerFatal('boom');
    expect(seen).toBe('boom');
    expect(() => p.exit(2)).toThrow(ExitSignal);
    expect(p.exits).toEqual([2]);
  });
});

describe('keys and world', () => {
  it('keys are cached and distinct', async () => {
    const [o, a, g] = await Promise.all([ownerKey(), attackerKey(), agentKey()]);
    expect(await ownerKey()).toBe(o);
    expect(new Set([o.did, a.did, g.did]).size).toBe(3);
    expect(o.did.startsWith('did:jwk:')).toBe(true);
    expect(await o.signer.sign('a.b')).toMatch(/^[A-Za-z0-9_-]{86}$/);
  });
  it('createTestWorld wires every dependency', () => {
    const w = createTestWorld();
    expect(w.deps.random(3)).toHaveLength(3);
    expect(w.deps.fs.platform()).toBe('posix');
  });
});

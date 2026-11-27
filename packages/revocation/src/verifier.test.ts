import { describe, expect, it } from 'vitest';
import {
  BASE_URL,
  CACHE_PATH,
  makePorts,
  memFs,
  newOwner,
  signList,
  tamper,
} from './verifier.fixture.js';
import { createRevocationVerifier } from './verifier.js';

const cfg = { baseUrl: BASE_URL, cachePath: CACHE_PATH, refreshMs: 15_000, fetchTimeoutMs: 50 };
const owner = newOwner();
const other = newOwner();

describe('createRevocationVerifier', () => {
  it('fetches, verifies, writes the cache (mode 0600) before returning, and serves it', async () => {
    const jws = await signList(owner, 1, ['b1']);
    const fs = memFs();
    const order: string[] = [];
    const port = fs.port.writeAtomic;
    fs.port.writeAtomic = async (p, t, m) => {
      await port(p, t, m);
      order.push('write');
    };
    const v = createRevocationVerifier(cfg, makePorts(fs, async () => ({ status: 200, body: jws })));
    const r = await v.get(owner.did);
    order.push('returned');
    expect(r.ok && r.value.version).toBe(1);
    expect(order).toEqual(['write', 'returned']);
    expect(fs.modes.get(CACHE_PATH)).toBe(0o600);
    expect(v.peek(owner.did)?.version).toBe(1);
  });

  it('reads the Registry answer {"jws": ...} and refuses other JSON bodies', async () => {
    const jws = await signList(owner, 1, ['b1']);
    const ok = createRevocationVerifier(cfg, makePorts(memFs(), async () => ({ status: 200, body: JSON.stringify({ jws }) })));
    const r = await ok.get(owner.did);
    expect(r.ok && r.value.version).toBe(1);
    for (const body of [JSON.stringify({ list: jws }), JSON.stringify([jws]), '{not json', JSON.stringify({ jws: 7 })]) {
      const bad = createRevocationVerifier(cfg, makePorts(memFs(), async () => ({ status: 200, body })));
      expect(await bad.get(owner.did)).toEqual({ ok: false, code: 'revocation_unavailable' });
    }
  });
  it('does not fetch again inside the refresh interval, and fetches after it', async () => {
    const jws = await signList(owner, 1, []);
    let calls = 0;
    let now = 1_000_000;
    const v = createRevocationVerifier(
      cfg,
      makePorts(memFs(), async () => (calls++, { status: 200, body: jws }), () => now),
    );
    await v.get(owner.did);
    now += 14_999;
    await v.get(owner.did);
    expect(calls).toBe(1);
    now += 1;
    await v.get(owner.did);
    expect(calls).toBe(2);
  });

  it('shares an in-flight fetch and runs at most 4 fetches at once', async () => {
    const owners = Array.from({ length: 8 }, () => newOwner());
    const jwsByDid = new Map(await Promise.all(owners.map(async (o) => [o.did, await signList(o, 1, [])] as const)));
    let active = 0;
    let peak = 0;
    let calls = 0;
    const v = createRevocationVerifier(
      { ...cfg, fetchTimeoutMs: 1000 },
      makePorts(memFs(), async (did) => {
        calls++;
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        return { status: 200, body: jwsByDid.get(did as never) as string };
      }),
    );
    const results = await Promise.all([
      ...owners.map((o) => v.get(o.did)),
      ...owners.map((o) => v.get(o.did)),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(calls).toBe(8);
    expect(peak).toBeLessThanOrEqual(4);
  });

  it('times out a slow host and aborts the request', async () => {
    let aborted = false;
    const v = createRevocationVerifier(
      cfg,
      makePorts(memFs(), (_did, signal) => {
        signal.addEventListener('abort', () => (aborted = true));
        return new Promise(() => undefined);
      }),
    );
    expect(await v.get(owner.did)).toEqual({ ok: false, code: 'revocation_unavailable' });
    expect(aborted).toBe(true);
  });

  it('discards a body over 128 KiB, a non-200, a bad signature and a list of another owner', async () => {
    const good = await signList(owner, 1, []);
    const foreign = await signList(other, 1, []);
    const bodies = ['x'.repeat(128 * 1024 + 1), tamper(good), foreign, ''];
    for (const body of bodies) {
      const fs = memFs();
      const v = createRevocationVerifier(cfg, makePorts(fs, async () => ({ status: 200, body })));
      expect((await v.get(owner.did)).ok).toBe(false);
      expect(fs.writes).toEqual([]);
    }
    const v = createRevocationVerifier(cfg, makePorts(memFs(), async () => ({ status: 500, body: good })));
    expect((await v.get(owner.did)).ok).toBe(false);
  });

  it('keeps the cached list when the host fails, answers older, or answers a bad list', async () => {
    const v2 = await signList(owner, 2, ['b2']);
    const v1 = await signList(owner, 1, []);
    const answers = [
      { status: 200, body: v2 },
      { status: 200, body: v1 },
      { status: 200, body: tamper(v2) },
      { status: 503, body: '' },
      undefined,
    ];
    let i = 0;
    let now = 0;
    const fs = memFs();
    const v = createRevocationVerifier(
      cfg,
      makePorts(fs, async () => answers[i++], () => (now += 20_000)),
    );
    for (let k = 0; k < answers.length; k++) {
      const r = await v.get(owner.did);
      expect(r.ok && r.value.version).toBe(2);
    }
    expect(fs.writes).toHaveLength(1);
  });

  it('reloads the cache after a restart and still refuses an older list', async () => {
    const v2 = await signList(owner, 2, ['b2']);
    const v1 = await signList(owner, 1, []);
    const fs = memFs();
    await createRevocationVerifier(cfg, makePorts(fs, async () => ({ status: 200, body: v2 }))).get(owner.did);
    const restarted = createRevocationVerifier(cfg, makePorts(fs, async () => ({ status: 200, body: v1 })));
    const r = await restarted.get(owner.did);
    expect(r.ok && r.value.version).toBe(2);
  });

  it('serves the cache when the host is down after a restart', async () => {
    const v1 = await signList(owner, 1, ['b1']);
    const fs = memFs();
    await createRevocationVerifier(cfg, makePorts(fs, async () => ({ status: 200, body: v1 }))).get(owner.did);
    const down = createRevocationVerifier(cfg, makePorts(fs, async () => undefined));
    const r = await down.get(owner.did);
    expect(r.ok && r.value.list.ids).toEqual(['b1']);
  });

  it('fails closed for every owner on a bad cache file and never replaces it', async () => {
    const good = await signList(owner, 1, []);
    const bad = [
      'not json',
      '',
      JSON.stringify({ v: 2, owners: {} }),
      JSON.stringify({ v: 1, owners: [] }),
      JSON.stringify({ v: 1, owners: { x: 5 } }),
      'x'.repeat(1024 * 1024 + 1),
      JSON.stringify({
        v: 1,
        owners: Object.fromEntries(Array.from({ length: 1001 }, (_, n) => [`did:jwk:${n}`, 'a'])),
      }),
    ];
    for (const content of bad) {
      const fs = memFs({ [CACHE_PATH]: content });
      const v = createRevocationVerifier(cfg, makePorts(fs, async () => ({ status: 200, body: good })));
      expect(await v.get(owner.did)).toEqual({ ok: false, code: 'revocation_unavailable' });
      expect(await v.get(other.did)).toEqual({ ok: false, code: 'revocation_unavailable' });
      expect(fs.writes).toEqual([]);
      expect(fs.files.get(CACHE_PATH)).toBe(content);
    }
    const unreadable = memFs();
    unreadable.failRead = true;
    const v = createRevocationVerifier(cfg, makePorts(unreadable, async () => ({ status: 200, body: good })));
    expect((await v.get(owner.did)).ok).toBe(false);
    expect(unreadable.writes).toEqual([]);
  });

  it('drops a cached entry that no longer verifies but keeps it on disk', async () => {
    const good = await signList(owner, 1, []);
    const broken = tamper(await signList(other, 1, []));
    const fs = memFs({
      [CACHE_PATH]: JSON.stringify({ v: 1, owners: { [owner.did]: good, [other.did]: broken } }),
    });
    const v = createRevocationVerifier(cfg, makePorts(fs, async () => undefined));
    expect((await v.get(owner.did)).ok).toBe(true);
    expect((await v.get(other.did)).ok).toBe(false);
    expect(fs.writes).toEqual([]);

    const v2 = await signList(owner, 2, ['b']);
    const v3 = createRevocationVerifier(cfg, makePorts(fs, async () => ({ status: 200, body: v2 })));
    await v3.get(owner.did);
    const written = JSON.parse(fs.files.get(CACHE_PATH) as string) as { owners: Record<string, string> };
    expect(written.owners[other.did]).toBe(broken);
    expect(written.owners[owner.did]).toBe(v2);
  });

  it('does not use a new list when the cache cannot be written', async () => {
    const jws = await signList(owner, 1, ['b1']);
    const fs = memFs();
    fs.failWrite = true;
    const v = createRevocationVerifier(cfg, makePorts(fs, async () => ({ status: 200, body: jws })));
    expect((await v.get(owner.did)).ok).toBe(false);
  });

  it('refuses a new owner when the cache holds maxOwners', async () => {
    const jws = await signList(owner, 1, []);
    const fs = memFs();
    const v = createRevocationVerifier(
      { ...cfg, maxOwners: 0 },
      makePorts(fs, async () => ({ status: 200, body: jws })),
    );
    expect((await v.get(owner.did)).ok).toBe(false);
    expect(fs.writes).toEqual([]);
  });

  it('rejects a DID that is not a did:jwk without fetching', async () => {
    let calls = 0;
    const v = createRevocationVerifier(cfg, makePorts(memFs(), async () => (calls++, undefined)));
    expect((await v.get('did:web:example.com')).ok).toBe(false);
    expect(calls).toBe(0);
  });
});

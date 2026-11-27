import { NetworkError, type Network } from '@trick-or-trust/guard';
import { signRevocationList } from '@trick-or-trust/seal';
import { beforeAll, describe, expect, it } from 'vitest';
import { runRevocationsSync } from './cli/revocations.js';
import { loadRevocationList } from './mandates.js';
import { readVerifiedCache, syncRevocations, type RevocationEdge } from './revocations.js';
import { NOW } from './testing/arbitraries.js';
import { createCommandWorld } from './testing/cli-world.js';
import { bindingFor, makeKey, type TestKey } from './testing/credentials.js';
import { createMemoryPayFs, createVirtualClock, type VirtualClock } from './testing/memory-fs.js';

const STORE = '/store';
const GUARD_FILE = '/guard/revoked.json';
const URL = 'https://registry.example';
const CACHE = `${STORE}/revocation-cache.json`;

let owner: TestKey;
let agent: TestKey;

beforeAll(async () => {
  [owner, agent] = await Promise.all([makeKey(), makeKey()]);
});

async function sign(version: number, ids: readonly string[], by: TestKey = owner): Promise<string> {
  const signed = await signRevocationList({ ownerKey: by.privateJwk, ownerDid: by.did, ids, version }, { clock: () => NOW });
  if (!signed.ok) throw new Error('sign failed');
  return signed.value.jws;
}

function netServing(body: string | undefined, seen: string[] = []): Network {
  return {
    async request(req) {
      seen.push(req.url);
      if (body === undefined) throw new NetworkError('connect');
      return { status: 200, body, headers: {} };
    },
  };
}

function edgeOf(net: Network, fs = createMemoryPayFs()): RevocationEdge & { fs: ReturnType<typeof createMemoryPayFs> } {
  return { fs, net, clock: { now: () => NOW } };
}

const setup = (...args: [] | [string | undefined]) => ({ baseUrl: URL, storeDir: STORE, revocationsPath: args.length === 0 ? GUARD_FILE : args[0], ownerDid: owner.did });

describe('syncRevocations', () => {
  it('fetches, caches, and writes the union into the Guard file', async () => {
    const seen: string[] = [];
    const edge = edgeOf(netServing(await sign(3, ['b', 'c']), seen));
    edge.fs.seed(GUARD_FILE, '{"v":1,"ids":["a"]}');
    const out = await syncRevocations(edge, setup());
    expect(out).toEqual({ ok: true, version: 3, ids: 2, guardFile: 'wrote' });
    expect(edge.fs.text(GUARD_FILE)).toBe('{"v":1,"ids":["a","b","c"]}');
    expect(edge.fs.files.has(CACHE)).toBe(true);
    expect(seen).toEqual([`${URL}/v1/revocations?did=${encodeURIComponent(owner.did)}`]);
    expect(await syncRevocations(edge, setup())).toMatchObject({ ok: true, guardFile: 'unchanged' });
  });

  it('keeps the cache and the Guard file when the host is down, and reads the cache offline', async () => {
    const edge = edgeOf(netServing(await sign(2, ['x'])));
    await syncRevocations(edge, setup());
    const down = { ...edge, net: netServing(undefined) };
    expect(await syncRevocations(down, setup())).toMatchObject({ ok: true, version: 2, ids: 1 });
    expect((await readVerifiedCache(down, STORE, owner.did))?.list.ids).toEqual(['x']);
  });

  it('is unavailable without a verified list, and rejects a list signed by another key', async () => {
    const stranger = await makeKey();
    expect(await syncRevocations(edgeOf(netServing(undefined)), setup())).toEqual({ ok: false, code: 'revocation_unavailable' });
    expect(await syncRevocations(edgeOf(netServing(await sign(1, ['z'], stranger))), setup())).toEqual({ ok: false, code: 'revocation_unavailable' });
    expect(await readVerifiedCache(edgeOf(netServing(undefined)), STORE, owner.did)).toBeUndefined();
  });

  it('never overwrites a Guard file that does not parse', async () => {
    const edge = edgeOf(netServing(await sign(1, ['x'])));
    edge.fs.seed(GUARD_FILE, 'not json');
    expect(await syncRevocations(edge, setup())).toMatchObject({ ok: true, guardFile: 'unparsable' });
    expect(edge.fs.text(GUARD_FILE)).toBe('not json');
  });

  it('only caches when TTT_GUARD_REVOCATIONS is not set', async () => {
    const edge = edgeOf(netServing(await sign(1, ['x'])));
    expect(await syncRevocations(edge, setup(undefined))).toEqual({ ok: true, version: 1, ids: 1, guardFile: 'unset' });
    expect(edge.fs.files.has(CACHE)).toBe(true);
  });

  it('fails closed on a cache file that is not valid, and never replaces it', async () => {
    const edge = edgeOf(netServing(await sign(1, ['x'])));
    edge.fs.seed(CACHE, 'garbage');
    expect(await syncRevocations(edge, setup())).toEqual({ ok: false, code: 'revocation_unavailable' });
    expect(edge.fs.text(CACHE)).toBe('garbage');
  });
});

describe('loadRevocationList with a verified list', () => {
  it('unions the Guard file with the verified cache, and keeps failing closed on a bad file', async () => {
    const fs = createMemoryPayFs();
    const edge = edgeOf(netServing(await sign(1, ['v1', 'v2'])), fs);
    await syncRevocations(edge, setup(undefined));
    const cached = await readVerifiedCache(edge, STORE, owner.did);
    fs.seed(GUARD_FILE, '{"v":1,"ids":["f1"]}');
    const union = await loadRevocationList(fs, GUARD_FILE, cached?.list);
    expect(union).toEqual({ ok: true, value: { ids: ['f1', 'v1', 'v2'] } });
    expect(await loadRevocationList(fs, undefined, cached?.list)).toEqual({ ok: true, value: { ids: ['v1', 'v2'] } });
    fs.seed(GUARD_FILE, 'bad');
    expect(await loadRevocationList(fs, GUARD_FILE, cached?.list)).toEqual({ ok: false, code: 'revocation_unreadable' });
  });
});

describe('ttt-pay revocations sync', () => {
  async function world(env: Record<string, string>, body: string | undefined) {
    const w = createCommandWorld({ env: { TTT_AGENT_STORE: STORE, ...env }, net: netServing(body), start: NOW });
    const base: VirtualClock = createVirtualClock(NOW);
    // A sleep with a signal is the binding check's timeout guard: it must never win the race.
    const clock: VirtualClock = { ...base, sleep: (ms, signal) => (signal === undefined ? base.sleep(ms) : new Promise<void>((_r, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))) };

    w.fs.seed(`${STORE}/agent-key.json`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }));
    const binding = await bindingFor(owner, agent.did, NOW);
    w.fs.seed(`${STORE}/binding.json`, JSON.stringify({ v: 1, credential: binding.credential }));
    return { ...w, deps: { ...w.deps, clock } };
  }

  it('prints only the version and the number of ids', async () => {
    const jws = await sign(7, ['a', 'b', 'c']);
    const w = await world({ TTT_REVOCATIONS_URL: URL, TTT_GUARD_REVOCATIONS: GUARD_FILE }, jws);
    expect(await runRevocationsSync(w.deps)).toBe(0);
    const text = w.collected.all();
    expect(text).toContain('version 7, 3 ids');
    expect(text).not.toContain(jws);
    expect(text).not.toContain(owner.did);
    expect(w.fs.text(GUARD_FILE)).toBe('{"v":1,"ids":["a","b","c"]}');
  });

  it('tells the Owner that the Guard sees no list while TTT_GUARD_REVOCATIONS is unset', async () => {
    const w = await world({ TTT_REVOCATIONS_URL: URL }, await sign(1, ['a']));
    expect(await runRevocationsSync(w.deps)).toBe(0);
    expect(w.collected.all()).toContain('TTT_GUARD_REVOCATIONS');
  });

  it('fails with a fixed line without the URL or without a verified list', async () => {
    const noUrl = await world({}, undefined);
    expect(await runRevocationsSync(noUrl.deps)).toBe(1);
    expect(noUrl.collected.all()).toContain('TTT_REVOCATIONS_URL is not set');
    const down = await world({ TTT_REVOCATIONS_URL: URL }, undefined);
    expect(await runRevocationsSync(down.deps)).toBe(1);
    expect(down.collected.all()).toContain('no verified revocation list');
  });
});

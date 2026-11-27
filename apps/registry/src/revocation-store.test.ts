import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signRevocationList } from '@trick-or-trust/seal';
import {
  DEFAULT_REVOCATION_LIMITS,
  openRevocationStore,
  revocationFileName,
} from './revocation-store.js';
import { createTestWallet, type TestWallet } from './test-wallet.js';

let a: TestWallet;
let b: TestWallet;
const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ttt-revocations-'));
  dirs.push(dir);
  return dir;
}

async function sign(owner: TestWallet, version: number): Promise<string> {
  const signed = await signRevocationList(
    { ownerKey: owner.privateJwk, ownerDid: owner.did, ids: [], version },
    { clock: () => 1_700_000_000_000 },
  );
  if (!signed.ok) throw new Error('test: could not sign list');
  return signed.value.jws;
}

beforeAll(async () => {
  a = await createTestWallet();
  b = await createTestWallet();
});
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe('revocation store', () => {
  it('names the file <sha256(did)>.jws and writes the text unchanged', async () => {
    const dir = await tempDir();
    const store = await openRevocationStore(dir);
    const jws = await sign(a, 1);
    expect(await store.put(a.did, jws)).toEqual({ kind: 'stored' });
    const path = join(dir, 'revocations', revocationFileName(a.did));
    expect(await readFile(path, 'utf8')).toBe(jws);
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('leaves a failing file untouched and does not serve it', async () => {
    const dir = await tempDir();
    const store = await openRevocationStore(dir);
    await store.put(a.did, await sign(a, 1));
    const path = join(dir, 'revocations', revocationFileName(a.did));
    await writeFile(path, 'not a jws');
    const reopened = await openRevocationStore(dir);
    expect(reopened.get(a.did)).toBeUndefined();
    expect(await readFile(path, 'utf8')).toBe('not a jws');
    expect(await reopened.put(a.did, await sign(a, 2))).toEqual({ kind: 'blocked' });
    expect(await readFile(path, 'utf8')).toBe('not a jws');
  });

  it('serves a list only from the file named after its own issuer', async () => {
    const dir = await tempDir();
    const store = await openRevocationStore(dir);
    const jwsB = await sign(b, 1);
    await store.put(b.did, jwsB);
    await writeFile(join(dir, 'revocations', revocationFileName(a.did)), jwsB);
    const reopened = await openRevocationStore(dir);
    expect(reopened.get(a.did)).toBeUndefined();
    expect(reopened.get(b.did)).toBe(jwsB);
  });

  it('rejects a list over the per-file cap and a new owner over the total cap', async () => {
    const dir = await tempDir();
    const jws = await sign(a, 1);
    const tiny = await openRevocationStore(dir, { ...DEFAULT_REVOCATION_LIMITS, maxFileBytes: jws.length - 1 });
    expect(await tiny.put(a.did, jws)).toEqual({ kind: 'invalid' });
    const dir2 = await tempDir();
    const small = await openRevocationStore(dir2, { ...DEFAULT_REVOCATION_LIMITS, maxTotalBytes: jws.length + 10 });
    expect(await small.put(a.did, jws)).toEqual({ kind: 'stored' });
    expect(await small.put(b.did, await sign(b, 1))).toEqual({ kind: 'full' });
    expect(small.get(a.did)).toBe(jws);
    expect((await readdir(join(dir2, 'revocations'))).length).toBe(1);
  });

  it('serialises concurrent puts of the same owner so versions only rise', async () => {
    const dir = await tempDir();
    const store = await openRevocationStore(dir);
    const lists = await Promise.all([1, 2, 3, 4].map((v) => sign(a, v)));
    await Promise.all(lists.map((l) => store.put(a.did, l)));
    expect(store.get(a.did)).toBe(lists[3]);
  });
});

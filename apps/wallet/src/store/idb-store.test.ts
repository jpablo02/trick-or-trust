import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdbKeyStore } from './idb-store.js';
import type { OwnerKeyRecord, PasskeyRecord, StoredPerson } from './types.js';

const owner = (n: number): OwnerKeyRecord => ({
  mode: 'prf',
  wrapped: new Uint8Array([n]),
  iv: new Uint8Array(12),
  publicJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
  did: 'did:jwk:abc',
  createdAt: n,
});
const passkey: PasskeyRecord = { credentialId: new Uint8Array([1]), rpId: 'localhost', mode: 'prf', prfSupported: true };
const person = (id: string, issuer: string): StoredPerson => ({ id, issuer, name: 'Ada', expiresAt: 10, token: 't' });
/** A record IndexedDB cannot clone, so the write throws DataCloneError. */
const unclonable = <T>(rec: T): T => ({ ...rec, bad: () => 1 }) as T;

let counter = 0;
let store: IdbKeyStore;
let name: string;

beforeEach(async () => {
  name = `test-db-${counter++}`;
  store = await IdbKeyStore.open(name);
});
afterEach(() => {
  vi.restoreAllMocks();
  try {
    store.close();
  } catch {
    // already closed
  }
});

describe('IdbKeyStore', () => {
  it('createOwnerIfAbsent stores owner and passkey, and never overwrites an existing owner', async () => {
    expect(await store.createOwnerIfAbsent(owner(1), passkey)).toBe('created');
    expect(await store.createOwnerIfAbsent(owner(2), { ...passkey, rpId: 'other' })).toBe('exists');
    expect((await store.getOwner())?.createdAt).toBe(1);
    expect((await store.getPasskey())?.rpId).toBe('localhost');
  });

  it('a failed createOwnerIfAbsent leaves no partial setup', async () => {
    await expect(store.createOwnerIfAbsent(owner(1), unclonable(passkey))).rejects.toThrow();
    expect(await store.getOwner()).toBeUndefined();
    expect(await store.getPasskey()).toBeUndefined();
    expect(await store.createOwnerIfAbsent(owner(2), passkey)).toBe('created');
  });

  it('replacePerson leaves exactly one credential per issuer', async () => {
    await store.replacePerson('a', person('1', 'a'));
    await store.replacePerson('a', person('2', 'a'));
    await store.replacePerson('b', person('3', 'b'));
    expect((await store.listPersons()).map((p) => p.id).sort()).toEqual(['2', '3']);
    expect((await store.getPerson('a'))?.id).toBe('2');
  });

  it('a failed replacePerson keeps the previous credential', async () => {
    await store.replacePerson('a', person('1', 'a'));
    await expect(store.replacePerson('a', unclonable(person('2', 'a')))).rejects.toThrow();
    expect((await store.listPersons()).map((p) => p.id)).toEqual(['1']);
  });

  it('a failed recordChallengeOutcome leaves the challenge pending and no activity', async () => {
    await store.putChallenge({ nonce: 'n', audience: 'a', purpose: 'p', expiresAt: 5, state: 'pending' });
    const entry = unclonable({ at: 3, kind: 'approved' as const, audience: 'a', purpose: 'p' });
    await expect(store.recordChallengeOutcome('n', 'approved', 3, entry)).rejects.toThrow();
    expect((await store.getChallenge('n'))?.state).toBe('pending');
    expect(await store.listActivity()).toEqual([]);
  });

  it('records a challenge outcome once', async () => {
    await store.putChallenge({ nonce: 'n', audience: 'a', purpose: 'p', expiresAt: 5, state: 'pending' });
    const entry = { at: 3, kind: 'approved' as const, audience: 'a', purpose: 'p' };
    expect(await store.recordChallengeOutcome('n', 'approved', 3, entry)).toBe('recorded');
    expect(await store.recordChallengeOutcome('n', 'denied', 4, { ...entry, kind: 'denied' })).toBe('not_pending');
    expect(await store.listActivity()).toEqual([entry]);
  });

  it('stores spent codes as a digest, never the code', async () => {
    expect(await store.markCodeSpent('secret-code', 1)).toBe('marked');
    expect(await store.markCodeSpent('secret-code', 2)).toBe('spent');
    expect(await store.isCodeSpent('secret-code')).toBe(true);
    const [rec] = await store.listIssuance();
    expect(rec?.code).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rec)).not.toContain('secret-code');
  });

  async function fill(): Promise<void> {
    await store.createOwnerIfAbsent(owner(1), passkey);
    await store.replacePerson('a', person('1', 'a'));
    await store.setHosts(['https://x.test']);
    await store.setRevocationListText('list');
    await store.markCodeSpent('c', 1);
    await store.putChallenge({ nonce: 'n', audience: 'a', purpose: 'p', expiresAt: 5, state: 'pending' });
    await store.recordChallengeOutcome('n', 'denied', 3, { at: 3, kind: 'denied', audience: 'a', purpose: 'p' });
  }

  it('keeps the signed list and published version apart from the list text, and deleteAll clears them', async () => {
    expect(await store.getSignedList()).toBeUndefined();
    expect(await store.getPublishedVersion()).toBeUndefined();
    await store.setRevocationListText('list');
    await store.setSignedList('a.b.c');
    await store.setPublishedVersion(3);
    expect(await store.getRevocationListText()).toBe('list');
    expect(await store.getSignedList()).toBe('a.b.c');
    expect(await store.getPublishedVersion()).toBe(3);
    await store.deleteAll();
    expect(await store.getRevocationListText()).toBeUndefined();
    expect(await store.getSignedList()).toBeUndefined();
    expect(await store.getPublishedVersion()).toBeUndefined();
  });

  it('deleteAll removes everything', async () => {
    await fill();
    await store.deleteAll();
    expect(await store.getOwner()).toBeUndefined();
    expect(await store.getPasskey()).toBeUndefined();
    expect(await store.listPersons()).toEqual([]);
    expect(await store.getHosts()).toEqual([]);
    expect(await store.getRevocationListText()).toBeUndefined();
    expect(await store.listIssuance()).toEqual([]);
    expect(await store.listActivity()).toEqual([]);
    expect(await store.getChallenge('n')).toBeUndefined();
  });

  it('deleteAll removes nothing when the removal fails', async () => {
    await fill();
    const original = IDBObjectStore.prototype.clear;
    let calls = 0;
    vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(function (this: IDBObjectStore) {
      if (++calls === 5) throw new Error('clear failed');
      return original.call(this);
    });
    await expect(store.deleteAll()).rejects.toThrow('clear failed');
    vi.restoreAllMocks();
    expect(await store.getOwner()).toBeDefined();
    expect(await store.getPasskey()).toBeDefined();
    expect((await store.listPersons()).length).toBe(1);
    expect(await store.getHosts()).toEqual(['https://x.test']);
    expect(await store.getRevocationListText()).toBe('list');
    expect(await store.listIssuance()).toHaveLength(1);
    expect(await store.listActivity()).toHaveLength(1);
    expect(await store.getChallenge('n')).toBeDefined();
  });

  it('read failures surface as errors, not empty results', async () => {
    await fill();
    store.close();
    await expect(store.getOwner()).rejects.toThrow();
    await expect(store.getPasskey()).rejects.toThrow();
    await expect(store.listPersons()).rejects.toThrow();
    await expect(store.getPerson('a')).rejects.toThrow();
    await expect(store.listBindings()).rejects.toThrow();
    await expect(store.listMandates()).rejects.toThrow();
    await expect(store.getRevocationListText()).rejects.toThrow();
    await expect(store.getChallenge('n')).rejects.toThrow();
    await expect(store.listActivity()).rejects.toThrow();
    await expect(store.getHosts()).rejects.toThrow();
    await expect(store.isCodeSpent('c')).rejects.toThrow();
    await expect(store.listIssuance()).rejects.toThrow();
  });

  it('a failing read rejects instead of returning an empty list', async () => {
    vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(() => {
      throw new Error('read failed');
    });
    await expect(store.listPersons()).rejects.toThrow('read failed');
    await expect(store.listActivity()).rejects.toThrow('read failed');
  });
});

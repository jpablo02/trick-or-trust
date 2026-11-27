import { describe, expect, it } from 'vitest';
import { MemoryKeyStore } from './memory-store.js';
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

describe('MemoryKeyStore', () => {
  it('createOwnerIfAbsent never overwrites an existing owner', async () => {
    const s = new MemoryKeyStore();
    expect(await s.createOwnerIfAbsent(owner(1), passkey)).toBe('created');
    expect(await s.createOwnerIfAbsent(owner(2), passkey)).toBe('exists');
    expect((await s.getOwner())?.createdAt).toBe(1);
  });

  it('replacePerson leaves exactly one credential per issuer', async () => {
    const s = new MemoryKeyStore();
    await s.replacePerson('a', person('1', 'a'));
    await s.replacePerson('a', person('2', 'a'));
    await s.replacePerson('b', person('3', 'b'));
    expect((await s.listPersons()).map((p) => p.id).sort()).toEqual(['2', '3']);
  });

  it('records a challenge outcome and activity together, once', async () => {
    const s = new MemoryKeyStore();
    await s.putChallenge({ nonce: 'n', audience: 'a', purpose: 'p', expiresAt: 5, state: 'pending' });
    const entry = { at: 3, kind: 'approved' as const, audience: 'a', purpose: 'p' };
    expect(await s.recordChallengeOutcome('n', 'approved', 3, entry)).toBe('recorded');
    expect(await s.recordChallengeOutcome('n', 'denied', 4, { ...entry, kind: 'denied' })).toBe('not_pending');
    expect((await s.getChallenge('n'))?.state).toBe('approved');
    expect(await s.listActivity()).toEqual([entry]);
  });

  it('stores spent codes as a digest, never the code', async () => {
    const s = new MemoryKeyStore();
    expect(await s.markCodeSpent('secret-code', 1)).toBe('marked');
    expect(await s.markCodeSpent('secret-code', 2)).toBe('spent');
    expect(await s.isCodeSpent('secret-code')).toBe(true);
    const [rec] = await s.listIssuance();
    expect(rec?.code).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rec)).not.toContain('secret-code');
  });

  it('keeps the signed list and published version apart from the list text, and deleteAll clears them', async () => {
    const s = new MemoryKeyStore();
    expect(await s.getSignedList()).toBeUndefined();
    expect(await s.getPublishedVersion()).toBeUndefined();
    await s.setRevocationListText('list');
    await s.setSignedList('a.b.c');
    await s.setPublishedVersion(3);
    expect(await s.getRevocationListText()).toBe('list');
    expect(await s.getSignedList()).toBe('a.b.c');
    expect(await s.getPublishedVersion()).toBe(3);
    await s.deleteAll();
    expect(await s.getSignedList()).toBeUndefined();
    expect(await s.getPublishedVersion()).toBeUndefined();
  });

  it('deleteAll removes everything', async () => {
    const s = new MemoryKeyStore();
    await s.createOwnerIfAbsent(owner(1), passkey);
    await s.replacePerson('a', person('1', 'a'));
    await s.setHosts(['https://x.test']);
    await s.setRevocationListText('list');
    await s.markCodeSpent('c', 1);
    await s.deleteAll();
    expect(await s.getOwner()).toBeUndefined();
    expect(await s.getPasskey()).toBeUndefined();
    expect(await s.listPersons()).toEqual([]);
    expect(await s.getHosts()).toEqual([]);
    expect(await s.getRevocationListText()).toBeUndefined();
    expect(await s.listIssuance()).toEqual([]);
  });
});

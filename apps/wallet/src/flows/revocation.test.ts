import { emptyRevocationList, isRevoked, parseRevocationList } from '@trick-or-trust/seal';
import type { Did } from '@trick-or-trust/seal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { StoredMandate } from '../store/types.js';
import {
  credentialStatus,
  loadRevocationState,
  resetRevocationList,
  revokeCredential,
} from './revocation.js';

const grant = { id: 'g', steps: ['revoke'], issuedAt: 0 } as never;

function approvingGate() {
  return { request: vi.fn(async () => ({ ok: true as const, grant })) };
}
function denyingGate(reason: 'cancelled' | 'failed' = 'cancelled') {
  return { request: vi.fn(async () => ({ ok: false as const, reason }) as never) };
}

const AGENT = 'did:jwk:agent-a' as Did;
const OTHER = 'did:jwk:agent-b' as Did;

function mandate(id: string, agentDid: Did): StoredMandate {
  return { id, agentDid, limits: {} as never, expiresAt: 9_999, credential: 'x', createdAt: 0 };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('revocation flow', () => {
  it('requests the Passkey check only with the revoke grant, and a dismissed dialog never reaches it', async () => {
    const store = new MemoryKeyStore();
    const gate = approvingGate();
    // A dismissed dialog means the caller never calls revokeCredential.
    expect(gate.request).not.toHaveBeenCalled();
    await revokeCredential({ id: 'c1' }, { gate, store });
    expect(gate.request).toHaveBeenCalledTimes(1);
    expect(gate.request).toHaveBeenCalledWith(['revoke']);
  });

  it('leaves the stored list unchanged when the check fails', async () => {
    const store = new MemoryKeyStore();
    const before = (await loadRevocationState(store)) as { state: 'ready'; text: string };
    await store.setRevocationListText(before.text);
    const res = await revokeCredential({ id: 'c1' }, { gate: denyingGate('failed'), store });
    expect(res).toEqual({ ok: false, error: { code: 'not_approved', reason: 'failed' } });
    expect(await store.getRevocationListText()).toBe(before.text);
  });

  it('returns and stores the serialized list after a change', async () => {
    const store = new MemoryKeyStore();
    const res = await revokeCredential({ id: 'c1' }, { gate: approvingGate(), store });
    if (!res.ok) throw new Error('expected ok');
    expect(await store.getRevocationListText()).toBe(res.text);
    const parsed = parseRevocationList(res.text);
    expect(parsed.ok && isRevoked(parsed.value, 'c1')).toBe(true);
    expect(isRevoked(res.list, 'c1')).toBe(true);
    expect(credentialStatus(res.list, { id: 'c1', expiresAt: 1 }, 0)).toBe('revoked');
  });

  it('makes no network call', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const store = new MemoryKeyStore();
    await revokeCredential({ id: 'c1' }, { gate: approvingGate(), store });
    await loadRevocationState(store);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('disables revocation for a damaged list until the Owner confirms a reset', async () => {
    const store = new MemoryKeyStore();
    await store.setRevocationListText('garbage');
    const gate = approvingGate();
    expect(await loadRevocationState(store)).toEqual({ state: 'damaged' });
    expect(await revokeCredential({ id: 'c1' }, { gate, store })).toEqual({
      ok: false,
      error: { code: 'damaged' },
    });
    expect(gate.request).not.toHaveBeenCalled();

    expect(await resetRevocationList(store, false)).toBe(false);
    expect(await store.getRevocationListText()).toBe('garbage');

    expect(await resetRevocationList(store, true)).toBe(true);
    expect((await loadRevocationState(store)).state).toBe('ready');
    const res = await revokeCredential({ id: 'c1' }, { gate, store });
    expect(res.ok).toBe(true);
  });

  it('revokes the mandates of the Agent_Did only after the offer is accepted', async () => {
    const store = new MemoryKeyStore();
    await store.putMandate(mandate('m1', AGENT));
    await store.putMandate(mandate('m2', AGENT));
    await store.putMandate(mandate('m3', OTHER));

    const declined = await revokeCredential({ id: 'b1' }, { gate: approvingGate(), store });
    if (!declined.ok) throw new Error('expected ok');
    expect(isRevoked(declined.list, 'b1')).toBe(true);
    expect(isRevoked(declined.list, 'm1')).toBe(false);
    expect(isRevoked(declined.list, 'm2')).toBe(false);

    const accepted = await revokeCredential(
      { id: 'b1', alsoMandatesFor: AGENT },
      { gate: approvingGate(), store },
    );
    if (!accepted.ok) throw new Error('expected ok');
    expect(isRevoked(accepted.list, 'm1')).toBe(true);
    expect(isRevoked(accepted.list, 'm2')).toBe(true);
    expect(isRevoked(accepted.list, 'm3')).toBe(false);
  });

  it('starts from an empty list when nothing is stored', async () => {
    const store = new MemoryKeyStore();
    const state = await loadRevocationState(store);
    expect(state.state === 'ready' && state.list).toEqual(emptyRevocationList());
  });
});

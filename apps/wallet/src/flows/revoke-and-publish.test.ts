import { describe, expect, it } from 'vitest';
import { parseRevocationList, verifyRevocationList } from '@trick-or-trust/seal';
import type { Did } from '@trick-or-trust/seal';
import { NOW, makeRig } from '../testing/publish-rig.js';
import type { Rig } from '../testing/publish-rig.js';
import { revokeCredential } from './revocation.js';
import { revokeAndPublish } from './revocation-triggers.js';

/** A stored binding the Owner can revoke. */
async function withBinding(rig: Rig, id: string): Promise<void> {
  await rig.store.putBinding({
    id,
    agentDid: 'did:jwk:agent' as Did,
    expiresAt: NOW + 1000,
    credential: 'x',
    createdAt: 0,
  });
}

async function localIds(rig: Rig): Promise<readonly string[]> {
  const parsed = parseRevocationList(await rig.store.getRevocationListText());
  if (!parsed.ok) throw new Error('bad local list');
  return parsed.value.ids;
}

describe('revoke, sign and publish with one Passkey check', () => {
  it('a revocation triggers exactly one Passkey check, covering both steps', async () => {
    const rig = await makeRig();
    await withBinding(rig, 'b1');
    const { result, publish } = await revokeAndPublish({ id: 'b1' }, rig.deps);
    expect(result.ok).toBe(true);
    expect(publish).toEqual({ ok: true, status: 'published', version: 1 });
    expect(rig.gateCalls).toEqual([['revoke', 'revocation-list']]);
    expect(await localIds(rig)).toContain('b1');
    expect(rig.puts).toHaveLength(1);
    const owner = rig.owner.did as Did;
    const signed = await verifyRevocationList({ jws: rig.puts[0]!.jws, expectedOwner: owner });
    expect(signed.ok && signed.value.list.ids).toEqual(['b1']);
  });

  it('the result never carries the grant', async () => {
    const rig = await makeRig();
    await withBinding(rig, 'b1');
    const { result } = await revokeAndPublish({ id: 'b1' }, rig.deps);
    expect(result.ok && 'grant' in result).toBe(false);
  });

  it('a failed publish still asks once and keeps the id in the local list', async () => {
    const rig = await makeRig();
    await withBinding(rig, 'b1');
    rig.behavior.put = 'throw';
    const { result, publish } = await revokeAndPublish({ id: 'b1' }, rig.deps);
    expect(result.ok).toBe(true);
    expect(publish).toMatchObject({ ok: false, status: 'not_published', stage: 'send', code: 'network' });
    expect(rig.gateCalls).toHaveLength(1);
    expect(await localIds(rig)).toContain('b1');
  });

  it('a declined check revokes nothing, signs nothing and is asked once', async () => {
    const rig = await makeRig();
    await withBinding(rig, 'b1');
    rig.behavior.gate = 'deny';
    const { result, publish } = await revokeAndPublish({ id: 'b1' }, rig.deps);
    expect(result).toEqual({ ok: false, error: { code: 'not_approved', reason: 'cancelled' } });
    expect(publish).toBeUndefined();
    expect(rig.gateCalls).toHaveLength(1);
    expect(rig.puts).toHaveLength(0);
    expect(await localIds(rig)).not.toContain('b1');
  });

  it('every grant is spent or released after the flow', async () => {
    const rig = await makeRig();
    await withBinding(rig, 'b1');
    const { gate } = rig.deps;
    const seen: Parameters<typeof rig.ledger.take>[0][] = [];
    rig.deps.gate = {
      request: async (steps) => {
        const r = await gate.request(steps);
        if (r.ok) seen.push(r.grant);
        return r;
      },
    };
    rig.behavior.put = 'status500';
    await revokeAndPublish({ id: 'b1' }, rig.deps);
    expect(seen).toHaveLength(1);
    expect(rig.ledger.take(seen[0]!, 'revoke', NOW).ok).toBe(false);
  });
});

describe('revokeCredential withListGrant (additive)', () => {
  it('asks for both steps once and returns the grant unspent', async () => {
    const rig = await makeRig();
    const res = await revokeCredential(
      { id: 'c1' },
      { gate: rig.deps.gate, store: rig.store, ledger: rig.ledger },
      { withListGrant: true },
    );
    if (!res.ok || res.grant === undefined) throw new Error('expected a grant');
    expect(rig.gateCalls).toEqual([['revoke', 'revocation-list']]);
    expect(rig.ledger.take(res.grant, 'revoke', NOW).ok).toBe(true);
    rig.ledger.release(res.grant);
  });

  it('without the option, it still asks for revoke only and returns no grant', async () => {
    const rig = await makeRig();
    const res = await revokeCredential({ id: 'c1' }, { gate: rig.deps.gate, store: rig.store, ledger: rig.ledger });
    expect(rig.gateCalls).toEqual([['revoke']]);
    expect(res.ok && res.grant).toBeUndefined();
  });
});
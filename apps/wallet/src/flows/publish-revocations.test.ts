import { verifyRevocationList } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { REGISTRY, makeRig, revokeLocally } from '../testing/publish-rig';
import { republishStored, signAndPublish } from './publish-revocations';

describe('signAndPublish', () => {
  it('asks one grant naming revoke and revocation-list, signs, stores and PUTs to the Registry', async () => {
    const rig = await makeRig();
    await revokeLocally(rig, 'binding-one');
    const out = await signAndPublish(rig.deps);
    expect(out).toEqual({ ok: true, status: 'published', version: 1 });
    expect(rig.gateCalls).toEqual([['revoke', 'revocation-list']]);
    expect(rig.puts).toHaveLength(1);
    expect(rig.puts[0]?.url).toBe(`${REGISTRY}/v1/revocations`);
    const verified = await verifyRevocationList({ jws: rig.puts[0]?.jws ?? '', expectedOwner: rig.owner.did });
    expect(verified.ok && verified.value.list.ids).toEqual(['binding-one']);
    expect(await rig.store.getPublishedVersion()).toBe(1);
    expect(await rig.store.getSignedList()).toBe(rig.puts[0]?.jws);
  });

  it('persists the version before the PUT', async () => {
    const rig = await makeRig();
    let seen: number | undefined;
    const inner = rig.deps.fetch;
    rig.deps.fetch = (async (...a: Parameters<typeof fetch>) => {
      seen = await rig.store.getPublishedVersion();
      return inner(...a);
    }) as typeof fetch;
    await signAndPublish(rig.deps);
    expect(seen).toBe(1);
  });

  it('keeps the id and reports a retry state when the PUT fails, then republishes without a new check', async () => {
    const rig = await makeRig();
    await revokeLocally(rig, 'mandate-one');
    rig.behavior.put = 'throw';
    const out = await signAndPublish(rig.deps);
    expect(out).toMatchObject({ ok: false, status: 'not_published', stage: 'send', code: 'network', version: 1 });
    expect(await rig.store.getRevocationListText()).toContain('mandate-one');
    rig.behavior.put = 'ok';
    const again = await republishStored(rig.deps);
    expect(again).toEqual({ ok: true, status: 'published', version: 1 });
    expect(rig.gateCalls).toHaveLength(1);
  });

  it('never reuses a version after a failed PUT', async () => {
    const rig = await makeRig();
    rig.behavior.put = 'status500';
    await signAndPublish(rig.deps);
    rig.behavior.put = 'ok';
    const out = await signAndPublish(rig.deps);
    expect(out).toEqual({ ok: true, status: 'published', version: 2 });
  });

  it('declined check or spent grant: nothing signed, nothing sent, version unchanged', async () => {
    const rig = await makeRig();
    await revokeLocally(rig, 'b1');
    rig.behavior.gate = 'deny';
    expect(await signAndPublish(rig.deps)).toMatchObject({ ok: false, stage: 'unlock', code: 'not_approved' });
    rig.behavior.gate = 'spent';
    expect(await signAndPublish(rig.deps)).toMatchObject({ ok: false, stage: 'sign', code: 'sign_failed' });
    expect(rig.puts).toHaveLength(0);
    expect(await rig.store.getPublishedVersion()).toBeUndefined();
  });

  it('makes no request when the Registry origin is not an allowed host', async () => {
    const rig = await makeRig();
    rig.deps.hosts = () => new Set(['https://other.example']);
    const out = await signAndPublish(rig.deps);
    expect(out).toMatchObject({ ok: false, stage: 'send', code: 'host_not_allowed' });
    expect(rig.puts).toHaveLength(0);
  });

  it('puts only binding and mandate ids in the signed list', async () => {
    const rig = await makeRig();
    await revokeLocally(rig, 'binding-one');
    // An id of something that is neither a binding nor a mandate stays local only.
    const { revokeId } = await import('./revocation');
    const { parseRevocationList, serializeRevocationList } = await import('@trick-or-trust/seal');
    const parsed = parseRevocationList(await rig.store.getRevocationListText());
    if (!parsed.ok) throw new Error('bad list');
    const next = revokeId(parsed.value, 'person-credential-id');
    if (!next.ok) throw new Error('bad id');
    await rig.store.setRevocationListText(serializeRevocationList(next.value));
    await signAndPublish(rig.deps);
    const verified = await verifyRevocationList({ jws: rig.puts[0]?.jws ?? '', expectedOwner: rig.owner.did });
    expect(verified.ok && verified.value.list.ids).toEqual(['binding-one']);
    expect(await rig.store.getRevocationListText()).toContain('person-credential-id');
  });

  it('does not publish a damaged local list', async () => {
    const rig = await makeRig();
    await rig.store.setRevocationListText('not json');
    expect(await signAndPublish(rig.deps)).toMatchObject({ ok: false, stage: 'load', code: 'damaged' });
    expect(rig.gateCalls).toHaveLength(0);
  });
});

import { describe, expect, it } from 'vitest';
import { parseRevocationList } from '@trick-or-trust/seal';
import { REGISTRY, makeRig, revokeLocally } from '../testing/publish-rig.js';
import type { Rig } from '../testing/publish-rig.js';
import { publishAfterRevocation, publishOnFirstMandate, syncOnOpen } from './revocation-triggers.js';
import { resetRevocationList } from './revocation.js';

/** Adds a GET answer to the rig fetch: `hostJws` undefined means 404, `'down'` throws. */
function withHost(rig: Rig, host: { jws: string | undefined | 'down' }): { gets: string[] } {
  const gets: string[] = [];
  const base = rig.deps.fetch;
  rig.deps.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'GET') {
      gets.push(String(input));
      if (host.jws === 'down') throw new TypeError('down');
      if (host.jws === undefined) return new Response('{}', { status: 404 });
      return new Response(JSON.stringify({ jws: host.jws }), { status: 200 });
    }
    return base(input, init);
  }) as typeof fetch;
  return { gets };
}

describe('revocation triggers', () => {
  it('publishes after a revocation', async () => {
    const rig = await makeRig();
    await revokeLocally(rig, 'b1');
    const out = await publishAfterRevocation(rig.deps);
    expect(out.ok).toBe(true);
    expect(rig.puts).toHaveLength(1);
  });

  it('first mandate with a grant: releases it and signs nothing when no list is due', async () => {
    const rig = await makeRig();
    await publishOnFirstMandate(rig.deps);
    const grant = rig.deps.ledger.mint(['mandate', 'revocation-list'], rig.deps.clock());
    expect(await publishOnFirstMandate(rig.deps, grant)).toBeUndefined();
    expect(rig.deps.ledger.take(grant, 'mandate', rig.deps.clock()).ok).toBe(false);
    expect(rig.puts).toHaveLength(1);
  });

  it('first mandate: signs and publishes an empty list once, then does nothing', async () => {
    const rig = await makeRig();
    const first = await publishOnFirstMandate(rig.deps);
    expect(first?.ok).toBe(true);
    expect(rig.puts).toHaveLength(1);
    expect(await publishOnFirstMandate(rig.deps)).toBeUndefined();
    expect(rig.puts).toHaveLength(1);
  });

  it('on open: re-sends the stored text, with no passkey check, when the host has none', async () => {
    const rig = await makeRig();
    await revokeLocally(rig, 'b1');
    await publishAfterRevocation(rig.deps);
    const stored = await rig.store.getSignedList();
    const gatesBefore = rig.gateCalls.length;
    const { gets } = withHost(rig, { jws: undefined });
    const out = await syncOnOpen(rig.deps);
    expect(out.status).toBe('republished');
    expect(gets[0]).toContain(`${REGISTRY}/v1/revocations?did=`);
    expect(rig.puts.at(-1)?.jws).toBe(stored);
    expect(rig.gateCalls).toHaveLength(gatesBefore);
  });

  it('on open: does nothing when the host is current or unreachable, or nothing was signed', async () => {
    const rig = await makeRig();
    expect((await syncOnOpen(rig.deps)).status).toBe('nothing_stored');
    await publishAfterRevocation(rig.deps);
    const stored = (await rig.store.getSignedList()) as string;
    const puts = rig.puts.length;
    withHost(rig, { jws: stored });
    expect((await syncOnOpen(rig.deps)).status).toBe('current');
    withHost(rig, { jws: 'down' });
    expect((await syncOnOpen(rig.deps)).status).toBe('unreachable');
    expect(rig.puts).toHaveLength(puts);
  });

  it('signs an older unsigned list at the next publish and loses no id', async () => {
    const rig = await makeRig();
    await revokeLocally(rig, 'b1');
    await revokeLocally(rig, 'b2');
    expect(await rig.store.getSignedList()).toBeUndefined();
    await publishAfterRevocation(rig.deps);
    const local = parseRevocationList(await rig.store.getRevocationListText());
    expect(local.ok && local.value.ids).toEqual(expect.arrayContaining(['b1', 'b2']));
    const payload = JSON.parse(Buffer.from((rig.puts[0]?.jws ?? '').split('.')[1] ?? '', 'base64url').toString()) as {
      ids: string[];
    };
    expect(payload.ids).toEqual(expect.arrayContaining(['b1', 'b2']));
  });

  it('a reset publishes nothing', async () => {
    const rig = await makeRig();
    await rig.store.setRevocationListText('not a list');
    expect(await resetRevocationList(rig.store, true)).toBe(true);
    expect(rig.puts).toHaveLength(0);
    expect(rig.gateCalls).toHaveLength(0);
  });
});

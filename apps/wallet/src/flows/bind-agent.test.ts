import { encodeBindPayload } from '@trick-or-trust/guard/wire';
import { jwkToDid } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import { describe, expect, it, vi } from 'vitest';
import { HostNotAllowedError } from '../hosts.js';
import { generateProtectedKey, ownerDidFromJwk } from '../key-protection.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { PasskeyRecord } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { deliverBinding, hasUnexpiredPerson, prepareBindOffer } from './bind-agent.js';
import type { BindOffer } from './bind-agent.js';

const NOW = 1_700_000_000_000;
const RELAY = 'https://relay.example';
const OFFER_ID = 'A'.repeat(43);

async function agentDid() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

async function setup(allow = true, withPerson = true, personExpiresAt = NOW + 86_400_000) {
  const store = new MemoryKeyStore();
  if (withPerson) {
    await store.replacePerson('https://registry.example', {
      id: 'p1',
      issuer: 'https://registry.example',
      name: 'Ada',
      expiresAt: personExpiresAt,
      token: 't',
    });
  }
  const key = await generateProtectedKey('policy');
  const did = ownerDidFromJwk(key.publicJwk);
  const passkey: PasskeyRecord = {
    credentialId: new Uint8Array([1]),
    rpId: 'wallet.test',
    mode: 'policy',
    prfSupported: false,
  };
  await store.createOwnerIfAbsent(
    { mode: 'policy', privateKey: key.privateKey, publicJwk: key.publicJwk, did, createdAt: NOW },
    passkey,
  );
  const ledger = new GrantLedger();
  const request = vi.fn(async (steps: Parameters<UnlockGate['request']>[0]) =>
    allow ? ({ ok: true, grant: ledger.mint(steps, NOW) } as const) : ({ ok: false, reason: 'cancelled' } as const),
  );
  const gate: UnlockGate = { mode: async () => 'policy', request };
  return { store, did, ledger, gate, request };
}

describe('prepareBindOffer', () => {
  const hosts = new Set([RELAY]);

  it('accepts a valid payload from an allowed host', async () => {
    const { did } = await setup();
    const agent = await agentDid();
    const payload = encodeBindPayload({ did: agent, relay: RELAY, id: OFFER_ID });
    expect(prepareBindOffer(payload, hosts, did, true)).toEqual({
      ok: true,
      value: { agentDid: agent, relayOrigin: RELAY, offerId: OFFER_ID, ownerDid: did, validityDays: 30 },
    });
  });

  it('rejects oversize, unparsable, incomplete and malformed-DID payloads as invalid_qr', async () => {
    const { did } = await setup();
    const agent = await agentDid();
    const good = encodeBindPayload({ did: agent, relay: RELAY, id: OFFER_ID });
    const bad = [
      'x'.repeat(4097),
      'hello',
      '',
      good.replace(/&id=[^&]*/, ''),
      encodeBindPayload({ did: 'did:jwk:nope', relay: RELAY, id: OFFER_ID }),
    ];
    for (const payload of bad) {
      expect(prepareBindOffer(payload, hosts, did, true)).toEqual({ ok: false, error: 'invalid_qr' });
    }
  });

  it('rejects a relay outside the allow-list', async () => {
    const { did } = await setup();
    const payload = encodeBindPayload({ did: await agentDid(), relay: 'https://evil.example', id: OFFER_ID });
    expect(prepareBindOffer(payload, hosts, did, true)).toEqual({ ok: false, error: 'host_not_allowed' });
  });

  it('rejects when the Wallet holds no person credential', async () => {
    const { did } = await setup();
    const payload = encodeBindPayload({ did: await agentDid(), relay: RELAY, id: OFFER_ID });
    expect(prepareBindOffer(payload, hosts, did, false)).toEqual({ ok: false, error: 'no_person' });
  });

  it('requires an Owner key and rejects the Owner own key', async () => {
    const { did } = await setup();
    const agent = await agentDid();
    expect(prepareBindOffer(encodeBindPayload({ did: agent, relay: RELAY, id: OFFER_ID }), hosts, undefined, true)).toEqual({
      ok: false,
      error: 'no_owner',
    });
    expect(prepareBindOffer(encodeBindPayload({ did, relay: RELAY, id: OFFER_ID }), hosts, did, true)).toEqual({
      ok: false,
      error: 'own_key',
    });
  });
});

describe('hasUnexpiredPerson', () => {
  it('counts only a person credential with expiresAt > now', async () => {
    const clock = () => NOW;
    expect(await hasUnexpiredPerson((await setup(true, false)).store, clock)).toBe(false);
    expect(await hasUnexpiredPerson((await setup(true, true, NOW - 1)).store, clock)).toBe(false);
    expect(await hasUnexpiredPerson((await setup(true, true, NOW)).store, clock)).toBe(false);
    expect(await hasUnexpiredPerson((await setup(true, true, NOW + 1)).store, clock)).toBe(true);
  });
});

describe('deliverBinding', () => {
  async function offerFor(did: BindOffer['ownerDid']): Promise<BindOffer> {
    return { agentDid: await agentDid(), relayOrigin: RELAY, offerId: OFFER_ID, ownerDid: did, validityDays: 30 };
  }

  it('posts the credential and records delivery only after 202', async () => {
    const s = await setup();
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    const recordDelivered = vi.fn();
    const r = await deliverBinding(await offerFor(s.did), {
      ...s,
      clock: () => NOW,
      fetch: fetchMock as unknown as typeof fetch,
      recordDelivered,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${RELAY}/v1/bindings/${OFFER_ID}/credential`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ credential: r.value.credential });
    expect(r.value.expiresAt).toBe(NOW + 30 * 86_400_000);
    expect(recordDelivered).toHaveBeenCalledWith(r.value);
  });

  it('returns no_person before any unlock, signing or fetch when there is no person credential', async () => {
    const s = await setup(true, false);
    const fetchMock = vi.fn();
    const r = await deliverBinding(await offerFor(s.did), {
      ...s,
      clock: () => NOW,
      fetch: fetchMock as unknown as typeof fetch,
    });
    expect(r).toEqual({ ok: false, error: { code: 'no_person' } });
    expect(s.request).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['only an expired person credential', NOW - 1],
    ['a person credential expiring exactly now', NOW],
  ])('%s -> no_person, no unlock, no signing, no fetch', async (_n, personExpiresAt) => {
    const s = await setup(true, true, personExpiresAt);
    const fetchMock = vi.fn();
    const r = await deliverBinding(await offerFor(s.did), {
      ...s,
      clock: () => NOW,
      fetch: fetchMock as unknown as typeof fetch,
    });
    expect(r).toEqual({ ok: false, error: { code: 'no_person' } });
    expect(s.request).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still binds when the person credential expires one millisecond from now', async () => {
    const s = await setup(true, true, NOW + 1);
    const r = await deliverBinding(await offerFor(s.did), {
      ...s,
      clock: () => NOW,
      fetch: (async () => new Response(null, { status: 202 })) as unknown as typeof fetch,
    });
    expect(r.ok).toBe(true);
  });

  it('does not contact the Relay when the unlock is cancelled', async () => {
    const s = await setup(false);
    const fetchMock = vi.fn();
    const recordDelivered = vi.fn();
    const r = await deliverBinding(await offerFor(s.did), {
      ...s,
      clock: () => NOW,
      fetch: fetchMock as unknown as typeof fetch,
      recordDelivered,
    });
    expect(r).toMatchObject({ ok: false, error: { code: 'not_signed' } });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recordDelivered).not.toHaveBeenCalled();
  });

  it('reports a rejecting Relay without recording delivery', async () => {
    const s = await setup();
    const recordDelivered = vi.fn();
    const r = await deliverBinding(await offerFor(s.did), {
      ...s,
      clock: () => NOW,
      fetch: (async () => new Response(null, { status: 409 })) as unknown as typeof fetch,
      recordDelivered,
    });
    expect(r).toEqual({ ok: false, error: { code: 'relay_rejected', status: 409 } });
    expect(recordDelivered).not.toHaveBeenCalled();
  });

  it('reports an unreachable Relay and a host refusal', async () => {
    const s = await setup();
    const recordDelivered = vi.fn();
    const unreachable = await deliverBinding(await offerFor(s.did), {
      ...s,
      clock: () => NOW,
      fetch: (async () => {
        throw new TypeError('network');
      }) as unknown as typeof fetch,
      recordDelivered,
    });
    expect(unreachable).toEqual({ ok: false, error: { code: 'relay_unreachable' } });
    const blocked = await deliverBinding(await offerFor(s.did), {
      ...s,
      clock: () => NOW,
      fetch: (async () => {
        throw new HostNotAllowedError(RELAY);
      }) as unknown as typeof fetch,
      recordDelivered,
    });
    expect(blocked).toEqual({ ok: false, error: { code: 'host_not_allowed' } });
    expect(recordDelivered).not.toHaveBeenCalled();
  });

  it('aborts a Relay that does not answer within the timeout', async () => {
    const s = await setup();
    const r = await deliverBinding(await offerFor(s.did), {
      ...s,
      clock: () => NOW,
      timeoutMs: 20,
      fetch: ((_url: string, init: RequestInit) =>
        new Promise((_res, rej) => {
          init.signal?.addEventListener('abort', () => rej(new Error('aborted')));
        })) as unknown as typeof fetch,
    });
    expect(r).toEqual({ ok: false, error: { code: 'relay_unreachable' } });
  });
});

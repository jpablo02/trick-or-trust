import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateProtectedKey, ownerDidFromJwk } from '../key-protection.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { PasskeyRecord } from '../store/types.js';
import { createUnlockGate } from './gate.js';
import { GrantLedger } from './grant-ledger.js';
import type { GrantSteps } from './grant-ledger.js';
import { WebAuthnError } from './webauthn-port.js';
import type { WebAuthnPort } from './webauthn-port.js';

const origin = 'https://wallet.test';
const rpId = 'wallet.test';
const credentialId = new Uint8Array([1, 2, 3]);
const prfOutput = new Uint8Array(32).fill(7);
const prfSalt = new Uint8Array(32).fill(1);
const hkdfSalt = new Uint8Array(32).fill(2);

type GetResult = Awaited<ReturnType<WebAuthnPort['get']>>;
type GetOpts = Parameters<WebAuthnPort['get']>[0];

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function goodAssertion(
  opts: GetOpts,
  over: { challenge?: Uint8Array; origin?: string; flags?: number; prfOutput?: Uint8Array } = {},
): Promise<GetResult> {
  const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rpId)));
  const authenticatorData = new Uint8Array(37);
  authenticatorData.set(rpHash);
  authenticatorData[32] = over.flags ?? 0x05;
  const clientDataJSON = new TextEncoder().encode(
    JSON.stringify({
      type: 'webauthn.get',
      challenge: b64url(over.challenge ?? opts.challenge),
      origin: over.origin ?? origin,
    }),
  );
  return {
    credentialId,
    clientDataJSON,
    authenticatorData,
    ...(over.prfOutput ? { prfOutput: over.prfOutput } : {}),
  };
}

function portWith(fn: (opts: GetOpts) => Promise<GetResult>): WebAuthnPort {
  return {
    async create() {
      throw new Error('unused');
    },
    get: fn,
  };
}

async function setup(mode: 'policy' | 'prf', port: WebAuthnPort, extra: { timeoutMs?: number; randomBytes?: (n: number) => Uint8Array } = {}) {
  const store = new MemoryKeyStore();
  if (mode === 'policy') {
    const gen = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const publicJwk = { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } as never;
    await store.createOwnerIfAbsent(
      { mode: 'policy', privateKey: gen.privateKey, publicJwk, did: 'did:jwk:x' as never, createdAt: 0 },
      { credentialId, rpId, mode: 'policy', prfSupported: false },
    );
  } else {
    const p = await generateProtectedKey('prf', prfOutput, hkdfSalt);
    const passkey: PasskeyRecord = { credentialId, rpId, mode: 'prf', prfSupported: true, prfSalt, hkdfSalt };
    await store.createOwnerIfAbsent(
      { mode: 'prf', wrapped: p.wrapped, iv: p.iv, publicJwk: p.publicJwk, did: ownerDidFromJwk(p.publicJwk), createdAt: 0 },
      passkey,
    );
  }
  const ledger = new GrantLedger();
  const gate = createUnlockGate({ port, store, ledger, clock: () => 1000, origin, ...extra });
  return { store, ledger, gate };
}

async function snapshot(store: MemoryKeyStore) {
  const owner = await store.getOwner();
  return JSON.stringify({
    owner: owner && { ...owner, privateKey: owner.mode === 'policy' ? 'key' : undefined },
    passkey: await store.getPasskey(),
    persons: await store.listPersons(),
    bindings: await store.listBindings(),
    mandates: await store.listMandates(),
    rev: await store.getRevocationListText(),
    activity: await store.listActivity(),
    hosts: await store.getHosts(),
    issuance: await store.listIssuance(),
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('UnlockGate grants', () => {
  it('a two-step grant needs one prompt only', async () => {
    const get = vi.fn((o: GetOpts) => goodAssertion(o));
    const { gate, ledger } = await setup('policy', portWith(get));
    const r = await gate.request(['challenge', 'mandate']);
    expect(r.ok).toBe(true);
    expect(get).toHaveBeenCalledTimes(1);
    if (r.ok) {
      expect(ledger.take(r.grant, 'challenge', 1000).ok).toBe(true);
      expect(ledger.take(r.grant, 'mandate', 1000).ok).toBe(true);
    }
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('accepts the first-mandate pair with one prompt', async () => {
    const get = vi.fn((o: GetOpts) => goodAssertion(o));
    const { gate, ledger } = await setup('policy', portWith(get));
    const r = await gate.request(['mandate', 'revocation-list']);
    expect(r.ok).toBe(true);
    expect(get).toHaveBeenCalledTimes(1);
    if (r.ok) {
      expect(ledger.take(r.grant, 'mandate', 1000).ok).toBe(true);
      expect(ledger.take(r.grant, 'revocation-list', 1000).ok).toBe(true);
    }
  });

  it.each([
    [['revocation-list', 'mandate']],
    [['mandate', 'challenge']],
    [['proof', 'binding']],
    [['challenge', 'mandate', 'proof']],
    [[]],
    [['bogus']],
  ])('rejects invalid combination %j without prompting', async (steps) => {
    const get = vi.fn((o: GetOpts) => goodAssertion(o));
    const { gate } = await setup('policy', portWith(get));
    expect(await gate.request(steps as never)).toEqual({ ok: false, reason: 'invalid_steps' });
    expect(get).not.toHaveBeenCalled();
  });
});

describe('UnlockGate mode selection (Req 16.10)', () => {
  it('PRF output present gives PRF_Mode: a key is attached to the grant', async () => {
    const { gate, ledger } = await setup('prf', portWith((o) => goodAssertion(o, { prfOutput })));
    expect(await gate.mode()).toBe('prf');
    const r = await gate.request(['binding']);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const t = ledger.take(r.grant, 'binding', 1000);
      expect(t.ok && t.key !== undefined).toBe(true);
      if (t.ok) expect(t.key?.extractable).toBe(false);
    }
  });

  it('PRF_Mode asks the authenticator for the PRF salt', async () => {
    const seen: GetOpts[] = [];
    const { gate } = await setup('prf', portWith((o) => (seen.push(o), goodAssertion(o, { prfOutput }))));
    await gate.request(['proof']);
    expect(seen[0]?.prfSalt).toEqual(prfSalt);
  });

  it('PRF output absent gives Policy_Mode: no key, no PRF salt requested', async () => {
    const seen: GetOpts[] = [];
    const { gate, ledger } = await setup('policy', portWith((o) => (seen.push(o), goodAssertion(o))));
    expect(await gate.mode()).toBe('policy');
    const r = await gate.request(['proof']);
    expect(r.ok).toBe(true);
    expect(seen[0]?.prfSalt).toBeUndefined();
    if (r.ok) {
      const t = ledger.take(r.grant, 'proof', 1000);
      expect(t.ok && t.key === undefined).toBe(true);
    }
  });
});

describe('UnlockGate denials leave the Key_Store unchanged', () => {
  const cases: Array<[string, 'policy' | 'prf', (o: GetOpts) => Promise<GetResult>, string]> = [
    ['cancel', 'policy', async () => { throw new WebAuthnError('cancelled'); }, 'cancelled'],
    ['port timeout', 'policy', async () => { throw new WebAuthnError('timeout'); }, 'timeout'],
    ['other port error', 'policy', async () => { throw new Error('boom'); }, 'verification_failed'],
    ['wrong challenge', 'policy', (o) => goodAssertion(o, { challenge: new Uint8Array(32) }), 'verification_failed'],
    ['wrong origin', 'policy', (o) => goodAssertion(o, { origin: 'https://evil.test' }), 'verification_failed'],
    ['user not verified', 'policy', (o) => goodAssertion(o, { flags: 0x01 }), 'verification_failed'],
    ['missing PRF output', 'prf', (o) => goodAssertion(o), 'prf_missing'],
    ['failed unwrap', 'prf', (o) => goodAssertion(o, { prfOutput: new Uint8Array(32).fill(9) }), 'unwrap_failed'],
  ];

  it.each(cases)('%s denies', async (_name, mode, fn, reason) => {
    const { gate, store, ledger } = await setup(mode, portWith(fn));
    const before = await snapshot(store);
    const r = await gate.request(['binding']);
    expect(r).toEqual({ ok: false, reason });
    expect(await snapshot(store)).toBe(before);
    expect(ledger).toBeInstanceOf(GrantLedger);
  });

  it('60 s timeout denies when the prompt never answers', async () => {
    vi.useFakeTimers();
    const { gate, store } = await setup('policy', portWith(() => new Promise<GetResult>(() => undefined)));
    const before = await snapshot(store);
    const p = gate.request(['proof']);
    await vi.advanceTimersByTimeAsync(59_999);
    let settled = false;
    void p.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ ok: false, reason: 'timeout' });
    expect(await snapshot(store)).toBe(before);
  });

  it('an answer that arrives after the timeout mints no grant', async () => {
    vi.useFakeTimers();
    let release: (r: GetResult) => void = () => undefined;
    let opts: GetOpts | undefined;
    const { gate, ledger } = await setup(
      'policy',
      portWith((o) => { opts = o; return new Promise<GetResult>((res) => { release = res; }); }),
    );
    const mint = vi.spyOn(ledger, 'mint');
    const p = gate.request(['proof']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await p).toEqual({ ok: false, reason: 'timeout' });
    release(await goodAssertion(opts as GetOpts));
    await vi.advanceTimersByTimeAsync(10);
    expect(mint).not.toHaveBeenCalled();
  });

  it('PRF_Mode revoke grant needs no PRF output and carries no key', async () => {
    const { gate, ledger } = await setup('prf', portWith((o) => goodAssertion(o)));
    const r = await gate.request(['revoke']);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const t = ledger.take(r.grant, 'revoke', 1000);
      expect(t.ok && t.key === undefined).toBe(true);
    }
  });
});

describe('UnlockGate challenges', () => {
  it('are unique and at least 32 bytes across prompts', async () => {
    const seen: Uint8Array[] = [];
    const { gate } = await setup('policy', portWith((o) => (seen.push(o.challenge), goodAssertion(o))));
    for (let i = 0; i < 25; i++) await gate.request(['proof']);
    expect(seen).toHaveLength(25);
    for (const c of seen) expect(c.length).toBeGreaterThanOrEqual(32);
    expect(new Set(seen.map(b64url)).size).toBe(25);
  });

  it('never reuses a challenge even if the random source repeats', async () => {
    const seen: string[] = [];
    let n = 0;
    const randomBytes = (len: number) => new Uint8Array(len).fill(n++ < 3 ? 5 : n);
    const { gate } = await setup('policy', portWith((o) => (seen.push(b64url(o.challenge)), goodAssertion(o))), { randomBytes });
    expect((await gate.request(['proof'])).ok).toBe(true);
    expect((await gate.request(['proof'])).ok).toBe(true);
    expect(new Set(seen).size).toBe(2);
  });

  it('denies and does not prompt when the random source is stuck or too short', async () => {
    const get = vi.fn((o: GetOpts) => goodAssertion(o));
    const stuck = await setup('policy', portWith(get), { randomBytes: (n) => new Uint8Array(n) });
    expect((await stuck.gate.request(['proof'])).ok).toBe(true);
    expect(await stuck.gate.request(['proof'])).toEqual({ ok: false, reason: 'verification_failed' });
    const short = await setup('policy', portWith(get), { randomBytes: () => new Uint8Array(16) });
    expect(await short.gate.request(['proof'] as GrantSteps)).toEqual({ ok: false, reason: 'verification_failed' });
    expect(get).toHaveBeenCalledTimes(1);
  });
});

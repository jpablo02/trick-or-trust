import { emptyRevocationList, serializeRevocationList } from '@trick-or-trust/seal';
import type { Did } from '@trick-or-trust/seal';
import { MemoryKeyStore } from '../store/memory-store.js';
import { generateTestKey } from './keys.js';
import type { TestKey } from './keys.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import type { GrantSteps } from '../unlock/grant-ledger.js';
import type { PublishDeps } from '../flows/publish-revocations.js';
import { revokeId } from '../flows/revocation.js';

export const REGISTRY = 'https://registry.example';
export const NOW = 1_700_000_000_000;

export interface Rig {
  deps: PublishDeps;
  store: MemoryKeyStore;
  owner: TestKey;
  ledger: GrantLedger;
  /** Every body sent to a fetch, in order. */
  puts: { url: string; jws: string }[];
  gateCalls: GrantSteps[];
  /** Set to change what the next calls do. */
  behavior: { gate: 'ok' | 'deny' | 'spent'; put: 'ok' | 'throw' | 'status500' | 'status409' };
}

export async function makeRig(owner?: TestKey): Promise<Rig> {
  const key = owner ?? (await generateTestKey());
  const store = new MemoryKeyStore();
  await store.createOwnerIfAbsent(
    { mode: 'policy', privateKey: key.privateKey, publicJwk: key.publicJwk, did: key.did as Did, createdAt: 0 },
    { credentialId: new Uint8Array([1]), rpId: 'wallet.example', mode: 'policy', prfSupported: false },
  );
  await store.setRevocationListText(serializeRevocationList(emptyRevocationList()));
  const ledger = new GrantLedger();
  const puts: Rig['puts'] = [];
  const gateCalls: GrantSteps[] = [];
  const behavior: Rig['behavior'] = { gate: 'ok', put: 'ok' };
  const clock = () => NOW;
  const deps: PublishDeps = {
    config: { registryOrigin: REGISTRY },
    hosts: () => new Set([REGISTRY]),
    ledger,
    store,
    clock,
    gate: {
      request: async (steps) => {
        gateCalls.push(steps);
        if (behavior.gate === 'deny') return { ok: false, reason: 'cancelled' };
        const grant = ledger.mint(steps, clock());
        if (behavior.gate === 'spent') ledger.release(grant);
        return { ok: true, grant };
      },
    },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as { jws: string };
      puts.push({ url, jws: body.jws });
      if (behavior.put === 'throw') throw new TypeError('network down');
      if (behavior.put === 'status500') return new Response('x', { status: 500 });
      if (behavior.put === 'status409') return new Response('{"stored":99}', { status: 409 });
      return new Response(null, { status: 204 });
    }) as typeof fetch,
  };
  return { deps, store, owner: key, ledger, puts, gateCalls, behavior };
}

/** Adds a binding with this id to the store and the id to the local revocation list. */
export async function revokeLocally(rig: Rig, id: string): Promise<void> {
  const text = await rig.store.getRevocationListText();
  const { parseRevocationList } = await import('@trick-or-trust/seal');
  const parsed = parseRevocationList(text);
  if (!parsed.ok) throw new Error('bad local list');
  const next = revokeId(parsed.value, id);
  if (!next.ok) throw new Error('bad id');
  await rig.store.putBinding({
    id,
    agentDid: 'did:jwk:agent' as Did,
    expiresAt: NOW + 1000,
    credential: 'x',
    createdAt: 0,
  });
  await rig.store.setRevocationListText(serializeRevocationList(next.value));
}

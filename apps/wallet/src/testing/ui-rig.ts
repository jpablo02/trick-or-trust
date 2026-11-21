import { expect } from 'vitest';
import type { AppServices } from '../app-context.js';
import { loadWalletConfig } from '../config.js';
import { runSetup } from '../flows/setup.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import { createUnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { createWebAuthnDouble, deterministicPrf, type WebAuthnDouble } from './webauthn-double.js';

/**
 * Under jsdom, `TextEncoder` returns Node `Uint8Array`s that fail the global `instanceof Uint8Array`
 * check of the Assertion_Check (two realms). Re-wrapping the assertion bytes in the global realm
 * keeps that check strict instead of weakening it.
 */
export function realmSafe(inner: WebAuthnDouble): WebAuthnDouble {
  const wrap = (b: Uint8Array): Uint8Array => new Uint8Array(b);
  const originalGet = inner.get.bind(inner);
  inner.get = async (opts) => {
    const r = await originalGet(opts);
    return { ...r, credentialId: wrap(r.credentialId), clientDataJSON: wrap(r.clientDataJSON), authenticatorData: wrap(r.authenticatorData) };
  };
  return inner;
}

export interface UiRig {
  services: AppServices;
  store: MemoryKeyStore;
  double: WebAuthnDouble;
}

/** Builds fresh services (own store, ledger and gate) for one jsdom UI test. No state is shared between rigs. */
export function makeUiRig(prf: boolean, label = 'ui-rig'): UiRig {
  const store = new MemoryKeyStore();
  const double = realmSafe(
    createWebAuthnDouble({
      origin: window.location.origin,
      rpId: window.location.hostname,
      ...(prf ? { prfOutput: deterministicPrf(label) } : {}),
    }),
  );
  const ledger = new GrantLedger();
  const clock = (): number => Date.now();
  const gate = createUnlockGate({ port: double, store, ledger, clock, origin: window.location.origin });
  const services: AppServices = {
    store,
    ledger,
    gate,
    port: double,
    clock,
    fetch: globalThis.fetch,
    config: loadWalletConfig({}),
    refreshHosts: async () => {},
  };
  return { services, store, double };
}

/** Runs the real setup flow on the rig and asserts that it succeeded. */
export async function setUpOwner(rig: UiRig): Promise<void> {
  const result = await runSetup({
    port: rig.double,
    store: rig.store,
    clock: rig.services.clock,
    origin: window.location.origin,
    rpId: window.location.hostname,
  });
  expect(result).toMatchObject({ ok: true });
}

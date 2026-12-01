import { createContext, useContext, useEffect, useMemo, useState, type JSX, type ReactNode } from 'react';
import { builtInHosts, loadWalletConfig, type ConfigResult } from './config.js';
import { createHostGuardedFetch } from './hosts.js';
import { IdbKeyStore } from './store/idb-store.js';
import type { KeyStore } from './store/types.js';
import { issuanceGate, type IssuanceGate } from './ui/gating.js';
import { errors, text } from './ui/messages.js';
import { useOnline } from './ui/useOnline.js';
import { createUnlockGate, type UnlockGate } from './unlock/gate.js';
import { GrantLedger } from './unlock/grant-ledger.js';
import { createBrowserWebAuthn } from './unlock/webauthn-browser.js';
import type { WebAuthnPort } from './unlock/webauthn-port.js';
import './ui/theme.css';

export const FETCH_TIMEOUT_MS = 30_000;

/** The real dependencies the flows need. */
export interface AppServices {
  store: KeyStore;
  ledger: GrantLedger;
  gate: UnlockGate;
  port: WebAuthnPort;
  /** Epoch milliseconds. */
  clock: () => number;
  /** Only reaches origins in the Owner's host list. */
  fetch: typeof fetch;
  config: ConfigResult;
  /** Reloads the host list from the store after a change in Settings. */
  refreshHosts: () => Promise<void>;
  /** The live allowed hosts, for the revocation list publisher. Absent in tests that do not publish. */
  hostList?: () => ReadonlySet<string>;
}

export interface AppValue {
  services: AppServices;
  online: boolean;
  /** Issuance availability: config and connectivity. Everything else stays enabled. */
  issuance: IssuanceGate;
}

/** Builds the real services: IndexedDB store, grant ledger, browser WebAuthn and host-guarded fetch. */
export async function createServices(env: Record<string, unknown>): Promise<AppServices> {
  const store = await IdbKeyStore.open();
  const config = loadWalletConfig(env);
  const hosts = new Set<string>();
  // The Registry and the demo hosts of this deployment are always allowed, from the first run (no store write).
  const builtIn = config.ok ? builtInHosts(config.value) : [];
  const refreshHosts = async (): Promise<void> => {
    const list = await store.getHosts();
    hosts.clear();
    for (const h of builtIn) hosts.add(h);
    for (const h of list) hosts.add(h);
  };
  await refreshHosts();

  const ledger = new GrantLedger();
  const clock = (): number => Date.now();
  const port = createBrowserWebAuthn({ rpName: text.appName });
  const gate = createUnlockGate({ port, store, ledger, clock, origin: window.location.origin });
  const guarded = createHostGuardedFetch(() => hosts, fetch.bind(globalThis), { timeoutMs: FETCH_TIMEOUT_MS });
  return { store, ledger, gate, port, clock, fetch: guarded, config, refreshHosts, hostList: () => hosts };
}

const AppContext = createContext<AppValue | undefined>(undefined);

export function useApp(): AppValue {
  const value = useContext(AppContext);
  if (value === undefined) throw new Error('useApp must be used inside AppProvider');
  return value;
}

/** Provides `AppValue` to the tree. Pass `services` to skip opening the real store (tests). */
export function AppProvider({
  services: given,
  env = import.meta.env as Record<string, unknown>,
  children,
}: {
  services?: AppServices;
  env?: Record<string, unknown>;
  children: ReactNode;
}): JSX.Element {
  const [services, setServices] = useState<AppServices | undefined>(given);
  const [failed, setFailed] = useState(false);
  const online = useOnline();

  // `env` is read once, at mount, and is not a dependency. The default `import.meta.env` is a new object on every
  // render in a production build, so depending on it rebuilt the services in an endless render loop.
  useEffect(() => {
    if (given !== undefined) {
      setServices(given);
      return undefined;
    }
    let live = true;
    createServices(env).then(
      (s) => {
        if (live) setServices(s);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [given]);

  const value = useMemo<AppValue | undefined>(
    () => (services === undefined ? undefined : { services, online, issuance: issuanceGate(services.config, online) }),
    [services, online],
  );

  if (failed) return <p role="alert">{errors.storage.unavailable}</p>;
  if (value === undefined) return <p role="status">{text.progress.working}</p>;
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

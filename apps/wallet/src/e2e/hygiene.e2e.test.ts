/**
 * Log hygiene (Requirement 3.3): after the nominal issuance in both modes, nothing the run
 * logged, requested or stored outside the Key_Store contains the Owner private key `d`, an
 * access token or the PRF output.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runIssuance } from '../flows/issuance.js';
import type { IssuanceDeps } from '../flows/issuance.js';
import { createRegistryHarness, createWalletEnv } from './harness.js';
import type { RegistryHarness, WalletEnv, WalletMode } from './harness.js';

const HKDF_INFO = new TextEncoder().encode('trick-or-trust/wallet/owner-key-wrap/v1');

const b64url = (b: Uint8Array): string => Buffer.from(b).toString('base64url');
const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

function forms(b: Uint8Array): string[] {
  return [b64url(b), b64(b), hex(b), JSON.stringify(Array.from(b)), Array.from(b).join(',')];
}

/** Recovers the Owner `d` (PRF_Mode only: Policy_Mode keys are non-extractable) from the wrapped record. */
async function recoverOwnerD(env: WalletEnv): Promise<string | undefined> {
  const owner = await env.store.getOwner();
  const passkey = await env.store.getPasskey();
  if (owner?.mode !== 'prf' || env.prfOutput === undefined || passkey?.hkdfSalt === undefined) return undefined;
  const material = await crypto.subtle.importKey('raw', new Uint8Array(env.prfOutput), 'HKDF', false, ['deriveKey']);
  const aes = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(passkey.hkdfSalt), info: HKDF_INFO },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const pkcs8 = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(owner.iv) },
    aes,
    new Uint8Array(owner.wrapped),
  );
  const key = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = await crypto.subtle.exportKey('jwk', key);
  if (typeof jwk.d !== 'string') throw new Error('hygiene: no d recovered');
  return jwk.d;
}

function browserStorage(): string[] {
  const out: string[] = [];
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    const s = (globalThis as Record<string, unknown>)[name] as Storage | undefined;
    if (s === undefined) continue;
    for (let i = 0; i < s.length; i += 1) {
      const k = s.key(i) ?? '';
      out.push(`${name}:${k}=${s.getItem(k) ?? ''}`);
    }
  }
  const doc = (globalThis as Record<string, unknown>).document as { cookie?: string } | undefined;
  if (doc?.cookie) out.push(`cookie:${doc.cookie}`);
  return out;
}

interface Run {
  readonly secrets: Map<string, string>;
  readonly haystack: string;
  readonly captured: { logs: number; urls: number };
}

async function nominalRun(mode: WalletMode, consoleLines: string[]): Promise<Run> {
  const h: RegistryHarness = await createRegistryHarness();
  const env = await createWalletEnv(h, mode);

  const tokens: string[] = [];
  const recordingFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await h.fetch(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/token')) {
      const body = (await res.clone().json()) as { access_token?: unknown; c_nonce?: unknown };
      if (typeof body.access_token === 'string') tokens.push(body.access_token);
    }
    return res;
  }) as typeof fetch;
  const deps: IssuanceDeps = { ...env.issuanceDeps, fetch: recordingFetch };

  const offer = await h.mintOffer();
  const result = await runIssuance(offer, deps, { confirmReplace: () => Promise.resolve(true) });
  expect(result.ok).toBe(true);
  h.assertNoExternalCalls();
  expect(tokens.length).toBeGreaterThan(0);

  const secrets = new Map<string, string>();
  tokens.forEach((t, i) => secrets.set(`${mode} access token #${i}`, t));
  const d = await recoverOwnerD(env);
  if (mode === 'prf') {
    expect(d).toBeDefined();
    secrets.set(`${mode} owner private key d`, d as string);
  }
  if (env.prfOutput !== undefined) {
    forms(env.prfOutput).forEach((f, i) => secrets.set(`${mode} PRF output (form ${i})`, f));
  }

  const haystack = [...consoleLines, ...h.logs, ...h.calls, ...browserStorage()].join('\n');
  return { secrets, haystack, captured: { logs: consoleLines.length + h.logs.length, urls: h.calls.length } };
}

describe('log hygiene (Requirement 3.3)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const mode of ['prf', 'policy'] as const) {
    it(`${mode} mode: no private key, access token or PRF output in logs, URLs or non-Key_Store storage`, async () => {
      const consoleLines: string[] = [];
      for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
        vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
          consoleLines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
        });
      }

      const run = await nominalRun(mode, consoleLines);

      // The capture is not vacuous: the Registry logged and the Wallet made requests.
      expect(run.captured.logs).toBeGreaterThan(0);
      expect(run.captured.urls).toBeGreaterThan(0);
      for (const [label, secret] of run.secrets) {
        expect(secret.length, label).toBeGreaterThan(8);
        expect(run.haystack.includes(secret), `${label} leaked`).toBe(false);
      }
    });
  }
});

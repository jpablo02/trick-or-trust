/**
 * Wallet settings checks (apps/wallet/.env.local), Requirement 5.
 * The DID derived from REGISTRY_KEY is compared in memory and never printed.
 */
import { jwkToDid } from '@trick-or-trust/seal';
import type { DoctorContext, EnvValues, FileRead } from '../check-context.js';
import { DEFAULTS, FILES } from '../defaults.js';
import { parseP256PrivateJwk } from '../formats.js';
import { detail, fix, safeName } from '../safe.js';
import type { Check, CheckOutcome } from '../types.js';

const REGISTRY_KEY_VAR = 'REGISTRY_KEY';
const PUBLIC_BASE_URL_VAR = 'PUBLIC_BASE_URL';
const WALLET_DID_VAR = 'VITE_REGISTRY_DID';
const WALLET_REGISTRY_ORIGIN_VAR = 'VITE_REGISTRY_ORIGIN';
const WALLET_DEMO_HOSTS_VAR = 'VITE_DEMO_HOSTS';

function splitList(value: string | undefined): readonly string[] {
  if (value === undefined) return [];
  return value
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e !== '');
}

function okValues(r: FileRead<EnvValues>): EnvValues | undefined {
  return r.kind === 'ok' ? r.value : undefined;
}

/** Derives the Registry_Did from the public part of REGISTRY_KEY; undefined when it cannot be read. */
async function deriveRegistryDid(ctx: DoctorContext): Promise<string | undefined> {
  const registry = okValues(await ctx.shared.registryEnv());
  const raw = registry?.[REGISTRY_KEY_VAR];
  if (raw === undefined || raw === '') return undefined;
  const jwk = parseP256PrivateJwk(raw);
  if (!jwk.ok) return undefined;
  const did = jwkToDid(jwk.publicPart);
  return did.ok ? did.value : undefined;
}

function originOf(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

const envExists: Check = {
  id: 'wallet.env-exists',
  name: 'Wallet settings file',
  severity: 'required',
  online: false,
  async run(ctx): Promise<CheckOutcome> {
    const r = await ctx.shared.walletEnv();
    if (r.kind === 'ok') return { status: 'ok', detail: detail.fixed('fileExists') };
    if (r.kind === 'missing') {
      return { status: 'fail', detail: detail.fixed('fileMissing'), fix: fix('copyWalletEnv') };
    }
    return { status: 'fail', detail: detail.fixed('unreadableFile'), fix: fix('copyWalletEnv') };
  },
};

const envIgnored: Check = {
  id: 'wallet.env-ignored',
  name: 'Wallet settings ignored by git',
  severity: 'required',
  online: false,
  async run(ctx): Promise<CheckOutcome> {
    const ignored = await ctx.ports.git.isIgnored(ctx.root, FILES.walletEnv);
    if (ignored === true) return { status: 'ok', detail: detail.fixed('ignored') };
    const fixLine = fix('ignoreFile', { name: safeName(FILES.walletEnv) });
    if (ignored === false) {
      return { status: 'fail', detail: detail.fixed('notIgnored'), fix: fixLine };
    }
    return { status: 'fail', detail: detail.fixed('ignoreUnknown'), fix: fixLine };
  },
};

const didMatches: Check = {
  id: 'wallet.did',
  name: 'Wallet issuer DID',
  severity: 'required',
  online: false,
  async run(ctx): Promise<CheckOutcome> {
    const expected = await deriveRegistryDid(ctx);
    if (expected === undefined) {
      return { status: 'fail', detail: detail.fixed('keyUnreadable'), fix: fix('fixKeyFirst') };
    }
    const wallet = okValues(await ctx.shared.walletEnv());
    const actual = wallet?.[WALLET_DID_VAR];
    if (actual === undefined || actual === '') {
      return { status: 'fail', detail: detail.fixed('didMissing'), fix: fix('walletDid') };
    }
    if (actual !== expected) {
      return { status: 'fail', detail: detail.fixed('didMismatch'), fix: fix('walletDid') };
    }
    return { status: 'ok', detail: detail.ok() };
  },
};

const registryOrigin: Check = {
  id: 'wallet.registry-origin',
  name: 'Wallet Registry origin',
  severity: 'required',
  online: false,
  async run(ctx): Promise<CheckOutcome> {
    const registry = okValues(await ctx.shared.registryEnv());
    const wallet = okValues(await ctx.shared.walletEnv());
    const expected = originOf(registry?.[PUBLIC_BASE_URL_VAR]);
    const actual = wallet?.[WALLET_REGISTRY_ORIGIN_VAR];
    if (expected === undefined || actual === undefined || actual !== expected) {
      return {
        status: 'fail',
        detail: detail.fixed('walletOriginMismatch'),
        fix: fix('walletRegistryOrigin'),
      };
    }
    return { status: 'ok', detail: detail.fixed('walletOriginOk') };
  },
};

const demoHosts: Check = {
  id: 'wallet.demo-hosts',
  name: 'Wallet demo hosts',
  severity: 'required',
  online: false,
  async run(ctx): Promise<CheckOutcome> {
    const wallet = okValues(await ctx.shared.walletEnv());
    const hosts = splitList(wallet?.[WALLET_DEMO_HOSTS_VAR]);
    if (!hosts.includes(DEFAULTS.relayOrigin)) {
      return { status: 'fail', detail: detail.fixed('demoHostsMissing'), fix: fix('walletDemoHosts') };
    }
    return { status: 'ok', detail: detail.fixed('originsOk') };
  },
};

export const walletChecks: readonly Check[] = [
  envExists,
  envIgnored,
  didMatches,
  registryOrigin,
  demoHosts,
];

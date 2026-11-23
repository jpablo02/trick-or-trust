/**
 * Registry settings checks (`apps/registry/.env`). Requirement 4.
 * Secret values are never printed: only fixed messages, `OK` or a length.
 */
import type { DoctorContext, EnvValues } from '../check-context.js';
import { DEFAULTS, FILES } from '../defaults.js';
import {
  isGithubClientId,
  isGithubClientSecret,
  parseOrigin,
  parseP256PrivateJwk,
} from '../formats.js';
import { detail, fix, safeName } from '../safe.js';
import type { Check, CheckOutcome } from '../types.js';

type EnvLookup = { readonly kind: 'values'; readonly values: EnvValues } | { readonly kind: 'blocked' };

async function lookup(ctx: DoctorContext): Promise<EnvLookup> {
  const read = await ctx.shared.registryEnv();
  return read.kind === 'ok' ? { kind: 'values', values: read.value } : { kind: 'blocked' };
}

/** A required Check that cannot read the settings file fails (fail closed). */
const blocked: CheckOutcome = {
  status: 'fail',
  detail: detail.fixed('fixFileFirst'),
  fix: fix('fixFileFirst'),
};

function fail(message: Parameters<typeof detail.fixed>[0], fixId: Parameters<typeof fix>[0]): CheckOutcome {
  return { status: 'fail', detail: detail.fixed(message), fix: fix(fixId) };
}

const envExists: Check = {
  id: 'registry.env-exists',
  name: 'Registry .env exists',
  severity: 'required',
  online: false,
  async run(ctx) {
    const read = await ctx.shared.registryEnv();
    if (read.kind === 'ok') return { status: 'ok', detail: detail.fixed('fileExists') };
    if (read.kind === 'missing') return fail('fileMissing', 'copyRegistryEnv');
    return fail('unreadableFile', 'copyRegistryEnv');
  },
};

const envIgnored: Check = {
  id: 'registry.env-ignored',
  name: 'Registry .env is ignored by git',
  severity: 'required',
  online: false,
  async run(ctx) {
    const ignored = await ctx.ports.git.isIgnored(ctx.root, FILES.registryEnv);
    if (ignored === true) return { status: 'ok', detail: detail.fixed('ignored') };
    const fixLine = fix('ignoreFile', { name: safeName(FILES.registryEnv) });
    if (ignored === false) {
      return { status: 'fail', detail: detail.fixed('notIgnored'), fix: fixLine };
    }
    // git cannot confirm: fail closed
    return { status: 'fail', detail: detail.fixed('ignoreUnknown'), fix: fixLine };
  },
};

const key: Check = {
  id: 'registry.key',
  name: 'REGISTRY_KEY',
  severity: 'required',
  online: false,
  async run(ctx) {
    const env = await lookup(ctx);
    if (env.kind === 'blocked') return blocked;
    const raw = env.values.REGISTRY_KEY;
    if (raw === undefined || raw === '') return fail('keyUnreadable', 'registryKey');
    if (!parseP256PrivateJwk(raw).ok) return fail('badKeyFormat', 'registryKey');
    return { status: 'ok', detail: detail.format('p256PrivateJwk') };
  },
};

const githubId: Check = {
  id: 'registry.github-id',
  name: 'GITHUB_CLIENT_ID',
  severity: 'required',
  online: false,
  async run(ctx) {
    const env = await lookup(ctx);
    if (env.kind === 'blocked') return blocked;
    const v = env.values.GITHUB_CLIENT_ID;
    if (v === undefined || v === '') return fail('githubIdMissing', 'githubId');
    if (!isGithubClientId(v)) return fail('githubIdBad', 'githubId');
    return { status: 'ok', detail: detail.format('githubClientId') };
  },
};

const githubSecret: Check = {
  id: 'registry.github-secret',
  name: 'GITHUB_CLIENT_SECRET',
  severity: 'required',
  online: false,
  async run(ctx) {
    const env = await lookup(ctx);
    if (env.kind === 'blocked') return blocked;
    const v = env.values.GITHUB_CLIENT_SECRET;
    if (v === undefined || v === '') return fail('githubSecretMissing', 'githubSecret');
    if (!isGithubClientSecret(v)) return fail('githubSecretBad', 'githubSecret');
    return { status: 'ok', detail: detail.length(v.length) };
  },
};

const baseUrl: Check = {
  id: 'registry.base-url',
  name: 'PUBLIC_BASE_URL',
  severity: 'required',
  online: false,
  async run(ctx) {
    const env = await lookup(ctx);
    if (env.kind === 'blocked') return blocked;
    const v = env.values.PUBLIC_BASE_URL;
    if (v === undefined || !parseOrigin(v)) return fail('baseUrlBad', 'baseUrl');
    return { status: 'ok', detail: detail.format('origin') };
  },
};

const origins: Check = {
  id: 'registry.origins',
  name: 'REGISTRY_ALLOWED_ORIGINS',
  severity: 'required',
  online: false,
  async run(ctx) {
    const env = await lookup(ctx);
    if (env.kind === 'blocked') return blocked;
    const v = env.values.REGISTRY_ALLOWED_ORIGINS;
    const list = v === undefined ? [] : v.split(',').map((e) => e.trim());
    if (!list.includes(DEFAULTS.walletOrigin)) {
      return fail('registryOriginsMissing', 'registryOrigins');
    }
    return { status: 'ok', detail: detail.fixed('originsOk') };
  },
};

export const registryChecks: readonly Check[] = [
  envExists,
  envIgnored,
  key,
  githubId,
  githubSecret,
  baseUrl,
  origins,
];

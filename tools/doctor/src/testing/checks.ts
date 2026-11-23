// Test helpers for Check unit tests: a Windows-style checkout on fake ports.
import path from 'node:path';
import { jwkToDid } from '@trick-or-trust/seal';
import { createCheckContext, type DoctorContext } from '../check-context.js';
import { parseP256PrivateJwk } from '../formats.js';
import type { ReadResult } from '../ports.js';
import type { FakeGitOptions, FakePorts } from './fakes.js';
import { createFakeEnv, createFakePorts } from './fakes.js';
import { fakePrivateJwkText } from './secrets.js';

export const ROOT = 'C:\\repo';
export const HOME = 'C:\\Users\\fake';

export const registryEnvPath = path.win32.join(ROOT, 'apps/registry/.env');
export const walletEnvPath = path.win32.join(ROOT, 'apps/wallet/.env.local');
export const relayEnvPath = path.win32.join(ROOT, 'apps/relay/.env');
export const guardEnvPath = path.win32.join(HOME, '.trick-or-trust', 'guard.env');

export interface Setup {
  readonly files?: Readonly<Record<string, string | ReadResult>>;
  readonly dirs?: readonly string[];
  readonly git?: FakeGitOptions;
  readonly env?: Readonly<Record<string, string>>;
}

export function makeCtx(setup: Setup = {}): { ctx: DoctorContext; ports: FakePorts } {
  const ports = createFakePorts({
    fsOptions: { platform: 'win32', homedir: HOME, files: setup.files ?? {}, dirs: setup.dirs ?? [] },
    gitOptions: setup.git ?? { files: [] },
    env: createFakeEnv(setup.env ?? {}),
  });
  const secrets = { add: () => undefined, windows: () => new Set<string>() };
  return { ctx: createCheckContext({ root: ROOT, online: false, ports, secrets }), ports };
}

/** Env file text from key/value pairs. */
export function envText(values: Readonly<Record<string, string>>): string {
  return Object.entries(values)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

/** A real P-256 private JWK (as JSON text) and the DID of its public part. */
export function registryKeyAndDid(seed = 1): { keyText: string; did: string } {
  const keyText = fakePrivateJwkText(seed);
  const parsed = parseP256PrivateJwk(keyText);
  if (!parsed.ok) throw new Error('test key is not a P-256 private JWK');
  const did = jwkToDid(parsed.publicPart);
  if (!did.ok) throw new Error('test key has no DID');
  return { keyText, did: did.value };
}

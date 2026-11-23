/**
 * CheckContext construction and the memoized shared reads (Registry, Wallet and Relay env
 * files, guard.env, hooks.json). Reads return a discriminated union and never throw.
 * Secret values are registered in the SecretRegistry as soon as they are parsed.
 */
import path from 'node:path';
import { parseEnvFile } from '@trick-or-trust/guard';
import { DEFAULTS, FILES } from './defaults.js';
import { parseDotenv } from './env-parse.js';
import { parseP256PrivateJwk } from './formats.js';
import type { Ports } from './ports.js';
import type { CheckContext, SecretRegistry } from './types.js';

const GUARD_ENV_FILE_VAR = 'TTT_GUARD_ENV_FILE';
const REGISTRY_KEY_VAR = 'REGISTRY_KEY';
const REGISTRY_GITHUB_SECRET_VAR = 'GITHUB_CLIENT_SECRET';

/** Why a file could not be used: `missing` (no file) or `invalid` (unreadable, too large, not UTF-8, bad syntax). */
export type FileRead<T> =
  | { readonly kind: 'missing' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'ok'; readonly value: T };

export type EnvValues = Readonly<Record<string, string>>;

export interface GuardEnvRead {
  /** Resolved location. Used for existence and "outside git" checks; never printed. */
  readonly path: string;
  readonly read: FileRead<EnvValues>;
}

export interface HooksFileRead {
  readonly path: string;
  readonly read: FileRead<unknown>;
}

export interface SharedReads {
  registryEnv(): Promise<FileRead<EnvValues>>;
  walletEnv(): Promise<FileRead<EnvValues>>;
  relayEnv(): Promise<FileRead<EnvValues>>;
  guardEnv(): Promise<GuardEnvRead>;
  hooks(): Promise<HooksFileRead>;
}

export type DoctorContext = CheckContext<Ports, SharedReads>;

function memo<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => (pending ??= load());
}

function pathApi(ports: Ports): typeof path.posix {
  return ports.fs.platform() === 'win32' ? path.win32 : path.posix;
}

async function readAppEnv(
  ports: Ports,
  file: string,
  onValues: (values: EnvValues) => void,
): Promise<FileRead<EnvValues>> {
  try {
    const r = await ports.fs.readText(file, DEFAULTS.envMaxBytes);
    if (r.kind === 'missing') return { kind: 'missing' };
    if (r.kind !== 'ok') return { kind: 'invalid' };
    const values = parseDotenv(r.text);
    onValues(values);
    return { kind: 'ok', value: values };
  } catch {
    return { kind: 'invalid' };
  }
}

function registerRegistrySecrets(values: EnvValues, secrets: SecretRegistry): void {
  const key = values[REGISTRY_KEY_VAR];
  if (key !== undefined && key !== '') {
    secrets.add(key); // the whole raw value, even if it is not a valid JWK
    const jwk = parseP256PrivateJwk(key);
    if (jwk.ok) for (const s of jwk.secrets) secrets.add(s); // `d` member and raw text
    else registerJwkMember(key, secrets);
  }
  const ghSecret = values[REGISTRY_GITHUB_SECRET_VAR];
  if (ghSecret !== undefined && ghSecret !== '') secrets.add(ghSecret);
}

/** A malformed JWK can still carry a `d`; register it so it can never be printed. */
function registerJwkMember(raw: string, secrets: SecretRegistry): void {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const d = (parsed as Record<string, unknown>).d;
      if (typeof d === 'string' && d !== '') secrets.add(d);
    }
  } catch {
    // not JSON: the whole raw value is already registered
  }
}

function guardEnvPath(ports: Ports, root: string): string {
  const p = pathApi(ports);
  const given = ports.env.get(GUARD_ENV_FILE_VAR);
  if (given !== undefined && given !== '') {
    return p.isAbsolute(given) ? given : p.join(root, given);
  }
  return p.join(ports.fs.homedir(), '.trick-or-trust', 'guard.env');
}

const PUBLIC_ORIGIN_KEYS: ReadonlySet<string> = new Set(['TTT_RELAY_ORIGIN', 'TTT_WALLET_URL']);
const PUBLIC_NUMERIC_KEYS: ReadonlySet<string> = new Set(['TTT_TELEGRAM_CHAT_ID']);
const PUBLIC_FLAG_KEYS: ReadonlySet<string> = new Set(['TTT_GUARD_DEV']);
const PUBLIC_PATH_KEYS: ReadonlySet<string> = new Set(['TTT_WORKSPACE_ROOT']);

/** An http(s) origin with no userinfo, path, query or fragment (a path or query could carry a secret). */
function isPublicOrigin(v: string): boolean {
  try {
    const u = new URL(v);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      u.username === '' &&
      u.password === '' &&
      u.search === '' &&
      u.hash === '' &&
      (u.pathname === '/' || u.pathname === '')
    );
  } catch {
    return false;
  }
}

/** An absolute directory path (POSIX or Windows drive/UNC) made of plain path characters. */
function isDirectoryPath(v: string): boolean {
  return /^(?:\/|[A-Za-z]:[\\/]|\\\\)[\w .\-\\/:~@+]*$/.test(v);
}

/**
 * Known-public guard.env values that are not Secret_Values (Requirement 2.2): a public origin,
 * a numeric id, a flag, or the workspace directory. Both the key and the value shape must match.
 */
export function isPublicGuardValue(key: string, value: string): boolean {
  if (PUBLIC_ORIGIN_KEYS.has(key)) return isPublicOrigin(value);
  if (PUBLIC_NUMERIC_KEYS.has(key)) return /^-?\d{1,20}$/.test(value);
  if (PUBLIC_FLAG_KEYS.has(key)) return /^(?:0|1|true|false)$/i.test(value);
  if (PUBLIC_PATH_KEYS.has(key)) return isDirectoryPath(value);
  return false;
}

async function readGuardEnv(ports: Ports, root: string, secrets: SecretRegistry): Promise<GuardEnvRead> {
  let file: string;
  try {
    file = guardEnvPath(ports, root);
  } catch {
    return { path: '', read: { kind: 'invalid' } };
  }
  try {
    const r = await ports.fs.readText(file, DEFAULTS.envMaxBytes);
    if (r.kind === 'missing') return { path: file, read: { kind: 'missing' } };
    if (r.kind !== 'ok') return { path: file, read: { kind: 'invalid' } };
    const parsed = parseEnvFile(r.text);
    if (!parsed.ok) return { path: file, read: { kind: 'invalid' } };
    // Every value read from guard.env is treated as secret, except values that are public by
    // key and by shape (see isPublicGuardValue). Unknown keys and mismatched shapes stay secret.
    for (const [k, v] of Object.entries(parsed.value)) if (v !== '' && !isPublicGuardValue(k, v)) secrets.add(v);
    return { path: file, read: { kind: 'ok', value: parsed.value } };
  } catch {
    return { path: file, read: { kind: 'invalid' } };
  }
}

async function readHooks(ports: Ports): Promise<HooksFileRead> {
  const file = pathApi(ports).join(ports.fs.homedir(), FILES.crewHooks);
  try {
    const r = await ports.fs.readText(file, DEFAULTS.envMaxBytes);
    if (r.kind === 'missing') return { path: file, read: { kind: 'missing' } };
    if (r.kind !== 'ok') return { path: file, read: { kind: 'invalid' } };
    try {
      return { path: file, read: { kind: 'ok', value: JSON.parse(r.text) as unknown } };
    } catch {
      return { path: file, read: { kind: 'invalid' } };
    }
  } catch {
    return { path: file, read: { kind: 'invalid' } };
  }
}

export function createSharedReads(ports: Ports, root: string, secrets: SecretRegistry): SharedReads {
  const p = pathApi(ports);
  return {
    registryEnv: memo(() =>
      readAppEnv(ports, p.join(root, FILES.registryEnv), (v) => registerRegistrySecrets(v, secrets)),
    ),
    walletEnv: memo(() => readAppEnv(ports, p.join(root, FILES.walletEnv), () => undefined)),
    relayEnv: memo(() => readAppEnv(ports, p.join(root, FILES.relayEnv), () => undefined)),
    guardEnv: memo(() => readGuardEnv(ports, root, secrets)),
    hooks: memo(() => readHooks(ports)),
  };
}

/** `root` comes from the launcher location (passed in), never from the current directory. */
export function createCheckContext(input: {
  readonly root: string;
  readonly online: boolean;
  readonly ports: Ports;
  readonly secrets: SecretRegistry;
}): DoctorContext {
  return {
    root: input.root,
    online: input.online,
    ports: input.ports,
    secrets: input.secrets,
    shared: createSharedReads(input.ports, input.root, input.secrets),
  };
}

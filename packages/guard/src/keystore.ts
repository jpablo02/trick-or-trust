// Agent_Key_Store reader (Requirement 12). The Guard only reads: it keeps the public part of the
// agent key and never signs. The Agent_CLI `init` and `bind` tasks write the same formats.
//
// Store layout (a directory outside any Git repository):
//
//   agent-key.json   { "v": 1, "privateJwk": { "kty": "EC", "crv": "P-256", "x": "...", "y": "...", "d": "..." } }
//   binding.json     { "v": 1, "credential": "<Binding_Credential SD-JWT VC>" }
//
// Default directory: `<homedir>/.trick-or-trust/agent`. `TTT_AGENT_STORE` (merged by the config
// loader into `GuardConfig.agentStore`) overrides it.
import { isPublicJwk, jwkToDid, type Did, type PublicJwk } from '@trick-or-trust/seal';
import type { Fs } from './deps.js';

export const AGENT_KEY_FILE = 'agent-key.json';
export const BINDING_FILE = 'binding.json';
export const DEFAULT_STORE_SEGMENTS = ['.trick-or-trust', 'agent'] as const;
export const STORE_FORMAT_VERSION = 1;
/** Largest store file the Guard reads. */
export const MAX_STORE_FILE_BYTES = 64 * 1024;

/** Documented shape of `agent-key.json`. */
export interface AgentKeyFile {
  readonly v: 1;
  readonly privateJwk: PublicJwk & { readonly d: string };
}

/** Documented shape of `binding.json`. */
export interface BindingFile {
  readonly v: 1;
  readonly credential: string;
}

/** What the Guard keeps from the key file: the public key and its DID. The private part is dropped. */
export interface AgentIdentity {
  readonly agentDid: Did;
  readonly publicJwk: PublicJwk;
}

export type StoreResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: 'unreadable' | 'missing' | 'malformed' };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function sep(fs: Fs): string {
  return fs.platform() === 'win32' ? '\\' : '/';
}

export function joinPath(fs: Fs, dir: string, name: string): string {
  const s = sep(fs);
  return dir.endsWith('/') || dir.endsWith('\\') ? `${dir}${name}` : `${dir}${s}${name}`;
}

/** Store directory: the override when set and non-empty, else `<homedir>/.trick-or-trust/agent`. */
export function resolveStoreDir(fs: Fs, override?: string): string {
  if (override !== undefined && override.length > 0) return override;
  return DEFAULT_STORE_SEGMENTS.reduce((dir, seg) => joinPath(fs, dir, seg), fs.homedir());
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return undefined;
  }
}

/** Reads `agent-key.json` and returns the public identity only. */
export async function readAgentIdentity(fs: Fs, storeDir: string): Promise<StoreResult<AgentIdentity>> {
  let text: string;
  try {
    text = await fs.readFile(joinPath(fs, storeDir, AGENT_KEY_FILE), MAX_STORE_FILE_BYTES);
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  const data = parseJson(text);
  if (!isRecord(data) || data['v'] !== STORE_FORMAT_VERSION) return { ok: false, reason: 'malformed' };
  const jwk = data['privateJwk'];
  if (!isRecord(jwk) || typeof jwk['d'] !== 'string' || jwk['d'].length === 0) {
    return { ok: false, reason: 'malformed' };
  }
  const candidate = { kty: jwk['kty'], crv: jwk['crv'], x: jwk['x'], y: jwk['y'] };
  if (!isPublicJwk(candidate)) return { ok: false, reason: 'malformed' };
  const did = jwkToDid(candidate);
  if (!did.ok) return { ok: false, reason: 'malformed' };
  return { ok: true, value: { agentDid: did.value, publicJwk: candidate } };
}

/**
 * Reads the Binding_Credential string from `binding.json`.
 * `missing`: no such file. `unreadable`: the file exists but cannot be read. `malformed`: bad content.
 */
export async function readBindingCredential(fs: Fs, storeDir: string): Promise<StoreResult<string>> {
  const path = joinPath(fs, storeDir, BINDING_FILE);
  let present: boolean;
  try {
    present = await fs.exists(path);
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  if (!present) return { ok: false, reason: 'missing' };
  let text: string;
  try {
    text = await fs.readFile(path, MAX_STORE_FILE_BYTES);
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  const data = parseJson(text);
  if (!isRecord(data) || data['v'] !== STORE_FORMAT_VERSION) return { ok: false, reason: 'malformed' };
  const credential = data['credential'];
  if (typeof credential !== 'string' || credential.length === 0) return { ok: false, reason: 'malformed' };
  return { ok: true, value: credential };
}

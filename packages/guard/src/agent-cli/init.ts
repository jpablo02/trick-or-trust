// `ttt-agent init` (Requirement 15): creates the agent key pair once, outside any Git work tree.
import { jwkToDid, type Did } from '@trick-or-trust/seal';
import { exportJWK, generateKeyPair } from 'jose';
import { hardenStore, verifyStore } from '../acl.js';
import { printKeyFileV1, printKeyFileV2, type KeyFileV1 } from '../core/key-file.js';
import { hasGitSegment, joinPath as joinPlain, selfAndAncestors } from '../config/paths.js';
import type { Clock, Dpapi, Fs, Process, ProcessRunner, Tty } from '../deps.js';
import { createDpapi } from '../dpapi.js';
import {
  AGENT_KEY_FILE,
  joinPath,
  readAgentIdentity,
  readKeyFile,
  resolveStoreDir,
} from '../keystore.js';
import { INIT_MESSAGES, fill } from './init-messages.js';

export interface AgentCliDeps {
  readonly clock: Clock;
  readonly fs: Fs;
  readonly tty: Tty;
  readonly proc: Process;
  readonly runner?: ProcessRunner;
}

export interface InitOptions {
  /** Test seam (Windows only). Defaults to createDpapi(runner, SystemRoot). */
  readonly dpapi?: Dpapi | undefined;
  /** Store directory. Defaults to `TTT_AGENT_STORE`, then `<homedir>/.trick-or-trust/agent`. */
  readonly store?: string | undefined;
}

export const STORE_DIR_MODE = 0o700;
export const STORE_FILE_MODE = 0o600;

/** Short, safe failure cause: an error code such as `EACCES` or `ENOSPC`, never a message or path. */
export function causeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code)) return code;
  }
  return 'unknown error';
}

/** True when the path, or one of its ancestors, is a Git work tree root or sits inside `.git`. */
export async function insideGitWorkTree(fs: Fs, path: string): Promise<boolean> {
  const platform = fs.platform();
  if (hasGitSegment(path, platform)) return true;
  for (const dir of selfAndAncestors(path, platform)) {
    if (await fs.exists(joinPlain(dir, '.git', platform))) return true;
  }
  return false;
}

async function generateKeyFile(): Promise<KeyFileV1 | undefined> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') return undefined;
  if (jwk.x === undefined || jwk.y === undefined || jwk.d === undefined) return undefined;
  return { v: 1, privateJwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d } };
}

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

/** Prints the existing key's DID. Returns undefined when the file is not a valid key. */
async function existingDid(fs: Fs, dir: string): Promise<{ did: Did; v: 1 | 2 } | undefined> {
  const file = await readKeyFile(fs, dir);
  if (!file.ok) return undefined;
  if (file.value.v === 2) return { did: file.value.did, v: 2 };
  // v1 path only: a v2 file returned above, so no Dpapi is needed here. repo.architecture.test.ts allow-lists this call.
  const identity = await readAgentIdentity(fs, dir);
  return identity.ok ? { did: identity.value.agentDid, v: 1 } : undefined;
}

/** Windows: restricts the store to the user and SYSTEM. A failure only warns. Returns true when verified. */
async function hardenAndVerify(deps: AgentCliDeps, dir: string, verify: boolean): Promise<boolean> {
  const aclDeps = { fs: deps.fs, proc: deps.proc, runner: deps.runner };
  const hardened = await hardenStore(aclDeps, dir);
  return hardened.ok && verify && (await verifyStore(aclDeps, dir)).ok;
}

type Written = { ok: true; did: Did; aclVerified: boolean } | { ok: false; message: string };

async function writeWindows(deps: AgentCliDeps, dir: string, keyPath: string, file: KeyFileV1, options: InitOptions): Promise<Written> {
  const { fs, proc } = deps;
  const { kty, crv, x, y, d } = file.privateJwk;
  const did = jwkToDid({ kty, crv, x, y });
  if (!did.ok) throw new Error('did derivation failed');
  const dpapi = options.dpapi ?? (deps.runner ? createDpapi(deps.runner, proc.env('SystemRoot')) : undefined);
  await fs.mkdirp(dir, STORE_DIR_MODE);
  await hardenAndVerify(deps, dir, false);
  const blob = dpapi === undefined ? undefined : await dpapi.protect(b64(JSON.stringify({ kty, crv, x, y, d })));
  if (blob === undefined || !blob.ok) {
    const code = blob === undefined ? 'dpapi_unsupported' : blob.code;
    return { ok: false, message: fill(INIT_MESSAGES.dpapiFailed, { code }) };
  }
  const v2 = { v: 2, protection: 'dpapi', did: did.value, publicJwk: { kty, crv, x, y }, blob: blob.value } as const;
  await fs.writeFileAtomic(keyPath, printKeyFileV2(v2), STORE_FILE_MODE);
  const aclVerified = await hardenAndVerify(deps, dir, true);
  return { ok: true, did: did.value, aclVerified };
}

async function writePosix(deps: AgentCliDeps, dir: string, keyPath: string, file: KeyFileV1): Promise<Written> {
  const { kty, crv, x, y } = file.privateJwk;
  const did = jwkToDid({ kty, crv, x, y });
  if (!did.ok) throw new Error('did derivation failed');
  await deps.fs.mkdirp(dir, STORE_DIR_MODE);
  await deps.fs.writeFileAtomic(keyPath, printKeyFileV1(file), STORE_FILE_MODE);
  return { ok: true, did: did.value, aclVerified: true };
}

/** Returns the exit code: 0 on success, 1 on failure. */
export async function runInit(deps: AgentCliDeps, options: InitOptions = {}): Promise<0 | 1> {
  const { fs, tty } = deps;
  const win = fs.platform() === 'win32';
  const override = options.store ?? deps.proc.env('TTT_AGENT_STORE');
  const dir = resolveStoreDir(fs, override);
  const keyPath = joinPath(fs, dir, AGENT_KEY_FILE);

  try {
    if (await insideGitWorkTree(fs, dir)) {
      tty.writeError(`${fill(INIT_MESSAGES.gitRefused, { path: dir })}\n`);
      return 1;
    }

    if (await fs.exists(keyPath)) {
      const existing = await existingDid(fs, dir);
      if (existing === undefined) {
        tty.writeError(`${fill(INIT_MESSAGES.invalidKey, { path: keyPath })}\n`);
        return 1;
      }
      tty.write(`${fill(INIT_MESSAGES.existing, { did: existing.did })}\n`);
      if (win && existing.v === 1) tty.write(`${INIT_MESSAGES.protectHint}\n`);
      return 0;
    }
  } catch (error) {
    tty.writeError(`${fill(INIT_MESSAGES.checkFailed, { cause: causeOf(error) })}\n`);
    return 1;
  }

  try {
    const file = await generateKeyFile();
    if (file === undefined) throw new Error('key export failed');
    const result = win ? await writeWindows(deps, dir, keyPath, file, options) : await writePosix(deps, dir, keyPath, file);
    if (!result.ok) {
      tty.writeError(`${result.message}\n`);
      return 1;
    }
    tty.write(`${fill(INIT_MESSAGES.created, { did: result.did })}\n`);
    if (win && !result.aclVerified) tty.writeError(`${INIT_MESSAGES.win32Warning}\n`);
    return 0;
  } catch (error) {
    tty.writeError(`${fill(INIT_MESSAGES.writeFailed, { cause: causeOf(error) })}\n`);
    return 1;
  }
}
// `ttt-agent protect` (Requirements 8, 10.2, 19): hardens the key store ACL (Windows) and migrates a
// plaintext Key_File_V1 to a DPAPI-protected Key_File_V2 with the same DID. No plaintext copy, backup
// or temp file is left behind; on any failure the original V1 text is written back.
import { isPublicJwk, jwkToDid, type Did } from '@trick-or-trust/seal';
import { hardenStore, verifyStore } from '../acl.js';
import { storeInWorkspace } from '../core/acl.js';
import { parseKeyFile, printKeyFileV2, type KeyFileV1, type KeyFileV2 } from '../core/key-file.js';
import type { Dpapi, Fs } from '../deps.js';
import { createDpapi } from '../dpapi.js';
import { AGENT_KEY_FILE, MAX_STORE_FILE_BYTES, joinPath, resolveStoreDir } from '../keystore.js';
import { causeOf, STORE_FILE_MODE, type AgentCliDeps, type InitOptions } from './init.js';
import { INIT_MESSAGES, fill } from './init-messages.js';
import { PROTECT_MESSAGES } from './protect-messages.js';

export interface ProtectOptions extends InitOptions {
  /** Test seam. Defaults to `createDpapi(runner, SystemRoot)`. */
  readonly dpapi?: Dpapi | undefined;
}

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

async function realOrSame(fs: Fs, path: string): Promise<string> {
  try {
    return await fs.realpathNative(path);
  } catch {
    return path;
  }
}

/** Store_In_Workspace (Req 19): true when the store equals or lies under a Crew or configured workspace root. */
export async function checkWorkspace(deps: AgentCliDeps, dir: string): Promise<boolean> {
  const { fs, tty, proc } = deps;
  const roots: string[] = [];
  const profile = proc.env('USERPROFILE');
  if (profile === undefined || profile.trim() === '') tty.write(`${PROTECT_MESSAGES.workspaceSkipped}\n`);
  else roots.push(`${profile.replace(/[\\/]+$/, '')}\\.kiro\\crew\\workspace`);
  const configured = proc.env('TTT_WORKSPACE_ROOT');
  if (configured !== undefined && configured.trim() !== '') roots.push(configured);
  if (roots.length === 0) return false;
  const allRoots = [...roots, ...(await Promise.all(roots.map((r) => realOrSame(fs, r))))];
  const stores = [dir, await realOrSame(fs, dir)];
  return stores.some((s) => storeInWorkspace(s, allRoots, fs.platform()));
}

/** Unprotects `blob` and returns the plain base64 when the recovered key has the expected DID. */
async function recover(dpapi: Dpapi, blob: string, did: Did): Promise<string | undefined> {
  const plain = await dpapi.unprotect(blob);
  if (!plain.ok) return undefined;
  try {
    const jwk = JSON.parse(Buffer.from(plain.value, 'base64').toString('utf8')) as Record<string, unknown>;
    const pub = { kty: jwk['kty'], crv: jwk['crv'], x: jwk['x'], y: jwk['y'] };
    if (!isPublicJwk(pub) || typeof jwk['d'] !== 'string') return undefined;
    const derived = jwkToDid(pub);
    return derived.ok && derived.value === did ? plain.value : undefined;
  } catch {
    return undefined;
  }
}

type Migration = { ok: true; did: Did } | { ok: false; message: string };

async function readBack(fs: Fs, keyPath: string, dpapi: Dpapi, did: Did, plain: string): Promise<boolean> {
  const parsed = parseKeyFile(await fs.readFile(keyPath, MAX_STORE_FILE_BYTES));
  if (!parsed.ok || parsed.value.v !== 2 || parsed.value.did !== did) return false;
  return (await recover(dpapi, parsed.value.blob, did)) === plain;
}

async function migrate(
  fs: Fs,
  dpapi: Dpapi,
  keyPath: string,
  v1: KeyFileV1,
  v1Text: string,
): Promise<Migration> {
  const { kty, crv, x, y, d } = v1.privateJwk;
  const did = jwkToDid({ kty, crv, x, y });
  if (!did.ok) return { ok: false, message: PROTECT_MESSAGES.verifyFailed };
  const plain = b64(JSON.stringify({ kty, crv, x, y, d }));
  const blob = await dpapi.protect(plain);
  if (!blob.ok) return { ok: false, message: fill(PROTECT_MESSAGES.dpapiFailed, { code: blob.code }) };
  if ((await recover(dpapi, blob.value, did.value)) !== plain) return { ok: false, message: PROTECT_MESSAGES.verifyFailed };
  const v2: KeyFileV2 = { v: 2, protection: 'dpapi', did: did.value, publicJwk: { kty, crv, x, y }, blob: blob.value };
  try {
    await fs.writeFileAtomic(keyPath, printKeyFileV2(v2), STORE_FILE_MODE);
    if (await readBack(fs, keyPath, dpapi, did.value, plain)) return { ok: true, did: did.value };
  } catch (error) {
    await restore(fs, keyPath, v1Text);
    return { ok: false, message: fill(PROTECT_MESSAGES.writeFailed, { cause: causeOf(error) }) };
  }
  await restore(fs, keyPath, v1Text);
  return { ok: false, message: PROTECT_MESSAGES.verifyFailed };
}

async function restore(fs: Fs, keyPath: string, v1Text: string): Promise<void> {
  try {
    await fs.writeFileAtomic(keyPath, v1Text, STORE_FILE_MODE);
  } catch {
    // Nothing more can be done; the caller exits 1.
  }
}

async function hardenAndVerify(deps: AgentCliDeps, dir: string): Promise<void> {
  const aclDeps = { fs: deps.fs, proc: deps.proc, runner: deps.runner };
  const hardened = await hardenStore(aclDeps, dir);
  const verified = hardened.ok && (await verifyStore(aclDeps, dir)).ok;
  if (!verified) deps.tty.writeError(`${PROTECT_MESSAGES.aclWarning}\n`);
}

/** Returns the exit code: 0 on success (including nothing to do), 1 on failure. */
export async function runProtect(deps: AgentCliDeps, options: ProtectOptions = {}): Promise<0 | 1> {
  const { fs, tty, proc } = deps;
  if (fs.platform() !== 'win32') {
    tty.write(`${PROTECT_MESSAGES.notApplicable}\n`);
    return 0;
  }
  const dir = resolveStoreDir(fs, options.store ?? proc.env('TTT_AGENT_STORE'));
  const keyPath = joinPath(fs, dir, AGENT_KEY_FILE);
  const invalid = (): 1 => {
    tty.writeError(`${fill(INIT_MESSAGES.invalidKey, { path: keyPath })}\n`);
    return 1;
  };

  let text: string;
  try {
    text = await fs.readFile(keyPath, MAX_STORE_FILE_BYTES);
  } catch {
    return invalid();
  }
  const parsed = parseKeyFile(text);
  if (!parsed.ok) return invalid();

  await hardenAndVerify(deps, dir);

  let did: Did;
  if (parsed.value.v === 2) {
    did = parsed.value.did;
    tty.write(`${fill(PROTECT_MESSAGES.alreadyProtected, { did })}\n`);
  } else {
    const dpapi = options.dpapi ?? (deps.runner ? createDpapi(deps.runner, proc.env('SystemRoot')) : undefined);
    const result =
      dpapi === undefined
        ? ({ ok: false, message: fill(PROTECT_MESSAGES.dpapiFailed, { code: 'dpapi_unsupported' }) } as const)
        : await migrate(fs, dpapi, keyPath, parsed.value, text);
    if (!result.ok) {
      tty.writeError(`${result.message}\n`);
      return 1;
    }
    did = result.did;
    tty.write(`${fill(PROTECT_MESSAGES.protected, { did })}\n`);
  }

  if (await checkWorkspace(deps, dir)) tty.writeError(`${PROTECT_MESSAGES.workspaceWarning}\n`);
  return 0;
}

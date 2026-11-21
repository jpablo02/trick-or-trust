// `ttt-agent init` (Requirement 15): creates the agent key pair once, outside any Git work tree.
import { jwkToDid } from '@trick-or-trust/seal';
import { exportJWK, generateKeyPair } from 'jose';
import { hasGitSegment, joinPath as joinPlain, selfAndAncestors } from '../config/paths.js';
import type { Clock, Fs, Process, Tty } from '../deps.js';
import {
  AGENT_KEY_FILE,
  STORE_FORMAT_VERSION,
  joinPath,
  readAgentIdentity,
  resolveStoreDir,
  type AgentKeyFile,
} from '../keystore.js';
import { INIT_MESSAGES, fill } from './init-messages.js';

export interface AgentCliDeps {
  readonly clock: Clock;
  readonly fs: Fs;
  readonly tty: Tty;
  readonly proc: Process;
}

export interface InitOptions {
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
async function insideGitWorkTree(fs: Fs, path: string): Promise<boolean> {
  const platform = fs.platform();
  if (hasGitSegment(path, platform)) return true;
  for (const dir of selfAndAncestors(path, platform)) {
    if (await fs.exists(joinPlain(dir, '.git', platform))) return true;
  }
  return false;
}

async function generateKeyFile(): Promise<AgentKeyFile | undefined> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') return undefined;
  if (jwk.x === undefined || jwk.y === undefined || jwk.d === undefined) return undefined;
  return { v: STORE_FORMAT_VERSION, privateJwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d } };
}

/** Returns the exit code: 0 on success, 1 on failure. */
export async function runInit(deps: AgentCliDeps, options: InitOptions = {}): Promise<0 | 1> {
  const { fs, tty } = deps;
  const override = options.store ?? deps.proc.env('TTT_AGENT_STORE');
  const dir = resolveStoreDir(fs, override);
  const keyPath = joinPath(fs, dir, AGENT_KEY_FILE);
  const warn = (): void => {
    if (fs.platform() === 'win32') tty.writeError(`${INIT_MESSAGES.win32Warning}\n`);
  };

  try {
    if (await insideGitWorkTree(fs, dir)) {
      tty.writeError(`${fill(INIT_MESSAGES.gitRefused, { path: dir })}\n`);
      return 1;
    }

    if (await fs.exists(keyPath)) {
      const existing = await readAgentIdentity(fs, dir);
      if (!existing.ok) {
        tty.writeError(`${fill(INIT_MESSAGES.invalidKey, { path: keyPath })}\n`);
        return 1;
      }
      tty.write(`${fill(INIT_MESSAGES.existing, { did: existing.value.agentDid })}\n`);
      warn();
      return 0;
    }
  } catch (error) {
    tty.writeError(`${fill(INIT_MESSAGES.checkFailed, { cause: causeOf(error) })}\n`);
    return 1;
  }

  try {
    const file = await generateKeyFile();
    if (file === undefined) throw new Error('key export failed');
    const { d: _private, ...publicJwk } = file.privateJwk;
    const did = jwkToDid(publicJwk);
    if (!did.ok) throw new Error('did derivation failed');
    await fs.mkdirp(dir, STORE_DIR_MODE);
    await fs.writeFileAtomic(keyPath, `${JSON.stringify(file)}\n`, STORE_FILE_MODE);
    tty.write(`${fill(INIT_MESSAGES.created, { did: did.value })}\n`);
    warn();
    return 0;
  } catch (error) {
    tty.writeError(`${fill(INIT_MESSAGES.writeFailed, { cause: causeOf(error) })}\n`);
    return 1;
  }
}

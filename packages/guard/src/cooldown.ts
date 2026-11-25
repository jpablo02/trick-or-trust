// Retry-cooldown edge: hashing and the denial record file. The pure rules live in `core/cooldown.ts`.
// The file holds only action hashes and times, never the tool name or any part of `tool_input`.
import { createHash } from 'node:crypto';
import { actionKey, isShellCall } from './core/action-key.js';
import { toolKind, type ToolKind } from './core/classify.js';
import { activeDenials, addDenial, canonicalJson, parseDenials, serializeDenials, type DenialRecord } from './core/cooldown.js';
import type { Fs } from './deps.js';
import { joinPath } from './keystore.js';
import { DEFAULT_POLICY } from './policy/default.js';
import type { Policy } from './policy/types.js';

export const DENIALS_FILE = 'retry-denials.json';
/** Largest denial file the Guard reads. */
export const MAX_DENIALS_BYTES = 64 * 1024;

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/**
 * Lowercase hex SHA-256 of `JSON.stringify([ns, canonicalJson(actionKey)])`. The action key covers only
 * executed content. `ns` is `'shell'` for shell calls (the tool name is left out) and the tool name otherwise.
 */
export function actionHash(
  toolName: string,
  toolInput: unknown,
  kind?: ToolKind,
  policy: Policy = DEFAULT_POLICY,
): string {
  const toolKindValue = kind ?? toolKind(toolName, policy);
  const ns = isShellCall(toolName, toolInput, toolKindValue, policy) ? 'shell' : toolName;
  const key = canonicalJson(actionKey(toolName, toolInput, toolKindValue, policy));
  return createHash('sha256').update(JSON.stringify([ns, key])).digest('hex');
}

/** Reads the denial records. Any error (missing, unreadable, too large, corrupt) means no known denials. */
export async function loadDenials(fs: Fs, storeDir: string): Promise<DenialRecord[]> {
  try {
    return parseDenials(await fs.readFile(joinPath(fs, storeDir, DENIALS_FILE), MAX_DENIALS_BYTES));
  } catch {
    return [];
  }
}

/** Records a denial: read, prune expired entries, add, write atomically. Never throws. */
export async function recordDenial(fs: Fs, storeDir: string, hash: string, now: number, cooldownMs: number): Promise<void> {
  try {
    const current = activeDenials(await loadDenials(fs, storeDir), now, cooldownMs);
    await fs.mkdirp(storeDir, DIR_MODE);
    await fs.writeFileAtomic(joinPath(fs, storeDir, DENIALS_FILE), serializeDenials(addDenial(current, hash, now)), FILE_MODE);
  } catch {
    // A lost record only costs one extra normal approval request.
  }
}

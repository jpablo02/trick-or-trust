// `ttt-agent status` (Requirements 16.16, 16.17): shows the Agent_Did, the binding expiry and validity.
import { emptyRevocationList, parseRevocationList, verifyBinding, type RevocationList } from '@trick-or-trust/seal';
import { MAX_REVOCATION_FILE_BYTES } from '../binding.js';
import {
  joinPath,
  readAgentIdentity,
  readBindingCredential,
  resolveStoreDir,
  AGENT_KEY_FILE,
  BINDING_FILE,
} from '../keystore.js';
import type { AgentCliDeps, InitOptions } from './init.js';
import { STATUS_MESSAGES, fill } from './init-messages.js';

/** Reads `exp` (epoch seconds) from the unverified payload. Display only: validity comes from the Seal. */
function expiryOf(credential: string): string | undefined {
  try {
    const segment = credential.split('~')[0]?.split('.')[1];
    if (segment === undefined) return undefined;
    const payload: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    const exp = (payload as { exp?: unknown } | null)?.exp;
    if (typeof exp !== 'number' || !Number.isFinite(exp)) return undefined;
    return new Date(exp * 1000).toISOString();
  } catch {
    return undefined;
  }
}

async function loadRevocations(deps: AgentCliDeps): Promise<RevocationList | undefined> {
  const path = deps.proc.env('TTT_GUARD_REVOCATIONS');
  if (path === undefined || path.length === 0) return emptyRevocationList();
  try {
    const parsed = parseRevocationList(await deps.fs.readFile(path, MAX_REVOCATION_FILE_BYTES));
    return parsed.ok ? parsed.value : undefined;
  } catch {
    return undefined;
  }
}

/** Returns the exit code: 0 when the status was reported, 1 when the key store cannot be read. */
export async function runStatus(deps: AgentCliDeps, options: InitOptions = {}): Promise<0 | 1> {
  const { fs, tty, clock } = deps;
  const dir = resolveStoreDir(fs, options.store ?? deps.proc.env('TTT_AGENT_STORE'));

  const identity = await readAgentIdentity(fs, dir);
  if (!identity.ok) {
    const path = joinPath(fs, dir, AGENT_KEY_FILE);
    const message = identity.reason === 'unreadable' ? STATUS_MESSAGES.noKey : STATUS_MESSAGES.keyUnreadable;
    tty.writeError(`${fill(message, { path })}\n`);
    return 1;
  }
  tty.write(`${fill(STATUS_MESSAGES.agentDid, { did: identity.value.agentDid })}\n`);

  const credential = await readBindingCredential(fs, dir);
  if (!credential.ok) {
    if (credential.reason === 'missing') {
      tty.write(`${STATUS_MESSAGES.noBinding}\n`);
      tty.write(`${fill(STATUS_MESSAGES.notValid, { reason: 'no binding' })}\n`);
    } else {
      tty.write(`${fill(STATUS_MESSAGES.bindingUnreadable, { path: joinPath(fs, dir, BINDING_FILE) })}\n`);
    }
    return 0;
  }

  const expiry = expiryOf(credential.value);
  if (expiry !== undefined) tty.write(`${fill(STATUS_MESSAGES.expires, { date: expiry })}\n`);

  const revocations = await loadRevocations(deps);
  let reason = 'unverifiable';
  try {
    const verified = await verifyBinding(
      { credential: credential.value, revocations },
      { clock: clock.now },
    );
    if (verified.ok) {
      tty.write(`${STATUS_MESSAGES.valid}\n`);
      return 0;
    }
    reason = verified.reason;
  } catch {
    // A throw is reported as not valid.
  }
  tty.write(`${fill(STATUS_MESSAGES.notValid, { reason })}\n`);
  return 0;
}

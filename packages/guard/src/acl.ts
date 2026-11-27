// ACL edge for the Agent_Key_Store (Windows). Runs `whoami`, `powershell` and `icacls` through the
// injected ProcessRunner with absolute %SystemRoot%\System32 paths, so a planted executable in the
// current directory is never started. Every failure is a plain `{ ok: false }`: no SID, path or
// raw icacls output ever leaves this module. Pure logic lives in `core/acl.ts`.

import { Buffer } from 'node:buffer';
import { buildAclCalls, parseIcaclsAces, parseWhoami, verifyAcl, type Ace } from './core/acl.js';
import type { Fs, Process, ProcessRunner } from './deps.js';
import { AGENT_KEY_FILE, BINDING_FILE, joinPath } from './keystore.js';

export const ACL_TIMEOUT_MS = 15_000;
const GUARD_LOG_FILE = 'guard.log';
const DENIALS_FILE = 'retry-denials.json';
// Files written by the pay tool (agent-payments). The Guard only hardens and verifies them when they exist.
const PAY_KEY_FILE = 'pay-key.json';
const MANDATES_FILE = 'mandates.json';
const PAYMENT_SPEND_FILE = 'payment-spend.json';
const PAYMENT_SPEND_LOCK_FILE = 'payment-spend.lock';
const PERSON_FILE = 'person.json';
const REVOCATION_CACHE_FILE = 'revocation-cache.json';
export const STORE_FILES = [
  AGENT_KEY_FILE,
  BINDING_FILE,
  GUARD_LOG_FILE,
  DENIALS_FILE,
  PAY_KEY_FILE,
  MANDATES_FILE,
  PAYMENT_SPEND_FILE,
  PAYMENT_SPEND_LOCK_FILE,
  PERSON_FILE,
  REVOCATION_CACHE_FILE,
] as const;

export interface AclDeps {
  readonly fs: Fs;
  readonly proc: Pick<Process, 'env'>;
  readonly runner?: ProcessRunner | undefined;
}

export interface Principals {
  readonly sid: string;
  readonly userName: string;
  readonly systemName: string;
}

export type AclStepResult = { readonly ok: true } | { readonly ok: false };
export type PrincipalsResult = ({ readonly ok: true } & Principals) | { readonly ok: false };

const FAIL = { ok: false } as const;

// Prints "<DOMAIN\user>" then "<NT AUTHORITY\SYSTEM>" as UTF-8, one per line. Holds no data.
const NAMES_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '[System.Security.Principal.WindowsIdentity]::GetCurrent().Name',
  "(New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')).Translate([System.Security.Principal.NTAccount]).Value",
].join('; ');

type Tools = { readonly runner: ProcessRunner; readonly system32: string };

function toolsOf(deps: AclDeps): Tools | undefined {
  const root = deps.proc.env('SystemRoot');
  if (deps.runner === undefined || root === undefined || root.trim() === '') return undefined;
  const base = root.endsWith('\\') || root.endsWith('/') ? root.slice(0, -1) : root;
  return { runner: deps.runner, system32: `${base}\\System32` };
}

async function readSid(tools: Tools): Promise<string | undefined> {
  const res = await tools.runner.run(`${tools.system32}\\whoami.exe`, ['/user', '/fo', 'csv', '/nh'], {
    timeoutMs: ACL_TIMEOUT_MS,
  });
  if (res.timedOut || res.code !== 0) return undefined;
  return parseWhoami(res.stdout)?.sid;
}

async function readNames(tools: Tools): Promise<{ user: string; system: string } | undefined> {
  const encoded = Buffer.from(NAMES_SCRIPT, 'utf16le').toString('base64');
  const res = await tools.runner.run(
    `${tools.system32}\\WindowsPowerShell\\v1.0\\powershell.exe`,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { timeoutMs: ACL_TIMEOUT_MS },
  );
  if (res.timedOut || res.code !== 0) return undefined;
  const lines = res.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  const [user, system] = lines;
  return lines.length === 2 && user !== undefined && system !== undefined ? { user, system } : undefined;
}

/** Current user SID (whoami) plus the account names of that user and of SYSTEM. Fails closed. */
export async function resolvePrincipals(deps: AclDeps): Promise<PrincipalsResult> {
  const tools = toolsOf(deps);
  if (tools === undefined) return FAIL;
  try {
    const sid = await readSid(tools);
    if (sid === undefined) return FAIL;
    const names = await readNames(tools);
    if (names === undefined) return FAIL;
    return { ok: true, sid, userName: names.user, systemName: names.system };
  } catch {
    return FAIL;
  }
}

async function existingTargets(deps: AclDeps, dir: string): Promise<{ path: string; kind: 'dir' | 'file' }[]> {
  const targets: { path: string; kind: 'dir' | 'file' }[] = [{ path: dir, kind: 'dir' }];
  for (const name of STORE_FILES) {
    const path = joinPath(deps.fs, dir, name);
    if (await deps.fs.exists(path)) targets.push({ path, kind: 'file' });
  }
  return targets;
}

async function applyCalls(tools: Tools, path: string, kind: 'dir' | 'file', sid: string): Promise<boolean> {
  for (const args of buildAclCalls(path, kind, sid)) {
    const res = await tools.runner.run(`${tools.system32}\\icacls.exe`, args, { timeoutMs: ACL_TIMEOUT_MS });
    if (res.timedOut || res.code !== 0) return false;
  }
  return true;
}

/** Restricts the store directory and the known files that exist to the current user and SYSTEM. */
export async function hardenStore(deps: AclDeps, dir: string): Promise<AclStepResult> {
  const tools = toolsOf(deps);
  if (tools === undefined) return FAIL;
  try {
    const sid = await readSid(tools);
    if (sid === undefined) return FAIL;
    for (const target of await existingTargets(deps, dir)) {
      if (!(await applyCalls(tools, target.path, target.kind, sid))) return FAIL;
    }
    return { ok: true };
  } catch {
    return FAIL;
  }
}

async function readAces(tools: Tools, path: string): Promise<Ace[] | undefined> {
  const res = await tools.runner.run(`${tools.system32}\\icacls.exe`, [path], { timeoutMs: ACL_TIMEOUT_MS });
  if (res.timedOut || res.code !== 0) return undefined;
  const aces = parseIcaclsAces(res.stdout, path);
  return aces.length > 0 ? aces : undefined;
}

/** Reads the ACL back and checks it is exactly the current user and SYSTEM with Full control. */
export async function verifyStore(deps: AclDeps, dir: string): Promise<AclStepResult> {
  const tools = toolsOf(deps);
  if (tools === undefined) return FAIL;
  try {
    const principals = await resolvePrincipals(deps);
    if (!principals.ok) return FAIL;
    let dirAces: Ace[] | undefined;
    const files: Ace[][] = [];
    for (const target of await existingTargets(deps, dir)) {
      const aces = await readAces(tools, target.path);
      if (aces === undefined) return FAIL;
      if (target.kind === 'dir') dirAces = aces;
      else files.push(aces);
    }
    if (dirAces === undefined) return FAIL;
    const verdict = verifyAcl({
      dir: dirAces,
      files,
      userName: principals.userName,
      systemName: principals.systemName,
    });
    return verdict.ok ? { ok: true } : FAIL;
  } catch {
    return FAIL;
  }
}

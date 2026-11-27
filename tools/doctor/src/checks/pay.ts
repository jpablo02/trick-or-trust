/**
 * Agent-payments Checks (agent-payments tasks 5.5 and 7.4). Output is Safe_Detail only: counts and fixed
 * texts. No key, address, path content, credential or stack is printed. The files are read through the
 * FsPort, in the agent store (`TTT_AGENT_STORE`, default `~/.trick-or-trust/agent`).
 * The pay checks are warnings (payments are optional), except the two hook checks, which guard the
 * Guard itself and are required.
 */
import path from 'node:path';
import {
  CREW_MATCHERS,
  FORMATS,
  PAY_TOOL,
  globMatches,
  guardMatchersFor,
  mcpToolTitle,
  runsPayServer,
} from '@trick-or-trust/guard/hooks-check';
import type { DoctorContext } from '../check-context.js';
import { DEFAULTS } from '../defaults.js';
import { validateGuardHooks } from '../hooks.js';
import {
  LEDGER_FILE,
  MANDATES_FILE,
  MAX_LEDGER_BYTES,
  MAX_MANDATE_STORE_BYTES,
  MAX_PAY_KEY_BYTES,
  PAY_KEY_FILE,
  countLedgerEntries,
  countMandates,
  parsePayKeyPublic,
} from '../pay-files.js';
import type { ReadResult } from '../ports.js';
import { detail, fix, safeName, type MessageId } from '../safe.js';
import type { Check, CheckOutcome } from '../types.js';

export const PAY_SERVER_NAME = 'ttt-pay';
const MCP_SETTINGS = '.kiro/settings/mcp.json';
const SHIPPED_HOOKS = 'packages/guard/hooks/crew-hooks.json';
const GUARD_TARGET = /ttt-guard|guard\.js/;

function pathApi(ctx: DoctorContext): typeof path.posix {
  return ctx.ports.fs.platform() === 'win32' ? path.win32 : path.posix;
}

/** The agent store directory, or undefined when TTT_AGENT_STORE is set to a relative path. */
async function storeDir(ctx: DoctorContext): Promise<string | undefined> {
  const p = pathApi(ctx);
  let given = ctx.ports.env.get('TTT_AGENT_STORE');
  if (given === undefined || given === '') {
    const env = await ctx.shared.guardEnv();
    const v = env.read.kind === 'ok' ? env.read.value['TTT_AGENT_STORE'] : undefined;
    given = v;
  }
  if (given === undefined || given === '') return p.join(ctx.ports.fs.homedir(), '.trick-or-trust', 'agent');
  return p.isAbsolute(given) ? given : undefined;
}

async function readStoreFile(ctx: DoctorContext, name: string, maxBytes: number): Promise<ReadResult | 'no-store'> {
  const dir = await storeDir(ctx);
  if (dir === undefined) return 'no-store';
  try {
    return await ctx.ports.fs.readText(pathApi(ctx).join(dir, name), maxBytes);
  } catch {
    return { kind: 'error' };
  }
}

const noStore: CheckOutcome = { status: 'warn', detail: detail.fixed('payStoreUnknown'), fix: fix('payStore') };

const payKey: Check = {
  id: 'pay.key',
  name: 'Pay_Key exists',
  severity: 'warning',
  online: false,
  async run(ctx) {
    const r = await readStoreFile(ctx, PAY_KEY_FILE, MAX_PAY_KEY_BYTES);
    if (r === 'no-store') return noStore;
    if (r.kind === 'missing') {
      return { status: 'warn', detail: detail.fixed('payKeyMissing'), fix: fix('payKeygen') };
    }
    const parsed = r.kind === 'ok' ? parsePayKeyPublic(r.text) : undefined;
    if (r.kind === 'ok') for (const s of parsed?.secrets ?? []) ctx.secrets.add(s);
    if (parsed === undefined) {
      return { status: 'warn', detail: detail.fixed('payKeyBad'), fix: fix('payKeyAgain') };
    }
    return { status: 'ok', detail: detail.fixed('payKeyOk') };
  },
};

const payKeyProtection: Check = {
  id: 'pay.key.protection',
  name: 'Pay_Key protection level',
  severity: 'warning',
  online: false,
  async run(ctx) {
    const r = await readStoreFile(ctx, PAY_KEY_FILE, MAX_PAY_KEY_BYTES);
    const parsed = r !== 'no-store' && r.kind === 'ok' ? parsePayKeyPublic(r.text) : undefined;
    if (r !== 'no-store' && r.kind === 'ok') for (const s of parsed?.secrets ?? []) ctx.secrets.add(s);
    if (parsed === undefined) return { status: 'skip', detail: detail.fixed('payKeyUnknown') };
    if (parsed.protection === 'dpapi') return { status: 'ok', detail: detail.fixed('payKeyDpapi') };
    // A plain file is the POSIX design (mode 0600). On Windows it is not encrypted.
    if (ctx.ports.fs.platform() !== 'win32') return { status: 'ok', detail: detail.fixed('payKeyPlainFile') };
    return { status: 'warn', detail: detail.fixed('payKeyPlainFileWeak'), fix: fix('payKeygen') };
  },
};

const payMandates: Check = {
  id: 'pay.mandates',
  name: 'Mandate_Store is valid',
  severity: 'warning',
  online: false,
  async run(ctx) {
    const r = await readStoreFile(ctx, MANDATES_FILE, MAX_MANDATE_STORE_BYTES);
    if (r === 'no-store') return noStore;
    if (r.kind === 'missing') return { status: 'ok', detail: detail.fixed('payMandatesNone') };
    const count = r.kind === 'ok' ? countMandates(r.text) : undefined;
    if (count === undefined) {
      return { status: 'warn', detail: detail.fixed('payMandatesBad'), fix: fix('payMandates') };
    }
    return { status: 'ok', detail: detail.payMandates(count) };
  },
};

const payLedger: Check = {
  id: 'pay.ledger',
  name: 'Spend ledger is readable',
  severity: 'warning',
  online: false,
  async run(ctx) {
    const r = await readStoreFile(ctx, LEDGER_FILE, MAX_LEDGER_BYTES);
    if (r === 'no-store') return noStore;
    if (r.kind === 'missing') return { status: 'ok', detail: detail.fixed('payLedgerNone') };
    const count = r.kind === 'ok' ? countLedgerEntries(r.text) : undefined;
    if (count === undefined) {
      return { status: 'warn', detail: detail.fixed('payLedgerBad'), fix: fix('payLedger') };
    }
    return { status: 'ok', detail: detail.payLedger(count) };
  },
};

type Servers = { readonly kind: 'none' } | { readonly kind: 'ok'; readonly servers: Readonly<Record<string, unknown>> };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function mcpServers(ctx: DoctorContext, base: string): Promise<Servers> {
  try {
    const r = await ctx.ports.fs.readText(pathApi(ctx).join(base, MCP_SETTINGS), DEFAULTS.envMaxBytes);
    if (r.kind !== 'ok') return { kind: 'none' };
    const data: unknown = JSON.parse(r.text.charCodeAt(0) === 0xfeff ? r.text.slice(1) : r.text);
    const servers = isRecord(data) ? data['mcpServers'] : undefined;
    return isRecord(servers) ? { kind: 'ok', servers } : { kind: 'none' };
  } catch {
    return { kind: 'none' };
  }
}

async function bothSettings(ctx: DoctorContext): Promise<{ workspace: Servers; user: Servers }> {
  return {
    workspace: await mcpServers(ctx, ctx.root),
    user: await mcpServers(ctx, ctx.ports.fs.homedir()),
  };
}

const payRegistered: Check = {
  id: 'pay.registered',
  name: 'ttt-pay is registered',
  severity: 'warning',
  online: false,
  async run(ctx) {
    const { workspace, user } = await bothSettings(ctx);
    const places: { id: MessageId; entry: unknown }[] = [];
    if (workspace.kind === 'ok' && PAY_SERVER_NAME in workspace.servers) {
      places.push({ id: 'payRegisteredWorkspace', entry: workspace.servers[PAY_SERVER_NAME] });
    }
    if (user.kind === 'ok' && PAY_SERVER_NAME in user.servers) {
      places.push({ id: 'payRegisteredUser', entry: user.servers[PAY_SERVER_NAME] });
    }
    if (places.length === 0) {
      return { status: 'warn', detail: detail.fixed('payRegisteredNone'), fix: fix('payRegister') };
    }
    if (!places.some((p) => runsPayServer(p.entry))) {
      return { status: 'warn', detail: detail.fixed('payRegisteredWrong'), fix: fix('payRegister') };
    }
    return { status: 'ok', detail: detail.fixed('payRegistered'), items: places.map((p) => detail.fixed(p.id)) };
  },
};

/** Matchers of the Guard hooks in the user's hooks.json, plus the six shipped ones. */
async function guardMatchers(ctx: DoctorContext): Promise<string[]> {
  const matchers = new Set<string>(CREW_MATCHERS);
  const h = await ctx.shared.hooks();
  if (h.read.kind === 'ok' && isRecord(h.read.value)) {
    for (const hook of FORMATS.crew.hooks(h.read.value) ?? []) {
      if (!isRecord(hook)) continue;
      const m = hook['matcher'];
      const c = hook['command'];
      if (typeof m === 'string' && typeof c === 'string' && GUARD_TARGET.test(c)) matchers.add(m);
    }
  }
  return [...matchers];
}

const payHookMatch: Check = {
  id: 'pay.hooks.match',
  name: 'No Guard matcher matches the Pay_Tool',
  severity: 'required',
  online: false,
  async run(ctx) {
    const matchers = await guardMatchers(ctx);
    const { workspace, user } = await bothSettings(ctx);
    // The registered name, plus any other server (in either settings file) that runs the Pay_Server.
    const names = new Set<string>([PAY_SERVER_NAME]);
    for (const s of [workspace, user]) {
      if (s.kind !== 'ok') continue;
      for (const [name, entry] of Object.entries(s.servers)) if (runsPayServer(entry)) names.add(name);
    }
    const bad: string[] = [];
    for (const name of names) {
      const title = mcpToolTitle(name, PAY_TOOL);
      if (matchers.some((m) => globMatches(m, title))) bad.push(name);
    }
    if (bad.length === 0) return { status: 'ok', detail: detail.fixed('payHookClear') };
    return {
      status: 'fail',
      detail: detail.names(bad.map(safeName), 'payHookMatched'),
      fix: fix('payRename'),
    };
  },
};

async function shippedMatchers(ctx: DoctorContext): Promise<string[] | undefined> {
  try {
    const r = await ctx.ports.fs.readText(pathApi(ctx).join(ctx.root, SHIPPED_HOOKS), DEFAULTS.envMaxBytes);
    if (r.kind !== 'ok') return undefined;
    const data: unknown = JSON.parse(r.text.charCodeAt(0) === 0xfeff ? r.text.slice(1) : r.text);
    const hooks = isRecord(data) ? FORMATS.crew.hooks(data) : undefined;
    if (hooks === undefined) return undefined;
    return hooks.map((h) => (isRecord(h) && typeof h['matcher'] === 'string' ? h['matcher'] : ''));
  } catch {
    return undefined;
  }
}

const payHooksIntact: Check = {
  id: 'pay.hooks.intact',
  name: 'The six Guard hooks are intact',
  severity: 'required',
  online: false,
  async run(ctx) {
    const shipped = await shippedMatchers(ctx);
    if (shipped === undefined || shipped.length !== CREW_MATCHERS.length || shipped.some((m, i) => m !== CREW_MATCHERS[i])) {
      return { status: 'fail', detail: detail.fixed('payHooksShippedChanged'), fix: fix('payHooks') };
    }
    const h = await ctx.shared.hooks();
    if (h.read.kind !== 'ok') {
      return { status: 'fail', detail: detail.fixed('fixFileFirst'), fix: fix('fixFileFirst') };
    }
    const f = validateGuardHooks(h.read.value, { checkout: ctx.root, platform: ctx.ports.fs.platform() });
    const broken = [...new Set([...f.missing, ...f.duplicated, ...f.disabled, ...f.badFlags, ...f.foreignPaths])];
    if (!f.fileValid || broken.length > 0) {
      return {
        status: 'fail',
        detail: f.fileValid ? detail.names(broken.map(safeName), 'payHooksBroken') : detail.fixed('payHooksBroken'),
        fix: fix('hooksSet'),
      };
    }
    return { status: 'ok', detail: detail.fixed('payHooksIntact') };
  },
};

export const payChecks: readonly Check[] = [
  payKey,
  payKeyProtection,
  payMandates,
  payLedger,
  payRegistered,
  payHookMatch,
  payHooksIntact,
];

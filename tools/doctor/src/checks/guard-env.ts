/**
 * Guard settings checks (`guard.env`). Requirement 7.
 * Values read from guard.env are secret-registered by the shared read and are never printed:
 * only fixed catalog text is returned.
 */
import path from 'node:path';
import type { DoctorContext, EnvValues } from '../check-context.js';
import { isHttpUrl, isLocalHttpOrigin, isTelegramChatId, isTelegramToken, parseOrigin } from '../formats.js';
import { detail, fix } from '../safe.js';
import type { Check, CheckOutcome } from '../types.js';

/** Example value of `TTT_WORKSPACE_ROOT` in packages/guard/guard.env.example and the guide. */
const WORKSPACE_ROOT_PLACEHOLDER = 'C:\\path\\to\\trick-or-trust';

type Lookup =
  | { readonly kind: 'values'; readonly values: EnvValues }
  | { readonly kind: 'blocked' };

async function lookup(ctx: DoctorContext): Promise<Lookup> {
  const g = await ctx.shared.guardEnv();
  return g.read.kind === 'ok' ? { kind: 'values', values: g.read.value } : { kind: 'blocked' };
}

const blocked: CheckOutcome = {
  status: 'fail',
  detail: detail.fixed('fixFileFirst'),
  fix: fix('fixFileFirst'),
};

function fail(message: Parameters<typeof detail.fixed>[0], fixId: Parameters<typeof fix>[0]): CheckOutcome {
  return { status: 'fail', detail: detail.fixed(message), fix: fix(fixId) };
}

/** Slash and case normalization for comparing paths. */
export function normalizePath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '').toLowerCase();
}

export function isPlaceholderRoot(p: string): boolean {
  return normalizePath(p) === normalizePath(WORKSPACE_ROOT_PLACEHOLDER);
}

const file: Check = {
  id: 'guardenv.file',
  name: 'guard.env exists and is readable',
  severity: 'required',
  online: false,
  async run(ctx) {
    const g = await ctx.shared.guardEnv();
    if (g.read.kind === 'ok') return { status: 'ok', detail: detail.fixed('guardEnvOk') };
    if (g.read.kind === 'missing') return fail('fileMissing', 'guardEnvFile');
    return fail('guardEnvUnparseable', 'guardEnvFile');
  },
};

const outsideGit: Check = {
  id: 'guardenv.outside-git',
  name: 'guard.env is outside git work trees',
  severity: 'required',
  online: false,
  async run(ctx) {
    const g = await ctx.shared.guardEnv();
    if (g.path === '') return fail('guardEnvUnparseable', 'guardEnvFile');
    const p = ctx.ports.fs.platform() === 'win32' ? path.win32 : path.posix;
    let dir = p.dirname(g.path);
    for (;;) {
      if (await ctx.ports.fs.exists(p.join(dir, '.git'))) {
        return fail('guardEnvInsideGit', 'guardEnvOutsideGit');
      }
      const parent = p.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return { status: 'ok', detail: detail.fixed('guardEnvOutsideGit') };
  },
};

const relayOrigin: Check = {
  id: 'guardenv.relay-origin',
  name: 'TTT_RELAY_ORIGIN',
  severity: 'required',
  online: false,
  async run(ctx) {
    const env = await lookup(ctx);
    if (env.kind === 'blocked') return blocked;
    const v = env.values.TTT_RELAY_ORIGIN;
    if (v === undefined || !parseOrigin(v)) return fail('relayOriginBad', 'guardRelayOrigin');
    return { status: 'ok', detail: detail.format('origin') };
  },
};

const walletUrl: Check = {
  id: 'guardenv.wallet-url',
  name: 'TTT_WALLET_URL',
  severity: 'required',
  online: false,
  async run(ctx) {
    const env = await lookup(ctx);
    if (env.kind === 'blocked') return blocked;
    const v = env.values.TTT_WALLET_URL;
    if (v === undefined || !isHttpUrl(v)) return fail('walletUrlBad', 'guardWalletUrl');
    return { status: 'ok', detail: detail.format('httpUrl') };
  },
};

const telegramToken: Check = {
  id: 'guardenv.telegram-token',
  name: 'TTT_TELEGRAM_BOT_TOKEN',
  severity: 'required',
  online: false,
  async run(ctx) {
    const env = await lookup(ctx);
    if (env.kind === 'blocked') return blocked;
    const v = env.values.TTT_TELEGRAM_BOT_TOKEN;
    if (v === undefined || !isTelegramToken(v)) return fail('telegramTokenBad', 'guardTelegramToken');
    return { status: 'ok', detail: detail.ok() };
  },
};

const telegramChat: Check = {
  id: 'guardenv.telegram-chat',
  name: 'TTT_TELEGRAM_CHAT_ID',
  severity: 'required',
  online: false,
  async run(ctx) {
    const env = await lookup(ctx);
    if (env.kind === 'blocked') return blocked;
    const v = env.values.TTT_TELEGRAM_CHAT_ID;
    if (v === undefined || !isTelegramChatId(v)) return fail('telegramChatBad', 'guardTelegramChat');
    return { status: 'ok', detail: detail.format('telegramChatId') };
  },
};

const workspaceRoot: Check = {
  id: 'guardenv.workspace-root',
  name: 'TTT_WORKSPACE_ROOT',
  severity: 'required',
  online: false,
  async run(ctx) {
    const env = await lookup(ctx);
    if (env.kind === 'blocked') return blocked;
    const v = env.values.TTT_WORKSPACE_ROOT;
    if (v === undefined || v.trim() === '' || isPlaceholderRoot(v)) {
      return fail('workspaceRootBad', 'guardWorkspaceRoot');
    }
    if (!(await ctx.ports.fs.isDirectory(v))) return fail('workspaceRootBad', 'guardWorkspaceRoot');
    return { status: 'ok', detail: detail.fixed('workspaceRootOk') };
  },
};

const devFlag: Check = {
  id: 'guardenv.dev-flag',
  name: 'TTT_GUARD_DEV',
  severity: 'required',
  online: false,
  async run(ctx) {
    const env = await lookup(ctx);
    if (env.kind === 'blocked') return blocked;
    const origin = env.values.TTT_RELAY_ORIGIN;
    if (origin === undefined || !isLocalHttpOrigin(origin)) {
      return { status: 'skip', detail: detail.fixed('devFlagNotNeeded') };
    }
    if (env.values.TTT_GUARD_DEV !== '1') return fail('devFlagBad', 'guardDevFlag');
    return { status: 'ok', detail: detail.fixed('devFlagOk') };
  },
};

export const guardEnvChecks: readonly Check[] = [
  file,
  outsideGit,
  relayOrigin,
  walletUrl,
  telegramToken,
  telegramChat,
  workspaceRoot,
  devFlag,
];

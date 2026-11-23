/**
 * Online checks (Requirement 10). GET only, 5 second timeout each, no request body.
 * Status codes print as `HTTP <n>`; response bodies are never printed. The Telegram
 * token is read in memory and used only to build the getMe URL.
 */
import type { DoctorContext } from '../check-context.js';
import { DEFAULTS } from '../defaults.js';
import { parseOrigin } from '../formats.js';
import type { NetResult } from '../ports.js';
import { detail, fix } from '../safe.js';
import type { FixId } from '../safe.js';
import type { Check, CheckOutcome } from '../types.js';

const PUBLIC_BASE_URL_VAR = 'PUBLIC_BASE_URL';
const WALLET_DID_VAR = 'VITE_REGISTRY_DID';
const RELAY_ORIGIN_VAR = 'TTT_RELAY_ORIGIN';
const TELEGRAM_TOKEN_VAR = 'TTT_TELEGRAM_BOT_TOKEN';
const CORS_HEADER = 'access-control-allow-origin';

const isOk = (status: number): boolean => status >= 200 && status < 300;

function validOrigin(value: string | undefined, fallback: string): string {
  if (value === undefined) return fallback;
  const trimmed = value.trim().replace(/\/+$/, '');
  return parseOrigin(trimmed) ? trimmed : fallback;
}

async function registryOrigin(ctx: DoctorContext): Promise<string> {
  const r = await ctx.shared.registryEnv();
  return validOrigin(r.kind === 'ok' ? r.value[PUBLIC_BASE_URL_VAR] : undefined, DEFAULTS.registryOrigin);
}

async function relayOrigin(ctx: DoctorContext): Promise<string> {
  const g = await ctx.shared.guardEnv();
  return validOrigin(g.read.kind === 'ok' ? g.read.value[RELAY_ORIGIN_VAR] : undefined, DEFAULTS.relayOrigin);
}

/** timeout and error results become a fixed FAIL naming the service in the Fix_Line. */
function failure(res: NetResult, service: FixId): CheckOutcome | undefined {
  if (res.kind === 'timeout') {
    return { status: 'fail', detail: detail.fixed('timeout'), fix: fix(service) };
  }
  if (res.kind === 'error') {
    return { status: 'fail', detail: detail.fixed('unreachable'), fix: fix(service) };
  }
  return undefined;
}

function get(ctx: DoctorContext, url: string, extra?: { headers?: Record<string, string>; readBody?: boolean }) {
  return ctx.ports.net.get(url, {
    timeoutMs: DEFAULTS.onlineTimeoutMs,
    readBody: extra?.readBody ?? false,
    ...(extra?.headers ? { headers: extra.headers } : {}),
  });
}

function didOf(body: string | undefined): string | undefined {
  if (body === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const did = (parsed as Record<string, unknown>).did;
    return typeof did === 'string' && did !== '' ? did : undefined;
  } catch {
    return undefined;
  }
}

const registryReachable: Check = {
  id: 'online.registry-reachable',
  name: 'Registry reachable',
  severity: 'required',
  online: true,
  async run(ctx): Promise<CheckOutcome> {
    const res = await get(ctx, `${await registryOrigin(ctx)}/registry-key`);
    const failed = failure(res, 'startRegistry');
    if (failed) return failed;
    if (res.kind === 'response' && isOk(res.status)) {
      return { status: 'ok', detail: detail.fixed('registryReachable') };
    }
    return {
      status: 'fail',
      detail: detail.status(res.kind === 'response' ? res.status : 0),
      fix: fix('startRegistry'),
    };
  },
};

const registryDid: Check = {
  id: 'online.registry-did',
  name: 'Registry DID matches Wallet',
  severity: 'required',
  online: true,
  async run(ctx): Promise<CheckOutcome> {
    const wallet = await ctx.shared.walletEnv();
    const walletDid = wallet.kind === 'ok' ? wallet.value[WALLET_DID_VAR] : undefined;
    if (walletDid === undefined || walletDid === '') {
      return { status: 'fail', detail: detail.fixed('registryDidUnavailable'), fix: fix('walletDid') };
    }
    const res = await get(ctx, `${await registryOrigin(ctx)}/registry-key`, { readBody: true });
    const failed = failure(res, 'startRegistry');
    if (failed) return failed;
    if (res.kind !== 'response' || !isOk(res.status)) {
      return {
        status: 'fail',
        detail: detail.status(res.kind === 'response' ? res.status : 0),
        fix: fix('startRegistry'),
      };
    }
    const did = didOf(res.body);
    if (did === undefined) {
      return { status: 'fail', detail: detail.fixed('registryAnswerBad'), fix: fix('startRegistry') };
    }
    if (did !== walletDid) {
      return { status: 'fail', detail: detail.fixed('registryDidMismatch'), fix: fix('registryDidSync') };
    }
    return { status: 'ok', detail: detail.fixed('registryDidOk') };
  },
};

const relayCors: Check = {
  id: 'online.relay-cors',
  name: 'Relay allows the Wallet',
  severity: 'required',
  online: true,
  async run(ctx): Promise<CheckOutcome> {
    const origin = DEFAULTS.walletOrigin;
    const res = await get(ctx, `${await relayOrigin(ctx)}/v1/challenges/doctor-probe`, {
      headers: { Origin: origin },
    });
    const failed = failure(res, 'startRelay');
    if (failed) return failed;
    if (res.kind === 'response' && res.headers.get(CORS_HEADER) === origin) {
      return { status: 'ok', detail: detail.fixed('relayCorsOk') };
    }
    return { status: 'fail', detail: detail.fixed('relayCorsBad'), fix: fix('relayCors') };
  },
};

const walletUp: Check = {
  id: 'online.wallet',
  name: 'Wallet dev server',
  severity: 'required',
  online: true,
  async run(ctx): Promise<CheckOutcome> {
    const res = await get(ctx, `${DEFAULTS.walletOrigin}/`);
    const failed = failure(res, 'startWallet');
    if (failed) return failed;
    return { status: 'ok', detail: detail.fixed('walletUp') };
  },
};

const telegram: Check = {
  id: 'online.telegram',
  name: 'Telegram bot token',
  severity: 'required',
  online: true,
  async run(ctx): Promise<CheckOutcome> {
    const g = await ctx.shared.guardEnv();
    const token = g.read.kind === 'ok' ? g.read.value[TELEGRAM_TOKEN_VAR] : undefined;
    if (token === undefined || token === '') {
      return { status: 'fail', detail: detail.fixed('telegramUnavailable'), fix: fix('guardTelegramToken') };
    }
    ctx.secrets.add(token);
    const res = await get(ctx, `https://api.telegram.org/bot${token}/getMe`);
    const failed = failure(res, 'telegramToken');
    if (failed) return failed;
    if (res.kind === 'response' && isOk(res.status)) {
      return { status: 'ok', detail: detail.fixed('telegramOk') };
    }
    return {
      status: 'fail',
      detail: detail.status(res.kind === 'response' ? res.status : 0),
      fix: fix('telegramToken'),
    };
  },
};

export const onlineChecks: readonly Check[] = [registryReachable, registryDid, relayCors, walletUp, telegram];

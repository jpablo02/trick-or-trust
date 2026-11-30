// `ttt-pay connect` (one-qr-connect, Requirements 1, 2, 4 and 5). Posts a Binding_Offer and a Mandate_Offer to the Relay,
// shows ONE QR code (`trickortrust://connect?v=1&...`), waits for the binding, verifies it as `ttt-agent bind` does, stores it,
// then waits for the mandate and stores it with the same checks as `ttt-pay mandate receive`.
// The two pairing codes live in memory only. No code, credential or key is ever written to the output.
// `bind.ts` and `mandate-receive.ts` stay unchanged: the small private pieces they use are copied here.
import {
  BINDING_FILE,
  createTty,
  generateVapidKeys,
  joinPath,
  loadEnvSources,
  mergeConfigSources,
  readAgentIdentity,
  resolveStoreDir,
  STORE_FORMAT_VERSION,
  type BindingFile,
  type Tty,
  type VapidKeys,
} from '@trick-or-trust/guard';
import { encodeConnectPayload, isOfferId, isRelayOrigin } from '@trick-or-trust/guard/wire';
import {
  canonicalOrigin,
  didToJwk,
  emptyRevocationList,
  jwkToDid,
  MAX_PAYMENT_UNITS,
  ownerFingerprint,
  verifyBinding,
  type BindingClaims,
} from '@trick-or-trust/seal';
import { loadPayConfigFromSources, SHOP_ORIGIN_INVALID } from '../config.js';
import { readPayKeyPublic } from '../pay-key.js';
import { dpapiOf, productionDeps, type CommandDeps } from './common.js';
import { preparePush, receivePush, type ConnectPushIo } from './connect-push.js';
import type { CommandHandler } from './dispatch.js';
import { acceptCredential, loadIntakeContext } from './mandate-intake.js';
import { guardQrRenderer } from './mandate-receive.js';

export const CONNECT_POLL_INTERVAL_MS = 2000;
export const CONNECT_TIMEOUT_MS = 300_000;
export const CONNECT_CONFIRM_TIMEOUT_MS = 60_000;
const POST_TIMEOUT_MS = 5000;
const POLL_REQUEST_TIMEOUT_MS = 5000;
const PAIRING_CODE_BYTES = 32;
const BINDING_FILE_MODE = 0o600;
const RELAY_VAR = 'TTT_RELAY_ORIGIN';

export const DEFAULT_MAX_PER_PAYMENT_UNITS = 20_000n;
export const DEFAULT_MAX_PER_DAY_UNITS = 100_000n;
export const DEFAULT_DAYS = '90';
const VALID_DAYS: readonly string[] = ['7', '30', '90'];
const UNITS_PER_USDC = 1_000_000n;
const USDC_TEXT = /^(0|[1-9][0-9]{0,9})(?:\.([0-9]{1,6}))?$/;
/** The short Owner fingerprint shown in the Wallet (XXXX-XXXX-XXXX-XXXX). It is not a DID. */
const FINGERPRINT_RE = /^[0-9A-Fa-f]{4}(-[0-9A-Fa-f]{4}){3}$/;

/** English texts of `ttt-pay connect`. No text holds a pairing code, a credential or a key. */
export const CONNECT_MESSAGES = {
  usage:
    'usage: ttt-pay connect [--counterparty <origin>] [--max-per-payment <usdc>] [--max-per-day <usdc>] [--days 7|30|90] [--relay <origin>] [--owner <did:jwk>]\n',
  settings: 'Error: the settings cannot be used ({code}).',
  shopOriginInvalid: 'Error: TTT_SHOP_ORIGIN is not a valid origin. Use an origin like https://shop.example.',
  counterpartyMissing: 'Error: no counterparty. Set TTT_SHOP_ORIGIN or pass --counterparty <origin>.',
  amountZero: 'Error: {field} must be more than zero.',
  amountTooLarge: 'Error: {field} is too large (at most 1000 USDC).',
  perPaymentAboveDay: 'Error: --max-per-payment must not be more than --max-per-day.',
  ownerInvalid: 'Error: the --owner value is not a valid did:jwk identifier.',
  ownerIsFingerprint: 'This looks like a fingerprint. --owner needs your full DID: in the Wallet, open Identity and press Copy.',
  keyMissing: 'Error: no agent key found. Run "ttt-agent init" first.',
  keyUnreadable: 'Error: the agent key file cannot be read or is not valid.',
  keyUndecryptable: 'Error: the agent key exists but cannot be decrypted (other Windows user or damaged). Do not run "ttt-agent init".',
  payKeyMissing: 'Error: no payment key found. Run "ttt-pay keygen" first.',
  payKeyUnreadable: 'Error: the payment key file cannot be read or is not valid.',
  relayMissing: 'Error: no Relay origin. Set TTT_RELAY_ORIGIN or pass --relay <origin>.',
  relayInvalid: 'Error: the Relay origin is not valid (use https://host or http://localhost).',
  offerFailed: 'Error: the connect offers could not be posted to the Relay.',
  scanIntro: 'Scan this QR code with the Trick or Trust Wallet to connect this agent and set its limits:',
  scanFallback: 'Cannot scan? Copy the one line below and paste it into the Wallet.',
  agentFingerprint: (fp: string): string => `Agent fingerprint: ${fp}`,
  waiting: 'Waiting for the Owner to connect the agent (up to 5 minutes)...',
  timedOut: 'Error: connecting timed out. No binding was stored.',
  rejected: (reason: string): string => `Error: the binding credential was rejected (${reason}). Nothing was stored.`,
  subjectMismatch: 'Error: the binding credential is not for this agent key. Nothing was stored.',
  ownerMismatch: 'Error: the binding Owner is not the pinned Owner. Nothing was stored.',
  pinnedFingerprint: (fp: string): string => `Pinned Owner fingerprint:   ${fp}`,
  receivedFingerprint: (fp: string): string => `Received Owner fingerprint: ${fp}`,
  ownerFingerprint: (fp: string): string => `Owner fingerprint: ${fp}`,
  needOwnerFlag: 'Error: no terminal to confirm the Owner. Run connect again with --owner <did:jwk>. Nothing was stored.',
  confirmPrompt: 'Does this fingerprint match the one in your Wallet? Type y to confirm: ',
  notConfirmed: 'Error: the binding was not confirmed. Nothing was stored.',
  storeFailed: 'Error: the binding credential could not be saved.',
  bindingStored: (expiry: string): string => `Binding stored. The agent is bound to its Owner until ${expiry}.`,
  limitsMissing:
    'The agent is connected, but the limits were not received. Run "ttt-pay mandate receive" to get them. The binding was kept.',
  limitsRefused:
    'The agent is connected, but the limits were not stored. Run "ttt-pay mandate receive" to try again. The binding was kept.',
  connected: 'Connected. The binding and the mandate are stored.',
  alertsTelegram: 'Alerts will go to Telegram.',
  alertsOn: 'Alerts on: approval requests go to your Wallet.',
} as const;

/** The seams `ttt-pay connect` needs on top of the shared command seams. Tests fill them with fakes. */
export interface ConnectDeps extends CommandDeps {
  /** Terminal for the Owner confirmation. */
  readonly tty: Pick<Tty, 'isInteractive' | 'readLine'>;
  /** Draws a terminal QR code for the text. `undefined` means no QR code can be drawn: the text is still shown. */
  readonly renderQr?: ((text: string) => Promise<string | undefined>) | undefined;
  /** Test seam: makes the VAPID keys when none are stored. Defaults to the web-push library. */
  readonly generateVapid?: (() => VapidKeys) | undefined;
}

/** Raw option text, as typed. `runConnect` validates it. */
export interface ConnectOptions {
  readonly counterparty?: string | undefined;
  readonly maxPerPaymentUsdc?: string | undefined;
  readonly maxPerDayUsdc?: string | undefined;
  readonly days?: string | undefined;
  readonly relayOrigin?: string | undefined;
  readonly owner?: string | undefined;
}

type Amount = { readonly kind: 'ok'; readonly units: bigint } | { readonly kind: 'malformed' } | { readonly kind: 'zero' } | { readonly kind: 'large' };

/** Decimal USDC text to integer base units with BigInt only. No floating-point arithmetic. */
function parseAmount(text: string | undefined, fallback: bigint): Amount {
  if (text === undefined) return { kind: 'ok', units: fallback };
  const match = USDC_TEXT.exec(text);
  if (match === null) return { kind: 'malformed' };
  const units = BigInt(match[1] as string) * UNITS_PER_USDC + BigInt((match[2] ?? '').padEnd(6, '0') || '0');
  if (units === 0n) return { kind: 'zero' };
  if (units > BigInt(MAX_PAYMENT_UNITS)) return { kind: 'large' };
  return { kind: 'ok', units };
}

const canonicalDid = (did: string): string | undefined => {
  const jwk = didToJwk(did);
  if (!jwk.ok) return undefined;
  const back = jwkToDid(jwk.value);
  return back.ok ? back.value : undefined;
};

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}

async function relayOf(deps: CommandDeps, flag: string | undefined): Promise<string | undefined> {
  if (flag !== undefined) return flag;
  const sources = await loadEnvSources({ fs: deps.fs, env: (name) => deps.proc.env(name) });
  if (!sources.ok) return undefined;
  return mergeConfigSources(sources.value.fileValues, (name) => deps.proc.env(name))[RELAY_VAR];
}

export async function postOffer(deps: CommandDeps, relay: string, agentDid: string, pairingCode: string): Promise<string | undefined> {
  try {
    const res = await deps.net.request({
      method: 'POST',
      url: `${relay}/v1/bindings`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentDid, pairingCode }),
      timeoutMs: POST_TIMEOUT_MS,
    });
    if (res.status !== 201) return undefined;
    const id = field(parseJson(res.body), 'id');
    return isOfferId(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Polls every 2 s until a credential arrives or the deadline (300 s after the post time) passes. */
export async function pollCredential(deps: CommandDeps, relay: string, offerId: string, pairingCode: string, postedAt: number): Promise<string | undefined> {
  const deadline = postedAt + CONNECT_TIMEOUT_MS;
  while (deps.clock.now() < deadline) {
    try {
      const res = await deps.net.request({
        method: 'GET',
        url: `${relay}/v1/bindings/${offerId}/credential`,
        headers: { 'x-pairing-code': pairingCode },
        timeoutMs: POLL_REQUEST_TIMEOUT_MS,
      });
      if (res.status === 200) {
        const credential = field(parseJson(res.body), 'credential');
        if (typeof credential === 'string' && credential.length > 0) return credential;
      }
    } catch {
      // A transport failure is retried on the next tick.
    }
    const remaining = deadline - deps.clock.now();
    if (remaining <= 0) break;
    await deps.clock.sleep(Math.min(CONNECT_POLL_INTERVAL_MS, remaining));
  }
  return undefined;
}

type Verified = { ok: true; claims: BindingClaims } | { ok: false; reason: string };

async function verify(deps: CommandDeps, credential: string): Promise<Verified> {
  try {
    const r = await verifyBinding({ credential, revocations: emptyRevocationList() }, { clock: deps.clock.now });
    return r.ok ? { ok: true, claims: r.value } : { ok: false, reason: r.reason };
  } catch {
    return { ok: false, reason: 'verification_failed' };
  }
}

/** Asks for `y` within 60 s. EOF, any other answer and a timeout all mean "not confirmed". */
async function confirm(deps: ConnectDeps): Promise<boolean> {
  const abort = new AbortController();
  void deps.clock.sleep(CONNECT_CONFIRM_TIMEOUT_MS, abort.signal).then(
    () => abort.abort(),
    () => undefined,
  );
  try {
    const answer = await deps.tty.readLine(CONNECT_MESSAGES.confirmPrompt, abort.signal);
    return answer !== undefined && /^[yY]$/.test(answer.trim());
  } catch {
    return false;
  } finally {
    abort.abort();
  }
}

const PUSH_IO: ConnectPushIo = { postOffer, pollCredential };

/** Returns the exit code: 0 only after the binding and the mandate are both stored, 2 for a malformed flag, 1 otherwise. */
export async function runConnect(deps: ConnectDeps, options: ConnectOptions = {}): Promise<0 | 1 | 2> {
  const { out } = deps;
  const fail = (text: string): 1 => {
    out.writeError(`${text}\n`);
    return 1;
  };
  const usage = (): 2 => {
    out.writeError(CONNECT_MESSAGES.usage);
    return 2;
  };

  // 1. Everything local, before any network call. Malformed flags first (exit 2).
  if (options.days !== undefined && !VALID_DAYS.includes(options.days)) return usage();
  const days = options.days ?? DEFAULT_DAYS;
  const perPayment = parseAmount(options.maxPerPaymentUsdc, DEFAULT_MAX_PER_PAYMENT_UNITS);
  const perDay = parseAmount(options.maxPerDayUsdc, DEFAULT_MAX_PER_DAY_UNITS);
  if (perPayment.kind === 'malformed' || perDay.kind === 'malformed') return usage();
  let flagCounterparty: string | undefined;
  if (options.counterparty !== undefined) {
    const origin = canonicalOrigin(options.counterparty);
    if (!origin.ok) return usage();
    flagCounterparty = origin.value;
  }
  let pinned: string | undefined;
  if (options.owner !== undefined) {
    if (FINGERPRINT_RE.test(options.owner.trim())) {
      out.writeError(`${CONNECT_MESSAGES.ownerIsFingerprint}\n`);
      return 2;
    }
    pinned = canonicalDid(options.owner);
    if (pinned === undefined) {
      out.writeError(`${CONNECT_MESSAGES.ownerInvalid}\n`);
      return 2;
    }
  }
  if (options.relayOrigin !== undefined && options.relayOrigin.length === 0) return usage();

  // Limits rules (exit 1), naming the offending value.
  if (perPayment.kind === 'zero') return fail(CONNECT_MESSAGES.amountZero.replace('{field}', '--max-per-payment'));
  if (perDay.kind === 'zero') return fail(CONNECT_MESSAGES.amountZero.replace('{field}', '--max-per-day'));
  if (perPayment.kind === 'large') return fail(CONNECT_MESSAGES.amountTooLarge.replace('{field}', '--max-per-payment'));
  if (perDay.kind === 'large') return fail(CONNECT_MESSAGES.amountTooLarge.replace('{field}', '--max-per-day'));
  if (perPayment.units > perDay.units) return fail(CONNECT_MESSAGES.perPaymentAboveDay);

  // Settings, counterparty, agent key, payer address and relay.
  const config = await loadPayConfigFromSources({ fs: deps.fs, proc: deps.proc }).catch(() => undefined);
  if (config === undefined) return fail(CONNECT_MESSAGES.settings.replace('{code}', 'internal_error'));
  if (!config.ok) {
    return fail(CONNECT_MESSAGES.settings.replace('{code}', config.error.code));
  }
  // An invalid TTT_SHOP_ORIGIN matters only here, and only when --counterparty does not replace it.
  if (flagCounterparty === undefined && config.value.shopOrigin === SHOP_ORIGIN_INVALID) return fail(CONNECT_MESSAGES.shopOriginInvalid);
  const counterparty = flagCounterparty ?? (config.value.shopOrigin === SHOP_ORIGIN_INVALID ? undefined : config.value.shopOrigin);
  if (counterparty === undefined) return fail(CONNECT_MESSAGES.counterpartyMissing);

  const storeDir = resolveStoreDir(deps.fs, config.value.base.agentStore);
  const identity = await readAgentIdentity(deps.fs, storeDir, dpapiOf(deps));
  if (!identity.ok) {
    return fail(
      identity.reason === 'missing' ? CONNECT_MESSAGES.keyMissing : identity.reason === 'undecryptable' ? CONNECT_MESSAGES.keyUndecryptable : CONNECT_MESSAGES.keyUnreadable,
    );
  }
  const { agentDid } = identity.value;
  const agentFp = await ownerFingerprint(agentDid);
  if (!agentFp.ok) return fail(CONNECT_MESSAGES.keyUnreadable);
  const payKey = await readPayKeyPublic(deps.fs, storeDir);
  if (!payKey.ok) return fail(payKey.reason === 'missing' ? CONNECT_MESSAGES.payKeyMissing : CONNECT_MESSAGES.payKeyUnreadable);
  const relay = await relayOf(deps, options.relayOrigin);
  if (relay === undefined || relay.length === 0) return fail(CONNECT_MESSAGES.relayMissing);
  if (!isRelayOrigin(relay)) return fail(CONNECT_MESSAGES.relayInvalid);

  // 2. Post the two offers, each with its own pairing code. The codes stay in memory.
  const bindingCode = Buffer.from(deps.random(PAIRING_CODE_BYTES)).toString('base64url');
  const mandateCode = Buffer.from(deps.random(PAIRING_CODE_BYTES)).toString('base64url');
  const bindingId = await postOffer(deps, relay, agentDid, bindingCode);
  if (bindingId === undefined) return fail(CONNECT_MESSAGES.offerFailed);
  // One deadline for both polls, counted from the post time.
  const postedAt = deps.clock.now();
  const mandateId = await postOffer(deps, relay, agentDid, mandateCode);
  if (mandateId === undefined) return fail(CONNECT_MESSAGES.offerFailed);
  // The third (push) offer is best effort: any failure drops the push fields and alerts go to Telegram.
  const push = await preparePush(deps, PUSH_IO, relay, storeDir, agentDid, deps.generateVapid ?? generateVapidKeys);

  // 3. Show the QR code, the same text on one line and the agent fingerprint.
  const payloadText = encodeConnectPayload({
    did: agentDid,
    relay,
    bindingId,
    mandateId,
    payer: payKey.address,
    counterparty,
    maxPerPayment: perPayment.units.toString(),
    maxPerDay: perDay.units.toString(),
    days,
    ...(push !== undefined ? push.fields : {}),
  });
  let qr: string | undefined;
  try {
    qr = await deps.renderQr?.(payloadText);
  } catch {
    qr = undefined;
  }
  out.write(
    `${CONNECT_MESSAGES.scanIntro}\n${qr === undefined ? '' : `${qr}\n`}${CONNECT_MESSAGES.scanFallback}\n${payloadText}\n${CONNECT_MESSAGES.agentFingerprint(agentFp.value)}\n${CONNECT_MESSAGES.waiting}\n`,
  );

  // 4. Wait for the binding, verify it as `ttt-agent bind` does, confirm, store.
  const credential = await pollCredential(deps, relay, bindingId, bindingCode, postedAt);
  if (credential === undefined) return fail(CONNECT_MESSAGES.timedOut);
  const verified = await verify(deps, credential);
  if (!verified.ok) return fail(CONNECT_MESSAGES.rejected(verified.reason));
  const { claims } = verified;
  const cnfDid = jwkToDid(claims.cnf.jwk);
  const ownerDid = canonicalDid(claims.iss);
  const subjectOk = claims.sub === agentDid && cnfDid.ok && cnfDid.value === agentDid && ownerDid !== undefined;
  if (!subjectOk) return fail(CONNECT_MESSAGES.subjectMismatch);
  const received = await ownerFingerprint(ownerDid);
  if (!received.ok) return fail(CONNECT_MESSAGES.rejected(received.reason));

  if (pinned !== undefined) {
    if (pinned !== ownerDid) {
      const pinnedFp = await ownerFingerprint(pinned);
      out.writeError(
        `${CONNECT_MESSAGES.ownerMismatch}\n${CONNECT_MESSAGES.pinnedFingerprint(pinnedFp.ok ? pinnedFp.value : '?')}\n${CONNECT_MESSAGES.receivedFingerprint(received.value)}\n`,
      );
      return 1;
    }
    out.write(`${CONNECT_MESSAGES.ownerFingerprint(received.value)}\n`);
  } else {
    if (!deps.tty.isInteractive()) return fail(CONNECT_MESSAGES.needOwnerFlag);
    out.write(`${CONNECT_MESSAGES.ownerFingerprint(received.value)}\n`);
    if (!(await confirm(deps))) return fail(CONNECT_MESSAGES.notConfirmed);
  }

  const file: BindingFile = { v: STORE_FORMAT_VERSION, credential };
  try {
    await deps.fs.writeFileAtomic(joinPath(deps.fs, storeDir, BINDING_FILE), `${JSON.stringify(file)}\n`, BINDING_FILE_MODE);
  } catch {
    return fail(CONNECT_MESSAGES.storeFailed);
  }
  out.write(`${CONNECT_MESSAGES.bindingStored(new Date(claims.exp * 1000).toISOString())}\n`);

  // 5. Wait for the mandate with the same deadline. From here on a failure keeps binding.json.
  const delivery = await pollCredential(deps, relay, mandateId, mandateCode, postedAt);
  if (delivery === undefined) return fail(CONNECT_MESSAGES.limitsMissing);
  const setup = await loadIntakeContext(deps);
  if (!setup.ok) {
    out.writeError(`${setup.message}\n`);
    return fail(CONNECT_MESSAGES.limitsRefused);
  }
  const accepted = await acceptCredential(deps, setup.context, delivery);
  if (accepted !== 0) return fail(CONNECT_MESSAGES.limitsRefused);
  out.write(`${CONNECT_MESSAGES.connected}\n`);
  // Alerts: nothing here changes the outcome or the exit code.
  const stored = push !== undefined && (await receivePush(deps, PUSH_IO, relay, storeDir, push, postedAt));
  out.write(`${stored ? CONNECT_MESSAGES.alertsOn : CONNECT_MESSAGES.alertsTelegram}\n`);
  return 0;
}

const VALUE_FLAGS = {
  '--counterparty': 'counterparty',
  '--max-per-payment': 'maxPerPaymentUsdc',
  '--max-per-day': 'maxPerDayUsdc',
  '--days': 'days',
  '--relay': 'relayOrigin',
  '--owner': 'owner',
} as const satisfies Record<string, keyof ConnectOptions>;

/** `--flag value` or `--flag=value`. An unknown flag, a repeated flag, a missing or empty value is malformed. */
export function parseConnectArgs(args: readonly string[]): { ok: true; options: ConnectOptions } | { ok: false } {
  const options: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    if (!Object.hasOwn(VALUE_FLAGS, name)) return { ok: false };
    const key = VALUE_FLAGS[name as keyof typeof VALUE_FLAGS];
    let value: string | undefined;
    if (eq === -1) {
      value = args[i + 1];
      i++;
    } else {
      value = arg.slice(eq + 1);
    }
    if (value === undefined || value.length === 0 || Object.hasOwn(options, key)) return { ok: false };
    options[key] = value;
  }
  return { ok: true, options };
}

export const connectCommand: CommandHandler = async (args, io) => {
  const parsed = parseConnectArgs(args);
  if (!parsed.ok) {
    io.stderr(CONNECT_MESSAGES.usage);
    return 2;
  }
  return runConnect({ ...productionDeps(io), tty: createTty(), renderQr: await guardQrRenderer() }, parsed.options);
};

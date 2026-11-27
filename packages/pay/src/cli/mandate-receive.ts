// `ttt-pay mandate receive` (Requirements 8.1 to 8.3, 8.6 to 8.8). Posts a Mandate_Offer to the Relay with the existing
// binding endpoint, shows a QR code and the `trickortrust://mandate?` text, polls with `X-Pairing-Code` every 2 s for at most
// 300 s (as `ttt-agent bind` does), runs the receive checks on the delivered credential and stores it.
// The pairing code lives in memory only and is never printed.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadEnvSources, mergeConfigSources } from '@trick-or-trust/guard';
import { encodeMandatePayload, isOfferId, isRelayOrigin } from '@trick-or-trust/guard/wire';
import { productionDeps, type CommandDeps } from './common.js';
import type { CommandHandler } from './dispatch.js';
import { acceptCredential, loadIntakeContext, MANDATE_MESSAGES } from './mandate-intake.js';

export const RECEIVE_POLL_INTERVAL_MS = 2000;
export const RECEIVE_TIMEOUT_MS = 300_000;
const POST_TIMEOUT_MS = 5000;
const POLL_REQUEST_TIMEOUT_MS = 5000;
const PAIRING_CODE_BYTES = 32;

export interface ReceiveDeps extends CommandDeps {
  /** Draws a terminal QR code for the text. `undefined` means no QR code can be drawn: the text is still shown. */
  readonly renderQr?: ((text: string) => Promise<string | undefined>) | undefined;
}

export interface ReceiveOptions {
  /** `--relay <origin>`. Defaults to `TTT_RELAY_ORIGIN` (environment or Guard_Env_File). */
  readonly relayOrigin?: string | undefined;
}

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
  return mergeConfigSources(sources.value.fileValues, (name) => deps.proc.env(name))['TTT_RELAY_ORIGIN'];
}

async function postOffer(deps: CommandDeps, relay: string, agentDid: string, pairingCode: string): Promise<string | undefined> {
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

/** Polls every 2 s until a credential arrives or 300 s have passed since the offer was posted. */
async function pollCredential(deps: CommandDeps, relay: string, offerId: string, pairingCode: string, postedAt: number): Promise<string | undefined> {
  const deadline = postedAt + RECEIVE_TIMEOUT_MS;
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
    await deps.clock.sleep(Math.min(RECEIVE_POLL_INTERVAL_MS, remaining));
  }
  return undefined;
}

/** Returns the exit code: 0 when a mandate was stored (or was already stored), 1 otherwise. */
export async function runMandateReceive(deps: ReceiveDeps, options: ReceiveOptions = {}): Promise<0 | 1> {
  const { out } = deps;
  const fail = (text: string): 1 => {
    out.writeError(`${text}\n`);
    return 1;
  };
  // Everything that can be checked without the network comes first, so a failure leaves no offer behind.
  const setup = await loadIntakeContext(deps);
  if (!setup.ok) return fail(setup.message);
  const relay = await relayOf(deps, options.relayOrigin);
  if (relay === undefined || relay.length === 0) return fail(MANDATE_MESSAGES.relayMissing);
  if (!isRelayOrigin(relay)) return fail(MANDATE_MESSAGES.relayInvalid);
  const { context } = setup;
  const agentDid = context.binding.agentDid;

  const pairingCode = Buffer.from(deps.random(PAIRING_CODE_BYTES)).toString('base64url');
  const offerId = await postOffer(deps, relay, agentDid, pairingCode);
  if (offerId === undefined) return fail(MANDATE_MESSAGES.offerFailed);
  const postedAt = deps.clock.now();

  const offerText = encodeMandatePayload({ did: agentDid, relay, id: offerId, payer: context.payerAddress });
  let qr: string | undefined;
  try {
    qr = await deps.renderQr?.(offerText);
  } catch {
    qr = undefined;
  }
  out.write(
    `${MANDATE_MESSAGES.scanIntro}\n${qr === undefined ? '' : `${qr}\n`}${MANDATE_MESSAGES.scanFallback}\n${offerText}\n${MANDATE_MESSAGES.waiting}\n`,
  );

  const credential = await pollCredential(deps, relay, offerId, pairingCode, postedAt);
  if (credential === undefined) return fail(MANDATE_MESSAGES.timedOut);
  return acceptCredential(deps, context, credential);
}

/**
 * The QR renderer of the Guard's own `qrcode` dependency. `@trick-or-trust/guard` does not export a QR helper, and the
 * pay package must not add a dependency, so the module is resolved from the Guard's install. Without it the text is shown alone.
 */
export async function guardQrRenderer(): Promise<((text: string) => Promise<string | undefined>) | undefined> {
  try {
    const guardEntry = fileURLToPath(import.meta.resolve('@trick-or-trust/guard'));
    const qrcode = createRequire(guardEntry)('qrcode') as { toString(text: string, options: { type: 'terminal'; small: boolean }): Promise<string> };
    return (text) => qrcode.toString(text, { type: 'terminal', small: true });
  } catch {
    return undefined;
  }
}

function parseReceiveArgs(args: readonly string[]): { ok: true; relayOrigin: string | undefined } | { ok: false } {
  if (args.length === 0) return { ok: true, relayOrigin: undefined };
  const [first, second, ...rest] = args;
  if (first !== undefined && first.startsWith('--relay=') && second === undefined) {
    const value = first.slice('--relay='.length);
    return value.length > 0 ? { ok: true, relayOrigin: value } : { ok: false };
  }
  if (first === '--relay' && second !== undefined && second.length > 0 && rest.length === 0) return { ok: true, relayOrigin: second };
  return { ok: false };
}

export const mandateReceiveCommand: CommandHandler = async (args, io) => {
  const parsed = parseReceiveArgs(args);
  if (!parsed.ok) {
    io.stderr(MANDATE_MESSAGES.usageReceive);
    return 2;
  }
  return runMandateReceive({ ...productionDeps(io), renderQr: await guardQrRenderer() }, { relayOrigin: parsed.relayOrigin });
};

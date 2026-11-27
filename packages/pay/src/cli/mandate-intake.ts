// The part `ttt-pay mandate receive` and `ttt-pay mandate import` share (Requirements 8.6 to 8.9): load the binding and the
// Pay_Key address, run the receive checks on one credential, store it, print a summary. A failure names the failed check and
// stores nothing. No message holds credential text or a path.
import { loadBinding, resolveStoreDir, type LoadedBinding } from '@trick-or-trust/guard';
import { formatUsdc } from '@trick-or-trust/seal';
import { addMandate } from '../mandate-store.js';
import { checkMandate, loadRevocationList, type MandateCheck } from '../mandates.js';
import { readPayKeyPublic } from '../pay-key.js';
import { loadPayConfigFromSources } from '../config.js';
import { dpapiOf, type CommandDeps } from './common.js';

/** One fixed sentence per check. */
export const CHECK_MESSAGES: Readonly<Record<MandateCheck, string>> = {
  format: 'the text is not a mandate credential',
  signature: 'the signature is not valid',
  expiry: 'the mandate is expired or not valid yet',
  revocation_list: 'the revocation list cannot be read',
  revoked: 'the mandate is revoked',
  action: 'the mandate is not for payments',
  issuer: 'the mandate was not signed by the Owner of this agent',
  subject: 'the mandate is not for this agent',
  key: 'the mandate is not tied to this agent key',
  payer: 'the mandate names another payer address than this agent key',
  verification: 'the mandate could not be verified',
};

export const MANDATE_MESSAGES = {
  refused: 'Mandate refused: the "{check}" check failed ({why}). Nothing was stored.',
  stored: 'Mandate stored.',
  alreadyStored: 'This mandate was already stored. Nothing changed.',
  summary: (s: { origin: string; perPayment: string; perDay: string; payer: string; expiry: string }): string =>
    `Seller: ${s.origin}\nPer payment: ${s.perPayment} USDC\nPer day: ${s.perDay} USDC\nPayer: ${s.payer}\nExpires: ${s.expiry}`,
  noKey: 'No payment key found. Run "ttt-pay keygen" first.',
  badKey: 'The payment key file cannot be read or is not valid.',
  bindingUnusable: 'The agent binding cannot be used ({code}). Run "ttt-agent status" and "ttt-agent bind".',
  settings: 'The settings cannot be used ({code}).',
  storeFull: 'The mandate store is full (at most 16 mandates and 64 KiB). Nothing was stored.',
  storeUnreadable: 'The mandate store cannot be read or written. It was not changed. Nothing was stored.',
  relayMissing: 'Error: no Relay origin. Set TTT_RELAY_ORIGIN or pass --relay <origin>.',
  relayInvalid: 'Error: the Relay origin is not valid (use https://host or http://localhost).',
  offerFailed: 'Error: the mandate offer could not be posted to the Relay.',
  scanIntro: 'Scan this QR code with the Trick or Trust Wallet to sign a payment mandate:',
  scanFallback: 'Cannot scan? Copy the one line below and paste it into the Wallet.',
  waiting: 'Waiting for the Owner to sign the mandate (up to 5 minutes)...',
  timedOut: 'Error: no mandate arrived in time. Nothing was stored.',
  usageImport: 'usage: ttt-pay mandate import <file|->\n',
  usageReceive: 'usage: ttt-pay mandate receive [--relay <origin>]\n',
  usage: 'usage: ttt-pay mandate receive | mandate import <file|->\n',
  inputUnreadable: 'Error: the mandate input cannot be read. Nothing was stored.',
} as const;

export interface IntakeContext {
  readonly storeDir: string;
  readonly revocationsPath: string | undefined;
  readonly binding: LoadedBinding;
  readonly payerAddress: string;
}

export type IntakeSetup = { readonly ok: true; readonly context: IntakeContext } | { readonly ok: false; readonly message: string };

/** Reads the settings, the binding and the Pay_Key address. Nothing is written. */
export async function loadIntakeContext(deps: CommandDeps): Promise<IntakeSetup> {
  const config = await loadPayConfigFromSources({ fs: deps.fs, proc: deps.proc }).catch(() => undefined);
  if (config === undefined) return { ok: false, message: MANDATE_MESSAGES.settings.replace('{code}', 'internal_error') };
  if (!config.ok) return { ok: false, message: MANDATE_MESSAGES.settings.replace('{code}', config.error.code) };
  const { agentStore, revocationsPath } = config.value.base;
  const storeDir = resolveStoreDir(deps.fs, agentStore);
  const key = await readPayKeyPublic(deps.fs, storeDir);
  if (!key.ok) return { ok: false, message: key.reason === 'missing' ? MANDATE_MESSAGES.noKey : MANDATE_MESSAGES.badKey };
  const binding = await loadBinding({ clock: deps.clock, fs: deps.fs, agentStore, revocationsPath, dpapi: dpapiOf(deps) });
  if (!binding.ok) return { ok: false, message: MANDATE_MESSAGES.bindingUnusable.replace('{code}', binding.code) };
  return { ok: true, context: { storeDir, revocationsPath, binding: binding.value, payerAddress: key.address } };
}

/** Runs the receive checks on one credential, stores it and prints the summary. Returns the exit code. */
export async function acceptCredential(deps: CommandDeps, context: IntakeContext, credential: string): Promise<0 | 1> {
  const { out } = deps;
  const revocations = await loadRevocationList(deps.fs, context.revocationsPath);
  const checked = revocations.ok
    ? await checkMandate({ credential, revocations: revocations.value, now: deps.clock.now(), binding: context.binding, payerAddress: context.payerAddress })
    : { ok: false as const, check: 'revocation_list' as const };
  if (!checked.ok) {
    out.writeError(`${MANDATE_MESSAGES.refused.replace('{check}', checked.check).replace('{why}', CHECK_MESSAGES[checked.check])}\n`);
    return 1;
  }
  const added = await addMandate(deps.fs, context.storeDir, credential);
  if (!added.ok) {
    out.writeError(`${added.code === 'mandate_store_full' ? MANDATE_MESSAGES.storeFull : MANDATE_MESSAGES.storeUnreadable}\n`);
    return 1;
  }
  const { limits, exp } = checked.mandate;
  out.write(
    `${added.added ? MANDATE_MESSAGES.stored : MANDATE_MESSAGES.alreadyStored}\n${MANDATE_MESSAGES.summary({
      origin: limits.counterparty,
      perPayment: formatUsdc(limits.maxAmountPerPayment),
      perDay: formatUsdc(limits.maxAmountPerDay),
      payer: limits.payerAddress,
      expiry: new Date(exp * 1000).toISOString(),
    })}\n`,
  );
  return 0;
}

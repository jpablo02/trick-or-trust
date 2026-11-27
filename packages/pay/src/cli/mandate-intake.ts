// The part `ttt-pay mandate receive` and `ttt-pay mandate import` share (Requirements 8.6 to 8.9): load the binding and the
// Pay_Key address, run the receive checks on one credential, store it, print a summary. A failure names the failed check and
// stores nothing. No message holds credential text or a path.
import { loadBinding, resolveStoreDir, type LoadedBinding } from '@trick-or-trust/guard';
import { formatUsdc, type RevocationList } from '@trick-or-trust/seal';
import { checkPerson, parseDelivery, type PersonCheck } from '../delivery.js';
import { writePersonStore } from '../person-store.js';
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
  personStored: 'Person presentation stored.',
  personAbsent: 'No person presentation came with this mandate. Gatekeeper shops will refuse the agent until one is delivered.',
  personRefused: 'Person presentation not stored: the "{check}" check failed ({why}). The mandate was stored.',
  personStoreFailed: 'Person presentation not stored: the person store cannot be written. The mandate was stored.',
} as const;

/** One fixed sentence per person check. No credential text, no name. */
export const PERSON_CHECK_MESSAGES: Readonly<Record<PersonCheck, string>> = {
  registry: 'TTT_REGISTRY_DID is not set or is not valid',
  format: 'the text is not a person presentation',
  signature: 'the signature is not valid',
  issuer: 'the presentation was not issued by the Registry in TTT_REGISTRY_DID',
  expiry: 'the person credential is expired or not valid yet',
  revocation_list: 'the revocation list cannot be read',
  revoked: 'the person credential is revoked',
  subject: 'the person credential is not for the Owner of this agent',
  verification: 'the person presentation could not be verified',
};

export interface IntakeContext {
  readonly storeDir: string;
  readonly revocationsPath: string | undefined;
  readonly binding: LoadedBinding;
  readonly payerAddress: string;
  /** `TTT_REGISTRY_DID`, when set. Needed to check a person presentation. */
  readonly registryDid: string | undefined;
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
  return { ok: true, context: { storeDir, revocationsPath, binding: binding.value, payerAddress: key.address, registryDid: config.value.registryDid } };
}

/**
 * Runs the receive checks on one delivery (an envelope or a plain mandate credential), stores the mandate and, when every
 * check passes, the person presentation, and prints the summary. A failing person presentation is reported by a fixed line
 * and never stops the mandate. A failing mandate stores nothing. Returns the exit code.
 */
export async function acceptCredential(deps: CommandDeps, context: IntakeContext, delivery: string): Promise<0 | 1> {
  const { out } = deps;
  const parsed = parseDelivery(delivery);
  if (parsed.kind === 'invalid') {
    out.writeError(`${MANDATE_MESSAGES.refused.replace('{check}', 'format').replace('{why}', CHECK_MESSAGES.format)}\n`);
    return 1;
  }
  const credential = parsed.mandate;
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
  await storePerson(deps, context, parsed.kind === 'envelope' ? parsed.person : undefined, revocations.ok ? revocations.value : undefined);
  return 0;
}

/** Checks and stores the person presentation of a delivery. Reports by fixed lines only; never changes the exit code. */
async function storePerson(deps: CommandDeps, context: IntakeContext, presentation: string | undefined, revocations: RevocationList | undefined): Promise<void> {
  const { out } = deps;
  if (presentation === undefined) {
    out.write(`${MANDATE_MESSAGES.personAbsent}\n`);
    return;
  }
  const checked = await checkPerson({
    presentation,
    registryDid: context.registryDid,
    revocations,
    now: deps.clock.now(),
    ownerKey: context.binding.ownerKey,
  });
  if (!checked.ok) {
    out.writeError(`${MANDATE_MESSAGES.personRefused.replace('{check}', checked.check).replace('{why}', PERSON_CHECK_MESSAGES[checked.check])}\n`);
    return;
  }
  const written = await writePersonStore(deps.fs, context.storeDir, presentation);
  if (written.ok) out.write(`${MANDATE_MESSAGES.personStored}\n`);
  else out.writeError(`${MANDATE_MESSAGES.personStoreFailed}\n`);
}

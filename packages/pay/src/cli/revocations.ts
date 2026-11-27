// `ttt-pay revocations sync` (gatekeeper Requirement 15.1, 15.5, 15.10): refreshes the verified revocation list of the
// agent's Owner and writes the union into the Guard file. Prints the version and the number of ids, never the list text.
import { loadBinding, resolveStoreDir } from '@trick-or-trust/guard';
import { jwkToDid } from '@trick-or-trust/seal';
import { loadPayConfigFromSources } from '../config.js';
import { syncRevocations, type SyncOutcome } from '../revocations.js';
import { dpapiOf, productionDeps, type CommandDeps } from './common.js';
import type { CommandHandler } from './dispatch.js';

export const REVOCATIONS_MESSAGES = {
  usage: 'usage: ttt-pay revocations sync\n',
  settings: 'The settings cannot be used ({code}).',
  urlMissing: 'Error: TTT_REVOCATIONS_URL is not set. Set it to the revocation host address.',
  bindingUnusable: 'The agent binding cannot be used ({code}). Run "ttt-agent status" and "ttt-agent bind".',
  unavailable: 'Error: no verified revocation list is available for the Owner of this agent.',
  synced: 'Revocation list synced: version {version}, {ids} ids.',
  guardWrote: 'The Guard file was updated.',
  guardUnchanged: 'The Guard file already had these ids.',
  guardUnset: 'The Guard sees no list until TTT_GUARD_REVOCATIONS is set.',
  guardUnparsable: 'The Guard file was not changed: it cannot be parsed.',
  guardFailed: 'The Guard file was not changed: it cannot be read or written.',
} as const;

function guardLine(guardFile: Extract<SyncOutcome, { ok: true }>['guardFile']): string {
  switch (guardFile) {
    case 'wrote':
      return REVOCATIONS_MESSAGES.guardWrote;
    case 'unchanged':
      return REVOCATIONS_MESSAGES.guardUnchanged;
    case 'unset':
      return REVOCATIONS_MESSAGES.guardUnset;
    case 'unparsable':
      return REVOCATIONS_MESSAGES.guardUnparsable;
    default:
      return REVOCATIONS_MESSAGES.guardFailed;
  }
}

/** Returns the exit code: 0 when a verified list exists (the Guard file line says what happened to it), 1 otherwise. */
export async function runRevocationsSync(deps: CommandDeps): Promise<0 | 1> {
  const { out } = deps;
  const fail = (text: string): 1 => {
    out.writeError(`${text}\n`);
    return 1;
  };
  const config = await loadPayConfigFromSources({ fs: deps.fs, proc: deps.proc }).catch(() => undefined);
  if (config === undefined) return fail(REVOCATIONS_MESSAGES.settings.replace('{code}', 'internal_error'));
  if (!config.ok) return fail(REVOCATIONS_MESSAGES.settings.replace('{code}', config.error.code));
  const baseUrl = config.value.revocationsUrl;
  if (baseUrl === undefined) return fail(REVOCATIONS_MESSAGES.urlMissing);
  const { agentStore, revocationsPath } = config.value.base;
  // The binding is read only to learn its Owner. The Guard file may not exist yet (this command creates it), so it is not checked here.
  const binding = await loadBinding({ clock: deps.clock, fs: deps.fs, agentStore, revocationsPath: undefined, dpapi: dpapiOf(deps) });
  if (!binding.ok) return fail(REVOCATIONS_MESSAGES.bindingUnusable.replace('{code}', binding.code));
  const ownerDid = jwkToDid(binding.value.ownerKey);
  if (!ownerDid.ok) return fail(REVOCATIONS_MESSAGES.bindingUnusable.replace('{code}', 'invalid_binding'));

  const outcome = await syncRevocations(
    { fs: deps.fs, net: deps.net, clock: deps.clock },
    { baseUrl, storeDir: resolveStoreDir(deps.fs, agentStore), revocationsPath, ownerDid: ownerDid.value },
  );
  if (!outcome.ok) return fail(REVOCATIONS_MESSAGES.unavailable);
  out.write(`${REVOCATIONS_MESSAGES.synced.replace('{version}', String(outcome.version)).replace('{ids}', String(outcome.ids))}\n${guardLine(outcome.guardFile)}\n`);
  return 0;
}

export const revocationsCommand: CommandHandler = async (args, io) => {
  if (args.length !== 1 || args[0] !== 'sync') {
    io.stderr(REVOCATIONS_MESSAGES.usage);
    return 2;
  }
  return runRevocationsSync(productionDeps(io));
};

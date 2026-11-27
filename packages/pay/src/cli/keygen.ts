// `ttt-pay keygen` (Requirement 6.1 to 6.7; design, "Commands"). Creates the Pay_Key once in the Agent_Store.
// Output: the Payer_Address, a fixed confirmation line and a fixed funding hint. A failure prints a fixed message with a
// short cause code (`causeOf`), never a path, never text from an error, never the key.
import { causeOf, hardenStore, insideGitWorkTree, joinPath, resolveStoreDir, STORE_DIR_MODE, STORE_FILE_MODE, verifyStore } from '@trick-or-trust/guard';
import { createPayKeyFile, PAY_KEY_FILE, readPayKeyPublic } from '../pay-key.js';
import { dpapiOf, productionDeps, type CommandDeps } from './common.js';
import type { CommandHandler } from './dispatch.js';

export const KEYGEN_MESSAGES = {
  created: 'Payment key created. Payer_Address: {address}',
  existing: 'The payment key already exists and was left untouched. Payer_Address: {address}',
  confirmation: 'The key is stored in the agent store and never printed.',
  fundHint: "Fund this address with test USDC at Circle's faucet on Base Sepolia (testnet only). No ETH is needed.",
  gitRefused: 'Refused: the agent store is inside a Git work tree, so no key was written. Pick a store outside the repo.',
  invalidKey: 'The payment key file is not valid. It was not changed, so fix or remove it first.',
  checkFailed: 'Could not check the agent store ({cause}). Nothing was written.',
  writeFailed: 'Could not write the payment key ({cause}). No key file was left behind.',
  keyFailed: 'Could not create the payment key ({cause}). No key file was written.',
  win32Warning: 'Warning: Windows cannot limit these files to your user here, so keep the agent store folder private.',
  usage: 'usage: ttt-pay keygen\n',
} as const;

const fill = (template: string, address: string): string => template.replace('{address}', address);

export interface KeygenOptions {
  /** Test seam: the key generator (the viem generator in `pay-key.ts` by default). */
  readonly generate?: (() => `0x${string}`) | undefined;
}

/** Returns the exit code: 0 for a new or an existing key, 1 on any failure. */
export async function runKeygen(deps: CommandDeps, options: KeygenOptions = {}): Promise<0 | 1> {
  const { fs, out } = deps;
  const win = fs.platform() === 'win32';
  const dir = resolveStoreDir(fs, deps.proc.env('TTT_AGENT_STORE'));
  const keyPath = joinPath(fs, dir, PAY_KEY_FILE);

  try {
    if (await insideGitWorkTree(fs, dir)) {
      out.writeError(`${KEYGEN_MESSAGES.gitRefused}\n`);
      return 1;
    }
    if (await fs.exists(keyPath)) return await printExisting(deps, dir);
  } catch (error) {
    out.writeError(`${KEYGEN_MESSAGES.checkFailed.replace('{cause}', causeOf(error))}\n`);
    return 1;
  }

  try {
    const created = await createPayKeyFile(fs.platform(), win ? dpapiOf(deps) : undefined, options.generate);
    if (!created.ok) {
      out.writeError(`${KEYGEN_MESSAGES.keyFailed.replace('{cause}', created.code)}\n`);
      return 1;
    }
    const acl = { fs, proc: deps.proc, runner: deps.runner };
    await fs.mkdirp(dir, STORE_DIR_MODE);
    if (win) await hardenStore(acl, dir);
    // The exclusive create never replaces a key that another process wrote since the check above.
    const written = await fs.createExclusive(keyPath, created.text, STORE_FILE_MODE);
    if (written === 'exists') return await printExisting(deps, dir);
    let aclVerified = true;
    if (win) aclVerified = (await hardenStore(acl, dir)).ok && (await verifyStore(acl, dir)).ok;
    out.write(`${fill(KEYGEN_MESSAGES.created, created.address)}\n${KEYGEN_MESSAGES.confirmation}\n${KEYGEN_MESSAGES.fundHint}\n`);
    if (win && !aclVerified) out.writeError(`${KEYGEN_MESSAGES.win32Warning}\n`);
    return 0;
  } catch (error) {
    out.writeError(`${KEYGEN_MESSAGES.writeFailed.replace('{cause}', causeOf(error))}\n`);
    return 1;
  }
}

async function printExisting(deps: CommandDeps, dir: string): Promise<0 | 1> {
  const existing = await readPayKeyPublic(deps.fs, dir);
  if (!existing.ok) {
    deps.out.writeError(`${KEYGEN_MESSAGES.invalidKey}\n`);
    return 1;
  }
  deps.out.write(`${fill(KEYGEN_MESSAGES.existing, existing.address)}\n${KEYGEN_MESSAGES.fundHint}\n`);
  return 0;
}

/** Production wiring of `ttt-pay keygen`. */
export const keygenCommand: CommandHandler = async (args, io) => {
  if (args.length > 0) {
    io.stderr(KEYGEN_MESSAGES.usage);
    return 2;
  }
  return runKeygen(productionDeps(io));
};

// `ttt-pay mandate import <file|->` (Requirements 8.8, 8.9): the same checks and storage as `receive`, with the credential
// read from a file or from standard input. A message names the failed check and holds no credential text and no path.
import { MAX_CREDENTIAL_LENGTH, isCredentialText } from '../mandate-store.js';
import type { CommandDeps } from './common.js';
import { productionDeps } from './common.js';
import type { CommandHandler } from './dispatch.js';
import { acceptCredential, CHECK_MESSAGES, loadIntakeContext, MANDATE_MESSAGES } from './mandate-intake.js';

/** Reads past the longest credential so an over-long input is seen as such, then stops. */
const MAX_INPUT_BYTES = MAX_CREDENTIAL_LENGTH + 1024;

async function readStdin(deps: CommandDeps): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of deps.stdin.chunks()) {
    size += chunk.byteLength;
    if (size > MAX_INPUT_BYTES) break;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** `source` is a file path, or `-` for standard input. Returns the exit code. */
export async function runMandateImport(deps: CommandDeps, source: string): Promise<0 | 1> {
  const setup = await loadIntakeContext(deps);
  if (!setup.ok) {
    deps.out.writeError(`${setup.message}\n`);
    return 1;
  }
  let text: string;
  try {
    text = source === '-' ? await readStdin(deps) : await deps.fs.readFile(source, MAX_INPUT_BYTES);
  } catch {
    deps.out.writeError(`${MANDATE_MESSAGES.inputUnreadable}\n`);
    return 1;
  }
  const credential = text.replace(/^\uFEFF/, '').trim();
  if (!isCredentialText(credential)) {
    deps.out.writeError(`${MANDATE_MESSAGES.refused.replace('{check}', 'format').replace('{why}', CHECK_MESSAGES.format)}\n`);
    return 1;
  }
  return acceptCredential(deps, setup.context, credential);
}

export const mandateImportCommand: CommandHandler = async (args, io) => {
  const [source, ...extra] = args;
  if (source === undefined || source.length === 0 || extra.length > 0) {
    io.stderr(MANDATE_MESSAGES.usageImport);
    return 2;
  }
  return runMandateImport(productionDeps(io), source);
};

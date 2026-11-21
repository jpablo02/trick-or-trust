// Bounded Hook_Input read (Requirements 8.2, 8.3): at most 5 s and 1 MiB, UTF-8 decoded as a stream.
import { MAX_HOOK_INPUT_BYTES } from './core/hook-input.js';
import type { DenyCode } from './core/deny.js';
import type { Clock, Stdin } from './deps.js';
import { within } from './within.js';

export const STDIN_TIMEOUT_MS = 5000;

export type ReadInputResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly code: Extract<DenyCode, 'input_timeout' | 'input_invalid'> };

const invalid: ReadInputResult = { ok: false, code: 'input_invalid' };

async function collect(stdin: Stdin): Promise<ReadInputResult> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let total = 0;
  let text = '';
  try {
    for await (const chunk of stdin.chunks()) {
      total += chunk.byteLength;
      if (total > MAX_HOOK_INPUT_BYTES) return invalid;
      text += decoder.decode(chunk, { stream: true });
    }
    text += decoder.decode();
  } catch {
    return invalid; // read error or bytes that are not UTF-8
  }
  return { ok: true, text };
}

export async function readHookText(deps: { clock: Clock; stdin: Stdin }): Promise<ReadInputResult> {
  const result = await within(deps.clock, STDIN_TIMEOUT_MS, () => collect(deps.stdin));
  return result.done ? result.value : { ok: false, code: 'input_timeout' };
}

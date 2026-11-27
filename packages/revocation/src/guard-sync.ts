// Keeps the Guard's revocation file in step with the verified list (gatekeeper spec, Requirement 15.2 to 15.4).
// The decision about the ids is the Seal's (`parseRevocationList`, `serializeRevocationList`).
// This file only reads, compares and writes through the injected ports.
import { parseRevocationList, serializeRevocationList } from '@trick-or-trust/seal';
import type { RevocationPorts, RevocationVerifier } from './verifier.js';

/** The Guard file is a plain `{v: 1, ids}` file, so it is written with the owner's own permissions only. */
export const GUARD_FILE_MODE = 0o600;

export interface SyncGuardFileOptions {
  readonly guardFilePath: string;
  readonly did: string;
}

export type SyncGuardFileResult =
  | { readonly wrote: true; readonly ids: number }
  | {
      readonly wrote: false;
      readonly reason: 'unparsable' | 'unreadable' | 'unavailable' | 'unchanged' | 'write_failed';
    };

/**
 * Writes the union of the ids in the Guard file and the ids of the verified list, atomically,
 * and only when the union differs from the file. Never removes an id, never overwrites a file
 * that does not parse, never throws.
 */
export async function syncGuardFile(
  verifier: Pick<RevocationVerifier, 'get'>,
  ports: Pick<RevocationPorts, 'fs'>,
  options: SyncGuardFileOptions,
): Promise<SyncGuardFileResult> {
  try {
    let text: string | undefined;
    try {
      text = await ports.fs.read(options.guardFilePath);
    } catch {
      return { wrote: false, reason: 'unreadable' };
    }

    // A missing file is an empty list. A file that exists must parse, or it is left alone.
    let fileIds: readonly string[] = [];
    if (text !== undefined) {
      const parsed = parseRevocationList(text);
      if (!parsed.ok) return { wrote: false, reason: 'unparsable' };
      fileIds = parsed.value.ids;
    }

    const verified = await verifier.get(options.did);
    if (!verified.ok) return { wrote: false, reason: 'unavailable' };

    const union = parseRevocationList(
      JSON.stringify({ v: 1, ids: [...fileIds, ...verified.value.list.ids] }),
    );
    if (!union.ok) return { wrote: false, reason: 'unavailable' };

    if (union.value.ids.length === fileIds.length) return { wrote: false, reason: 'unchanged' };

    try {
      await ports.fs.writeAtomic(
        options.guardFilePath,
        serializeRevocationList(union.value),
        GUARD_FILE_MODE,
      );
    } catch {
      return { wrote: false, reason: 'write_failed' };
    }
    return { wrote: true, ids: union.value.ids.length };
  } catch {
    return { wrote: false, reason: 'unavailable' };
  }
}

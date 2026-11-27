// Node adapter for `PayFs`. The only place of the pay package that adds file system calls to the Guard's `createFs`.
import { chmod, open, rm } from 'node:fs/promises';
import { createFs, type Fs } from '@trick-or-trust/guard';
import type { PayFs } from './deps.js';

/** `createFs()` of the Guard with exclusive create and remove added. */
export function createPayFs(base: Fs = createFs()): PayFs {
  return {
    ...base,
    async createExclusive(path, data, mode) {
      let handle;
      try {
        handle = await open(path, 'wx', mode);
      } catch (error: unknown) {
        if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'EEXIST') {
          return 'exists';
        }
        throw error;
      }
      try {
        await handle.writeFile(data, 'utf8');
        await handle.close();
        handle = undefined;
        await chmod(path, mode);
        return 'created';
      } catch (error: unknown) {
        await handle?.close().catch(() => undefined);
        await rm(path, { force: true }).catch(() => undefined);
        throw error;
      }
    },
    async remove(path) {
      await rm(path, { force: true });
    },
  };
}

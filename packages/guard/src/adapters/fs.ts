// Real Fs adapter over node:fs/promises. Writes are atomic: temp file in the same directory, then rename.
import { randomBytes } from 'node:crypto';
import { appendFile, chmod, mkdir, open, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { realpath as realpathCb } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, basename } from 'node:path';
import type { Fs } from '../deps.js';

export function createFs(): Fs {
  return {
    async readFile(path, maxBytes) {
      const handle = await open(path, 'r');
      try {
        const info = await handle.stat();
        if (info.size > maxBytes) throw new Error('EFBIG');
        const buffer = Buffer.alloc(Math.min(info.size, maxBytes) + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead > maxBytes) throw new Error('EFBIG');
        return buffer.subarray(0, bytesRead).toString('utf8');
      } finally {
        await handle.close();
      }
    },
    async writeFileAtomic(path, data, mode) {
      const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
      try {
        await writeFile(temp, data, { encoding: 'utf8', mode, flag: 'wx' });
        await chmod(temp, mode);
        await rename(temp, path);
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined);
        throw error;
      }
    },
    async appendFile(path, data, mode) {
      await appendFile(path, data, { encoding: 'utf8', mode });
    },
    async exists(path) {
      return (await stat(path).catch(() => undefined)) !== undefined;
    },
    async remove(path) {
      await rm(path, { force: true });
    },
    async mkdirp(path, mode) {
      await mkdir(path, { recursive: true, mode });
    },
    realpath: (path) => realpath(path),
    // `fs.promises.realpath` has no `.native`; the callback `fs.realpath.native` is the OS-backed one.
    realpathNative: (path) =>
      new Promise<string>((resolve, reject) => {
        realpathCb.native(path, (error, resolved) => (error === null ? resolve(resolved) : reject(error)));
      }),
    async stat(path) {
      const info = await stat(path).catch(() => undefined);
      return info === undefined ? undefined : { size: info.size, mtimeMs: info.mtimeMs, mode: info.mode };
    },
    cwd: () => process.cwd(),
    homedir: () => homedir(),
    async isDirectory(path) {
      return (await stat(path).catch(() => undefined))?.isDirectory() === true;
    },
    platform: () => (process.platform === 'win32' ? 'win32' : 'posix'),
  };
}

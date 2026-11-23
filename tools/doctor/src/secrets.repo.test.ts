// Self-scan: the files git lists for this checkout must hold no secret.

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createRealPorts } from './real-ports.js';
import { scanFiles } from './scan.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const ports = createRealPorts();
const files = await ports.git.listFiles(ROOT);

if (files === undefined) {
  console.warn('secrets.repo: skipped because git is unavailable or this is not a git work tree');
}

describe('repository self-scan', () => {
  it.skipIf(files === undefined)('git-listed files of this checkout have no secret finding', async () => {
    const findings = await scanFiles(ports, ROOT, files ?? []);
    // Path and kind only; never any file content.
    expect(findings).toEqual([]);
  }, 60_000);
});

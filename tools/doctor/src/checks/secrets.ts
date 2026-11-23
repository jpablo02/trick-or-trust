/**
 * Secret scan Check: `secrets.scan` (Requirements 6.3 to 6.7). Lists unignored files through
 * git, scans them, and prints one sub-line per finding with the path and kind only.
 */
import { detail, fix } from '../safe.js';
import { isScannable, scanFiles } from '../scan.js';
import type { Check, CheckOutcome } from '../types.js';

export const secretsScan: Check = {
  id: 'secrets.scan',
  name: 'No secrets in unignored files',
  severity: 'warning',
  online: false,
  async run(ctx): Promise<CheckOutcome> {
    const listed = await ctx.ports.git.listFiles(ctx.root);
    if (listed === undefined) {
      return { status: 'warn', detail: detail.fixed('noGit'), fix: fix('installGit') };
    }
    const files = listed.filter((f) => isScannable(f, 0));
    const findings = await scanFiles(ctx.ports, ctx.root, files);
    if (findings.length === 0) {
      return { status: 'ok', detail: detail.fixed('scanClean') };
    }
    return {
      status: 'warn',
      detail: detail.fixed('scanFound'),
      fix: fix('secretsScan'),
      items: findings.map((f) => detail.finding(f.path, f.kind)),
    };
  },
};

export const secretsChecks: readonly Check[] = [secretsScan];

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import { describe, expect, it } from 'vitest';

// Bundles the Seal for the browser platform, in memory. Requirements 1.1, 1.7, 2.1, 2.7.

const entry = join(dirname(fileURLToPath(import.meta.url)), 'index.ts');

describe('browser bundle', () => {
  it(
    'bundles index.ts for the browser with no errors, no externals, no node: specifier and no Buffer',
    async () => {
      const logs: { level: string; code?: string | undefined; message: string }[] = [];
      const bundle = await rolldown({
        input: entry,
        platform: 'browser',
        logLevel: 'warn',
        onLog: (level, log) => {
          logs.push({ level, code: log.code, message: log.message });
        },
      });
      const { output } = await bundle.generate({ format: 'esm' });
      await bundle.close();

      const bad = logs.filter(
        (l) => l.code === 'UNRESOLVED_IMPORT' || /external|node:/i.test(l.message),
      );
      expect(bad, `bundler reported: ${JSON.stringify(bad)}`).toEqual([]);

      const code = output.map((o) => (o.type === 'chunk' ? o.code : '')).join('\n');
      expect(code.match(/['"]node:[\w/]+['"]/g) ?? [], 'node: specifiers in output').toEqual([]);
      // Dependencies (cbor-x) reference Buffer behind a typeof guard; only the Seal's own modules are checked.
      const own = output.flatMap((o) =>
        o.type === 'chunk'
          ? Object.entries(o.modules).filter(([id]) => !id.includes('node_modules'))
          : [],
      );
      const offenders = own
        .filter(([, m]) => /\bBuffer\b/.test(m.code ?? ''))
        .map(([id]) => id);
      expect(offenders, 'Seal modules referencing Buffer in bundle').toEqual([]);
    },
    60_000,
  );

  it(
    'bundles payment.ts alone for the browser, with no external, no node: specifier and no Buffer',
    async () => {
      const logs: { level: string; code?: string | undefined; message: string }[] = [];
      const bundle = await rolldown({
        input: join(dirname(entry), 'payment.ts'),
        platform: 'browser',
        logLevel: 'warn',
        onLog: (level, log) => {
          logs.push({ level, code: log.code, message: log.message });
        },
      });
      const { output } = await bundle.generate({ format: 'esm' });
      await bundle.close();
      const bad = logs.filter((l) => l.code === 'UNRESOLVED_IMPORT' || /external|node:/i.test(l.message));
      expect(bad, `bundler reported: ${JSON.stringify(bad)}`).toEqual([]);
      const code = output.map((o) => (o.type === 'chunk' ? o.code : '')).join('\n');
      expect(code.match(/['"]node:[\w/]+['"]/g) ?? [], 'node: specifiers in output').toEqual([]);
      expect(/\bBuffer\b/.test(code), 'Buffer in the payment bundle').toBe(false);
      for (const name of ['canonicalOrigin', 'spentInWindow', 'checkDailyLimit', 'parseUsdc', 'formatUsdc', 'validateMandateLimits']) {
        expect(code, name).toContain(name);
      }
    },
    60_000,
  );

  // Gatekeeper additions. Requirements 11.10, 22.3.
  for (const [file, names] of [
    ['revocation-signed.ts', ['signRevocationList', 'verifyRevocationList', 'acceptRevocationList']],
    ['purpose-v2.ts', ['buildGatekeeperPurpose', 'parseGatekeeperPurpose']],
    ['chain.ts', ['verifyChain', 'verifyChainParts']],
  ] as const) {
    it(
      `bundles ${file} alone for the browser, with no external, no node: specifier and no Buffer`,
      async () => {
        const logs: { level: string; code?: string | undefined; message: string }[] = [];
        const bundle = await rolldown({
          input: join(dirname(entry), file),
          platform: 'browser',
          logLevel: 'warn',
          onLog: (level, log) => {
            logs.push({ level, code: log.code, message: log.message });
          },
        });
        const { output } = await bundle.generate({ format: 'esm' });
        await bundle.close();
        const bad = logs.filter((l) => l.code === 'UNRESOLVED_IMPORT' || /external|node:/i.test(l.message));
        expect(bad, `bundler reported: ${JSON.stringify(bad)}`).toEqual([]);
        const code = output.map((o) => (o.type === 'chunk' ? o.code : '')).join('\n');
        expect(code.match(/['"]node:[\w/]+['"]/g) ?? [], 'node: specifiers in output').toEqual([]);
        const own = output.flatMap((o) =>
          o.type === 'chunk' ? Object.entries(o.modules).filter(([id]) => !id.includes('node_modules')) : [],
        );
        expect(
          own.filter(([, m]) => /\bBuffer\b/.test(m.code ?? '')).map(([id]) => id),
          'Seal modules referencing Buffer in bundle',
        ).toEqual([]);
        for (const name of names) expect(code, name).toContain(name);
      },
      60_000,
    );
  }
});
// Feature: doctor-command, Property 10: Registry DID derivation and comparison
// **Validates: Requirements 5.3, 5.4, 5.5, 5.6, 15.5**
import { webcrypto } from 'node:crypto';
import { jwkToDid } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createCheckContext } from '../check-context.js';
import { createSecretRegistry } from '../report.js';
import { createFakePorts } from '../testing/fakes.js';
import { MESSAGES } from '../safe.js';
import { walletChecks } from './wallet.js';

const ROOT = '/repo';
const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-:';

const didCheck = walletChecks.find((c) => c.id === 'wallet.did');
if (didCheck === undefined) throw new Error('wallet.did check not found');

async function generate(): Promise<{ privateText: string; did: string }> {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const priv = await webcrypto.subtle.exportKey('jwk', pair.privateKey);
  const pub = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  const did = jwkToDid({ kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y } as never);
  if (!did.ok) throw new Error('oracle failed');
  return { privateText: JSON.stringify(priv), did: did.value };
}

async function runWith(privateText: string, walletDid: string) {
  const ports = createFakePorts({
    fsOptions: {
      platform: 'linux',
      homedir: '/home/fake',
      files: {
        [`${ROOT}/apps/registry/.env`]: `REGISTRY_KEY='${privateText}'\n`,
        [`${ROOT}/apps/wallet/.env.local`]: `VITE_REGISTRY_DID=${walletDid}\n`,
      },
    },
  });
  const ctx = createCheckContext({ root: ROOT, online: false, ports, secrets: createSecretRegistry() });
  return didCheck!.run(ctx);
}

describe('Property 10: Registry DID derivation and comparison', () => {
  it('passes for the derived DID, fails for a one-character change, and never prints either DID', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.nat(),
        fc.nat(),
        fc.integer({ min: 1, max: CHARS.length - 1 }),
        async (posSeed, _unused, shift) => {
          const { privateText, did } = await generate();

          const good = await runWith(privateText, did);
          expect(good.status).toBe('ok');

          const i = posSeed % did.length;
          const replacement = CHARS[(Math.max(0, CHARS.indexOf(did[i] as string)) + shift) % CHARS.length] as string;
          const changed = did.slice(0, i) + replacement + did.slice(i + 1);
          expect(changed).not.toBe(did);

          const bad = await runWith(privateText, changed);
          expect(bad.status).toBe('fail');
          expect(bad.detail).toBe(MESSAGES.didMismatch);

          for (const outcome of [good, bad]) {
            const text = `${outcome.detail}\n${outcome.fix ?? ''}`;
            expect(text).not.toContain(did);
            expect(text).not.toContain(changed);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

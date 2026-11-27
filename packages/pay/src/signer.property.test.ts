import fc from 'fast-check';
import { joinPath } from '@trick-or-trust/guard';
import { describe, expect, it } from 'vitest';
import { generatePrivateKey } from 'viem/accounts';
import { addressOf, PAY_KEY_FILE, payKeyV1, payKeyV2, plainForDpapi, printPayKeyFile } from './pay-key.js';
import { createLazySigner } from './signer.js';
import { typedData } from './testing/typed-data.js';
import { createFakeDpapi } from './testing/fake-dpapi.js';
import { createMemoryPayFs } from './testing/memory-fs.js';
import { captureOutput, containsSecret, encodingsOf } from './testing/secret-scan.js';

type Hex = `0x${string}`;

const STORE_WIN = 'C:\\store';
const STORE_POSIX = '/store';

const FAILURES = [
  'dpapi_failed',
  'dpapi_timeout',
  'dpapi_unsupported',
  'dpapi_bad_output',
  'plain_is_not_a_key',
  'address_mismatch',
  'file_replaced_by_garbage',
  'read_error',
  'bad_typed_data',
  'v1_address_mismatch',
  'v1_read_error',
] as const;
type Failure = (typeof FAILURES)[number];

/** Builds a store in which signing fails in the given way, then returns what the signer threw. */
async function failingSigner(failure: Failure, key: Hex): Promise<{ error: unknown; logged: string }> {
  const other = generatePrivateKey();
  const dpapi = createFakeDpapi();
  const isV1 = failure.startsWith('v1_');
  const fs = createMemoryPayFs({ platform: isV1 ? 'posix' : 'win32' });
  const dir = isV1 ? STORE_POSIX : STORE_WIN;
  const path = joinPath(fs, dir, PAY_KEY_FILE);

  if (isV1) fs.seed(path, printPayKeyFile(payKeyV1(key)));
  else {
    const blob = await dpapi.protect(plainForDpapi(key));
    if (!blob.ok) throw new Error('protect failed');
    fs.seed(path, printPayKeyFile(payKeyV2(addressOf(key), blob.value)));
  }
  const created = await createLazySigner({ fs, storeDir: dir, dpapi });
  if (!created.ok) throw new Error('signer not created');
  let data = typedData(created.signer.address);

  if (failure.startsWith('dpapi_')) dpapi.failWith(failure as 'dpapi_failed');
  if (failure === 'plain_is_not_a_key') {
    const blob = await dpapi.protect(Buffer.from('not a key', 'utf8').toString('base64'));
    if (!blob.ok) throw new Error('protect failed');
    fs.seed(path, printPayKeyFile(payKeyV2(addressOf(key), blob.value)));
  }
  if (failure === 'address_mismatch') {
    const blob = await dpapi.protect(plainForDpapi(key));
    if (!blob.ok) throw new Error('protect failed');
    fs.seed(path, printPayKeyFile(payKeyV2(addressOf(other), blob.value)));
  }
  if (failure === 'v1_address_mismatch') fs.seed(path, printPayKeyFile({ ...payKeyV1(key), address: addressOf(other) }));
  if (failure === 'file_replaced_by_garbage') fs.seed(path, `{"v":1,"privateKey":"${key}`);
  if (failure === 'read_error' || failure === 'v1_read_error') fs.failWhen((op, p) => op === 'read' && p === path);
  if (failure === 'bad_typed_data') data = { ...data, primaryType: 'Missing' };

  let error: unknown;
  const logged = await captureOutput(async () => {
    try {
      await created.signer.signTypedData(data);
    } catch (e: unknown) {
      error = e;
    }
  });
  return { error, logged };
}

describe('Feature: agent-payments, Property 20 (signer): no secret in any output', () => {
  it('encodings cover hex, 0x hex, base64, base64url and JSON-escaped text of the key', () => {
    const key = generatePrivateKey();
    const bare = key.slice(2);
    const raw = Buffer.from(bare, 'hex');
    for (const form of [key, bare, key.toUpperCase().replace('0X', '0x'), raw.toString('base64'), raw.toString('base64url'), Buffer.from(key).toString('base64'), JSON.stringify({ k: key })]) {
      expect(containsSecret(`before ${form} after`, key), form.slice(0, 12)).toBe(true);
    }
    expect(containsSecret('nothing here', key)).toBe(false);
    expect(encodingsOf(key).exact.length).toBeGreaterThan(3);
  });

  it('a failing decrypt, load or signature gives an error, a message, a stack and logs without the key', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...FAILURES), async (failure) => {
        const key = generatePrivateKey();
        const { error, logged } = await failingSigner(failure, key);
        expect(error).toBeInstanceOf(Error);
        const err = error as Error & { code?: string };
        expect(['key_unreadable', 'payment_failed']).toContain(err.code);
        const everything = [err.message, err.stack ?? '', String(error), JSON.stringify(error), JSON.stringify(Object.getOwnPropertyNames(err)), logged].join('\n');
        expect(containsSecret(everything, key)).toBe(false);
        expect((err as { cause?: unknown }).cause).toBeUndefined();
      }),
      { numRuns: 110 },
    );
  });

  it('a successful signature leaves no key in the signer, in the log, or in the output', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), async (windows) => {
        const key = generatePrivateKey();
        const dpapi = createFakeDpapi();
        const fs = createMemoryPayFs({ platform: windows ? 'win32' : 'posix' });
        const dir = windows ? STORE_WIN : STORE_POSIX;
        if (windows) {
          const blob = await dpapi.protect(plainForDpapi(key));
          if (!blob.ok) throw new Error('protect failed');
          fs.seed(joinPath(fs, dir, PAY_KEY_FILE), printPayKeyFile(payKeyV2(addressOf(key), blob.value)));
        } else {
          fs.seed(joinPath(fs, dir, PAY_KEY_FILE), printPayKeyFile(payKeyV1(key)));
        }
        const created = await createLazySigner({ fs, storeDir: dir, dpapi });
        if (!created.ok) throw new Error('signer not created');
        let signature = '';
        const logged = await captureOutput(async () => {
          signature = await created.signer.signTypedData(typedData(created.signer.address));
        });
        expect(signature).toMatch(/^0x[0-9a-f]{130}$/);
        expect(containsSecret(logged, key)).toBe(false);
        expect(containsSecret(signature, key)).toBe(false);
        expect(containsSecret(JSON.stringify(created.signer), key)).toBe(false);
        // The operation log of the fake file system holds paths only, never contents.
        expect(containsSecret(fs.log.join('\n'), key)).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});

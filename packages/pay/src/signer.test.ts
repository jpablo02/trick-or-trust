import { joinPath } from '@trick-or-trust/guard';
import { describe, expect, it } from 'vitest';
import { verifyTypedData } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { addressOf, PAY_KEY_FILE, payKeyV1, payKeyV2, plainForDpapi, printPayKeyFile } from './pay-key.js';
import { createLazySigner, PaySignerError } from './signer.js';
import { createFakeDpapi } from './testing/fake-dpapi.js';
import { createMemoryPayFs } from './testing/memory-fs.js';
import { containsSecret } from './testing/secret-scan.js';
import { typedData } from './testing/typed-data.js';

const STORE_POSIX = '/store';
const STORE_WIN = 'C:\\store';

async function v2World(key: `0x${string}`) {
  const dpapi = createFakeDpapi();
  const fs = createMemoryPayFs({ platform: 'win32' });
  const blob = await dpapi.protect(plainForDpapi(key));
  if (!blob.ok) throw new Error('protect failed');
  fs.seed(joinPath(fs, STORE_WIN, PAY_KEY_FILE), printPayKeyFile(payKeyV2(addressOf(key), blob.value)));
  return { dpapi, fs };
}

describe('createLazySigner', () => {
  it('signs typed data for a V1 key and the signature verifies for the file address', async () => {
    const key = generatePrivateKey();
    const fs = createMemoryPayFs();
    fs.seed(joinPath(fs, STORE_POSIX, PAY_KEY_FILE), printPayKeyFile(payKeyV1(key)));
    const created = await createLazySigner({ fs, storeDir: STORE_POSIX });
    if (!created.ok) throw new Error('signer not created');
    expect(created.signer.address).toBe(privateKeyToAccount(key).address);
    const data = typedData(created.signer.address);
    const signature = await created.signer.signTypedData(data);
    expect(await verifyTypedData({ address: created.signer.address, ...data, signature } as never)).toBe(true);
  });

  it('signs for a V2 key, decrypting once per signature and never at creation', async () => {
    const key = generatePrivateKey();
    const { dpapi, fs } = await v2World(key);
    const created = await createLazySigner({ fs, storeDir: STORE_WIN, dpapi });
    if (!created.ok) throw new Error('signer not created');
    expect(dpapi.unprotectCalls).toBe(0);
    const data = typedData(created.signer.address);
    const first = await created.signer.signTypedData(data);
    expect(dpapi.unprotectCalls).toBe(1);
    const second = await created.signer.signTypedData(data);
    expect(dpapi.unprotectCalls).toBe(2);
    expect(first).toBe(second);
    expect(await verifyTypedData({ address: created.signer.address, ...data, signature: first } as never)).toBe(true);
  });

  it('keeps no key in the signer object', async () => {
    const key = generatePrivateKey();
    const { dpapi, fs } = await v2World(key);
    const created = await createLazySigner({ fs, storeDir: STORE_WIN, dpapi });
    if (!created.ok) throw new Error('signer not created');
    await created.signer.signTypedData(typedData(created.signer.address));
    expect(Object.keys(created.signer).sort()).toEqual(['address', 'signTypedData']);
    expect(containsSecret(JSON.stringify(created.signer), key)).toBe(false);
    expect(containsSecret(String(created.signer.signTypedData), key)).toBe(false);
  });

  it('fails to create without a usable key file', async () => {
    expect(await createLazySigner({ fs: createMemoryPayFs(), storeDir: STORE_POSIX })).toEqual({ ok: false, code: 'key_unreadable' });
    const fs = createMemoryPayFs();
    fs.seed(joinPath(fs, STORE_POSIX, PAY_KEY_FILE), 'garbage');
    expect(await createLazySigner({ fs, storeDir: STORE_POSIX })).toEqual({ ok: false, code: 'key_unreadable' });
  });

  it('throws a PaySignerError with a code only when decryption fails, and signs again once it works', async () => {
    const key = generatePrivateKey();
    const { dpapi, fs } = await v2World(key);
    const created = await createLazySigner({ fs, storeDir: STORE_WIN, dpapi });
    if (!created.ok) throw new Error('signer not created');
    dpapi.failWith('dpapi_failed');
    const error = await created.signer.signTypedData(typedData(created.signer.address)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaySignerError);
    expect((error as PaySignerError).code).toBe('key_unreadable');
    expect((error as PaySignerError).message).toBe('key_unreadable');
    dpapi.failWith(undefined);
    await expect(created.signer.signTypedData(typedData(created.signer.address))).resolves.toMatch(/^0x[0-9a-f]+$/);
  });

  it('refuses to sign when the file now holds another key (address mismatch)', async () => {
    const key = generatePrivateKey();
    const fs = createMemoryPayFs();
    const path = joinPath(fs, STORE_POSIX, PAY_KEY_FILE);
    fs.seed(path, printPayKeyFile(payKeyV1(key)));
    const created = await createLazySigner({ fs, storeDir: STORE_POSIX });
    if (!created.ok) throw new Error('signer not created');
    fs.seed(path, printPayKeyFile(payKeyV1(generatePrivateKey())));
    await expect(created.signer.signTypedData(typedData(created.signer.address))).rejects.toMatchObject({ code: 'key_unreadable' });
  });

  it('reports a signing failure as payment_failed', async () => {
    const key = generatePrivateKey();
    const fs = createMemoryPayFs();
    fs.seed(joinPath(fs, STORE_POSIX, PAY_KEY_FILE), printPayKeyFile(payKeyV1(key)));
    const created = await createLazySigner({ fs, storeDir: STORE_POSIX });
    if (!created.ok) throw new Error('signer not created');
    const broken = { ...typedData(created.signer.address), primaryType: 'NotInTypes' };
    await expect(created.signer.signTypedData(broken)).rejects.toMatchObject({ code: 'payment_failed', message: 'payment_failed' });
  });
});

import { joinPath } from '@trick-or-trust/guard';
import { describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  addressOf,
  loadPayKey,
  parsePayKeyFile,
  PAY_KEY_FILE,
  payKeyV1,
  payKeyV2,
  plainForDpapi,
  printPayKeyFile,
  readPayKeyPublic,
} from './pay-key.js';
import { createFakeDpapi } from './testing/fake-dpapi.js';
import { containsSecret } from './testing/secret-scan.js';
import { createMemoryPayFs } from './testing/memory-fs.js';

const STORE_POSIX = '/store';
const STORE_WIN = 'C:\\store';

function seed(fs: ReturnType<typeof createMemoryPayFs>, dir: string, text: string): string {
  const path = joinPath(fs, dir, PAY_KEY_FILE);
  fs.seed(path, text);
  return path;
}

describe('pay-key.json format', () => {
  it('round trips V1 and V2', () => {
    const key = generatePrivateKey();
    const v1 = payKeyV1(key);
    expect(parsePayKeyFile(printPayKeyFile(v1))).toEqual(v1);
    const v2 = payKeyV2(v1.address, Buffer.from('opaque dpapi blob').toString('base64'));
    expect(parsePayKeyFile(printPayKeyFile(v2))).toEqual(v2);
  });

  it('derives the address with viem', () => {
    const key = generatePrivateKey();
    expect(payKeyV1(key).address).toBe(privateKeyToAccount(key).address);
    expect(addressOf(key)).toBe(privateKeyToAccount(key).address);
  });

  it('ignores a BOM and refuses everything that is not exactly V1 or V2', () => {
    const v1 = payKeyV1(generatePrivateKey());
    expect(parsePayKeyFile(`\uFEFF${printPayKeyFile(v1)}`)).toEqual(v1);
    const good2 = { v: 2, protection: 'dpapi', address: v1.address, blob: 'AAAA' };
    expect(parsePayKeyFile(JSON.stringify(good2))).toBeDefined();
    for (const bad of [
      '',
      'nope',
      '[]',
      'null',
      JSON.stringify({ v: 3, address: v1.address, privateKey: v1.privateKey }),
      JSON.stringify({ ...v1, extra: 1 }),
      JSON.stringify({ v: 1, address: v1.address }),
      JSON.stringify({ ...v1, address: '0x123' }),
      JSON.stringify({ ...v1, privateKey: '0x123' }),
      JSON.stringify({ ...v1, privateKey: v1.privateKey.slice(2) }),
      JSON.stringify({ ...good2, protection: 'plain' }),
      JSON.stringify({ ...good2, blob: '' }),
      JSON.stringify({ ...good2, blob: 'not base64!' }),
      JSON.stringify({ ...good2, privateKey: v1.privateKey }),
    ]) {
      expect(parsePayKeyFile(bad), bad.slice(0, 40)).toBeUndefined();
    }
  });
});

describe('readPayKeyPublic', () => {
  it('reports the address and the protection level, and nothing else', async () => {
    const key = generatePrivateKey();
    const fs = createMemoryPayFs();
    seed(fs, STORE_POSIX, printPayKeyFile(payKeyV1(key)));
    const result = await readPayKeyPublic(fs, STORE_POSIX);
    expect(result).toEqual({ ok: true, address: privateKeyToAccount(key).address, protection: 'plain-file' });
    expect(containsSecret(JSON.stringify(result), key)).toBe(false);

    const win = createMemoryPayFs({ platform: 'win32' });
    seed(win, STORE_WIN, printPayKeyFile(payKeyV2(privateKeyToAccount(key).address, 'QUJD')));
    expect(await readPayKeyPublic(win, STORE_WIN)).toEqual({ ok: true, address: privateKeyToAccount(key).address, protection: 'dpapi' });
  });

  it('tells missing, unreadable and malformed apart', async () => {
    const fs = createMemoryPayFs();
    expect(await readPayKeyPublic(fs, STORE_POSIX)).toEqual({ ok: false, reason: 'missing' });
    const path = seed(fs, STORE_POSIX, 'garbage');
    expect(await readPayKeyPublic(fs, STORE_POSIX)).toEqual({ ok: false, reason: 'malformed' });
    fs.failWhen((op, p) => op === 'read' && p === path);
    expect(await readPayKeyPublic(fs, STORE_POSIX)).toEqual({ ok: false, reason: 'unreadable' });
  });
});

describe('loadPayKey', () => {
  it('loads a V1 key and checks its address', async () => {
    const key = generatePrivateKey();
    const fs = createMemoryPayFs();
    seed(fs, STORE_POSIX, printPayKeyFile(payKeyV1(key)));
    expect(await loadPayKey(fs, STORE_POSIX)).toEqual({ ok: true, address: privateKeyToAccount(key).address, privateKey: key });
  });

  it('decrypts a V2 key through DPAPI on Windows only', async () => {
    const key = generatePrivateKey();
    const dpapi = createFakeDpapi();
    const blob = await dpapi.protect(plainForDpapi(key));
    if (!blob.ok) throw new Error('protect failed');
    const text = printPayKeyFile(payKeyV2(addressOf(key), blob.value));

    const win = createMemoryPayFs({ platform: 'win32' });
    seed(win, STORE_WIN, text);
    expect(await loadPayKey(win, STORE_WIN, dpapi)).toEqual({ ok: true, address: addressOf(key), privateKey: key });
    expect(await loadPayKey(win, STORE_WIN)).toEqual({ ok: false, code: 'key_unreadable' });

    const posix = createMemoryPayFs();
    seed(posix, STORE_POSIX, text);
    expect(await loadPayKey(posix, STORE_POSIX, dpapi)).toEqual({ ok: false, code: 'key_unreadable' });
  });

  it('fails with key_unreadable and no detail for every kind of failure', async () => {
    const key = generatePrivateKey();
    const other = generatePrivateKey();
    const failed = { ok: false, code: 'key_unreadable' };

    const wrongAddress = createMemoryPayFs();
    seed(wrongAddress, STORE_POSIX, printPayKeyFile({ ...payKeyV1(key), address: addressOf(other) }));
    expect(await loadPayKey(wrongAddress, STORE_POSIX)).toEqual(failed);

    expect(await loadPayKey(createMemoryPayFs(), STORE_POSIX)).toEqual(failed);

    const garbage = createMemoryPayFs();
    seed(garbage, STORE_POSIX, 'not json');
    expect(await loadPayKey(garbage, STORE_POSIX)).toEqual(failed);

    const dpapi = createFakeDpapi();
    const win = createMemoryPayFs({ platform: 'win32' });
    const blob = await dpapi.protect(plainForDpapi(key));
    if (!blob.ok) throw new Error('protect failed');
    seed(win, STORE_WIN, printPayKeyFile(payKeyV2(addressOf(key), blob.value)));
    dpapi.failWith('dpapi_failed');
    expect(await loadPayKey(win, STORE_WIN, dpapi)).toEqual(failed);
    dpapi.failWith(undefined);

    const notAKey = await dpapi.protect(Buffer.from('hello', 'utf8').toString('base64'));
    if (!notAKey.ok) throw new Error('protect failed');
    seed(win, STORE_WIN, printPayKeyFile(payKeyV2(addressOf(key), notAKey.value)));
    expect(await loadPayKey(win, STORE_WIN, dpapi)).toEqual(failed);
  });
});

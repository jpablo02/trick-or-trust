import { joinPath, VAPID_FILE } from '@trick-or-trust/guard';
import { describe, expect, it } from 'vitest';
import { ensureVapidKeys } from './push-store.js';
import { createMemoryPayFs } from './testing/memory-fs.js';

const DIR = '/store';
const keys = { publicKey: 'PUB', privateKey: 'PRIV' };

describe('ensureVapidKeys', () => {
  it.each(['not json', '{"v":2,"publicKey":"a","privateKey":"b"}', '{"v":1,"publicKey":"a"}', '[]'])(
    'keeps an invalid existing file and reports it: %s',
    async (text) => {
      const fs = createMemoryPayFs();
      const path = joinPath(fs, DIR, VAPID_FILE);
      fs.seed(path, text);
      let called = false;
      const result = await ensureVapidKeys(fs, DIR, () => {
        called = true;
        return keys;
      });
      expect(result).toEqual({ ok: false, code: 'vapid_invalid' });
      expect(called).toBe(false);
      expect(fs.text(path)).toBe(text);
    },
  );

  it('reports a store failure without leaking the private key', async () => {
    const fs = createMemoryPayFs();
    fs.failWhen((op) => op === 'create');
    const result = await ensureVapidKeys(fs, DIR, () => keys);
    expect(result).toEqual({ ok: false, code: 'vapid_store_failed' });
    expect(JSON.stringify(result)).not.toContain('PRIV');
  });
});

import { ownerFingerprint, type Did } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { generateTestKey } from '../../testing/keys.js';
import { shortFingerprint } from './home-tiles.js';

describe('shortFingerprint', () => {
  it('keeps the first two of four hyphen-separated groups', () => {
    expect(shortFingerprint('DCF9-8ADD-1234-ABCD')).toBe('DCF9-8ADD');
  });

  it('gives exactly two groups for a value from ownerFingerprint', async () => {
    const key = await generateTestKey();
    const fp = await ownerFingerprint(key.did as Did);
    if (!fp.ok) throw new Error('no fingerprint for the test key');
    expect(fp.value.split('-')).toHaveLength(4);

    const short = shortFingerprint(fp.value);
    expect(short.split('-')).toHaveLength(2);
    expect(fp.value.startsWith(`${short}-`)).toBe(true);
  });

  it('leaves a value with fewer than two groups unchanged', () => {
    expect(shortFingerprint('ABCD')).toBe('ABCD');
  });
});

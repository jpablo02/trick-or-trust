import { describe, expect, it } from 'vitest';
import { envText, makeCtx, relayEnvPath } from '../testing/checks.js';
import { relayOrigins } from './relay.js';

const withRelay = (values: Record<string, string>) =>
  makeCtx({ files: { [relayEnvPath]: envText(values) } }).ctx;

describe('relay.origins', () => {
  it('missing file fails with the copy fix (6.2)', async () => {
    const r = await relayOrigins.run(makeCtx().ctx);
    expect(r.status).toBe('fail');
    expect(r.fix).toBe('Copy apps/relay/.env.example to apps/relay/.env.');
  });

  it('passes when the list contains the Wallet origin, with spaces around entries (6.1)', async () => {
    const r = await relayOrigins.run(
      withRelay({ RELAY_ALLOWED_ORIGINS: 'https://a.test , http://localhost:5173' }),
    );
    expect(r.status).toBe('ok');
  });

  it('fails when the list lacks the Wallet origin, is empty or is absent', async () => {
    for (const values of [
      { RELAY_ALLOWED_ORIGINS: 'https://a.test' },
      { RELAY_ALLOWED_ORIGINS: 'http://localhost:5173/' },
      { RELAY_ALLOWED_ORIGINS: '' },
      {},
    ]) {
      const r = await relayOrigins.run(withRelay(values));
      expect(r.status).toBe('fail');
      expect(r.fix).toContain('RELAY_ALLOWED_ORIGINS');
    }
  });
});

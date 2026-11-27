import { describe, expect, it } from 'vitest';
import { payErrorMessage } from './errors.js';
import { appendPayLog, PAY_LOG_TOOL } from './pay-log.js';
import { NOW, PAY_TO } from './testing/arbitraries.js';
import { BOT_TOKEN, CHAT_ID, createWorld, LOG } from './testing/world.js';

const facts = { origin: 'https://shop.example', payTo: PAY_TO, amount: 10_000, network: 'eip155:84532', mandate: 'mandate-1' };

describe('appendPayLog', () => {
  it('writes an allow entry with the Guard detail and an empty reason', async () => {
    const world = await createWorld({});
    const deps = { fs: world.fs, now: () => NOW, config: world.config };
    expect(await appendPayLog(deps, { kind: 'allow', why: 'within_mandate', challengeId: '' }, facts)).toEqual({ ok: true });
    expect(world.logLines()).toEqual([
      {
        at: NOW,
        decision: 'allow',
        tool: PAY_LOG_TOOL,
        challengeId: '',
        reason: '',
        fields: [],
        detail: { amount: 10_000, mandate: 'mandate-1', network: 'eip155:84532', origin: 'https://shop.example', payTo: PAY_TO, why: 'within_mandate' },
      },
    ]);
  });

  it('writes a deny entry with the fixed message as reason and the code in detail; unknown facts are left out', async () => {
    const world = await createWorld({});
    const deps = { fs: world.fs, now: () => NOW, config: world.config };
    await appendPayLog(deps, { kind: 'deny', code: 'owner_declined', challengeId: 'abc' }, { origin: 'https://shop.example' });
    const line = world.logLines()[0] as Record<string, unknown>;
    expect(line).toMatchObject({ decision: 'deny', reason: payErrorMessage('owner_declined'), challengeId: 'abc' });
    expect(line['detail']).toEqual({ mandate: '', origin: 'https://shop.example', why: 'owner_declined' });
  });

  it('writes a notice entry whose reason is the fixed code, and never a token or a chat id', async () => {
    const world = await createWorld({});
    const deps = { fs: world.fs, now: () => NOW, config: world.config };
    await appendPayLog(deps, { kind: 'notice', why: 'notify_failed' }, { ...facts, origin: `https://${BOT_TOKEN.replace(':', '-')}.example` });
    const text = world.fs.text(LOG) ?? '';
    expect(text).toContain('"reason":"notify_failed"');
    expect(text).not.toContain(BOT_TOKEN);
    expect(text).not.toContain(CHAT_ID);
  });

  it('returns log_unavailable when the file cannot be written, and never throws', async () => {
    const world = await createWorld({});
    world.fs.failWhen((operation) => operation === 'append');
    const deps = { fs: world.fs, now: () => NOW, config: world.config };
    expect(await appendPayLog(deps, { kind: 'allow', why: 'owner_approved', challengeId: '' }, facts)).toEqual({ ok: false, code: 'log_unavailable' });
    expect(await appendPayLog({ ...deps, now: () => { throw new Error('x'); } }, { kind: 'allow', why: 'owner_approved', challengeId: '' }, facts)).toEqual({ ok: false, code: 'log_unavailable' });
  });
});

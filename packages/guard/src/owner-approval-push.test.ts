import { describe, expect, it } from 'vitest';
import { harness } from './owner-approval-push.test-helpers.js';
import { FALLBACK_NOTICE } from './push-alert.js';

describe('askOwner with Web Push', () => {
  it('without push deps, sends only the Telegram approval (old flow)', async () => {
    const h = harness({ push: 'none', telegram: 'ok', withPushDeps: false });
    const r = await h.ask();
    expect(h.telegram).toHaveLength(1);
    expect(h.telegram[0]).toContain('waiting for your signature');
    expect(r.outcome).toMatchObject({ exit: 2, code: 'owner_no_answer' });
  });

  it('a push factory is called with the merged config agentStore and its push is used', async () => {
    const h = harness({ push: 'sent', telegram: 'ok', factory: { agentStore: '/from/env-file' } });
    await h.ask();
    expect(h.factoryCalls).toEqual(['/from/env-file']);
    expect(h.sends).toHaveLength(1);
    expect(h.telegram).toHaveLength(0);
  });

  it('without a stored subscription, sends the Telegram approval and no push', async () => {
    const h = harness({ push: 'none', telegram: 'ok' });
    await h.ask();
    expect(h.sends).toHaveLength(0);
    expect(h.telegram).toHaveLength(1);
  });

  it('skips Telegram when the push is sent, and the payload carries only the link', async () => {
    const h = harness({ push: 'sent', telegram: 'ok' });
    await h.ask();
    expect(h.telegram).toHaveLength(0);
    expect(Object.keys(JSON.parse(h.sends[0]!.payload) as object)).toEqual(['url']);
    expect(h.sends[0]!.ttlSeconds).toBeGreaterThan(0);
  });

  it('gone: approval, one notice, then the subscription is deleted', async () => {
    const h = harness({ push: 'gone', telegram: 'ok' });
    await h.ask();
    expect(h.telegram).toHaveLength(2);
    expect(h.telegram[1]).toBe(FALLBACK_NOTICE);
    expect(h.hasSubscription()).toBe(false);
  });

  it('failed: approval only, no notice, subscription kept', async () => {
    const h = harness({ push: 'failed', telegram: 'ok' });
    await h.ask();
    expect(h.telegram).toHaveLength(1);
    expect(h.hasSubscription()).toBe(true);
  });

  it('a push that never answers times out and falls back to Telegram', async () => {
    const h = harness({ push: 'hang', telegram: 'ok' });
    const r = await h.ask();
    expect(h.telegram).toHaveLength(1);
    expect(h.hasSubscription()).toBe(true);
    expect(r.outcome).toMatchObject({ code: 'owner_no_answer' });
  });

  it('a throwing push falls back to Telegram', async () => {
    const h = harness({ push: 'throw', telegram: 'ok' });
    await h.ask();
    expect(h.telegram).toHaveLength(1);
  });

  it('denies with notify_failed when Telegram fails after a failed push', async () => {
    const h = harness({ push: 'failed', telegram: 'fail' });
    const r = await h.ask();
    expect(r.outcome).toMatchObject({ exit: 2, code: 'notify_failed' });
  });

  it('ignores a failed notice and a failed delete', async () => {
    const h = harness({ push: 'gone', telegram: 'fail_notice', forgetFails: true });
    const r = await h.ask();
    expect(h.forgets()).toBe(1);
    expect(r.outcome).toMatchObject({ code: 'owner_no_answer' });
  });
});

import { describe, expect, it } from 'vitest';
import { chooseTelegram, pushTtl } from './push-alert.js';

describe('chooseTelegram', () => {
  it('sent: skips Telegram entirely', () => {
    expect(chooseTelegram('sent')).toEqual({ approval: false, fallbackNotice: false, deleteSubscription: false });
  });

  it('gone: approval, one notice, delete the subscription', () => {
    expect(chooseTelegram('gone')).toEqual({ approval: true, fallbackNotice: true, deleteSubscription: true });
  });

  it('failed: approval only, subscription kept', () => {
    expect(chooseTelegram('failed')).toEqual({ approval: true, fallbackNotice: false, deleteSubscription: false });
  });

  it('absent: approval only', () => {
    expect(chooseTelegram('absent')).toEqual({ approval: true, fallbackNotice: false, deleteSubscription: false });
  });
});

describe('pushTtl', () => {
  it('floors and clamps at zero', () => {
    expect(pushTtl(299.9)).toBe(299);
    expect(pushTtl(-5)).toBe(0);
    expect(pushTtl(0.4)).toBe(0);
  });
});

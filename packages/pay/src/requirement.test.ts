import { PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { parseRequirement } from './requirement.js';

const PAY_TO = '0x000000000000000000000000000000000000dEaD';
const good = { scheme: 'exact', network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, amount: '10000', payTo: PAY_TO };

describe('parseRequirement', () => {
  it('parses a good requirement with the amount as an integer', () => {
    expect(parseRequirement(good)).toEqual({
      ok: true,
      value: { scheme: 'exact', network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, amount: 10000, payTo: PAY_TO },
    });
  });

  it('ignores extra fields such as the seller resource and extra', () => {
    const result = parseRequirement({ ...good, maxTimeoutSeconds: 60, extra: { name: 'x' }, resource: 'ignore me' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(Object.keys(result.value).sort()).toEqual(['amount', 'asset', 'network', 'payTo', 'scheme']);
  });

  it('accepts the asset in any letter case', () => {
    expect(parseRequirement({ ...good, asset: PAYMENT_ASSET.toLowerCase() }).ok).toBe(true);
    expect(parseRequirement({ ...good, asset: PAYMENT_ASSET.toUpperCase().replace('0X', '0x') }).ok).toBe(true);
  });

  it('refuses another scheme, network or asset', () => {
    const unsupported = { ok: false, code: 'requirements_unsupported' };
    expect(parseRequirement({ ...good, scheme: 'upto' })).toEqual(unsupported);
    expect(parseRequirement({ ...good, network: 'eip155:8453' })).toEqual(unsupported);
    expect(parseRequirement({ ...good, network: 'base-sepolia' })).toEqual(unsupported);
    expect(parseRequirement({ ...good, asset: '0x0000000000000000000000000000000000000001' })).toEqual(unsupported);
    expect(parseRequirement({ ...good, asset: undefined })).toEqual(unsupported);
  });

  it('refuses a payTo that is not a 0x address of 40 hex digits', () => {
    const unsupported = { ok: false, code: 'requirements_unsupported' };
    for (const payTo of ['', 'shop.eth', '0x123', `${PAY_TO}00`, PAY_TO.replace('0x', ''), '0xZZ00000000000000000000000000000000000000', 5, null]) {
      expect(parseRequirement({ ...good, payTo }), String(payTo)).toEqual(unsupported);
    }
  });

  it('reads the amount only from digits with value 1 to 1000000000', () => {
    const invalid = { ok: false, code: 'amount_invalid' };
    expect(parseRequirement({ ...good, amount: '1' }).ok).toBe(true);
    expect(parseRequirement({ ...good, amount: '1000000000' }).ok).toBe(true);
    for (const amount of ['0', '00', '01', '1000000001', '10000000000', '-1', '+1', '1.5', '1e3', '0x10', ' 1', '1 ', '', 'abc', '١٢٣', 10000, 1.5, null, undefined, {}, ['1']]) {
      expect(parseRequirement({ ...good, amount }), String(amount)).toEqual(invalid);
    }
  });

  it('refuses a value that is not an object', () => {
    for (const value of [undefined, null, 'exact', 5, [], [good]]) {
      expect(parseRequirement(value)).toEqual({ ok: false, code: 'requirements_unsupported' });
    }
  });
});

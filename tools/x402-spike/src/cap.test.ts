import { describe, expect, it } from "vitest";
import { ALLOWED_ASSET, ALLOWED_NETWORK, checkPaymentCap } from "./cap.js";

const good = { network: ALLOWED_NETWORK, asset: ALLOWED_ASSET, amount: "1000" };

describe("checkPaymentCap", () => {
  it("accepts the happy path (amount at or under the cap)", () => {
    expect(checkPaymentCap(good, 10000n)).toEqual({ ok: true });
    expect(checkPaymentCap(good, 1000n)).toEqual({ ok: true });
  });

  it("refuses an amount over the cap", () => {
    const d = checkPaymentCap(good, 500n);
    expect(d.ok).toBe(false);
    expect(!d.ok && d.reason).toContain("exceeds MAX_AMOUNT");
  });

  it("refuses the wrong network", () => {
    const d = checkPaymentCap({ ...good, network: "eip155:8453" }, 10000n);
    expect(d.ok).toBe(false);
    expect(!d.ok && d.reason).toContain("network");
  });

  it("refuses the wrong asset", () => {
    const d = checkPaymentCap({ ...good, asset: "0x0000000000000000000000000000000000000001" }, 10000n);
    expect(d.ok).toBe(false);
    expect(!d.ok && d.reason).toContain("asset");
  });

  it("refuses a malformed amount", () => {
    expect(checkPaymentCap({ ...good, amount: "1e3" }, 10000n).ok).toBe(false);
    expect(checkPaymentCap({ ...good, amount: "-1" }, 10000n).ok).toBe(false);
  });
});

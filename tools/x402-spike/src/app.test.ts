import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";

// Public burner address; used only to build payment requirements.
const app = createApp("0x000000000000000000000000000000000000dEaD");

describe("x402 spike server", () => {
  it("GET /free returns 200", async () => {
    const res = await app.request("/free");
    expect(res.status).toBe(200);
  });

  it("GET /paid without payment returns 402", async () => {
    const res = await app.request("/paid");
    expect(res.status).toBe(402);
    // First request makes the middleware sync with the public facilitator (network).
  }, 60_000);
});

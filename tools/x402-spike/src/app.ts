import { Hono } from "hono";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";

export const NETWORK = "eip155:84532"; // Base Sepolia
export const FACILITATOR_URL = "https://x402.org/facilitator";
export const PRICE = "$0.01";

export function createApp(payTo: `0x${string}`): Hono {
  const facilitator = new HTTPFacilitatorClient({ url: FACILITATOR_URL });
  const resourceServer = new x402ResourceServer(facilitator).register(
    NETWORK,
    new ExactEvmScheme(),
  );

  const app = new Hono();

  app.use(
    paymentMiddleware(
      {
        "GET /paid": {
          accepts: [{ scheme: "exact", price: PRICE, network: NETWORK, payTo }],
          description: "x402 spike: paid endpoint",
        },
      },
      resourceServer,
    ),
  );

  app.get("/free", (c) => c.json({ message: "free content" }));
  app.get("/paid", (c) => c.json({ message: "paid content: the agent paid 0.01 USDC" }));

  return app;
}

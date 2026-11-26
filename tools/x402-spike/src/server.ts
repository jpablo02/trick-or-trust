import { serve } from "@hono/node-server";
import { loadEnvFile, requireVar } from "./env.js";
import { createApp } from "./app.js";

const payTo = requireVar(loadEnvFile(), "MERCHANT_ADDRESS") as `0x${string}`;
const app = createApp(payTo);

serve({ fetch: app.fetch, port: 4021, hostname: "127.0.0.1" }, (info) => {
  console.log(`x402 spike server on http://localhost:${info.port} (payTo ${payTo})`);
});

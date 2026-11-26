import { privateKeyToAccount } from "viem/accounts";
import { wrapFetchWithPaymentFromConfig, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { loadEnvFile, requireVar } from "./env.js";

const BASE = process.env.SPIKE_URL ?? "http://localhost:4021";
const EXPLORER_TX = "https://sepolia.basescan.org/tx/";

const account = privateKeyToAccount(requireVar(loadEnvFile(), "AGENT_PRIVATE_KEY") as `0x${string}`);

const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: "eip155:84532", client: new ExactEvmScheme(account) }],
});

// Check (a): the same endpoint without payment must answer 402.
const unpaid = await fetch(`${BASE}/paid`);
console.log(`Unpaid GET /paid -> HTTP ${unpaid.status}`);

console.log(`Agent ${account.address} calling GET ${BASE}/paid`);
const res = await fetchWithPayment(`${BASE}/paid`, { method: "GET" });
console.log(`HTTP status: ${res.status}`);
console.log(`Body: ${await res.text()}`);

const header = res.headers.get("PAYMENT-RESPONSE") ?? res.headers.get("X-PAYMENT-RESPONSE");
if (header) {
  const settle = decodePaymentResponseHeader(header);
  console.log(`Settlement success: ${settle.success}`);
  if (settle.transaction) {
    console.log(`Transaction: ${settle.transaction}`);
    console.log(`Explorer: ${EXPLORER_TX}${settle.transaction}`);
  }
} else {
  console.log("No settlement header in the response.");
}

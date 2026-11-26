import { parseArgs } from "node:util";
import { privateKeyToAccount } from "viem/accounts";
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { loadEnvFile, requireVar } from "./env.js";
import { ALLOWED_NETWORK, checkPaymentCap } from "./cap.js";

const EXPLORER_TX = "https://sepolia.basescan.org/tx/";
const BODY_PREVIEW_CHARS = 300;

const { values } = parseArgs({
  options: {
    url: { type: "string", default: "http://localhost:4021/paid" },
    "max-amount": { type: "string", default: "10000" }, // base units: 10000 = 0.01 USDC
  },
});
const url = values.url!;
const rawMax = values["max-amount"]!;
if (!/^\d+$/.test(rawMax)) {
  console.error(`--max-amount must be a non-negative integer in base units, got ${rawMax}`);
  process.exit(2);
}
const maxAmount = BigInt(rawMax);

const account = privateKeyToAccount(requireVar(loadEnvFile(), "AGENT_PRIVATE_KEY") as `0x${string}`);

// Only Base Sepolia is registered, so no other network can ever be signed.
const client = new x402Client()
  .register(ALLOWED_NETWORK, new ExactEvmScheme(account))
  // Official client hook: runs after the seller's 402 is parsed and BEFORE anything is signed.
  .onBeforePaymentCreation(async ({ selectedRequirements: r }) => {
    console.log("Seller asks for:");
    console.log(`  amount:  ${r.amount} base units`);
    console.log(`  asset:   ${r.asset}`);
    console.log(`  network: ${r.network}`);
    console.log(`  payTo:   ${r.payTo}`);
    console.log(`  cap:     ${maxAmount} base units`);
    const decision = checkPaymentCap(r, maxAmount);
    if (!decision.ok) {
      console.log(`REFUSED: ${decision.reason}. Nothing signed, nothing paid.`);
      return { abort: true, reason: decision.reason };
    }
    console.log("Within cap: signing.");
  });
const fetchWithPayment = wrapFetchWithPayment(fetch, client);

function preview(text: string): string {
  const cut = text.slice(0, BODY_PREVIEW_CHARS);
  return text.length > BODY_PREVIEW_CHARS ? `${cut} [truncated, ${text.length} chars total]` : cut;
}

console.log(`Agent ${account.address} calling GET ${url} (MAX_AMOUNT ${maxAmount})`);

// Unpaid probe: the seller should answer 402 and nothing is signed.
const unpaid = await fetch(url);
console.log(`Unpaid GET -> HTTP ${unpaid.status}`);

let res: Response;
try {
  res = await fetchWithPayment(url, { method: "GET" });
} catch (err) {
  console.log(`No payment made. ${(err as Error).message}`);
  process.exit(3);
}
console.log(`HTTP status: ${res.status}`);
console.log(`Body (untrusted seller content, first ${BODY_PREVIEW_CHARS} chars): ${preview(await res.text())}`);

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

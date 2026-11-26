import { mkdirSync, writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ENV_DIR, ENV_FILE } from "./env.js";

const agentKey = generatePrivateKey();
const merchantKey = generatePrivateKey();
const agent = privateKeyToAccount(agentKey);
const merchant = privateKeyToAccount(merchantKey);

const body =
  [
    "# Testnet-only keys for the x402 spike (Base Sepolia). Never commit.",
    `AGENT_PRIVATE_KEY=${agentKey}`,
    `AGENT_ADDRESS=${agent.address}`,
    `MERCHANT_PRIVATE_KEY=${merchantKey}`,
    `MERCHANT_ADDRESS=${merchant.address}`,
  ].join("\n") + "\n";

mkdirSync(ENV_DIR, { recursive: true });
try {
  // flag "wx" fails if the file exists: never overwrite existing keys.
  writeFileSync(ENV_FILE, body, { flag: "wx", mode: 0o600 });
} catch (err) {
  if ((err as NodeJS.ErrnoException).code === "EEXIST") {
    console.error(`Refusing to overwrite existing file: ${ENV_FILE}`);
    process.exit(1);
  }
  throw err;
}

console.log(`Keys written to ${ENV_FILE}`);
console.log(`Agent (payer) address:    ${agent.address}`);
console.log(`Merchant (payee) address: ${merchant.address}`);

# x402 spike

Feasibility experiment: can our agent pay for an API call with x402 on a testnet?

- Network: Base Sepolia (`eip155:84532`), test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`
- Facilitator: public testnet facilitator `https://x402.org/facilitator` (no API key)
- Scheme: `exact` (EVM)
- Price: `$0.01` USDC on `GET /paid`

Testnet only. Keys live outside the repo in `%USERPROFILE%\.trick-or-trust\x402-spike.env`.

## Run

From the repo root (`pnpm install` already done):

```powershell
cd tools/x402-spike
pnpm build

# 1. Generate agent (payer) and merchant (payee) keys. Prints addresses only.
#    Refuses to overwrite an existing file.
pnpm gen-keys

# 2. Fund the agent address with test USDC (see below), then start the server
pnpm server            # http://localhost:4021, GET /free and GET /paid

# 3. In another terminal: the agent pays and calls /paid
pnpm pay
```

`pnpm pay` prints the HTTP status, the response body, the settlement transaction hash and a
https://sepolia.basescan.org link.

Test: `pnpm test` (`/free` returns 200, `/paid` without payment returns 402). The 402 test
contacts the public facilitator on its first request, so it needs internet access.

## Fund the agent

1. Open https://faucet.circle.com
2. Choose **USDC** and the network **Base Sepolia**.
3. Paste the **agent address** printed by `pnpm gen-keys` and request tokens.

## Does the payer need test ETH?

No. With the `exact` EVM scheme the payer only signs an EIP-3009 `transferWithAuthorization`
message for USDC (off-chain, no gas). The facilitator submits the transaction and pays the gas.
The payer only needs test USDC. Confirmed by a real run: the funded agent held only test USDC.

## Result

Real run on Base Sepolia, public facilitator, no API key:

- Unpaid `GET /paid` returned 402.
- `pnpm pay` returned 200 with the paid body and settlement success.
- Settlement tx `0x2501b1142dd7dadb47119f1d4d7eafe67be530a2f10b2c952b26e0622e679530`: USDC
  `transferWithAuthorization` of 10000 units (0.01 USDC) from the agent to the merchant, submitted
  and paid for by the facilitator. Status ok.

## Spending cap and real seller

`pnpm pay` takes two flags: `--url` (default `http://localhost:4021/paid`) and `--max-amount`
(base units, default `10000` = 0.01 USDC). It uses the official `onBeforePaymentCreation` hook of
`@x402/fetch`: after the seller's 402 is parsed and before anything is signed, it prints what the
seller asks for and runs the pure check in `src/cap.ts` (network must be `eip155:84532`, asset must
be Base Sepolia USDC, amount must be at most the cap). Any failure refuses: nothing signed, nothing
paid. Only Base Sepolia has a registered scheme, so no other network can be signed either.

```powershell
pnpm pay --url https://api.stablecoingateways.com/v1/fx/rates --max-amount 500    # refused
pnpm pay --url https://api.stablecoingateways.com/v1/fx/rates --max-amount 10000  # pays 0.001 USDC
```

Real run against `https://api.stablecoingateways.com/v1/fx/rates` (seller asks 1000 base units):

- `--max-amount 500`: refused before signing, no transaction.
- `--max-amount 10000`: paid, HTTP 200. Tx
  `0x241dd3b521c8d5bd17483e06a12f8f188e689be66e3a4d4465aa5d4d942be19d`
  (agent to seller `0x3177...3d9b`, 1000 units USDC, sent by the facilitator, status ok).

The seller's body is untrusted: only its first 300 characters are printed and never acted on.

Note: the very first request after the server starts can return 500 while the middleware syncs
with the facilitator. Retry after a moment.

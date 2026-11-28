# packages/pay: modules built by agent-payments tasks 4.1 to 4.12

This is the interface task 5 (the keygen and mandate commands) builds on. Every module name and function below is exported from `src/index.ts`. Test support lives in
`src/testing/` and is not exported.

Build order note: `@trick-or-trust/pay` imports the **built** `dist` of the Seal and the Guard. Run
`pnpm --filter @trick-or-trust/seal build` and `pnpm --filter @trick-or-trust/guard build` before testing here when
either package changed.

## deps.ts, adapters.ts

```ts
interface PayFs extends Fs { // Fs = the Guard's file system interface
  createExclusive(path: string, data: string, mode: number): Promise<'created' | 'exists'>; // flag wx
  remove(path: string): Promise<void>;                                                      // missing file is fine
}
type PayDeps = Omit<GuardDeps, 'fs'> & { readonly fs: PayFs };
function createPayFs(base?: Fs): PayFs;   // Node adapter (the only production wiring); base defaults to the Guard's createFs()
```

## config.ts

```ts
const DEFAULT_TOOL_TIMEOUT_SECONDS = 305; MAX_DEADLINE_SECONDS = 290; TOOL_TIMEOUT_MARGIN_SECONDS = 10; MIN_ASK_SECONDS = 20;
interface PayConfig {
  base: { agentStore?, revocationsPath?, logPath?, dev, retryCooldownSeconds, denialBurst };   // required tier
  owner: GuardConfig | undefined;        // set only when relay origin, wallet URL, bot token and chat id are all valid
  ownerError: ConfigError | undefined;   // why `owner` is absent (variable names only)
  toolTimeoutSeconds: number; approvalSeconds: number | undefined; deadlineSeconds: number;
  secrets: readonly string[];            // bot token and chat id, for redaction
}
function loadPayConfig(merged: Record<string, string>): ConfigResult<PayConfig>;                       // pure
function loadPayConfigFromSources(deps: { fs, proc: { env } }): Promise<ConfigResult<PayConfig>>;     // guard.env + environment
function approvalDeadlineSeconds(toolTimeoutSeconds: number, approvalSeconds?: number): number;       // min(290, tool - 10, approval)
function askAvailability(config: PayConfig):
  | { ok: true; owner: GuardConfig; deadlineSeconds: number }                // pass `owner` to the Guard's askOwner
  | { ok: false; code: 'config_missing' | 'config_invalid' | 'relay_origin_insecure' | 'time_budget'; names? };
```

`askAvailability` checks the owner settings first, then the 20 second minimum. `askOwner` wants `deadlineAt` as an
absolute instant: `clock.now() + deadlineSeconds * 1000` taken when the payment starts (the whole payment, not only the ask).

## errors.ts

```ts
type PayErrorCode = PayOwnCode | PayGuardCode;     // see PAY_ERROR_CODES
function payError(code: PayErrorCode): { ok: false; code; message };   // fixed message, always holds "Do not retry on your own"
// `retry_cooldown` has a pay-only wording (GUARD_MESSAGE_OVERRIDES): "a payment of this amount to this shop was declined a few minutes ago".
// The shell-command text in the Guard ("this exact action") is unchanged.
function payErrorMessage(code), isPayErrorCode(v), payCodeFromDeny(deny: DenyCode): PayErrorCode;
```

Own codes: `url_invalid requirements_unsupported amount_invalid payer_mismatch mandate_store_unreadable mandate_store_full
ledger_unreadable ledger_busy ledger_full purpose_too_long key_unreadable fetch_failed response_too_large timeout
payment_failed`. Guard codes returned as they are: `binding_invalid binding_missing binding_unverifiable
key_store_unreadable revocation_unreadable config_missing config_invalid relay_origin_insecure time_budget log_unavailable
internal_error internal_timeout owner_no_answer relay_bad_answer relay_unreachable relay_unavailable relay_rejected
notify_failed signature_mismatch response_expired response_mismatch response_rejected retry_cooldown owner_declined
owner_paused`. Use `payCodeFromDeny(outcome.code)` for the code of a Guard `AskOutcome`.

## url.ts, requirement.ts

```ts
function validatePayUrl(input: unknown): { ok: true; value: { url: string; origin: string } } | { ok: false; code: 'url_invalid' };
function parseRequirement(raw: unknown):
  | { ok: true; value: { scheme: 'exact'; network: 'eip155:84532'; asset: string; amount: number; payTo: string } }
  | { ok: false; code: 'requirements_unsupported' | 'amount_invalid' };
```

`origin` is the Counterparty_Key. Pass `selectedRequirements` of `onBeforePaymentCreation` to `decidePayment` as it is:
`requirement` is `unknown` and parsed there.

## select.ts, decide.ts (pure)

```ts
interface VerifiedMandate { id: string; iat: number; exp: number; limits: PaymentMandateLimits }
function selectMandate(candidates: readonly VerifiedMandate[], origin: string): VerifiedMandate | undefined;

interface DecideInput { requirement: unknown; origin: string; now: number; payerAddress: string;
                        candidates: readonly VerifiedMandate[]; ledgerEntries: readonly SpendEntry[] }
type Decision =
  | { kind: 'allow'; requirement: PaymentRequirement; mandate: VerifiedMandate; spentAfter: number }   // spentAfter feeds buildPaidNotice
  | { kind: 'ask'; requirement: PaymentRequirement; reason: 'no_mandate' | 'over_payment_limit' | 'over_daily_limit';
      mandate: VerifiedMandate | undefined }       // undefined for no_mandate: the approval is recorded with mandateId null
  | { kind: 'deny'; code: PayErrorCode };
function decidePayment(input: DecideInput): Decision;
```

`now` is the instant taken under the ledger lock (the step of `transactLedger` receives it).

## response.ts, fetch.ts

```ts
const UNTRUSTED_BANNER; MAX_BODY_CHARS = 2000; MAX_PAID_BODY_CHARS = 16000; PAID_CUT_NOTE;
function sanitizeBody(input: { bytes: Uint8Array; contentType: string | undefined; capped?: boolean; paid?: true }): string;  // value of PayResult.body

const MAX_RESPONSE_BYTES = 64 * 1024; FETCH_TIMEOUT_MS = 20_000;
function createGuardedFetch(opts?: { fetchImpl?; timeoutMs?; maxBytes? }): (input, init?) => Promise<Response>;  // give to wrapFetchWithPayment
function wasCapped(response: Response): boolean;
class GuardedFetchError extends Error { code: 'url_invalid' | 'fetch_failed' | 'timeout' | 'response_too_large' }
```

The guarded fetch returns a rebuilt `Response`: only `content-type`, `payment-required`, `payment-response` and
`x-payment-response` headers survive (the x402 client needs them). The tool result must still return **no** header but
the parsed settlement: read `payment-response` from the final response with `decodePaymentResponseHeader`.
`body` is at most 16000 characters **including** the banner for a settled paid result (`paid: true`), and at most 2000
characters including the banner for unpaid responses and Gatekeeper rejection text. A cut paid body ends with the marker and
`PAID_CUT_NOTE` ("the payment is already made"), counted inside the 16000; the note never appears on an unpaid or rejected result. Read the final body with `arrayBuffer()` (already capped at
64 KiB) and pass `capped: wasCapped(response)`.
Errors thrown inside `wrapFetchWithPayment` come back wrapped by the library (`Failed to create payment payload: <message>`),
so map by catching `GuardedFetchError` / `PaySignerError` before the wrapper where possible, or by the fixed `message`
text (which is only a code).

## ledger.ts

```ts
interface LedgerDeps { fs: PayFs; clock: Clock; storeDir: string; random: (bytes: number) => Uint8Array; mutex?: LedgerMutex }
type LedgerOutcome<T> = { ok: true; value: T; entries: readonly SpendEntry[] } | { ok: false; code: 'ledger_unreadable' | 'ledger_busy' | 'ledger_full' };
interface LedgerStep<T> { value: T; append?: { amount: number; mandateId: string | null } }
function transactLedger<T>(deps, step: (entries: readonly SpendEntry[], now: number) => LedgerStep<T>): Promise<LedgerOutcome<T>>;
function appendSpend(deps, amount: number, mandateId: string | null): Promise<LedgerOutcome<undefined>>;   // approved payment: re-lock, append
function readLedger(fs, storeDir), parseLedger(text), serializeLedger(entries), pruneLedger(entries, now), ledgerPath(fs, storeDir);
function createLedgerMutex(): LedgerMutex;       // tests simulate two processes with two mutexes
```

Allow path: `transactLedger(deps, (entries, now) => { const d = decidePayment({ ..., now, ledgerEntries: entries });
return d.kind === 'allow' ? { value: d, append: { amount, mandateId: d.mandate.id } } : { value: d }; })`. If the outcome is
`ok` and `value.kind === 'allow'` the entry is already written: sign. Any `ok: false` is a deny with that code. For the
ask path, run the same transaction (it appends nothing for `ask` and `deny`), release, call `askOwner`, then
`appendSpend(deps, amount, decision.mandate?.id ?? null)`. The step is synchronous and must not wait for the Owner.

## mandate-store.ts, mandates.ts

```ts
function readMandateStore(fs, storeDir): Promise<{ ok: true; credentials: string[] } | { ok: false; code: 'mandate_store_unreadable' }>;
function addMandate(fs, storeDir, credential): Promise<{ ok: true; added: boolean } | { ok: false; code: 'mandate_store_unreadable' | 'mandate_store_full' }>;
function parseMandateStore(text), serializeMandateStore(credentials);

interface MandateBinding { agentDid: Did; ownerKey: PublicJwk }     // the Guard's LoadedBinding fits as it is
function checkMandate(input: { credential; revocations; now; binding; payerAddress }): Promise<{ ok: true; mandate: VerifiedMandate } | { ok: false; check: MandateCheck }>;
function verifyStoredMandates(input: { credentials; revocations; now; binding; payerAddress }): Promise<{ verified: VerifiedMandate[]; dropped: MandateCheck[] }>;
function loadRevocationList(fs, path | undefined): Promise<{ ok: true; value: RevocationList } | { ok: false; code: 'revocation_unreadable' }>;
function loadVerifiedMandates(input: { fs; agentStore; revocationsPath; now; binding; payerAddress }):
  Promise<{ ok: true; verified; dropped } | { ok: false; code: 'revocation_unreadable' | 'mandate_store_unreadable' }>;
```

`MandateCheck` is one of `format signature expiry revocation_list revoked action issuer subject key payer verification`:
the words `ttt-pay mandate receive|import` (task 5.2, 5.3) print as the failed check. `checkMandate` is the receive check
(use it with the revocation list and `now`); `loadVerifiedMandates` is the decision-time step.

## pay-key.ts, signer.ts

```ts
function parsePayKeyFile(text): PayKeyFile | undefined;  printPayKeyFile(file): string;
function payKeyV1(privateKey): PayKeyFileV1;  payKeyV2(address, blob): PayKeyFileV2;  plainForDpapi(privateKey): string;  addressOf(privateKey): Hex;
function readPayKeyPublic(fs, storeDir): Promise<{ ok: true; address; protection: 'plain-file' | 'dpapi' } | { ok: false; reason: 'missing' | 'unreadable' | 'malformed' }>;
function loadPayKey(fs, storeDir, dpapi?): Promise<{ ok: true; address; privateKey } | { ok: false; code: 'key_unreadable' }>;   // only signer.ts calls it
function createLazySigner(deps: { fs; storeDir; dpapi? }): Promise<{ ok: true; signer: ClientEvmSigner } | { ok: false; code: 'key_unreadable' }>;
class PaySignerError extends Error { code: 'key_unreadable' | 'payment_failed' }
```

`keygen` (task 5.1): `generatePrivateKey()` from `viem/accounts`; V1 = `printPayKeyFile(payKeyV1(key))`; V2 = DPAPI
`protect(plainForDpapi(key))` then `printPayKeyFile(payKeyV2(addressOf(key), blob))`. `pay-key.ts` and `signer.ts` are the only
production files allowed to name a private key (`architecture.test.ts` enforces it). The `ttt-pay serve` wiring builds
`createLazySigner(...)` once and gives `signer` to `new ExactEvmScheme(signer)`.

## purpose.ts, pay-log.ts
```ts
function buildPayPurpose(input: { origin; requirement: PaymentRequirement; reason: AskReason }): { ok: true; value: string } | { ok: false; code: 'purpose_too_long' | 'internal_error' };
function paymentHash(origin: string, requirement: PaymentRequirement): string;   // sha256(canonicalJson({tool:'pay_x402', origin, payTo, amount, asset, network})), payTo and asset lower-cased
type PayLogEntry = { kind: 'allow'; why: 'within_mandate' | 'owner_approved'; challengeId } | { kind: 'deny'; code: PayErrorCode; challengeId }
                 | { kind: 'notice'; why: 'notified' | 'notify_failed' | 'notify_skipped' };
function appendPayLog(deps: { fs; now(); config: Pick<PayConfig,'base'|'secrets'> }, entry: PayLogEntry, facts: PayLogFacts): Promise<LogResult>;
```
`buildPayPurpose` uses the Guard's wire `buildPaymentPurpose` from the requirement and origin only (no redaction: it holds validated facts
only, and redacting a short chat id would rewrite an amount). `appendPayLog` writes one Guard log line with `tool: 'pay_x402'` and
`detail: { why, origin?, payTo?, amount?, network?, mandate }`; unknown facts are left out. Allow: `reason ''`, `detail.why` the `AllowWhy`.
Deny: `reason` is the fixed message, `detail.why` the code. Notice: `decision 'allow'`, `reason` and `detail.why` the notice code.
## approval.ts (ask path)
```ts
interface ApprovalContext { deps: Pick<PayDeps,'clock'|'net'|'fs'>; config: PayConfig; binding: LoadedBinding; storeDir: string; ledger: LedgerDeps; deadlineAt: number; isClosed?(): boolean }
interface ApprovalRequest { origin: string; requirement: PaymentRequirement; reason: AskReason; mandateId: string | undefined }
type ApprovalOutcome = { ok: true; challengeId: string } | { ok: false; code: PayErrorCode; challengeId: string };
function requestApproval(ctx: ApprovalContext, request: ApprovalRequest): Promise<ApprovalOutcome>;   // never throws
```
Order: `askAvailability` (owner settings, 20 s minimum) → pause (`owner_paused`) and cooldown (`retry_cooldown`) for the payment hash →
purpose → Guard `askOwner` → on approval `appendSpend` (one entry; a failure denies with the ledger code; an approval that
arrives after `isClosed()` is dropped with `timeout`) → on a denial in the Guard's `COOLDOWN_CODES`, `recordDenial`. Nothing else is
written: mandates, limits and the denial file stay as they were. Each call creates a new challenge, so an approval is single-use.
## notify.ts
```ts
interface PaidNoticeFacts { amount; origin; payTo; spentAfter; maxAmountPerDay }          // base units, canonical origin, 0x address
function buildPaidNotice(f: PaidNoticeFacts): string;     // "Paid 0.01 USDC to <origin> within your mandate. Spent in the last 24 h: 0.03 of 0.2 USDC.\nPaid to: <payTo>"
function isPaidNoticeFacts(f): boolean;
function sendPaidNotice(deps: { net; clock }, owner: { telegramBotToken; telegramChatId }, text): Promise<'sent' | NotifyError>;   // Guard sendApproval, 5 s limit
function deliverPaidNotice(ctx: { deps; config }, facts, logFacts): Promise<'notified' | 'notify_failed' | 'notify_skipped'>;   // never rejects; one log entry
```
Amounts go through `formatUsdc` (`0.2`, not `0.20`).
## pay-tool.ts
```ts
interface PayToolDeps { deps: PayDeps; config: PayConfig; signer: ClientEvmSigner; fetchImpl?: typeof fetch; fetchLimits?: { timeoutMs?; maxBytes? } }
interface PayTool { pay(input: unknown): Promise<PayResult | PayError>; settled(): Promise<void> }   // settled(): tests await the Owner notices
interface PayResult { ok: true; status: number; paid: boolean; payment?: { amount: string; network: string; payTo: string; txHash?: string }; untrusted: true; body: string }
function createPayTool(tool: PayToolDeps): PayTool;
const CLIENT_SPEND_CAP = '$1000'; DEADLINE_GRACE_MS = 5000;
```
One `pay` call: `validatePayUrl` → a new `x402Client` (only `ExactEvmScheme` on `eip155:84532`, `setSpendControls({ maxAmountPerPayment: '$1000' })`) →
`wrapFetchWithPayment(guardedFetch)`. The hook `onBeforePaymentCreation` never throws; it returns `{ abort: true, reason: <code> }` on any
denial or error. In the hook: `loadBinding` → `loadVerifiedMandates` → `transactLedger` + `decidePayment` (allow appends the entry) → for `ask`
`requestApproval`. The decision log entry is written before the client signs; an entry that cannot be written aborts with `log_unavailable`.
`onAfterPaymentCreation` marks "signed"; `onPaymentCreationFailure` keeps the original error for the code mapping.
Result rules: free answer → `paid: false`, no log. Signed and (2xx and settlement `success`) → `paid: true` with `payment` (our requirement, the
transaction hash only if it is 66 hex characters). Signed and anything else → `payment_failed` (the ledger entry stays). The paid notice starts
only for `chosen.path === 'allow'` and settled, and is not awaited. The whole call races `deps.clock.sleep(deadlineSeconds * 1000 + 5000)`; on
the deadline the call returns `timeout` and a late approval is dropped. Errors from `@x402/fetch` are mapped to codes, never shown: an error
before the hook (no usable requirement, bad 402) is `requirements_unsupported`; the library's own `$1000` cap and its integer check drop an
over-cap or non-integer amount (`1000000001`, `1e4`) before the hook, also as `requirements_unsupported`; `amount_invalid` is returned for
the amounts the library lets through and `parseRequirement` refuses (`0`, `0.5`, `00005`). One decision log entry per attempt that saw a 402,
reached the hook, or had an invalid URL.
## server.ts
```ts
const PAY_TOOL_NAME = 'pay_x402'; PAY_SERVER_NAME = 'ttt-pay';
const payInputShape = { url: z.string().max(2048) };
function createPayServer(tool: Pick<PayTool,'pay'>): McpServer;      // exactly one tool; result = JSON text; isError for a PayError
function toToolResult(output: PayOutput): { content: [{ type: 'text'; text: string }]; isError?: true };
```
An input that fails zod (not a string, over 2048 characters) is refused by the SDK before the tool is called (a protocol error whose text does not echo the input).
## cli/dispatch.ts, cli/serve.ts, bin/ttt-pay.ts
```ts
const COMMANDS: Record<string, CommandHandler>;   // THE dispatch table: { serve: runServe, keygen: notWired('keygen','5.1'), mandate: notWired('mandate','5.2 and 5.3') }
type CommandHandler = (args: readonly string[], io: { stderr(text: string): void }) => Promise<number | undefined>;   // undefined: keep the process alive
function runCli(argv, io, commands = COMMANDS): Promise<number | undefined>;     // unknown command: usage, 2; a throw: 1
function startServer(serve: { deps: PayDeps; transport: Transport }, io): Promise<{ closed: Promise<void>; close(): Promise<void> }>;
function runServe(args, io): Promise<number | undefined>;     // production wiring: Guard adapters, createPayFs, StdioServerTransport
```
To add `keygen` or `mandate`: write `src/cli/keygen.ts` exporting a `CommandHandler` and replace the stub entry in `COMMANDS`. `startServer` never refuses to start: unusable
settings or a missing Pay_Key make every call return `payError(<code>)` (`config_*`, `key_unreadable`) and print one fixed line to the io's stderr.
## Gatekeeper modules (gatekeeper spec, tasks 8.x)
Own codes added to `errors.ts`: `challenge_invalid challenge_audience challenge_expired challenge_too_short person_missing person_expired
person_invalid revocation_unavailable gatekeeper_requires_mandate chain_unavailable gatekeeper_rejected`. `PayError` may carry `rejection` and `body` (only on `gatekeeper_rejected`).
Settings `TTT_REVOCATIONS_URL` and `TTT_REGISTRY_DID` are in `config.ts` (`revocationsUrl`, `registryDid`).
`delivery.ts` (envelope parsing, person check), `person-store.ts` (`person.json`), `revocations.ts` and `cli/revocations.ts` (`ttt-pay revocations sync`),
`cli/mandate-intake.ts` (shared receive/import checks), `gatekeeper/challenge.ts` (`TTT-Challenge`), `gatekeeper/chain.ts` (`TTT-Chain`, `TTT-Approval`),
`gatekeeper/approval.ts` (over-limit approval), `gatekeeper/rejection.ts` (closed `TTT-Rejection` list), `gatekeeper/session.ts` (revocation union, stored person and mandate lookup).
See the [README](../README.md#gatekeeper-shops) for behavior. The format is modelled on SD-JWT VC and aligned with the OID4VP idea, never compliant with it.

## Test support (not exported)
`testing/timed-clock.ts` (clock moved by `advance`), `testing/world.ts` (`createWorld`: memory store with agent key, binding, mandates, fake seller that speaks x402 v2,
fake Relay and Telegram, recording signer; the real `x402Client`, `ExactEvmScheme`, `askOwner` and Seal run on top).
`?amount=N` in the seller URL changes the price of every requirement.
## Behaviors worth knowing

- A **missing** `payment-spend.json` or `mandates.json` is an empty state (nothing written yet). A file that exists but is
  damaged is never replaced. Deleting the ledger file resets the daily total: the Agent_Store ACL and the Guard path check are
  the protection, as for the other store files.
- The ledger drops entries older than 24 hours on write, as the design says. If the system clock moves backwards by hours,
  dropped entries cannot be counted again.
- `verifyStoredMandates` keeps a mandate that is valid and linked to the binding but names another `payerAddress` (`checkMandate`'s
  `keepPayerMismatch: true`): `decidePayment` denies it with `payer_mismatch` (requirement 9.6) and never asks. The receive and
  import checks leave the flag unset, so a mandate for another address is refused when it is stored. Every other drop rule is unchanged.
- The Seal's `verifyMandate` rejects a credential whose `iat` is in the future of the clock it is given.
- Base-tier configuration does not require `TTT_GUARD_REVOCATIONS` or `TTT_GUARD_LOG`: like the Guard, no revocation path means
  no revocations and the log goes to `<store>/guard.log`. A path that is set but unreadable denies.

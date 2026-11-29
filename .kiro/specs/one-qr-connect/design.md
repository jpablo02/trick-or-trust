# Design Document

## Overview

Today an Owner connects an agent with two separate pairings and two passkey checks: `ttt-agent bind` (one QR, `trickortrust://bind?...`) then `ttt-pay mandate receive` (a second QR, `trickortrust://mandate?...`). `one-qr-connect` adds a third path, `ttt-pay connect`, that posts two Relay offers (reusing the existing `POST /v1/bindings` endpoint twice, once per credential) and shows **one** QR code carrying both offer ids plus the agent's proposed spending limits. A new Wallet screen, `Connect`, decodes that QR, shows the agent's fingerprint and the proposed limits, and signs the binding and the mandate under **one** passkey check (one `Connect_Grant`).

The old `bind` and `mandate receive` commands, and the old Bind and Mandate screens, are untouched. Connect is a new, independent path built only on symbols that are **already exported today** (Relay wire shapes, `CommandDeps`, `SigningDeps`, the `GrantLedger`, `issueOwnerBinding`, `createOwnerSigner`, `issueMandate`, `findSharablePerson`, `buildDeliveryCredential`, `publishOnFirstMandate`, `loadIntakeContext`, `acceptCredential`).

**No existing code is refactored.** `packages/guard/src/agent-cli/bind.ts` (`ttt-agent bind`), `packages/pay/src/cli/mandate-receive.ts` (`ttt-pay mandate receive`) and `apps/wallet/src/flows/mandate-offer.ts` (`deliverMandate`) stay **byte-for-byte unchanged**. Their private helpers (`postOffer`, `pollCredential`, `verify`, `confirm`, the mandate sign-and-post block) are not extracted or exported. The new files `packages/pay/src/cli/connect.ts` and `apps/wallet/src/flows/connect.ts` carry their own small offer, poll and sign-and-post code. This duplication is deliberate: it keeps risk off the paid path and avoids test changes in the old flows.

Three existing pieces change in ways that ripple beyond Connect and are called out explicitly (these are the only edits to existing source, besides additive exports and config):

1. `MAX_BINDING_MS` in the Seal moves from 30 to 90 days — this changes what *every* caller of `issueBinding`/`verifyBinding` accepts, not just Connect.
2. `issueOwnerBinding` gains an optional externally-supplied `Grant` parameter, changing its own grant lifecycle (it stops owning a Grant it did not request).
3. The Unlock_Gate's `validSteps` gains one three-step and one two-step sequence.

## Architecture

```mermaid
sequenceDiagram
    participant Agent as Agent machine (ttt-pay connect)
    participant Relay
    participant Wallet
    participant Owner

    Agent->>Agent: load agent key, Pay_Key address, Proposed_Limits (local checks only)
    Agent->>Relay: POST /v1/bindings (agentDid, pairingCode_B)
    Relay-->>Agent: 201 { id: bindingOfferId }
    Agent->>Relay: POST /v1/bindings (agentDid, pairingCode_M)
    Relay-->>Agent: 201 { id: mandateOfferId }
    Agent->>Agent: show one QR: trickortrust://connect?v=1&...
    Owner->>Wallet: scan QR
    Wallet->>Wallet: decode Connect_Payload, validate (hosts, own-key, validateMandateForm)
    Owner->>Wallet: review fingerprint + limits, tap Connect
    Wallet->>Owner: one passkey prompt (Connect_Grant)
    Wallet->>Wallet: sign Binding_Credential (step 'binding')
    Wallet->>Relay: POST /v1/bindings/{bindingOfferId}/credential
    Relay-->>Wallet: 202
    Wallet->>Wallet: sign Payment_Mandate (step 'mandate')
    Wallet->>Relay: POST /v1/bindings/{mandateOfferId}/credential
    Relay-->>Wallet: 202
    opt First_List_Due
      Wallet->>Wallet: sign + publish revocation list (step 'revocation-list')
    end
    Agent->>Relay: poll bindingOfferId (X-Pairing-Code: pairingCode_B)
    Relay-->>Agent: 200 { credential }
    Agent->>Agent: verify binding, confirm owner, store binding.json
    Agent->>Relay: poll mandateOfferId (X-Pairing-Code: pairingCode_M)
    Relay-->>Agent: 200 { credential }
    Agent->>Agent: run Receive_Command's acceptance checks, store mandate
```

The Relay is unchanged: it still delivers each `/v1/bindings` offer exactly once, so Connect simply creates two offers instead of one. Nothing about the Relay's data model, limits or endpoints changes (Requirement 11.4).

### Retry path ("Try Again"): mandate only

```mermaid
sequenceDiagram
    participant Wallet
    participant Relay
    participant Owner

    Note over Wallet: Binding already delivered; mandate stage failed
    Owner->>Wallet: tap Try Again
    Wallet->>Wallet: re-run host and own-key checks (prepareConnectOffer)
    Wallet->>Wallet: firstListDue(store)?
    Wallet->>Owner: one passkey prompt, grant for ['mandate','revocation-list'] if due, else ['mandate']
    Wallet->>Wallet: sign Payment_Mandate (step 'mandate')
    Wallet->>Relay: POST /v1/bindings/{mandateOfferId}/credential
    Relay-->>Wallet: 202
    opt first list still due
      Wallet->>Wallet: publishOnFirstMandate(deps, grant)
    end
    Wallet->>Wallet: release grant exactly once
```

### Why two offers, one QR

`prepareBindOffer`/`prepareMandateOffer` and the Relay's one-offer-one-delivery design are kept as-is (structure rule: the Relay package is out of scope for every spec except its own). The Connect_Payload therefore carries **two** offer ids (`bid`, `mid`) instead of inventing a new Relay concept. The Wallet performs two separate `POST /v1/bindings/{id}/credential` calls with the same wire shape `deliverBinding` and `deliverMandate` use (written locally in `connect.ts`), both guarded by one passkey check.

### Grant flow: one passkey, three possible signing steps

`GrantSteps` already supports two-step pairs (`['challenge','mandate']`, `['mandate','revocation-list']`, `['revoke','revocation-list']`). Connect adds two more:

- `['binding','mandate']` — the common case.
- `['binding','mandate','revocation-list']` — when `firstListDue` is true (first mandate ever delivered by this Wallet).

The retry path (`retryConnectMandate`) needs no new sequence: it requests `['mandate','revocation-list']` when `firstListDue` is still true and `['mandate']` otherwise. Both are **already accepted today** by `validSteps` (`['mandate']` as a single purpose, `['mandate','revocation-list']` as an existing pair, and `deliverMandate` already requests both).

`issueOwnerBinding` is changed to accept an *already-minted* `Grant` (the caller's), rather than always calling `gate.request(['binding'])`. The function signature grows an optional `grant` field; when present, `issueOwnerBinding`:
- does **not** call `gate.request`,
- does **not** call `ledger.release(grant)` in its `finally` (the caller owns that Grant and is responsible for releasing it exactly once, across the whole Connect sequence, not per-credential),
- still calls `createOwnerSigner({ grant, step: 'binding', ... })`, so the Grant's step cursor (`grant-ledger.ts`'s `take`) still enforces "binding" is consumed as this call's first (or only, depending on sequence) step.

This keeps `issueOwnerBinding`'s pre-existing behavior **exactly** unchanged when no Grant is supplied (Requirement 8.8, 8.14) — a single `if (args.grant === undefined)` branch controls both the `gate.request` call and the `finally`-release, so the old code path is syntactically the same lines it was before.

### Binding lifetime: 30 → 90 days

Only `issueBinding` enforces `MAX_BINDING_MS` today; `verifyBinding`, the Guard's `loadBinding`, the Pay_CLI and the Gatekeeper accept whatever lifetime a credential already carries. Raising the Seal constant to 90 days therefore only changes what *new* bindings may be issued — every consumer already accepts a binding of any (non-expired) lifetime, so Requirement 10.6 is a confirmation test, not a code change in those four consumers.

`apps/wallet/src/flows/binding.ts`'s `issueOwnerBinding` validity check (`validityDays !== 1 && !== 7 && !== 30`) is widened to accept `90` as a fourth value. The existing Bind screen keeps offering only 1/7/30 (Requirement 10.5); Connect is the only caller that can pass `90`. Connect itself passes only 7, 30 or 90; `issueOwnerBinding` still accepts 1, 7, 30 and 90 and is otherwise unchanged.

### Mandate must not outlive its binding

No existing rule ties a mandate's `notAfter` to its binding's `expiresAt` — `validateMandateForm` only checks `notAfter > notBefore` and `notAfter > now`. Connect adds this rule only in the Wallet (not the Seal, Pay or Gatekeeper, per the requirements): the Connect flow takes one `clock()` reading `now` once at the top of the signing sequence and uses the same chosen `days` (7, 30 or 90) for both credentials: binding `expiresAt = now + days`, mandate `notBefore = now` and `notAfter = now + days`. The Connect Edit sheet has no `notAfter` input, so the mandate can never outlive the binding by construction; `notAfter` is derived, not typed. The old `MandateForm.tsx` and its end-date input are unchanged.

## Components and Interfaces

### 1. Guard wire module: `packages/guard/src/wire/connect-payload.ts` (new, pure, browser-safe)

Mirrors `bind-payload.ts` and `mandate-payload.ts` exactly in shape and validation style (same `isOfferId`, `isRelayOrigin`, `didToJwk` reuse from `relay-shapes.js` / `@trick-or-trust/seal`), adding the payment-limits fields from `mandate-payload.ts`'s payer-address pattern:

```ts
export const CONNECT_PAYLOAD_PREFIX = 'trickortrust://connect?';
export const MAX_CONNECT_PAYLOAD_LENGTH = 4096;

export interface ConnectPayload {
  did: string;           // agent did:jwk
  relay: string;          // relay origin
  bindingId: string;      // Binding_Offer id
  mandateId: string;      // Mandate_Offer id
  payer: string;          // 0x + 40 hex
  counterparty: string;   // canonical origin
  maxPerPayment: string;  // integer base units, as decimal text (no float round-trip risk)
  maxPerDay: string;      // integer base units, as decimal text
  days: string;           // decimal text, exactly "7", "30" or "90"
}

export type ConnectPayloadError =
  | 'too_long' | 'unparsable' | 'duplicate_field' | 'missing_field'
  | 'bad_did' | 'bad_relay' | 'bad_id' | 'bad_payer'
  | 'bad_counterparty' | 'bad_amount' | 'bad_days';

export function encodeConnectPayload(payload: ConnectPayload): string;
export function decodeConnectPayload(input: unknown):
  | { ok: true; value: ConnectPayload }
  | { ok: false; error: ConnectPayloadError };
```

Field names (`v=1&did=&relay=&bid=&mid=&payer=&cp=&maxpp=&maxpd=&days=`) are percent-encoded exactly like the two existing wire modules; an unknown query field on decode is **ignored**, not rejected (Requirement 3.5 — this one differs deliberately from `bind-payload.ts`/`mandate-payload.ts`, which reject any unknown field, so that a later spec's push-notification fields do not break `v=1` decoders — matching the explicit "out of scope... A later spec adds optional push-notification fields" note in the requirements). Amounts and days travel as decimal-digit strings (not JSON numbers) so the payload has no floating-point encoding at all; the Connect_Command computes them as integers before encoding (Requirement 2.9) and the Wallet parses them back with the same integer parser used for mandate amounts (`parseUsdc`'s base-unit path, or a plain `/^\d+$/` parse for `days`, followed by the check that it is 7, 30 or 90; the wire module itself only requires decimal digits for `days`, and the Wallet treats any other value as invalid limits, see section 9).

`bind-payload.ts` and `mandate-payload.ts` are **not modified**. `packages/guard/src/wire/index.ts` adds one export block for the new module, following the existing pattern (Requirement 3.8).

### 2. Wallet scan routing: `apps/wallet/src/ui/scan-input.ts` (changed)

`classifyScanned` gains one more `startsWith` branch, checked before the existing `MANDATE_PAYLOAD_PREFIX` / `BIND_PAYLOAD_PREFIX` checks (all three prefixes are disjoint literal strings, so order does not matter for correctness, but Connect is checked first to match the order it was added):

```ts
export type ScanKind =
  | { kind: 'bind'; text: string } | { kind: 'bind_invalid' }
  | { kind: 'mandate'; text: string } | { kind: 'mandate_invalid' }
  | { kind: 'connect'; text: string } | { kind: 'connect_invalid' }  // new
  | { kind: 'offer' };
```

`apps/wallet/src/ui/screens/Scan.tsx`'s `openScanned` gets one more `if (kind.kind === 'connect')` branch that stores the text with a new `setPendingConnect` (mirroring `setPendingBind`/`setPendingMandate` in their own small `pending-*.ts` modules) and navigates to `routeHash('connect')`. `apps/wallet/src/ui/router.ts`'s `ROUTES` tuple gains `'connect'`.

### 3. Wallet flow: `apps/wallet/src/flows/connect.ts` (new)

Three pure/async pieces, following the existing split between a pure `prepare*` function (no Relay, no unlock) and an async `deliver*`/`issue*` function (unlock + Relay), as `bind-agent.ts` and `mandate-offer.ts` already do:

```ts
export interface ConnectOffer {
  agentDid: Did;
  relayOrigin: string;
  bindingOfferId: string;
  mandateOfferId: string;
  payerAddress: string;
  proposedLimits: PaymentMandateForm; // from flows/mandate.ts, action fixed to PAYMENT_ACTION
}

export type ConnectOfferError =
  | 'invalid_qr' | 'host_not_allowed' | 'no_owner' | 'own_key' | 'no_person' | 'invalid_limits';

/** Pure. Requirements 6.7, 6.9, 6.12, 6.13, 6.15. Builds `proposedLimits` from the payload with `notBefore = now`, `notAfter = now + days` (days must be 7, 30 or 90, else `invalid_limits` naming `validity`). Runs host/own-key checks and validateMandateForm
 *  before anything can be enabled in the UI, and again (same function) on the Try Again path. */
export function prepareConnectOffer(
  payload: string,
  hosts: ReadonlySet<string>,
  ownerDid: Did | undefined,
  hasPerson: boolean,
  now: number,
): Result<ConnectOffer, ConnectOfferError>;

export type DeliverConnectError =
  | { code: 'no_person' }
  | { code: 'binding_not_signed'; cause: BindingFlowError }
  | { code: 'binding_rejected'; status: number } // HTTP status of the failed binding post; 404/409 = expired or used offer (Requirement 9.10)
  | { code: 'binding_unreachable' }
  | { code: 'mandate_not_signed'; cause: MandateFlowError | 'invalid_form' }
  | { code: 'mandate_rejected'; status: number }
  | { code: 'mandate_unreachable' }
  | { code: 'mandate_not_saved' }
  | { code: 'unlock_denied'; reason: UnlockDenial | string };

export type DeliverConnectResult =
  | { ok: true; binding: StoredBinding; mandate: StoredMandate }
  | { ok: false; error: DeliverConnectError; bindingDelivered: boolean };

/** Requirements 4 (Wallet side of §8–9). One Connect_Grant, binding then mandate then
 *  (optionally) the first revocation list, in that order. Always releases the grant exactly
 *  once. On any binding-stage failure the locally stored binding (if any) is deleted. */
export async function deliverConnect(
  offer: ConnectOffer,
  limits: PaymentMandateForm,
  deps: DeliverConnectDeps, // SigningDeps + fetch + sharePerson + timeoutMs
): Promise<DeliverConnectResult>;

/** Requirement 9.3. Re-runs the host/own-key checks, then requests a *new* grant: 
 *  `['mandate','revocation-list']` when `firstListDue(store)` is still true, else `['mandate']`
 *  (the binding is already delivered). Signs and posts the mandate for the same Mandate_Offer,
 *  then, when the list was due, calls `publishOnFirstMandate(deps, grant)` exactly as the existing
 *  Mandate screen does. Releases the grant exactly once. Never touches the binding again. */
export async function retryConnectMandate(
  offer: ConnectOffer,
  limits: PaymentMandateForm,
  deps: DeliverConnectDeps,
): Promise<Result<StoredMandate, DeliverConnectError>>;
```

`deliverConnect` and `retryConnectMandate` are built only from symbols that are already exported today: `issueOwnerBinding` (which receives the Connect caller's grant, see section 5), `createOwnerSigner` (`signer.ts`), `issueMandate` and `createPersonPresentation` (Seal), `findSharablePerson`, `buildDeliveryCredential`, `hasUnexpiredPerson`, `RELAY_TIMEOUT_MS`, `validateMandateForm`, `isPaymentAction`, `firstListDue` and `publishOnFirstMandate`. The Relay POST (`POST {relay}/v1/bindings/{id}/credential`, JSON `{ credential }`, 202 expected, timeout, `HostNotAllowedError` mapping) and the "store, post, roll back on failure" mandate block are **written locally in `connect.ts`** as two small private functions (`postCredential`, `signAndStoreMandate`). `mandate-offer.ts` and `bind-agent.ts` are not edited and no helper is extracted from them; the duplicated mandate-signing code is deliberate.

On a binding-stage failure, `deliverConnect` calls `store.deleteBinding(binding.id)` for the binding it just wrote (Requirement 9.7); the pre-existing `deliverBinding` in `bind-agent.ts` is **not** changed and keeps not deleting on its own delivery failure (Requirement 9.8 — the asymmetry is deliberate and is exactly what Property 18 below checks).

### 4. Wallet unlock: `apps/wallet/src/unlock/gate.ts` and `grant-ledger.ts` (changed)

```ts
// grant-ledger.ts
export type GrantSteps =
  | readonly [GrantPurpose]
  | readonly ['challenge', 'mandate']
  | readonly ['mandate', 'revocation-list']
  | readonly ['revoke', 'revocation-list']
  | readonly ['binding', 'mandate']                       // new
  | readonly ['binding', 'mandate', 'revocation-list'];   // new
```

```ts
// gate.ts, inside validSteps
if (steps.length === 3) {
  return steps[0] === 'binding' && steps[1] === 'mandate' && steps[2] === 'revocation-list';
}
if (steps.length === 2) {
  return (
    (steps[0] === 'challenge' && steps[1] === 'mandate') ||
    (steps[0] === 'mandate' && steps[1] === 'revocation-list') ||
    (steps[0] === 'revoke' && steps[1] === 'revocation-list') ||
    (steps[0] === 'binding' && steps[1] === 'mandate')        // new
  );
}
```

Checked against today's `gate.ts`: `validSteps` already accepts every single purpose (including `['mandate']`) and the pair `['mandate','revocation-list']`, so the retry path adds **nothing** to the gate or to `GrantSteps`. Only the two Connect sequences are new, which matches Requirements 8.1 and 8.2.

`GrantLedger.take`'s cursor logic already generalizes to any step-sequence length, so no change is needed there — a 3-step grant simply needs three successful `take` calls before it retires. `signs` in `gate.ts`'s `run` (`!(steps.length === 1 && steps[0] === 'revoke')`) is already `true` for every multi-step sequence, so the PRF-unwrap path for Connect's grant is unchanged.

### 5. Wallet binding flow: `apps/wallet/src/flows/binding.ts` (changed)

```ts
export async function issueOwnerBinding(
  args: { agentDid: string; validityDays: 1 | 7 | 30 | 90 },   // 90 added
  deps: SigningDeps,
  grant?: Grant,                                                // new, optional
): Promise<Result<StoredBinding, BindingFlowError>>;
```

When `grant` is supplied: skip `gate.request`, use the supplied grant for `createOwnerSigner({ grant, step: 'binding', ... })`, and skip the `finally`'s `ledger.release(grant)`. When absent: identical to today's code (Requirements 8.7, 8.8, 8.14).

### 6. Seal: `packages/seal/src/binding.ts` (changed)

```ts
export const MAX_BINDING_MS = 7_776_000_000; // 90 days, was 2_592_000_000 (30 days)
```

The single call site that reads this constant (`expiresAt - now > MAX_BINDING_MS` inside `issue`) needs no further change — the comparison is already generic over the constant's value.

### 7. Pay config: `packages/pay/src/config.ts` (changed)

```ts
export const VAR_SHOP_ORIGIN = 'TTT_SHOP_ORIGIN'; // optional

export interface PayConfig {
  // ...existing fields...
  readonly shopOrigin: string | undefined | typeof SHOP_ORIGIN_INVALID; // new: canonical origin, undefined when unset or empty, or the invalid marker
}

export const SHOP_ORIGIN_INVALID: unique symbol; // marks a set value that `canonicalOrigin` rejects
```

Parsed the same way `VAR_REVOCATIONS_URL`/`VAR_REGISTRY_DID` already are in `loadPayConfigFromSources` (env wins over the Guard_Env_File, empty counts as unset), but validated with the Seal's own `canonicalOrigin` (imported from `@trick-or-trust/seal`, already a `pay` dependency) instead of a bespoke regex, so `TTT_SHOP_ORIGIN` gets exactly the same normalization rules a mandate counterparty already gets (Requirement 2.11). An invalid value is **not** added to the `invalid` accumulation that `loadPayConfig` uses for `VAR_REVOCATIONS_URL`/`VAR_REGISTRY_DID`, so the general config load never fails because of `TTT_SHOP_ORIGIN`. Instead `shopOrigin` carries one of three values: a canonical origin, `undefined` (unset or empty), or the `SHOP_ORIGIN_INVALID` marker. Only `runConnect` reads `shopOrigin`: on the marker it writes a message naming `VAR_SHOP_ORIGIN` that says to use an origin like `https://shop.example`, and returns exit code 1 before any network call (Requirement 2.13). The pay tool and `ttt-pay mandate receive` never read `shopOrigin`, so an unset, empty or invalid value changes nothing for them (Requirement 2.14).

### 8. Pay CLI: `packages/pay/src/cli/connect.ts` (new) and `dispatch.ts` (changed)

```ts
export interface ConnectOptions {
  readonly counterparty?: string | undefined;    // --counterparty
  readonly maxPerPaymentUsdc?: string | undefined; // --max-per-payment
  readonly maxPerDayUsdc?: string | undefined;     // --max-per-day
  readonly days?: string | undefined;              // --days
  readonly relayOrigin?: string | undefined;        // --relay (reuses the Receive_Command convention)
}

export const CONNECT_POLL_INTERVAL_MS = 2000;   // same as BIND_POLL_INTERVAL_MS / RECEIVE_POLL_INTERVAL_MS
export const CONNECT_TIMEOUT_MS = 300_000;       // same as BIND_TIMEOUT_MS / RECEIVE_TIMEOUT_MS
export const CONNECT_CONFIRM_TIMEOUT_MS = 60_000; // same as BIND_CONFIRM_TIMEOUT_MS

export async function runConnect(deps: ConnectDeps, options: ConnectOptions): Promise<0 | 1 | 2>;
export const connectCommand: CommandHandler;
```

`runConnect` reuses only symbols that are already exported today:

- from `@trick-or-trust/guard`: `readAgentIdentity`, `BINDING_FILE`, `STORE_FORMAT_VERSION`, `BindingFile`, `joinPath` (keystore) and the `Clock`/`Fs`/`Network`/`Tty` seams from `deps.ts`; from `@trick-or-trust/guard/wire`: `encodeConnectPayload` (new), `isOfferId`, `isRelayOrigin`;
- from `@trick-or-trust/seal`: `verifyBinding`, `ownerFingerprint`, `canonicalOrigin`;
- from `packages/pay`: `loadIntakeContext` (its Pay_Key read) and `acceptCredential` (`mandate-intake.ts`), `guardQrRenderer` (`mandate-receive.ts`), `loadPayConfigFromSources`.

The following are private today in `packages/guard/src/agent-cli/bind.ts` and `packages/pay/src/cli/mandate-receive.ts` and are **not** extracted or exported. `connect.ts` carries its own small copies: `postOffer`, `pollCredential`, the owner-confirmation prompt (`confirm`), the `0o600` binding file mode, the post/poll request timeouts and the 32-byte Pairing_Code draw. `bind.ts`, `mandate-receive.ts` and the Guard's `bind-messages.ts` are byte-for-byte unchanged (Requirements 11.1, 11.2); the Connect wording lives in the new `CONNECT_MESSAGES`. Sequencing:

1. Validate everything local (key, relay origin, limits flags/env) — no network call on any failure (Requirement 1.1–1.3, 2.7, 2.8, 2.12, 2.13). Flag parsing accepts `--days` only as 7, 30 or 90 (default 90); any other value (`0`, `1`, `45`, `91`, `abc`, `7.5`, empty) is a malformed flag: usage message and exit code 2 (Requirement 2.6, 2.7). Exit code 1 stays for the amount rules (zero amount, max per payment above max per day) and the missing counterparty or an invalid `TTT_SHOP_ORIGIN` (the `SHOP_ORIGIN_INVALID` marker, only when `--counterparty` is not given; Requirement 2.8, 2.12, 2.13). A malformed `--counterparty` or `--owner` value stays exit code 2.
2. Post the Binding_Offer, then the Mandate_Offer, each with its own 32-random-byte pairing code (Requirement 1.4).
3. Encode and show the Connect_Payload as a QR (via the same `guardQrRenderer`-style lazy `qrcode` resolution `mandate-receive.ts` uses) and as one text line, plus the Agent_Fingerprint (Requirement 1.6, 1.7).
4. Poll the Binding_Offer (`CONNECT_POLL_INTERVAL_MS`/`CONNECT_TIMEOUT_MS`, deadline counted from the first offer's post time — Requirement 4.1, 4.10); on arrival, verify with the Seal's `verifyBinding` with the same checks as `bind.ts`'s private `verify`, check subject/cnf, confirm via `--owner` or interactively (local prompt and fingerprint-mismatch text in `CONNECT_MESSAGES`, worded like the Bind_Command's), then write `binding.json` with the same `BindingFile`/`STORE_FORMAT_VERSION` and a local `0o600` mode, in the same file format as `bind.ts` (Requirement 4.2–4.7).
5. Poll the Mandate_Offer with the same deadline; on arrival, call `acceptCredential` from `mandate-intake.ts` unchanged (Requirement 4.8, 4.9).
6. Exit 0 only once both are stored (Requirement 4.11); on a mandate-stage failure after the binding is stored, print the retry message (new strings in a `CONNECT_MESSAGES` object, mirroring `MANDATE_MESSAGES`/`bindMessages`) and exit 1, leaving `binding.json` untouched (Requirement 5.1–5.4).

`packages/pay/src/cli/dispatch.ts`'s `COMMANDS` map gains `connect: connectCommand`; `USAGE` grows one more line.

### 9. Wallet UI: `apps/wallet/src/ui/screens/Connect.tsx` (new)

A new screen, structurally similar to `MandateOffer` in `MandateForm.tsx` but with the binding step folded in and no "I checked" boxes (Requirement 6.6):

- Title "Who's knocking at your door?", `Agent_Fingerprint` (derived via the Seal's `ownerFingerprint`, same helper the Guard CLI uses — exported from `@trick-or-trust/seal` already), a spending-limits card (counterparty, max/payment, max/day, validity in days, Edit button), the "Share my name" switch (reusing `findSharablePerson`/`hasUnexpiredPerson` exactly as `MandateOffer` and `bind-agent.ts` do), and the `Connect · up to {max/day} a day` button (Requirement 6.1–6.3).
- Edit opens a Connect-specific Edit sheet (the amount and counterparty fields of the existing `MandateForm` field block, reused as is, pre-filled from the decoded Proposed_Limits) with the validity shown as three buttons, 7, 30 and 90 days, the proposed value selected (Requirement 6.4, 6.15). The sheet has no free number input for days and no `notAfter` input (Requirement 10.10). A small `validateConnectForm(form, days, now)` wrapper, local to the Connect module, requires `days` to be 7, 30 or 90 (otherwise it returns the field `validity`), derives `notBefore = now` and `notAfter = now + days * 86_400_000` (one clock reading, the same `days` as the binding) and then calls `validateMandateForm` unchanged on the derived form. `validateMandateForm`, `MandateForm.tsx` and the old Mandate screen are not modified (Requirement 11.3).
- A `days` value in the Connect_Payload other than 7, 30 or 90 makes `prepareConnectOffer` return `invalid_limits` with the field `validity` named; the Connect button stays disabled and the Owner picks one of the three buttons in the Edit sheet (Requirement 6.8, 6.15).
- `prepareConnectOffer`'s checks (hosts, own-key, person existence) run on mount (before the Connect button can ever be enabled) and again inside `retryConnectMandate`'s call path on "Try Again" (Requirement 6.14).
- On tap, requests one `Connect_Grant` for `['binding','mandate']` or `['binding','mandate','revocation-list']` depending on `firstListDue(store)` (Requirement 8.5, 8.6), then calls `deliverConnect`.
- On a mandate-stage-only failure, shows "Connected, but your limits didn't arrive." with a "Try Again" button wired to `retryConnectMandate` (Requirement 9.2–9.4). Try Again re-runs the host and own-key checks, re-reads `firstListDue(store)`, asks for one new passkey check (`['mandate','revocation-list']` when the first list is still due, `['mandate']` otherwise) and publishes the first list through `publishOnFirstMandate` like the Mandate screen.
- On a binding-stage failure with `binding_rejected` and `status` 404 or 409, shows `connectUi.qrExpired` ("This QR code expired. Run ttt-pay connect again on your PC and scan the new one. Nothing was signed for the agent.") and sends nothing more. Any other binding failure keeps the existing error text (Requirement 9.1, 9.10).
- On success, shows `connectUi.connectedSuccess(agent, maxPerDay)`: "Sent! Now type y on your PC to finish connecting {agent}. It can pay up to {maxPerDay} a day." The agent is connected only after the Owner confirms on the PC. Other strings reuse `labels`/`paymentUi` where they already fit, and only what is new is added to `apps/wallet/src/ui/messages.ts` (Requirement 9.6, 9.9, 12.1).

New messages live in a `connectUi` block in `messages.ts` (English, same ≤120-character convention as `MAX_CHARS_GUARD`-style strings elsewhere): `whosKnocking`, `connectButton(maxPerDay)`, `hostNotAllowed` (reused from `paymentUi`), `ownKey` (reused from `text`), `needPerson`, `connectedLimitsMissing`, `tryAgain`, `connectedSuccess(agent, maxPerDay)`, `qrExpired`.

## Data Models

- **Connect_Payload** (wire, `connect-payload.ts`): `{ v: '1', did, relay, bid, mid, payer, cp, maxpp, maxpd, days }` — every value a percent-encoded string; `maxpp`/`maxpd`/`days` are decimal-digit strings, never JSON numbers or floats.
- **ConnectOffer** (Wallet flow, decoded + validated): `{ agentDid: Did, relayOrigin: string, bindingOfferId: string, mandateOfferId: string, payerAddress: string, proposedLimits: PaymentMandateForm }`.
- **GrantSteps** (extended): adds `['binding','mandate']` and `['binding','mandate','revocation-list']` to the existing union in `grant-ledger.ts`.
- **PayConfig** (extended): adds `shopOrigin: string | undefined | typeof SHOP_ORIGIN_INVALID`.
- No new persisted store shape: Connect writes the same `StoredBinding`/`StoredMandate`/`binding.json` shapes the old flows already write (Requirement 9.9).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Each property below is implemented as one `fast-check` test (minimum 100 runs) tagged `Feature: one-qr-connect, Property N`. Properties are deduplicated per the reflection pass noted inline in the prework (several acceptance criteria collapse into one property; this is called out next to the property it was folded into).

### Property 1: Connect_Command fails closed before any network call

For any combination of a missing/unreadable/undecryptable agent key, a missing/invalid relay origin, or limits that fail the Requirement 2.8 rules (amount of zero, max-per-payment exceeding max-per-day, or a `--days` flag other than 7, 30 or 90), `runConnect` performs zero network calls and returns a non-zero exit code naming the offending check: exit code 2 for a malformed flag including `--days` outside {7, 30, 90}, exit code 1 for the amount rules and the other local checks.

**Validates: Requirements 1.1, 1.2, 1.3, 2.7, 2.8, 2.12, 2.13**

### Property 2: Limits flags override defaults exactly

For any well-formed `--counterparty`, `--max-per-payment`, `--max-per-day` values and any `--days` value in {7, 30, 90} (independently present or absent), the Proposed_Limits field the Connect_Payload carries equals the flag's value when given, and the documented default (Library_Origin, 20000, 100000, 90) otherwise. For any `--days` value outside {7, 30, 90}, `runConnect` exits with code 2 before any network call.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6**

### Property 3: USDC amount conversion is exact and round-trips

For any valid USDC decimal text accepted by the amount flags, the integer Base_Units the command computes is exact (no floating-point arithmetic involved) and `formatUsdc` of that integer, reparsed, returns the same integer.

**Validates: Requirements 2.9**

### Property 4: TTT_SHOP_ORIGIN normalizes like a mandate counterparty

For any raw origin string (arbitrary scheme/host/port/path/case combinations), the Pay configuration normalizes it into `shopOrigin` iff `canonicalOrigin` accepts it, and the normalized value equals `canonicalOrigin`'s own result — fed through either the environment or the Guard_Env_File, with the environment winning when both set it. When `canonicalOrigin` rejects the string, `shopOrigin` is the invalid marker and the general config load still succeeds with every other field unchanged. For any such invalid value without `--counterparty`, `runConnect` exits 1 with a message naming `TTT_SHOP_ORIGIN` before any network call, while the pay tool and `ttt-pay mandate receive` behave identically to the unset case.

**Validates: Requirements 2.11, 2.13, 2.14**

### Property 5: Connect payload round-trips and ignores unknown fields

For any valid `ConnectPayload` value, `decodeConnectPayload(encodeConnectPayload(x))` equals `x`, and `encodeConnectPayload(decodeConnectPayload(text).value)` equals `text` for any `text` that encodes a valid payload. Appending an arbitrary extra `name=value` query field to a validly-encoded payload before decoding yields the same decoded value as without it.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5**

### Property 6: Connect payload decoding is total and fails closed

For any input (arbitrary strings, objects, or malformed variants of a valid payload produced by flipping its version, dropping a required field, duplicating a field, corrupting a field's value, or padding it past `MAX_CONNECT_PAYLOAD_LENGTH`), `decodeConnectPayload` never throws and returns `{ ok: false }` for every one of those malformations.

**Validates: Requirements 3.6, 3.7**

### Property 7: Bind and Mandate payload behavior is preserved

For any arbitrary valid `BindPayload`/`MandatePayload` value, `encodeBindPayload`/`decodeBindPayload` and `encodeMandatePayload`/`decodeMandatePayload` return byte-identical results to the pre-Connect implementation (checked against a copy of the original functions kept as a test oracle), and `classifyScanned` routes `bind`/`mandate`-prefixed text exactly as before.

**Validates: Requirements 3.8, 3.9, 11.1, 11.2**

### Property 8: Scan routing classifies by prefix and validity, exhaustively

For any text, `classifyScanned` returns `'connect'` iff the text starts with `CONNECT_PAYLOAD_PREFIX` and `decodeConnectPayload` accepts it, `'connect_invalid'` iff it starts with that prefix and decoding fails, and otherwise falls through to the pre-existing bind/mandate/offer classification unchanged.

**Validates: Requirements 3.9**

### Property 9: Only a verified, matching binding is ever stored

For any delivered credential text that is not a validly-signed `Binding_Credential` for the agent's own key (wrong issuer signature, wrong `sub`, wrong `cnf`, expired, or structurally invalid), `runConnect` writes no `binding.json` and exits with a non-zero code naming the failed check; for a `--owner`-pinned run, this additionally holds whenever the credential's issuer DID does not canonically equal the pinned DID.

**Validates: Requirements 4.2, 4.3, 4.4, 13.5**

### Property 10: Connect exits 0 iff both credentials are stored, otherwise leaves exactly the documented artifacts

For any failure injected at any one of: offer posting, binding poll timeout, binding verification, owner confirmation, binding file write, mandate poll timeout, or mandate acceptance checks — `runConnect` exits 0 if and only if both `binding.json` and a mandate are stored at the end of the run; a binding-stage failure leaves no `binding.json` and no mandate; a mandate-stage failure (after the binding was stored) leaves `binding.json` untouched and stores no mandate, and the deadline used for the mandate poll is computed from the same offer-post instant as the binding poll's deadline, not reset.

**Validates: Requirements 4.10, 4.11, 5.1, 5.2, 5.3, 5.4**

### Property 11: Proposed limits are validated exactly as if typed

For any decoded `ConnectPayload` limits fields whose `days` is 7, 30 or 90, the Connect_Screen's acceptance of those limits is identical to calling `validateMandateForm` directly on the equivalent `PaymentMandateForm` (with `notBefore = now`, `notAfter = now + days`), and for any invalid result the specific failing field(s) are named and the Connect button stays disabled. For any `days` value other than 7, 30 or 90, the field `validity` is named and the Connect button stays disabled.

**Validates: Requirements 6.7, 6.8, 6.15**

### Property 12: An unreadable Connect_Payload or an untrusted field never reaches a signature

For any text that is not a valid Connect_Payload (arbitrary strings, or any of Property 6's malformed variants), and for any valid Connect_Payload whose relay origin is outside the current Allowed_Hosts, or whose agent DID equals the Owner's own DID, the Connect_Screen signs neither a binding nor a mandate, and the same two checks (host, own-key) are re-run (not bypassed) on the "Try Again" path.

**Validates: Requirements 6.9, 6.11, 6.12, 6.13, 6.14, 13.2, 13.7, 13.8**

### Property 13: Validity is one of 7, 30 or 90 days and the end date is derived

For any proposed or edited validity value, the Connect_Screen enables the Connect button only when the value is 7, 30 or 90; for any such value the mandate `notAfter` it uses equals `now + days`, which is at most the Connect-created binding's own `expiresAt`. Any other value keeps the button disabled. The Edit sheet offers no way to enter a `notAfter`.

**Validates: Requirements 6.15, 10.10, 10.11**

### Property 14: Share-my-name reflects exactly the Wallet's unexpired person credentials

For any set of stored person credentials (none, one unexpired, one expired, several mixed) and any switch state, the "Share my name" switch is shown iff an unexpired one exists, the flow signs nothing when none exists, and `deliverConnect`/`deliverMandate` is called with `sharePerson` equal to the switch's boolean state.

**Validates: Requirements 7.1, 7.2, 7.3, 7.4**

### Property 15: The Unlock_Gate accepts exactly the known step sequences

For any step sequence (drawn from the full known-valid set — all single purposes, the three existing pairs (including `['mandate','revocation-list']`, which the Connect retry path uses), the two new Connect sequences — mixed with arbitrary invalid sequences of length 0, 1, 2, 3 or 4), `gate.request` succeeds iff the sequence is in the known-valid set, and fails with `invalid_steps` for every other sequence, with no change to the pre-existing shapes' acceptance.

**Validates: Requirements 8.1, 8.2, 8.3**

### Property 16: `issueOwnerBinding`'s grant ownership is preserved and correctly branched

For any call of `issueOwnerBinding` with no `grant` argument, its behavior (requesting `['binding']`, releasing that grant in every outcome) is identical to the pre-Connect implementation; for any call with a `grant` argument, `gate.request` is never called and the supplied grant is never released by `issueOwnerBinding` itself.

**Validates: Requirements 8.7, 8.8, 8.14**

### Property 17: The Connect_Grant is released exactly once, whatever fails

For any failure point injected into the Connect signing sequence (binding sign failure, binding post failure, mandate sign failure, mandate post failure, publish failure, or full success), and for any Connect_Grant that is expired, already spent, or presented for the wrong step, the owning caller releases the grant exactly once across the whole sequence, each credential kind is signed at most once per grant, and a denied/expired/wrong-step grant never produces a signature.

**Validates: Requirements 8.9, 8.11, 8.12, 9.1, 13.3, 13.4**

### Property 18: Binding delivery failure is cleaned up only on the Connect path

For any binding-delivery failure (non-202 Relay response or network error) reached through `deliverConnect`, the binding `deliverConnect` stored is deleted and no mandate is ever signed or posted for that attempt; for the same class of failure reached through the pre-existing `deliverBinding` (the old Bind flow), the stored binding is left in place exactly as before.

**Validates: Requirements 9.7, 9.8, 13.9**

### Property 19: "Try Again" only ever re-signs the mandate

For any mandate-stage failure after a successful binding delivery, and for any value of `firstListDue`, invoking the retry path re-runs the host and own-key checks and requests exactly one new grant, `['mandate','revocation-list']` when `firstListDue` is true and `['mandate']` when it is false. It results in `issueOwnerBinding`/the binding-signing path being called zero additional times, the mandate being signed and posted again for the same Mandate_Offer id, the first revocation list being published (via `publishOnFirstMandate` with that grant) iff it was due, and the grant being released exactly once.

**Validates: Requirements 9.2, 9.3, 9.4**

### Property 20: Binding lifetime is accepted up to and rejected beyond 90 days

For any lifetime from 1 second to 90 days (inclusive) with all other inputs valid, `issueBinding` succeeds and the resulting credential, when verified by `verifyBinding`, the Guard's `loadBinding`, the Pay_CLI's binding load, and the Gatekeeper's binding check, is accepted by all four; for any lifetime strictly greater than 90 days, `issueBinding` fails with `invalid_expiry`.

**Validates: Requirements 10.1, 10.2, 10.6, 10.8**

### Property 21: `issueOwnerBinding` accepts exactly {1, 7, 30, 90} days

For any number, `issueOwnerBinding` proceeds to request a grant iff the number is one of 1, 7, 30 or 90; for any other number (including negative, zero, fractional, or very large values), it returns `invalid_validity` and never calls `gate.request`. This is unchanged by the Connect choice of 7, 30 or 90: Connect passes only those three values, and the old Bind screen keeps 1, 7 and 30.

**Validates: Requirements 10.3, 10.4**

### Property 22: A Connect-created mandate never outlives its Connect-created binding

For any validity in days from {7, 30, 90} and any clock reading taken once at the start of a Connect signing sequence, the mandate `notBefore` equals that reading and the mandate `notAfter` equals `now + days`, which equals the binding `expiresAt` computed from that same clock reading and the same validity; so the mandate never outlives the binding.

**Validates: Requirements 10.7, 10.9**

### Property 23: No secret ever appears in Connect's output

For any run of `runConnect` (success, every failure branch of Property 10, and arbitrary malformed network responses) and any run of the Wallet's Connect flow, no line written to standard output, standard error, a log, or shown in an error message contains either Pairing_Code (as raw text, hex, base64 or base64url), the Owner's or agent's private key material, or the Payer_Address's private key — only the public Connect_Payload text, DIDs, fingerprints and amounts ever appear.

**Validates: Requirements 1.8, 12.3, 12.4, 12.5, 13.6**

## Error Handling

- **Fail closed everywhere.** Every Connect_Command check in Property 1 and every Wallet gating check in Properties 11, 12 and 13 runs *before* any state-changing action (network post, grant request, signature); a failure never partially posts an offer, partially signs, or leaves an ambiguous store state (Property 10, Property 18).
- **An invalid `TTT_SHOP_ORIGIN` fails only `ttt-pay connect`.** The general Pay config load accepts it and carries the `SHOP_ORIGIN_INVALID` marker; `runConnect` turns the marker into exit code 1 with a message naming `TTT_SHOP_ORIGIN` and saying to use an origin like `https://shop.example`. The pay tool and `ttt-pay mandate receive` ignore the setting (Requirement 2.13, 2.14). Malformed `--counterparty` and `--owner` flags keep exit code 2.
- **Pairing codes and credentials never logged.** `runConnect` and the Connect flow write only the fixed `CONNECT_MESSAGES`/`connectUi` strings, the public Connect_Payload text, DIDs, and fingerprints — the same discipline `bind.ts` and `mandate-receive.ts` already follow (Property 23).
- **Relay failures map to the existing vocabulary.** A non-201 offer post, a non-200 poll response, and a non-202 credential post are reported with the same style of fixed message the existing `bind.ts`/`mandate-receive.ts`/`deliverBinding`/`deliverMandate` use (`offerFailed`, `rejected`, `relay_unreachable`, `relay_rejected`), so Connect introduces no new error vocabulary where an existing one already fits.
- **An expired QR is told apart from other binding failures.** `deliverConnect` returns `binding_rejected` with the HTTP `status` of the failed binding post. The Connect screen maps 404 and 409 to `connectUi.qrExpired` and every other binding failure to the existing error text. Nothing was signed for the agent and nothing more is sent (Requirement 9.10).
- **Retry never asks for more than it needs.** `retryConnectMandate` requests `['mandate','revocation-list']` only while the first list is still due and `['mandate']` otherwise; a publish failure on that path is reported like the Mandate screen reports it and does not undo the delivered mandate.
- **Partial success is explicit, never silent.** A binding stored without its mandate is always reported with the exact retry instruction (`ttt-pay mandate receive` on the CLI side, "Try Again" on the Wallet side) and never presented as success (Requirement 5.1, 9.2).
- **Grant lifecycle errors fail to "ask again," never to "proceed without a check."** An expired, wrong-step, or already-spent `Connect_Grant` always produces `unlock_denied`/a request to repeat the passkey check, never a signature (Property 17).
- **Revocation-list publish failure never undoes a delivered credential.** Reusing `publishOnFirstMandate`'s existing behavior, a failed first-list publish after both credentials are delivered is reported the same way the existing Mandate flow reports it, and does not roll back the binding or mandate (Requirement 9.6).

## Testing Strategy

- **Dual approach.** Unit/example tests cover concrete scenarios (default values, QR-render fallback, the three fixed day choices 7/30/90, usage text, UI layout/snapshot, call-order of the signing sequence) and integration points (polling against a fake `Network`/`Clock`, the five-consumer binding-lifetime check). Property tests (fast-check, ≥100 runs each, tagged `Feature: one-qr-connect, Property N`) cover every universal invariant in the Correctness Properties section.
- **Guard (`packages/guard`):** `connect-payload.property.test.ts` (Properties 5, 6) and `connect-payload.preservation.property.test.ts` alongside the existing `bind-payload`/`mandate-payload` preservation style (Property 7). No test is added or changed for `bind.ts`: it is not modified, and there is no shared offer/poll helper to test. (The gate step test for Property 15 lives in `apps/wallet`, see below.)
- **Seal (`packages/seal`):** `binding.property.test.ts` extended with the new 90-day boundary (Property 20, folding in the existing 30-day boundary test's shape but with the new constant).
- **Pay (`packages/pay`):** `config.property.test.ts` extended for `TTT_SHOP_ORIGIN` (Property 4); `connect.property.test.ts` and `connect.test.ts` for `runConnect` (Properties 1, 2, 3, 9, 10, 23 — using the same fake `Fs`/`Clock`/`Network`/`Stdin` seams `mandate-receive.test.ts` and `bind.test.ts` already use); `connect.messages.test.ts` (unit) for the exact retry/usage wording.
- **Wallet (`apps/wallet`):** `flows/connect.property.test.ts` (Properties 9, 10, 12, 13, 16, 17, 18, 19, 22, 23 — using the existing fake `fetch`, `GrantLedger`, `KeyStore` test doubles `bind-agent.test.ts`/`mandate-offer.test.ts` already use), `unlock/gate.steps.property.test.ts` (Property 15), `flows/binding.property.test.ts` extension (Property 16, 21), `ui/scan-input.property.test.ts` extension (Property 8), `ui/screens/Connect.test.tsx` (component/example tests for layout, Edit flow, Try Again wiring, success display — Requirements 6.1–6.6, 6.10, 9.5, 9.6, 9.9) plus `ui/screens/Connect.property.test.tsx` for Property 11 and 14.
- **Cross-package integration:** `binding-lifetime.integration.test.ts` (new, small, fixed cases — not a property) builds one 90-day-lifetime `Binding_Credential` and asserts it is accepted by `verifyBinding` (Seal), `loadBinding` (Guard), the Pay_CLI's intake context, and the Gatekeeper's binding check (Property 20's integration half, Requirement 10.6).
- **Regression gate.** The full existing test suites of the Seal, Guard, Pay_CLI, Wallet, Relay and Gatekeeper must continue to pass unmodified except where this design explicitly calls out a changed file (Requirement 11.5); Property 7 is the targeted preservation check for the two wire modules, Property 16 for `issueOwnerBinding`, and the unmodified `deliverBinding`/`deliverMandate` behavior is exercised by their own pre-existing test files, untouched. A review check (not a test) confirms that `git diff` shows no change to `packages/guard/src/agent-cli/bind.ts`, `packages/pay/src/cli/mandate-receive.ts` and `apps/wallet/src/flows/mandate-offer.ts`.
- **No secrets in tests.** Test pairing codes and keys are generated at run time and never asserted as literals in a snapshot; Property 23's fast-check generators include the real random pairing-code generator so the property catches a future regression that logs them, not just a hand-picked example.

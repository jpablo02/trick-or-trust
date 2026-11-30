# Design Document

## Overview

The Guard sends its approval alert as a Web Push to the phone where the Wallet is installed. Telegram stays required: it is the fallback when push is missing or fails, and it carries a short history line after each decision.

The design adds a push key and a subscription to the Agent_Store, three optional fields to the Connect_Payload, a third Relay offer that carries the encrypted subscription, a push step in `publish`, and a small static push script in the Wallet service worker. It also fixes one Wallet rule: `deliverConnect` keeps the stored binding when the binding post is unreachable. The Relay, `bind.ts`, `mandate-receive.ts`, `mandate-offer.ts`, `bind-agent.ts`, the old payload modules and `guard-config.ts` do not change (checked by the user with `git diff`, not by a test).

### Verified against the code

| Brief fact | Result | Evidence |
|---|---|---|
| `publish` is the single place that sends the approval alert | Confirmed. `askOwner` calls `publish`, which posts the Challenge and then calls `sendApproval` (Telegram). Guard and Pay both use `askOwner`. | `packages/guard/src/owner-approval.ts` |
| Unknown Connect_Payload fields are ignored | Confirmed. `decodeConnectPayload` reads only the ten named keys and returns a value built from them. Unknown keys never fail. The `FIELDS` list is used only for duplicate checks, so new keys are not duplicate-checked until added there. | `packages/guard/src/wire/connect-payload.ts` |
| Relay delivers an offer exactly once | Confirmed. `GET /v1/bindings/:id/credential` deletes the offer after handing the credential over. A second poll gets 404. A second `POST` gets 409. | `apps/relay/src/app.ts` |
| Relay accepts any non-empty credential string | Confirmed. The only check on `POST /v1/bindings/:id/credential` is `typeof string` and non-empty (plus the body limit), so an encrypted blob fits and the Relay needs no change. | `apps/relay/src/app.ts` |
| Production entries that build deps for `askOwner` | Two. `packages/guard/src/bin/guard.ts` builds `GuardDeps` for `runGuard` (which calls `askOwner(flow.deps, ...)`). `packages/pay/src/cli/serve.ts` (`runServe`, the `ttt-pay serve` MCP server) builds `PayDeps`, and `approval.ts` and `gatekeeper/approval.ts` pass them to `askOwner`. `packages/guard/src/bin/agent.ts` does not call `askOwner`. | those files |
| `vite-plugin-pwa` installed version | 2.0.0 (same as `package.json`). Its `DevOptions` has `enabled`, `type` (default `classic`), `navigateFallbackAllowlist` (generateSW only, default `[/^\/$/]`), `suppressWarnings`. The dev worker is written to `dev-dist`. | `apps/wallet/node_modules/vite-plugin-pwa/dist/index.d.ts` |
| `deliverConnect` binding post | On any failed post it deletes the stored binding, whether the failure was a status or a network error/timeout. | `apps/wallet/src/flows/connect.ts` |
| Service worker has no push handler | Confirmed. `vite.config.ts` uses VitePWA `generateSW` with `workbox: { globPatterns, navigateFallback, cleanupOutdatedCaches, runtimeCaching: [] }`. No `importScripts`. A grep of `apps/wallet/src` finds no `push` or `notificationclick` handler. | `apps/wallet/vite.config.ts` |

Discrepancies and constraints found:

1. The Guard `Network` interface has a `string` body only, so it cannot carry the binary body of an encrypted Web Push. Push sending therefore gets its own injected seam (see `PushSender`), not `deps.net`.
2. `connect.ts` in Pay posts the second offer and sets `postedAt` between the two posts. The Push_Offer is posted after the mandate offer and polled to the same absolute deadline (`postedAt + CONNECT_TIMEOUT_MS`). Its Relay entry is created slightly later, so it lives at least as long as the deadline needs.
3. `FIELDS` in `connect-payload.ts` must list the new keys so duplicates are rejected.
4. `deliverConnect` deletes the binding after any failed binding post, including `unreachable` (network error or timeout, no status). The Relay may have stored the binding before the reply was lost, so the Wallet would forget a binding the agent already holds. Requirement 10 changes this (section 10).
5. `Connect.tsx` ends at one `deliverConnect` call. Alerts hook in around it (before and after), without changing `deliverConnect`'s signature or the binding and mandate order.

### Library choice

| Item | Choice | Reason |
|---|---|---|
| Push library | `web-push` **3.6.7** (published 2024-01-16), types `@types/web-push` **3.6.4** (2024-10-22) | Registry check on 2026-11-28. The newest `web-push` is 4.0.0 (2026-11-06), 22 days old and so also past the 7-day rule. 3.6.7 is chosen because it is the long-lived line with published types. Pin exact, no `^`. Add to `packages/guard` only. |
| Agent side crypto for the subscription | `globalThis.crypto.subtle` (Node 22 has Web Crypto) | Same code as the Wallet, so one shared module and a real round-trip test. No custom crypto. |
| Wallet side crypto | Web Crypto `AES-GCM` | Browser built in. |
| VAPID keys | `webpush.generateVAPIDKeys()` | Library function. |

`web-push` runs only in Node, in the Guard package, behind the `PushSender` seam. The Wallet never imports it. Install with `pnpm --filter @trick-or-trust/guard add web-push@3.6.7 --save-exact` (never `npx`).

## Architecture

Dependency direction stays as the structure rules require: `pay` depends on `guard` and `seal`; `guard` does not depend on `pay`; `seal` is untouched (no network or UI code added). The new browser-safe pieces live in `packages/guard/src/wire/`, which the Wallet already imports as `@trick-or-trust/guard/wire`.

```mermaid
sequenceDiagram
  participant P as ttt-pay connect
  participant R as Relay (unchanged)
  participant W as Wallet
  participant PS as Push service
  P->>P: VAPID keys (create or reuse), Push_Secret (32 bytes, memory)
  P->>R: POST /v1/bindings x3 (binding, mandate, push)
  P->>W: QR: connect payload + pid, vk, ps
  W->>W: Turn on alerts (permission), subscribe(vk)
  W->>R: POST binding, mandate credentials
  W->>R: POST push offer: AES-GCM(ps, subscription or "none")
  P->>R: poll push offer (same deadline as mandate)
  P->>P: decrypt, validate, store push-subscription.json (0600)
  Note over P,PS: later, a sensitive action
  P->>PS: Web Push (fixed text, link in data, TTL, urgency high)
  PS->>W: push event, notification, tap opens approval link
```

```mermaid
flowchart TD
  A[publish: Challenge posted] --> B{subscription stored?}
  B -- no --> T[Telegram approval]
  B -- yes --> C[PushSender.send]
  C -- sent --> D[skip Telegram approval]
  C -- 404 or 410 --> E[Telegram approval + Fallback_Notice once + delete push-subscription.json]
  C -- other failure or timeout --> E2[Telegram approval only, subscription kept]
  T --> F{sent?}
  E --> F
  E2 --> F
  F -- no --> X[deny: same code as today]
  F -- yes --> G[wait for answer]
  D --> G
  G --> H[Decision: history line to Telegram, awaited for at most 3 s]
```

### Decisions

- **Third offer, not a bigger payload field.** The subscription exists only after the Wallet subscribes, and the QR is shown before. A Relay offer delivers it. The Relay is unchanged because it already carries opaque credential strings.
- **Secret travels only in the QR.** The Relay and the push offer id never see the Push_Secret, so the Relay only stores ciphertext. AAD is the offer id, so a blob cannot be replayed into another offer.
- **Push sending behind a seam.** `askOwner` stays testable and deterministic. The production adapter wraps `web-push`; tests inject fakes.
- **Alert text is fixed.** No purpose, amount or counterparty reaches the push service (Requirement 5.6), which only sees the encrypted payload and the fixed text.
- **Fail toward Telegram.** Any push failure sends the existing Telegram message. If that also fails, the deny code is the same as today.
- **Only a dead subscription is reported.** The Fallback_Notice and the file delete happen only on 404 or 410 (the subscription is gone for good). A timeout or a 5xx may be temporary, so those send the Telegram approval alone and keep the subscription. After the delete, later approvals see no subscription and use Telegram only, with no notice.

## Components and Interfaces

### 1. Payload fields: `packages/guard/src/wire/connect-payload.ts` (edit)

`ConnectPayload` gains three optional fields, all-or-none:

```ts
pushId?: string;      // 'pid'  Relay offer id (isOfferId)
vapidKey?: string;    // 'vk'   base64url, 65-byte uncompressed P-256 point (87 chars)
pushSecret?: string;  // 'ps'   base64url of 32 bytes (43 chars)
```

- `encodeConnectPayload` appends `&pid=..&vk=..&ps=..` only when all three are set.
- `decodeConnectPayload` adds the three keys to `FIELDS` (duplicate check). If all three are absent the result has no push fields. If all three are present and valid they are returned. If one or two are present, or any is malformed, the push fields are dropped (not an error: the payload connects without alerts). New error codes are not added, so existing callers and tests stay valid.
- `MAX_CONNECT_PAYLOAD_LENGTH` (4096) is enough (about 190 extra characters).

### 2. Push box: `packages/guard/src/wire/push-box.ts` (new, browser-safe, pure over Web Crypto)

```ts
encryptPushBox(secret: Uint8Array, offerId: string, plaintext: string): Promise<string>  // base64url(iv12 || ciphertext+tag)
decryptPushBox(secret: Uint8Array, offerId: string, box: string): Promise<{ ok: true; value: string } | { ok: false }>
parsePushSubscription(text: string): PushSubscriptionJson | 'none' | undefined
```

- AES-GCM, 256-bit key imported raw from the 32-byte secret, fresh random 12-byte IV per call, `additionalData` = UTF-8 offer id.
- `decryptPushBox` never throws: wrong key, wrong offer id, tamper, short or non-base64url input all return `{ ok: false }`.
- `parsePushSubscription`: `'none'` returns `'none'`. Otherwise JSON with `endpoint` (`https:` URL, at most 2048 characters, no credentials in the URL) and `keys.p256dh` and `keys.auth` (base64url, expected lengths 87 and 22). Anything else returns `undefined`. Extra fields are dropped (it returns only the three known values).

### 3. Agent store: `packages/pay/src/push-store.ts` (new, edge: uses the injected `Fs`)

- `ensureVapidKeys(fs, storeDir, generate)` returns the public key. File `vapid-keys.json` (`{ v:1, publicKey, privateKey }`), mode `0o600`, written with `writeFileAtomic`. If the file exists and is valid it is reused unchanged. If it is unreadable or invalid, connect fails closed for alerts only: it continues without push and prints the Telegram line (the keys are not overwritten).
- `storePushSubscription(fs, storeDir, sub)` writes `push-subscription.json` (`{ v:1, subscription }`, `0o600`, atomic replace).
- Reading for the Guard: `readPushConfig(fs, storeDir)` in `packages/guard/src/push-config.ts` (the Guard must read these files; Pay depends on Guard, so the shared reader lives in Guard and Pay's writer uses the same file-name constants exported from Guard). Returns `{ subscription, vapid } | undefined`.

File names `VAPID_FILE` and `PUSH_SUBSCRIPTION_FILE` are exported from Guard next to `BINDING_FILE`. Secret files never go to output.

### 4. Connect command: `packages/pay/src/cli/connect.ts` (edit)

Changes are additive and sit behind small helpers kept in `packages/pay/src/cli/connect-push.ts` so the main file stays near its size:

1. After both offers are accepted, `preparePush(deps, relay, storeDir)`: `ensureVapidKeys`, `deps.random(32)` for Push_Secret, `deps.random(32)` for the pairing code, `postOffer` (the existing function is reused for the push offer; its `agentDid` argument is the agent DID). On any failure it returns `undefined`, the payload carries no push fields and the command prints `CONNECT_MESSAGES.alertsTelegram` ("Alerts will go to Telegram.").
2. `encodeConnectPayload` receives the three fields when `preparePush` succeeded.
3. After `acceptCredential` succeeds (mandate stored), `receivePush(...)` polls the push offer with the same `pollCredential` and the same `postedAt` deadline, decrypts with `decryptPushBox`, runs `parsePushSubscription`, and stores or prints as in Requirement 4. Binding and mandate outcomes, messages and exit codes are not changed by any push result: push problems only print `alertsTelegram`. A mandate that arrives but fails to be stored keeps today's flow and skips the push step.
4. The Push_Secret and pairing code stay in local variables only.

### 5. Guard send step: `packages/guard/src/owner-approval.ts` (edit) and `packages/guard/src/push-alert.ts` (new)

```ts
export const ALERT_TEXT = 'Your agent is waiting for your signature';
export type PushResult = 'sent' | 'gone' | 'failed'; // gone = 404 or 410 only; failed = everything else, including timeout
export interface PushSender { send(req: { subscription: PushSubscriptionJson; vapid: VapidKeys; payload: string; ttlSeconds: number }): Promise<PushResult>; }
export function buildPushPayload(link: string): string;       // JSON.stringify({ url: link }) only
export function pushTtl(windowSeconds: number): number;       // max(0, floor(windowSeconds))
export function chooseTelegram(push: PushResult | 'absent'): { approval: boolean; fallbackNotice: boolean; deleteSubscription: boolean };
```

- `OwnerDeps` (currently `Pick<GuardDeps, 'clock' | 'net'>`) gains an optional `push?: { sender: PushSender; config: () => Promise<PushConfig | undefined>; forget: () => Promise<void> }`, and `GuardDeps` gets the same optional field. `forget` deletes `push-subscription.json`. When `push` is absent, behaviour is exactly today's.
- `publish`: after the link and `windowSeconds` are computed, if `deps.push` yields a config, call the sender (wrapped in `within(clock, PUSH_TIMEOUT_MS, ...)`, 5000 ms; a timeout counts as `failed`). On `sent`, skip `sendApproval`. On `gone`, run `sendApproval`, then send the Fallback_Notice once (its failure is ignored), then call `forget()` (its failure is ignored). On `failed` (any other status, a throw or the timeout), run `sendApproval` only: no notice, and the subscription stays. If `sendApproval` fails after a failed push, return `stop(sent.code)`: the same code as today. A later `publish` finds no file, so `config()` returns `undefined` and it sends the Telegram approval only.
- Urgency `high` and the visible text are set in the production adapter; the payload carries only the link, never text for display.
- `PUSH_TIMEOUT_MS` is a Guard constant. The Guard's overall hook budget (`MAX_BUDGET_SECONDS`) is not changed.

### 5b. Production wiring of the PushSender

A helper `createPushDeps(fs, storeDir)` in `packages/guard/src/push-deps.ts` (exported from the Guard index) builds `{ sender: createWebPushSender(), config: () => readPushConfig(fs, storeDir), forget: () => fs.remove(PUSH_SUBSCRIPTION_FILE path) }`. Every production entry that builds deps for `askOwner` calls it:

| Entry file | Change |
|---|---|
| `packages/guard/src/bin/guard.ts` (hook, `ttt-guard`) | add `push: createPushDeps(fs, storeDir)` to the object passed to `runGuard`. The `fs` is the one already created there. |
| `packages/pay/src/cli/serve.ts` (`runServe`, the `ttt-pay serve` MCP server) | add the same `push` to `PayDeps` (`PayDeps` gains the optional field). |

`packages/guard/src/bin/agent.ts` and the other `ttt-pay` commands (`connect`, `keygen`, `mandate-*`, `revocations`) never call `askOwner`, so they get no sender. `productionDeps` in `packages/pay/src/cli/common.ts` is left alone for the same reason. Tests build deps without `push`, so existing suites see the old flow. One example test per entry checks that the deps it builds contain a `push` field.

### 6. Production sender: `packages/guard/src/web-push-sender.ts` (new, edge)

Wraps `webpush.sendNotification(subscription, payload, { vapidDetails, TTL, urgency: 'high', timeout })`. Maps statuses 404 and 410 to `'gone'` (read from `WebPushError.statusCode`), 2xx to `'sent'`, everything else and any throw to `'failed'`. The error object is dropped: nothing from it (it can echo the endpoint) is logged. `vapidDetails.subject` is the fixed string `mailto:alerts@trickortrust.invalid`-style constant (a `https:` URL of the project is also valid for VAPID). Wiring is in section 5b.

### 7. History line: `packages/guard/src/notifier.ts` (edit, additive)

`buildHistoryText(decision, purpose)` and `sendHistory(net, msg)` send one plain line like `? Approved: <purpose>` (purpose through the existing `escapeHidden(stripControls())`). `askOwner` starts it as `void sendHistory(...).catch(() => undefined)` after the Decision is known and returns without awaiting. Failure never changes the outcome.

### 8. Wallet connect flow and screen

- `apps/wallet/src/flows/connect-push.ts` (new): `turnOnAlerts()` (permission request through an injected `NotificationPort`), `subscribeAndSend(offer, deps)`:
  1. permission `granted` and the service worker ready: `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`, then `encryptPushBox(secret, pushId, JSON.stringify(sub))`.
  2. otherwise the plaintext is `'none'`.
  3. POST `{ credential: box }` to `${relay}/v1/bindings/${pushId}/credential` through the same host-guarded `fetch` used by `postCredential`. Every failure is swallowed and returns a small status.
  Browser objects come in through an injected port (`PushPort`), so the flow is testable without a browser.
- `ConnectOffer` gains optional `push?: { id; vapidKey; secret }`, filled by `prepareConnectOffer` from the payload. Its existing fields and checks do not change.
- `apps/wallet/src/flows/connect.ts` (`deliverConnect`): see section 10.
- `Connect.tsx`: while `offer.push` is set and permission is not granted, show a "Turn on alerts" button above the Connect button (`connectUi` text). In `connectFlow`, after `deliverConnect` resolves (success or not, as long as the binding was delivered), call `subscribeAndSend` inside a try/catch that never alters the outcome. The secret is read from the offer and used only by `encryptPushBox`; it is never passed to `fetch` as URL, header or body in clear.

### 9. Service worker: `apps/wallet/public/push-sw.js` (new) and `vite.config.ts` (edit)

Dev service worker (Requirement 7.6, 7.7). The Wallet uses `generateSW` (no `strategies` option, so the default). `vite.config.ts` gets:

```ts
VitePWA({
  // ...existing options...
  devOptions: { enabled: true, type: 'classic' },
  workbox: { /* existing */ importScripts: ['push-sw.js'] },
})
```

How it behaves with `generateSW` in dev (plugin 2.0.0):
- The plugin generates the worker with workbox-build into `dev-dist/` and serves it at `/sw.js`. The `workbox` options apply, so `importScripts` is carried over. `public/push-sw.js` is served at `/push-sw.js` by Vite, so the same file runs on `http://localhost:5173` and in the build.
- `type` stays `classic`: `importScripts` does not work in a module worker.
- `navigateFallback: 'index.html'` caveat: in dev only the entry point is precached, and the plugin's own default `navigateFallbackAllowlist` is `[/^\/$/]` so the fallback applies to `/` only. The `devOptions.navigateFallback` option is for `injectManifest` and is ignored here. Dev therefore shows navigation fallback for `/` only, which is enough for push. Leave `suppressWarnings` off: it rewrites `globPatterns` to `[*.js]`.
- `runtimeCaching: []` stays, so nothing from the Registry or Counterparty hosts is cached in dev either.
- `dev-dist/` is generated: add it to `.gitignore` (and the lint ignore list if present).
- The CSP plugin runs with `dev: true`. The task list checks that its dev policy allows `worker-src 'self'` for `/sw.js` and `connect-src` for the push service (the browser, not the page, contacts the push service, so no `connect-src` entry is needed for it).
- `PwaHost.tsx` already registers through `useRegisterSW`; with `devOptions.enabled` it registers the dev worker too. The production build still rejects localhost hosts; this only affects the dev server.

Worker file:

- `workbox.importScripts: ['push-sw.js']`. Vite copies the file from `public/`. Workbox precaches importScripts files in the production build.
- `push-sw.js` is plain JS (no imports): pure helper `safeTarget(raw, origin)` returns the URL if it parses and its origin equals `self.location.origin`, otherwise `origin + '/'`. `push` event: `showNotification(ALERT_TEXT, { data: { url: safeTarget(parsed.url) }, tag: 'ttt-approval' })`; JSON that fails to parse gives the root URL; no text from the push data is ever used. `notificationclick`: close, then focus an existing Wallet client and navigate it, or `clients.openWindow(url)`.
- The helper is exposed for tests by `if (typeof module !== 'undefined') module.exports = { safeTarget }` guarded so it is inert in a worker.

### 10. `deliverConnect`: keep the binding when unreachable (Requirement 10)

In the `!sent.ok` branch of `deliverConnect`:

```ts
if (!sent.ok) {
  if (sent.kind !== 'unreachable') await store.deleteBinding(binding.id).catch(() => undefined); // rejected status or host_not_allowed
  ...same fail(...) mapping as today
}
```

- `rejected` (any status other than 202): delete the binding, as today.
- `unreachable` (network error or timeout, no status): keep the binding. The Relay may already hold it.
- `host_not_allowed`: no request left the Wallet, so the binding is deleted as today.
- 202: keep, as today. The returned error codes and `bindingDelivered: false` do not change.
- The mandate path (`signAndStoreMandate`) is not part of Requirement 10 and does not change.

Tests that change (Requirement 10.4):

| File | Test | Change |
|---|---|---|
| `apps/wallet/src/flows/connect.deliver.property.test.ts` | Property 18 "Connect leaves no stored binding..." (line about 195 to 258; the `fail` generator includes `'throw'`) | Split by outcome: for a bad status expect `listBindings()` empty (as now); for `'throw'` expect `binding_unreachable` and exactly one stored binding. Mandates stay empty and only the binding offer is posted in both cases. Rename the title to say "only on a rejected status". The "contrast" test below it is unchanged. |
| `apps/wallet/src/flows/connect.deliver.test.ts` | "leaves no stored binding and posts nothing more when the binding post fails" (uses status 500) | Unchanged (a status still deletes). Add one example: a thrown fetch gives `binding_unreachable` and one stored binding. |
| `apps/wallet/src/ui/screens/Connect.test.tsx` | "binding post 404/409 ..." and "binding post 500 ..." | Unchanged (statuses). No test there uses a thrown fetch, so none else changes. |

This stays inside the existing Property 18 test, so the property count does not grow.

## Data Models

```ts
// wire
interface ConnectPayload { /* existing fields */ pushId?: string; vapidKey?: string; pushSecret?: string }
interface PushSubscriptionJson { endpoint: string; keys: { p256dh: string; auth: string } }

// agent store (owner-only, version 1)
// vapid-keys.json            { v: 1, publicKey: string, privateKey: string }
// push-subscription.json     { v: 1, subscription: PushSubscriptionJson }

// push offer body from the Wallet (Relay credential field)
// credential = base64url( iv[12] || AES-GCM(secret, aad = offerId, plaintext) )
// plaintext  = JSON of PushSubscriptionJson   |   the text "none"

// push message
// payload    = {"url":"<approval link>"}      visible text: ALERT_TEXT (set by the service worker)
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

This feature has eight properties, the maximum. Everything else is an example-based unit test (see Testing Strategy).

### Property 1: Connect payload round-trip

*For any* valid Connect_Payload, with or without the three push fields, decoding the encoding yields an equivalent value, and encoding that value again yields the same text. *For any* payload text with extra unknown keys, decoding gives the same value as without them.

**Validates: Requirements 2.2, 2.3, 2.5**

### Property 2: Push box round-trip and authenticity

*For any* 32-byte secret, offer id and plaintext, `decryptPushBox(encryptPushBox(...))` returns the plaintext. *For any* different secret, different offer id, or any modified, truncated or non-base64url box, decryption returns `{ ok: false }` and never throws.

**Validates: Requirements 3.3, 4.2, 4.4**

### Property 3: Subscription parsing accepts only well-formed values

*For any* string, `parsePushSubscription` never throws. It returns a subscription only when the text is JSON with an `https` endpoint within the length limit and `p256dh` and `auth` keys of the expected form, returns `'none'` only for the exact text `none`, and returns `undefined` otherwise. *For any* accepted subscription, printing it to JSON and parsing again gives an equal value.

**Validates: Requirements 4.2, 4.3, 4.4**

### Property 4: Subscription store keeps the last valid one

*For any* sequence of arrivals (valid subscriptions, `none`, invalid or undecryptable boxes, timeouts), the stored subscription equals the last valid subscription in the sequence (or none stored if there was none). An arrival that is not valid never changes the stored value. *For any* existing VAPID file, running connect preparation again leaves the file byte-identical, and a newly created VAPID file has mode `0o600`.

**Validates: Requirements 1.1, 1.2, 4.2, 4.3, 4.4, 4.5, 8.2**

### Property 5: Telegram versus push decision

*For any* push result (`absent`, `sent`, `gone` (404 or 410), `failed` (any other status, a throw or a timeout)) and any Telegram result (`sent`, error), `publish` sends the Telegram approval message if and only if the push result is not `sent`. It sends the Fallback_Notice, exactly once, if and only if the push result is `gone`, and it deletes the stored subscription if and only if the push result is `gone`; for `failed` it sends no notice and the subscription is unchanged. It returns the Challenge id if and only if the push was `sent` or the Telegram approval was sent, and otherwise denies with the code of the Telegram failure. *For any* later `publish` after a delete, only the Telegram approval is sent, with no notice.

**Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.7, 5.10**

### Property 6: Push content is fixed and bounded

*For any* purpose, amount, counterparty text, link and window, the push message has visible text equal to `ALERT_TEXT`, a payload that parses to exactly `{ url: link }` with no other key, contains no part of the purpose, amount or counterparty text, uses urgency `high`, and has TTL equal to `max(0, floor(window))` seconds, where the window is the time to the earlier of the challenge expiry and the caller deadline.

**Validates: Requirements 5.1, 5.6**

### Property 7: Service worker never trusts push data

*For any* push data (arbitrary string, malformed JSON, JSON with any `url` and `title` and `body` values), the shown notification title is `ALERT_TEXT` and its body is empty. *For any* URL text, `safeTarget` returns it only when it parses and its origin equals the Wallet origin, and returns the Wallet root otherwise.

**Validates: Requirements 7.4, 7.5**

### Property 8: No secret leaves in output

*For any* generated Push_Secret, VAPID private key and Push_Subscription, and any run of connect (success, timeout, bad box, push failure) or of `publish` (any push result), the terminal output, error messages and log lines contain none of those values (raw, URL-encoded or base64url). In the Wallet flow, no request URL, header or body other than the encrypted box contains the Push_Secret.

**Validates: Requirements 3.7, 8.1**

## Error Handling

| Situation | Behaviour |
|---|---|
| VAPID file unreadable or invalid | Connect continues without push fields, prints that alerts go to Telegram, never overwrites the file. |
| Push offer not accepted by the Relay | Payload has no push fields, Telegram line printed, connect continues. |
| Notification permission denied or subscribe throws | Wallet posts the encrypted `none`, connect completes. |
| Push offer POST fails in the Wallet | Ignored, connect completes. |
| Push offer times out, bad box, invalid subscription or `none` | Agent stays connected, keeps any earlier subscription, prints the Telegram line. |
| Push service 404 or 410 | Telegram approval, then the Fallback_Notice once, then `push-subscription.json` is deleted (the Owner runs `ttt-pay connect` again, as the notice says). Later approvals use Telegram only. |
| Other push error or timeout (5 s) | Telegram approval only. No notice. The stored subscription is kept. |
| Binding post unreachable in the Wallet | The stored binding is kept. A status other than 202 deletes it. |
| Telegram fails after a failed push | Deny with the existing `notify_failed` code. |
| History line fails or takes over 3 s | Ignored. Decision unchanged; the result is delayed by at most 3 s. |
| Push data malformed in the service worker | Notification with the fixed text opens the Wallet root. |

All errors drop the raw exception. `detail` strings stay fixed words, as in `notifier.ts`.

## Testing Strategy

PBT applies to the pure parts: payload codec, push box, subscription parsing, store behaviour, the send decision, the push message builder, the service worker URL helper and the hygiene check. It does not apply to the browser permission UI, `web-push` itself, the service worker lifecycle or the Relay, which use example tests.

**Library:** Vitest with fast-check. Each property test runs at least 100 iterations, lives in a `*.property.test.ts` file next to the code, and carries a comment `Feature: wallet-push, Property N: <title>`. Each property is one test.

| Property | File |
|---|---|
| 1 | `packages/guard/src/wire/connect-payload-push.property.test.ts` |
| 2 and 3 | `packages/guard/src/wire/push-box.property.test.ts` |
| 4 | `packages/pay/src/push-store.property.test.ts` |
| 5 and 6 | `packages/guard/src/push-alert.property.test.ts` |
| 7 | `apps/wallet/src/pwa/push-sw.property.test.ts` |
| 8 | `packages/pay/src/cli/connect-push.property.test.ts` (covers Guard output through the same fakes) |

**Unit tests (example based), everything else:**

- Payload: partial push fields (one or two) drop push fields, malformed field drops push fields, duplicate `pid` rejected.
- `connect.ts`: third offer posted after the first two with its own 43-character code (2.1); Relay refusing the third offer omits the fields and prints the Telegram line (2.4); polling uses the mandate deadline (4.1); `none` result (4.3); exit codes and messages for existing flows unchanged; Push_Secret never written to the store directory (1.4).
- Wallet: button shown only with push fields and permission not granted (3.1); tapping requests permission (3.2); subscribe uses the payload key, box posted to the push offer (3.3); denied, subscribe error and POST failure each still complete the connect (3.4 to 3.6); old payload gives a connect with no alert steps (2.3).
- Guard `publish`: no subscription gives the old Telegram flow byte for byte (5.3); the `gone` path sends the notice once and deletes the file, the `failed` path sends no notice and keeps the file (5.4, 5.5, 5.10); history line sent once per Decision, failure ignored, return delayed by at most 3 s (6.1 to 6.3).
- Service worker: `importScripts` present in the built `sw.js` (7.1); `push` shows a notification (7.2); `notificationclick` opens or focuses (7.3).
- Compatibility: the existing suites of all packages and apps still pass (9.2, 9.3). That the listed files are unchanged (9.1) is checked by the user with `git diff`; there is no test for it.
- Wiring: `guard.ts` and `serve.ts` each build deps with a `push` field (5.8, 5.9); the Guard `bin` and `serve` tests use the existing fakes.
- Wallet `deliverConnect`: updated Property 18 and one new example for the unreachable case (10.1 to 10.4), see section 10.
- Dev service worker: a config test reads the resolved Vite PWA options and checks `devOptions.enabled` is true and `importScripts` has `push-sw.js` (7.6). Push on the Dev_Server (7.7) is a manual check on a PC.
- Supply chain: `web-push` pinned exactly in `packages/guard/package.json`, lockfile updated, an entry in `docs/kiro-usage.md` for this spec.

Commands: `pnpm --filter @trick-or-trust/guard test`, `pnpm --filter @trick-or-trust/pay test`, `pnpm --filter @trick-or-trust/wallet test`, plus `typecheck` for each. No test touches the network, a real push service or a real wallet.

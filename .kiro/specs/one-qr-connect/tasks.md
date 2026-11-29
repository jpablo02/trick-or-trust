# Implementation Plan: one-qr-connect

## Overview

Connect an agent and its spending limits with one QR code and one passkey check. The work goes bottom-up: Seal 90-day cap, Guard wire payload, Wallet gate and binding changes, Wallet Connect flow and screen, Pay `ttt-pay connect` command, cross-package 90-day tests, then docs. Every edit is additive except the three called out in the design (Seal constant, `issueOwnerBinding` grant parameter, Unlock_Gate step sequences).

Run tests with pnpm package scripts only (for example `pnpm --filter @trick-or-trust/seal test -- --run`), never `npx`. Property tests are `*.property.test.ts` next to the code, use fast-check with at least 100 runs, and carry the tag `Feature: one-qr-connect, Property N`.

Hard constraint: `packages/guard/src/agent-cli/bind.ts`, `packages/pay/src/cli/mandate-receive.ts` and `apps/wallet/src/flows/mandate-offer.ts` stay byte-for-byte unchanged. Do not extract or export their private helpers. Connect carries its own small copies.

## Tasks

- [x] 1. Seal: raise the binding lifetime cap to 90 days
  - [x] 1.1 Change `MAX_BINDING_MS` in `packages/seal/src/binding.ts` to `7_776_000_000`
    - Update any existing Seal test or comment that hard-codes the 30-day cap
    - Do not change `verifyBinding`; it never enforced the cap
    - _Requirements: 10.1, 10.2_

  - [x] 1.2 Write property test for the 90-day binding boundary
    - Extend `packages/seal/src/binding.property.test.ts`
    - **Property 20: Binding lifetime is accepted up to and rejected beyond 90 days** (Seal half: `issueBinding` plus `verifyBinding`; above 90 days fails with `invalid_expiry`)
    - **Validates: Requirements 10.2, 10.8**

- [x] 2. Guard: add the Connect wire payload
  - [x] 2.1 Create `packages/guard/src/wire/connect-payload.ts` and export it from `packages/guard/src/wire/index.ts`
    - Export `CONNECT_PAYLOAD_PREFIX`, `MAX_CONNECT_PAYLOAD_LENGTH` (4096), `ConnectPayload`, `ConnectPayloadError`, `encodeConnectPayload`, `decodeConnectPayload`
    - Fields `v=1&did=&relay=&bid=&mid=&payer=&cp=&maxpp=&maxpd=&days=`, percent-encoded; amounts and days are decimal-digit strings
    - Reuse the DID, relay origin, offer id and payer address validators of the Bind and Mandate payload modules
    - Ignore unknown fields; reject wrong `v`, missing, repeated or malformed fields, and over-long text; never throw
    - Do not modify `bind-payload.ts` or `mandate-payload.ts`
    - _Requirements: 3.1, 3.2, 3.5, 3.6, 3.7, 3.8_

  - [x] 2.2 Write property tests for the Connect payload
    - Create `packages/guard/src/wire/connect-payload.property.test.ts`
    - **Property 5: Connect payload round-trips and ignores unknown fields**
    - **Property 6: Connect payload decoding is total and fails closed**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7**

  - [x] 2.3 Write preservation property test for the Bind and Mandate payloads
    - Create `packages/guard/src/wire/connect-payload.preservation.property.test.ts` with a test-local copy of the original encode and decode behavior as oracle
    - **Property 7: Bind and Mandate payload behavior is preserved** (wire half; the routing half is in task 5.5)
    - **Validates: Requirements 3.8, 11.1, 11.2**

- [x] 3. Wallet: Unlock_Gate sequences and `issueOwnerBinding` grant parameter
  - [x] 3.1 Add the two Connect step sequences
    - In `apps/wallet/src/unlock/grant-ledger.ts` add `['binding','mandate']` and `['binding','mandate','revocation-list']` to `GrantSteps`
    - In `apps/wallet/src/unlock/gate.ts` extend `validSteps` for those two sequences only; every other sequence keeps the denial `invalid_steps`
    - _Requirements: 8.1, 8.2, 8.3_

  - [x] 3.2 Extend `issueOwnerBinding` in `apps/wallet/src/flows/binding.ts`
    - Accept `validityDays` 1, 7, 30 or 90; any other value returns `invalid_validity` before any grant request
    - Add optional third parameter `grant?: Grant`; when present, skip `gate.request` and skip the `finally` release; when absent, keep the exact old code path (request `['binding']`, release in `finally`)
    - Leave the existing Bind screen on 1, 7 and 30 days with 30 as default
    - _Requirements: 8.7, 8.8, 8.14, 10.3, 10.4, 10.5_

  - [x] 3.3 Write property test for the gate step sequences
    - Create `apps/wallet/src/unlock/gate.steps.property.test.ts`
    - **Property 15: The Unlock_Gate accepts exactly the known step sequences**
    - **Validates: Requirements 8.1, 8.2, 8.3**

  - [x] 3.4 Write property tests for `issueOwnerBinding`
    - Create `apps/wallet/src/flows/binding.property.test.ts` (or extend it if present)
    - **Property 16: `issueOwnerBinding`'s grant ownership is preserved and correctly branched**
    - **Property 21: `issueOwnerBinding` accepts exactly {1, 7, 30, 90} days**
    - **Validates: Requirements 8.7, 8.8, 8.14, 10.3, 10.4, 13.10**

- [x] 4. Checkpoint - Seal, Guard wire and Wallet gate
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Wallet: Connect flow
  - [x] 5.1 Add scan routing, route and messages
    - `apps/wallet/src/ui/scan-input.ts`: add `connect` and `connect_invalid` kinds, routed for text starting with `CONNECT_PAYLOAD_PREFIX`; Bind and Mandate routing unchanged
    - Add a small `pending-connect.ts` module mirroring the existing `pending-*.ts` modules
    - `apps/wallet/src/ui/router.ts`: add `'connect'` to `ROUTES`
    - `apps/wallet/src/ui/messages.ts`: add the English `connectUi` block (`whosKnocking`, `connectButton(maxPerDay)`, `needPerson`, `connectedLimitsMissing`, `tryAgain`, `connectedSuccess(agent, maxPerDay)`, reuse existing host and own-key texts)
    - _Requirements: 3.9, 12.1_

  - [x] 5.2 Create `apps/wallet/src/flows/connect.ts` with `prepareConnectOffer` and `validateConnectForm`
    - `prepareConnectOffer(payload, hosts, ownerDid, hasPerson, now)`: pure; decode, check Allowed_Hosts, no own key (agent DID differs from Owner_DID), person exists, run `validateMandateForm` on the proposed limits; return `ConnectOffer` or a `ConnectOfferError`
    - `validateConnectForm`: wraps `validateMandateForm` and adds the rules that validity is 7, 30 or 90 days (otherwise the field `validity`) and that `notBefore = now` and `notAfter = now + days` are derived, not typed; do not change `validateMandateForm`
    - Treat every payload value as untrusted
    - _Requirements: 6.7, 6.8, 6.9, 6.11, 6.12, 6.13, 6.15, 7.2, 10.10, 10.11_

  - [x] 5.3 Implement `deliverConnect` in `apps/wallet/src/flows/connect.ts`
    - Request one grant for `['binding','mandate']`, or `['binding','mandate','revocation-list']` when `firstListDue` is true
    - Take one clock reading; compute binding expiry and mandate `notAfter` (`now + days`, same days) from it so the mandate never outlives the binding
    - Order: sign binding via `issueOwnerBinding(args, deps, grant)`, post to the Binding_Offer, sign mandate, post to the Mandate_Offer, then `publishOnFirstMandate` when due
    - Write private `postCredential` and mandate sign-and-store helpers locally; do not import or edit `mandate-offer.ts` or `bind-agent.ts` internals
    - Pass `sharePerson` through to the mandate delivery credential
    - On binding-stage failure, delete the binding stored for this Connect; on mandate-stage failure report `bindingDelivered: true`; release the grant exactly once in a `finally`
    - A first-list publish failure keeps both credentials and is reported like the Mandate flow
    - _Requirements: 7.3, 7.4, 8.4, 8.5, 8.6, 8.9, 8.11, 8.12, 8.13, 9.1, 9.2, 9.5, 9.6, 9.7, 9.9, 10.7, 10.9_

  - [x] 5.4 Implement `retryConnectMandate` in `apps/wallet/src/flows/connect.ts`
    - Re-run `prepareConnectOffer` checks, then request one new grant: `['mandate','revocation-list']` when `firstListDue` is true, else `['mandate']`
    - Sign and post the mandate for the same Mandate_Offer; never sign or post the binding again; call `publishOnFirstMandate` with that grant when due
    - Map an expired or used Mandate_Offer to the instruction to run `ttt-pay mandate receive`
    - Release the grant exactly once
    - _Requirements: 6.14, 9.3, 9.4_

  - [x] 5.5 Write property test for scan routing
    - Extend `apps/wallet/src/ui/scan-input.property.test.ts`
    - **Property 8: Scan routing classifies by prefix and validity, exhaustively**
    - **Property 7 (routing half): bind and mandate texts route as before**
    - **Validates: Requirements 3.9, 11.1, 11.2**

  - [x] 5.6 Write property tests for offer preparation and limits
    - Create `apps/wallet/src/flows/connect.prepare.property.test.ts`
    - **Property 11: Proposed limits are validated exactly as if typed**
    - **Property 12: An unreadable Connect_Payload or an untrusted field never reaches a signature** (preparation half)
    - **Property 13: Validity is one of 7, 30 or 90 days and the end date is derived**
    - **Validates: Requirements 6.7, 6.8, 6.9, 6.11, 6.12, 6.13, 6.15, 10.10, 10.11, 13.1, 13.2, 13.7, 13.8**

  - [x] 5.7 Write property tests for `deliverConnect`
    - Create `apps/wallet/src/flows/connect.deliver.property.test.ts` using the existing fake fetch, `GrantLedger` and key store doubles
    - **Property 17: The Connect_Grant is released exactly once, whatever fails**
    - **Property 18: Binding delivery failure is cleaned up only on the Connect path** (include the old `deliverBinding` path as the contrast case)
    - **Property 22: A Connect-created mandate never outlives its Connect-created binding**
    - **Property 23: No secret ever appears in Connect's output** (Wallet half)
    - **Validates: Requirements 8.9, 8.11, 8.12, 9.1, 9.7, 9.8, 10.7, 10.9, 12.3, 12.5, 13.3, 13.4, 13.9, 13.11**

  - [x] 5.8 Write property test for "Try Again"
    - Create `apps/wallet/src/flows/connect.retry.property.test.ts`
    - **Property 19: "Try Again" only ever re-signs the mandate**
    - **Property 12 (retry half): host and own-key checks re-run on the retry path**
    - **Validates: Requirements 6.14, 9.2, 9.3, 9.4, 13.7, 13.8**

- [x] 6. Wallet: Connect screen
  - [x] 6.1 Create `apps/wallet/src/ui/screens/Connect.tsx`
    - Title, large Agent_Fingerprint, spending limits card with Edit, "Share my name" switch (ON by default, shown only with an unexpired Person_Credential), and the button `Connect · up to {max per day} a day`; no "I checked" box
    - Edit opens a sheet with the amount and counterparty fields filled with the proposed values and a 7/30/90-day validity choice (default 90, no free number input, no end-date input), validated with `validateConnectForm`
    - Run `prepareConnectOffer` checks on mount; show "host not allowed", own-key, no-owner-key, no-person and unreadable-code states and keep the button disabled
    - On tap call `deliverConnect`; on mandate-stage failure show "Connected, but your limits didn't arrive." and a "Try again" button wired to `retryConnectMandate`; on success show the agent and max per day
    - Do not edit `MandateForm.tsx`; reuse its exported field helpers
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.8, 6.10, 6.12, 6.13, 6.14, 7.1, 7.2, 7.5, 9.2, 9.6, 12.1_

  - [x] 6.2 Wire the screen into the app
    - `apps/wallet/src/ui/screens/Scan.tsx`: add the `connect` branch in `openScanned` (store text with `setPendingConnect`, navigate to the `connect` route) and show the unreadable-code message for `connect_invalid`
    - Register the `connect` route where the other screens are mounted
    - Leave the Bind and Mandate branches and screens unchanged
    - _Requirements: 3.9, 6.9, 11.3_

  - [x] 6.3 Write screen tests
    - Create `apps/wallet/src/ui/screens/Connect.test.tsx` for layout order, Edit flow, no "I checked" box, Try Again wiring and success text
    - Create `apps/wallet/src/ui/screens/Connect.property.test.tsx`
    - **Property 14: Share-my-name reflects exactly the Wallet's unexpired person credentials**
    - **Property 11 (screen half): invalid limits keep the Connect button disabled and name the field**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.8, 6.10, 7.1, 7.2, 7.3, 7.4, 7.5, 9.5, 9.6, 9.9**

- [x] 7. Checkpoint - Wallet Connect complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. Pay: `TTT_SHOP_ORIGIN` setting
  - [x] 8.1 Add `shopOrigin` to the Pay configuration in `packages/pay/src/config.ts`
    - Export `VAR_SHOP_ORIGIN = 'TTT_SHOP_ORIGIN'`; add `shopOrigin: string | undefined` to `PayConfig`
    - Read from the environment or the Guard_Env_File (environment wins, empty means unset); normalize with the Seal `canonicalOrigin`; an invalid value never fails the config load and is carried as an invalid marker that only `ttt-pay connect` turns into exit 1 naming `TTT_SHOP_ORIGIN` (the pay tool and `ttt-pay mandate receive` ignore the setting)
    - Add the optional variable to the Pay `.env` example or docs where the other variables are listed
    - _Requirements: 2.11, 2.13, 2.14_

  - [x] 8.2 Write property test for `TTT_SHOP_ORIGIN`
    - Extend `packages/pay/src/config.property.test.ts`
    - **Property 4: TTT_SHOP_ORIGIN normalizes like a mandate counterparty**
    - **Validates: Requirements 2.11, 2.13, 2.14**

- [x] 9. Pay: `ttt-pay connect` command
  - [x] 9.1 Create `packages/pay/src/cli/connect.ts` with `runConnect` and `connectCommand`
    - Check agent key, relay origin, payer address and limits before any network call; exit 1 for missing key, relay, counterparty or invalid limits, exit 2 for malformed flags
    - Defaults: counterparty from `TTT_SHOP_ORIGIN`, 20000 and 100000 base units, 90 days; `--days` accepts only 7, 30 or 90 (anything else exits 2); flags `--counterparty`, `--max-per-payment`, `--max-per-day`, `--days`, `--relay`, `--owner`; integer base-unit conversion without floats; no interactive limit questions
    - Post the Binding_Offer then the Mandate_Offer, each with its own 32-byte Pairing_Code kept in memory only
    - Show the QR (lazy `qrcode`, text fallback), the one-line Connect_Payload and the Agent_Fingerprint
    - Poll each offer every 2 seconds with one 300-second deadline counted from the post time; verify the binding as `bind.ts` does, confirm via `--owner` or `y` within 60 seconds, write `binding.json` (same format, mode `0o600`), then accept the mandate with `acceptCredential`
    - Exit 0 only after both are stored; after a mandate failure keep `binding.json`, print the `ttt-pay mandate receive` retry message and exit 1
    - Add `CONNECT_MESSAGES` (English) in the Pay messages file; write no Pairing_Code, credential or key to output
    - Do not edit or import private helpers from `bind.ts` or `mandate-receive.ts`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.12, 2.13, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11, 5.1, 5.2, 5.3, 5.4, 12.2, 12.3, 12.4_

  - [x] 9.2 Register the command in `packages/pay/src/cli/dispatch.ts`
    - Add `connect: connectCommand` to `COMMANDS` and one line to `USAGE`
    - _Requirements: 1.1, 11.2_

  - [x] 9.3 Write property tests for input handling
    - Create `packages/pay/src/cli/connect.input.property.test.ts` with fake Fs, Clock and Network seams
    - **Property 1: Connect_Command fails closed before any network call**
    - **Property 2: Limits flags override defaults exactly**
    - **Property 3: USDC amount conversion is exact and round-trips**
    - **Validates: Requirements 1.1, 1.2, 1.3, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.12, 2.13**

  - [x] 9.4 Write property tests for the pairing run
    - Create `packages/pay/src/cli/connect.run.property.test.ts`
    - **Property 9: Only a verified, matching binding is ever stored**
    - **Property 10: Connect exits 0 iff both credentials are stored, otherwise leaves exactly the documented artifacts**
    - **Property 23: No secret ever appears in Connect's output** (Pay half, using the real random pairing-code generator)
    - **Validates: Requirements 1.8, 4.2, 4.3, 4.4, 4.10, 4.11, 5.1, 5.2, 5.3, 5.4, 12.3, 12.4, 12.5, 13.5, 13.6**

  - [x] 9.5 Write unit tests for the command
    - Create `packages/pay/src/cli/connect.test.ts` for defaults, QR-render fallback, confirmation prompt (`y`, other answer, timeout, no TTY), `--owner` mismatch, dispatch and exact retry and usage wording
    - _Requirements: 1.6, 1.7, 2.1, 2.10, 4.4, 4.5, 4.6, 5.1_

- [x] 10. Cross-package 90-day binding check
  - [x] 10.1 Write the binding lifetime integration test
    - Create `packages/pay/src/binding-lifetime.integration.test.ts` (Pay already depends on the Seal and reuses Guard exports) with fixed cases: one 90-day Binding_Credential is accepted by `verifyBinding`, the Guard `loadBinding`, the Pay intake context and the Gatekeeper binding check
    - If the Gatekeeper check cannot be imported from Pay without breaking the dependency rules, place the Gatekeeper case in `apps/gatekeeper/src` as its own small test
    - **Property 20 (integration half)**
    - **Validates: Requirements 10.6, 10.8**

- [x] 11. Verify the untouched files
  - Run `git diff --stat` and confirm no change to `packages/guard/src/agent-cli/bind.ts`, `packages/pay/src/cli/mandate-receive.ts`, `apps/wallet/src/flows/mandate-offer.ts`, `apps/wallet/src/flows/bind-agent.ts`, `packages/guard/src/wire/bind-payload.ts`, `packages/guard/src/wire/mandate-payload.ts` and anything under `apps/relay`
  - Run the full suites with `pnpm --filter @trick-or-trust/seal test -- --run` and the same for guard, pay, wallet, relay and gatekeeper, plus `pnpm -r typecheck`
  - Fix any regression in the new code only; never edit the protected files to make a test pass
  - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5_

- [x] 12. Document Kiro usage
  - Add a `one-qr-connect` section to `docs/kiro-usage.md`: the spec (requirements, design, tasks), the property-based tests and their property numbers, the byte-for-byte preservation rule and the Seal, Guard, Wallet and Pay packages it touched
  - _Requirements: 11.5_

- [x] 13. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional test sub-tasks and can be skipped for a faster MVP.
- Each task references the requirements it covers; each property test names the design property it checks.
- Properties 7, 11, 12, 20 and 23 are split across tasks by package, as noted in each task.
- Checkpoints ensure incremental validation.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1", "3.1", "8.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "3.2", "8.2"] },
    { "id": 3, "tasks": ["3.3", "3.4"] },
    { "id": 4, "tasks": ["4"] },
    { "id": 5, "tasks": ["5.1", "5.2"] },
    { "id": 6, "tasks": ["5.3"] },
    { "id": 7, "tasks": ["5.4", "5.5"] },
    { "id": 8, "tasks": ["5.6", "5.7", "5.8"] },
    { "id": 9, "tasks": ["6.1"] },
    { "id": 10, "tasks": ["6.2", "6.3"] },
    { "id": 11, "tasks": ["7"] },
    { "id": 12, "tasks": ["9.1"] },
    { "id": 13, "tasks": ["9.2", "9.3", "9.4", "9.5"] },
    { "id": 14, "tasks": ["10.1"] },
    { "id": 15, "tasks": ["11"] },
    { "id": 16, "tasks": ["12"] },
    { "id": 17, "tasks": ["13"] }
  ]
}
```

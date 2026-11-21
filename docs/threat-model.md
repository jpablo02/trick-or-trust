# Threat model

Scope of this file: the Wallet's protection of the Owner key. Other components add their own sections as they are documented.

## Wallet: Owner key protection modes

The Wallet picks a mode at setup by running a passkey assertion with a PRF evaluation. It decides by the assertion, not by the registration flag, because some authenticators report PRF support and then return no output.

| | PRF_Mode | Policy_Mode |
|---|---|---|
| Stored | Wrapped_Key (AES-GCM, PKCS#8), IV, public JWK | Non-extractable private `CryptoKey`, public JWK |
| Protection | The authenticator. The wrapping key comes from the passkey's PRF output, so without a fresh output from the authenticator the key cannot be unwrapped or used. | A local policy gate only. The Wallet requires a passkey assertion with user verification before it signs. |
| Script running in the Wallet origin | Cannot sign without the authenticator's PRF output. | Could use the stored key directly, bypassing the gate. |

### Policy_Mode is a local policy gate

In Policy_Mode the passkey check is a policy decision made by Wallet code, not a cryptographic protection of the key. The key is non-extractable, so it cannot be copied out, but code running in the Wallet origin (for example through an XSS flaw or a malicious dependency) could call it without the gate. The Wallet states this to the Owner on the identity, approval, binding, mandate and revocation screens (Requirement 2.11). Mitigations: a strict Content-Security-Policy, same-origin assets only, an allow-list of hosts for all network access, and exact-version dependencies.

### PRF_Mode protects the key with the authenticator

In PRF_Mode the private key is stored only as a Wrapped_Key. Each signature needs a passkey assertion with PRF, an HKDF-derived AES-GCM key, and `unwrapKey` into a non-extractable Unlocked_Key that is discarded after the signing steps. A wrong or missing PRF output makes the unwrap fail. A script in the Wallet origin cannot sign on its own. Trade-off: if PRF support is lost (new device, removed passkey), the key cannot be unlocked and the only remedy is to reset the Wallet and bind the agents again. There is no key recovery, which is a stated non-goal. The Wallet warns about this at setup and on the settings screen (Requirements 2.14, 2.15).

### Common to both modes

- Every signature needs one fresh, single-use grant that expires after 60 seconds and names the signing steps it allows.
- Signing failures are fail-closed: nothing is released or stored.
- Challenges are single-use and time-limited. Expired or already-used nonces never reach the gate.
- The Wallet makes no request to a host outside the configured allow-list.

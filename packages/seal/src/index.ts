// Public API of @trick-or-trust/seal. This is the only entry point.
// Internals (jws, sdjwt, guard, validate, precedence) are intentionally not exported.

// Types and failure model
export type {
  Instant,
  Seconds,
  Did,
  PublicJwk,
  PrivateJwk,
  Signer,
  SigningKey,
  Clock,
  NonceStore,
  RevocationList,
  SealContext,
  FailureReason,
  Failure,
  Success,
  Result,
  VerificationResult,
  MandateLimits,
  ActionMandateLimits,
  PaymentMandateLimits,
  ActionRequest,
  PaymentRequest,
  AnyActionRequest,
  Challenge,
  ChallengeResponse,
  CredentialKind,
  CredentialClaims,
  BindingClaims,
  MandateClaims,
  ChainSuccess,
  ChainResult,
} from './types.js';
export {
  FAILURE_REASONS,
  PAYMENT_ACTION,
  PAYMENT_NETWORK,
  PAYMENT_ASSET,
  MAX_PAYMENT_UNITS,
  SPEND_WINDOW_MS,
} from './types.js';

// Did_Jwk
export { isPublicJwk, jwkToDid, didToJwk } from './did.js';

// Owner fingerprint
export { ownerFingerprint } from './fingerprint.js';

// Revocation
export {
  emptyRevocationList,
  revoke,
  isRevoked,
  serializeRevocationList,
  parseRevocationList,
} from './revocation.js';

// Signed revocation list
export {
  REVOCATION_LIST_JWS_TYP,
  MAX_SIGNED_LIST_IDS,
  MAX_SIGNED_LIST_BYTES,
  signRevocationList,
  verifyRevocationList,
  acceptRevocationList,
} from './revocation-signed.js';
export type { SignedRevocationList, Acceptance } from './revocation-signed.js';

// Limits
export { authorize } from './limits.js';

// Payment limits (x402, testnet only)
export {
  isPaymentLimits,
  validateMandateLimits,
  canonicalOrigin,
  spentInWindow,
  checkDailyLimit,
  parseUsdc,
  formatUsdc,
} from './payment.js';
export type { SpendEntry } from './payment.js';

// Nonce store
export { InMemoryNonceStore } from './nonce-store.js';

// Person credentials
export {
  PERSON_VCT,
  issuePersonCredential,
  createPersonPresentation,
  verifyPersonPresentation,
} from './person.js';
export type { IssuePersonArgs, VerifyPersonArgs } from './person.js';

// Binding credentials
export { BINDING_VCT, MAX_BINDING_MS, issueBinding, verifyBinding } from './binding.js';
export type { IssueBindingArgs, VerifyBindingArgs } from './binding.js';

// Mandate credentials
export { MANDATE_VCT, issueMandate, verifyMandate } from './mandate.js';
export type { IssueMandateArgs, VerifyMandateArgs } from './mandate.js';

// Owner challenges
export {
  CHALLENGE_JWS_TYP,
  CHALLENGE_DECLINE_JWS_TYP,
  signChallengeDecline,
  verifyChallengeDecline,
  createChallenge,
  signChallenge,
  verifyChallengeResponse,
} from './challenge.js';

// Key-bound presentations
export { createPresentation, verifyPresentation } from './presentation.js';
export type { CreatePresentationArgs, VerifyPresentationArgs } from './presentation.js';

// OID4VCI proof JWT
export { signProofJwt } from './proof.js';
export type { SignProofArgs } from './proof.js';

// Chain verification
export { verifyChain, verifyChainParts } from './chain.js';
export type { VerifyChainArgs, ChainParts } from './chain.js';

// Gatekeeper purpose (ttt-pay/2)
export {
  GATEKEEPER_PURPOSE_PREFIX,
  GATEKEEPER_PURPOSE_REASONS,
  MAX_GATEKEEPER_ORIGIN_LENGTH,
  MAX_GATEKEEPER_PURPOSE_LENGTH,
  buildGatekeeperPurpose,
  parseGatekeeperPurpose,
} from './purpose-v2.js';
export type { GatekeeperPurpose, GatekeeperPurposeReason, GatekeeperPurposeResult } from './purpose-v2.js';

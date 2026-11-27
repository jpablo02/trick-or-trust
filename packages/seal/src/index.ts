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
export { verifyChain } from './chain.js';
export type { VerifyChainArgs } from './chain.js';

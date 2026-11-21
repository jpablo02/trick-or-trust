export { buildApprovalLink, parseApprovalLink } from './approval-link.js';
export type { ApprovalTarget, ApprovalLinkError, ApprovalLinkResult } from './approval-link.js';
export { encodeBindPayload, decodeBindPayload, MAX_BIND_PAYLOAD_LENGTH } from './bind-payload.js';
export type { BindPayload, BindPayloadError, BindPayloadResult } from './bind-payload.js';
export {
  isChallengeId,
  isOfferId,
  isPairingCode,
  isRelayOrigin,
  isPostChallengeBody,
  isPostResponseBody,
  isPostOfferBody,
  isPostCredentialBody,
} from './relay-shapes.js';
export type {
  ChallengeId,
  PostChallengeBody,
  PostResponseBody,
  PostOfferBody,
  PostCredentialBody,
} from './relay-shapes.js';

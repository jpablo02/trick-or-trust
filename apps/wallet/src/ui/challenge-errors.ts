import type { ChallengeError } from '../flows/challenge.js';
import type { RelayErrorCode } from '../flows/relay.js';
import { errors, guardUi } from './messages.js';

export function relayFailureMessage(code: RelayErrorCode | 'expired'): string {
  if (code === 'host_not_allowed') return guardUi.host_not_allowed;
  if (code === 'expired') return guardUi.expired;
  if (code === 'not_found') return guardUi.notFound;
  // server_error and every other failure: the approval did not arrive.
  return guardUi.approvalNotDelivered;
}

export function unlockMessage(reason: string): string {
  if (reason === 'timeout') return errors.unlock.timeout;
  if (reason === 'no_passkey') return errors.unlock.noPasskey;
  return errors.unlock.notApproved;
}

export function challengeErrorMessage(e: ChallengeError): string {
  switch (e.code) {
    case 'expired':
      return errors.challenge.expired;
    case 'already_decided':
      return errors.challenge.reused;
    case 'invalid_shape':
    case 'unknown_challenge':
      return errors.challenge.invalid;
    case 'unlock_denied':
      return unlockMessage(e.reason ?? '');
    default:
      return errors.challenge.failed;
  }
}

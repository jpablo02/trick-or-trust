import type { JSX } from 'react';
import type { PublishOutcome } from '../flows/publish-revocations.js';
import type { SyncOutcome } from '../flows/revocation-triggers.js';
import { errors, labels, text } from './messages.js';
import { ProgressButton } from './ProgressButton.js';

/**
 * What the Wallet knows about the published revocation list (gatekeeper Requirement 13.11).
 * `unknown`: nothing was checked yet. `retry` says how an explicit retry should send the list.
 */
export type PublishState =
  | { status: 'unknown' }
  | { status: 'none' }
  | { status: 'published' }
  | { status: 'not_published'; retry: 'stored' | 'sign' };

export function stateFromOutcome(outcome: PublishOutcome): PublishState {
  if (outcome.ok) return { status: 'published' };
  return { status: 'not_published', retry: outcome.version !== undefined ? 'stored' : 'sign' };
}

/** `listHasIds`: the local list holds at least one revoked id. */
export function stateFromSync(outcome: SyncOutcome, listHasIds: boolean): PublishState {
  switch (outcome.status) {
    case 'current':
      return { status: 'published' };
    case 'republished':
      return stateFromOutcome(outcome.outcome);
    case 'unreachable':
      return { status: 'not_published', retry: 'stored' };
    case 'nothing_stored':
      return listHasIds ? { status: 'not_published', retry: 'sign' } : { status: 'none' };
  }
}

interface Props {
  state: PublishState;
  /** The highest list version this Wallet signed, if any. */
  version: number | undefined;
  busy: boolean;
  /** Set when the last retry failed. */
  failed: boolean;
  onRetry: () => void;
}

export function PublishStatus({ state, version, busy, failed, onRetry }: Props): JSX.Element {
  return (
    <div data-testid="publish-status">
      <p data-testid="publish-version">
        {text.revocation.versionLabel}: {version === undefined ? text.revocation.versionNone : version}
      </p>
      {busy ? <p role="status">{text.revocation.publishSending}</p> : null}
      {!busy && state.status === 'published' ? <p role="status">{text.revocation.publishPublished}</p> : null}
      {!busy && state.status === 'none' ? <p role="status">{text.revocation.publishNone}</p> : null}
      {!busy && state.status === 'not_published' ? <p role="status">{text.revocation.publishPending}</p> : null}
      {failed && !busy ? <p role="alert">{errors.revocation.publishFailed}</p> : null}
      {state.status === 'not_published' ? (
        <ProgressButton label={labels.retryPublish} variant="secondary" busy={busy} onClick={onRetry} />
      ) : null}
    </div>
  );
}

import { useEffect, useState, type JSX } from 'react';
import { parseApprovalLink, type ApprovalTarget } from '@trick-or-trust/guard/wire';
import { useApp } from '../../app-context.js';
import { receiveChallenge, type PendingChallenge } from '../../flows/challenge.js';
import { fetchRelayChallenge, type RelayErrorCode } from '../../flows/relay.js';
import { challengeErrorMessage } from '../challenge-errors.js';
import { guardUi, text } from '../messages.js';
import { Challenges } from './Challenges.js';
import { GuardApproval } from './GuardApproval.js';
import { ScreenFrame } from './ScreenFrame.js';
import { Sheet } from './Sheet.js';

type View =
  | { state: 'loading' }
  | { state: 'ready'; challenge: PendingChallenge }
  | { state: 'expired' }
  | { state: 'error'; message: string };

/** Message for a failed Relay fetch. A malformed Challenge is shown as a rejection. */
export function relayFetchMessage(code: RelayErrorCode): string {
  switch (code) {
    case 'host_not_allowed':
      return guardUi.host_not_allowed;
    case 'unreachable':
      return guardUi.unreachable;
    case 'not_found':
      return guardUi.notFound;
    default:
      return guardUi.rejected;
  }
}

/** Whole seconds left, never negative. */
export function secondsLeft(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

function ApproveRequest({ target }: { target: ApprovalTarget }): JSX.Element {
  const { services } = useApp();
  const [view, setView] = useState<View>({ state: 'loading' });

  useEffect(() => {
    let live = true;
    setView({ state: 'loading' });
    void (async () => {
      const r = await fetchRelayChallenge(services.fetch, target.relay, target.id);
      if (!live) return;
      if (!r.ok) {
        setView({ state: 'error', message: relayFetchMessage(r.error.code) });
        return;
      }
      // An expired challenge is never registered, so it can never be signed.
      if (services.clock() >= r.value.expiresAt) {
        setView({ state: 'expired' });
        return;
      }
      const received = await receiveChallenge(r.value, services);
      if (!live) return;
      if (!received.ok) {
        setView(
          received.error.code === 'expired'
            ? { state: 'expired' }
            : { state: 'error', message: challengeErrorMessage(received.error) },
        );
        return;
      }
      setView({ state: 'ready', challenge: received.value });
    })();
    return () => {
      live = false;
    };
  }, [services, target.relay, target.id]);

  if (view.state === 'ready') {
    return (
      <GuardApproval
        key={view.challenge.nonce}
        challenge={view.challenge}
        relay={{ origin: target.relay, id: target.id }}
      />
    );
  }

  return (
    <ScreenFrame id="approve" title={text.challenge.title}>
      <Sheet>
        {view.state === 'loading' ? <p role="status">{text.progress.working}</p> : null}
        {view.state === 'error' ? (
          <p role="alert" data-testid="approve-error">
            {view.message}
          </p>
        ) : null}
        {view.state === 'expired' ? (
          <p role="alert" data-testid="approve-expired">
            {guardUi.expired}
          </p>
        ) : null}
      </Sheet>
    </ScreenFrame>
  );
}

/**
 * Opens an Approval_Link: fetches the Challenge from the Relay, lists it for approval and shows
 * purpose, audience and a live countdown (Requirements 17.1, 17.2, 17.5, 17.9).
 * A link with a bad id sends no request and leaves the approvals screen as it was.
 */
export function Approve(): JSX.Element {
  const parsed = parseApprovalLink(window.location.hash);
  if (parsed.ok) return <ApproveRequest key={`${parsed.value.relay}|${parsed.value.id}`} target={parsed.value} />;
  if (parsed.error === 'bad_relay') {
    // Relay origin not on any list: no request, tell the Owner (Requirement 17.2).
    return (
      <ScreenFrame id="approve" title={text.challenge.title}>
        <Sheet>
          <p role="alert" data-testid="approve-error">
            {guardUi.host_not_allowed}
          </p>
        </Sheet>
      </ScreenFrame>
    );
  }
  return <Challenges />;
}

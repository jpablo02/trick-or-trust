import { useEffect, useState, type JSX } from 'react';
import { parseApprovalLink, type ApprovalTarget } from '@trick-or-trust/guard/wire';
import { useApp } from '../../app-context.js';
import type { PendingChallenge } from '../../flows/challenge.js';
import { fetchRelayChallenge, type RelayErrorCode } from '../../flows/relay.js';
import { addIncomingChallenge } from '../challenge-inbox.js';
import { approvalsUi, guardUi, labels, text } from '../messages.js';
import { ProgressButton } from '../ProgressButton.js';
import { useRoute } from '../router.js';
import { Challenges, TICK_MS } from './Challenges.js';
import { ScreenFrame } from './ScreenFrame.js';

type View =
  | { state: 'loading' }
  | { state: 'ready'; challenge: PendingChallenge }
  | { state: 'expired' }
  | { state: 'error'; code: RelayErrorCode };

/** Message for a failed Relay fetch. A malformed Challenge is shown as a rejection. */
export function relayFetchMessage(code: RelayErrorCode): string {
  switch (code) {
    case 'host_not_allowed':
      return guardUi.host_not_allowed;
    case 'unreachable':
      return guardUi.unreachable;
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
  const [, navigate] = useRoute();
  const [view, setView] = useState<View>({ state: 'loading' });
  const [now, setNow] = useState(() => services.clock());

  useEffect(() => {
    let live = true;
    setView({ state: 'loading' });
    void fetchRelayChallenge(services.fetch, target.relay, target.id).then((r) => {
      if (!live) return;
      if (!r.ok) {
        setView({ state: 'error', code: r.error.code });
        return;
      }
      const at = services.clock();
      setNow(at);
      // An expired challenge is never listed, so it can never be signed (Requirement 17.5).
      if (at >= r.value.expiresAt) {
        setView({ state: 'expired' });
        return;
      }
      // The decision card (Challenges screen) signs and posts using the relay field (task 15.6).
      const added = addIncomingChallenge({
        challenge: r.value,
        relay: { origin: target.relay, id: target.id },
      });
      setView(added ? { state: 'ready', challenge: r.value } : { state: 'error', code: 'malformed' });
    });
    return () => {
      live = false;
    };
  }, [services, target.relay, target.id]);

  useEffect(() => {
    const id = setInterval(() => setNow(services.clock()), TICK_MS);
    return () => clearInterval(id);
  }, [services]);

  const expired = view.state === 'ready' && now >= view.challenge.expiresAt;

  return (
    <ScreenFrame id="approve" title={text.challenge.title}>
      {view.state === 'loading' ? <p role="status">{text.progress.working}</p> : null}
      {view.state === 'error' ? (
        <p role="alert" data-testid="approve-error">
          {relayFetchMessage(view.code)}
        </p>
      ) : null}
      {view.state === 'expired' || expired ? (
        <p role="alert" data-testid="approve-expired">
          {guardUi.expired}
        </p>
      ) : null}
      {view.state === 'ready' ? (
        <>
          <dl>
            <dt>{approvalsUi.audience}</dt>
            <dd data-testid="approve-audience">{view.challenge.audience}</dd>
            <dt>{approvalsUi.purpose}</dt>
            <dd data-testid="approve-purpose">{view.challenge.purpose}</dd>
            <dt>{approvalsUi.timeLeft}</dt>
            <dd data-testid="approve-countdown">
              {`${secondsLeft(view.challenge.expiresAt, now)} ${approvalsUi.seconds}`}
            </dd>
          </dl>
          {!expired ? (
            <div className="actions">
              <ProgressButton label={labels.nav.approvals} onClick={() => navigate('challenges')} />
            </div>
          ) : null}
        </>
      ) : null}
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
        <p role="alert" data-testid="approve-error">
          {guardUi.host_not_allowed}
        </p>
      </ScreenFrame>
    );
  }
  return <Challenges />;
}

import { useEffect, useRef, useState, type JSX } from 'react';
import { ownerFingerprint } from '@trick-or-trust/seal';
import { useApp } from '../../app-context.js';
import { approveChallenge, denyChallenge, expireChallenge, receiveChallenge } from '../../flows/challenge.js';
import type { ChallengeError } from '../../flows/challenge.js';
import { approveChallengeWithMandate, mandateFieldsFor } from '../../flows/mandate.js';
import { postRelayResponse } from '../../flows/relay.js';
import type { ChallengeResponse } from '@trick-or-trust/seal';
import type { MandateField, MandateFlowError } from '../../flows/mandate.js';
import type { ActivityEntry, UnlockMode } from '../../store/types.js';
import {
  removeIncomingChallenge,
  useIncomingChallenges,
  type IncomingChallenge,
} from '../challenge-inbox.js';
import { challengeErrorMessage, relayFailureMessage } from '../challenge-errors.js';
import { approvalsUi, errors, guardApproval, guardUi, labels, text } from '../messages.js';
import { Ghost } from '../Ghost.js';
import { PolicyNotice } from '../PolicyNotice.js';
import { ProgressButton } from '../ProgressButton.js';
import { reviewHash } from '../review-target.js';
import { GhostSpeech } from '../SpeechBubble.js';
import { TimeBar } from '../TimeBar.js';
import { useFlow, type FlowOutcome } from '../useFlow.js';
import { notifyRequestApproved } from '../../pocket/usePocket.js';
import {
  MandateFields,
  NO_CONFIRMATIONS,
  prefillValues,
  toMandateInput,
  VALUE_KEY,
  type FieldConfirmations,
  type MandateFormValues,
} from './MandateForm.js';
import { summarizeRequest } from '../recent-request.js';
import { shortFingerprint } from './home-tiles.js';
import { ScreenFrame } from './ScreenFrame.js';

/** The countdown refreshes four times a second, so it changes at least once per second. */
export const TICK_MS = 250;

type Decision = 'approved' | 'denied' | 'expired';

type Delivery = 'idle' | 'sending' | 'delivered' | 'failed';

function mandateErrorMessage(e: MandateFlowError): string {
  switch (e.code) {
    case 'invalid_form':
      return errors.mandate.invalidLimits;
    case 'seal_rejected':
      return `${errors.mandate.failed} ${e.reason}`;
    case 'not_saved':
      return errors.mandate.failed;
    case 'not_confirmed':
      return errors.mandate.invalidLimits;
    default:
      return challengeErrorMessage(e as ChallengeError);
  }
}

const fail = (reason: string): FlowOutcome => ({ ok: false, reason });

function remainingSeconds(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

/** "4 min left" while a minute or more remains, otherwise "45 sec left". Never negative. */
function timeLeftLabel(expiresAt: number, now: number): string {
  const ms = Math.max(0, expiresAt - now);
  if (ms < 60_000) return approvalsUi.timeLeftSeconds(String(Math.ceil(ms / 1000)));
  return approvalsUi.timeLeftMinutes(String(Math.floor(ms / 60_000)));
}

/** "just now", "5 min ago", "2 h ago" or "3 d ago" for a recent decision. */
function agoLabel(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return approvalsUi.agoJustNow;
  if (minutes < 60) return approvalsUi.agoMinutes(String(minutes));
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return approvalsUi.agoHours(String(hours));
  return approvalsUi.agoDays(String(Math.floor(hours / 24)));
}

/** "One", "Two", "Three", or the number itself, for the bubble line. */
function countWord(n: number): string {
  return ['', 'One', 'Two', 'Three'][n] ?? String(n);
}

function DecisionCard({
  item,
  now,
  onClose,
  first = false,
}: {
  item: IncomingChallenge;
  now: number;
  onClose: (nonce: string) => void;
  /** The first card of the list gets the orange border. */
  first?: boolean;
}): JSX.Element {
  const { services } = useApp();
  const { challenge, agentDid } = item;
  const requestsMandate = item.mandate !== undefined && agentDid !== undefined;
  // The lifetime of the request is counted from when its card mounts, as on the approval sheet.
  const [mountedAt] = useState(() => services.clock());

  const [decision, setDecision] = useState<Decision | undefined>(undefined);
  const [response, setResponse] = useState<string | undefined>(undefined);
  const [values, setValues] = useState<MandateFormValues>(() => prefillValues(item.mandate));
  const [confirmations, setConfirmations] = useState<FieldConfirmations>(NO_CONFIRMATIONS);
  const [unboundConfirmed, setUnboundConfirmed] = useState(false);
  const [invalid, setInvalid] = useState<readonly MandateField[]>([]);
  const [unbound, setUnbound] = useState<boolean | undefined>(undefined);
  const [delivery, setDelivery] = useState<Delivery>('idle');
  const [deliveryError, setDeliveryError] = useState<string | undefined>(undefined);
  const signed = useRef<ChallengeResponse | undefined>(undefined);
  const sending = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [agentFingerprint, setAgentFingerprint] = useState<string | undefined>(undefined);

  const expired = now >= challenge.expiresAt;

  // The agent's short fingerprint. A request from an agent shows the agent's DID; a Relay request shows its
  // audience, which is the agent's DID too. A value that is not a DID gives the "unknown" text.
  useEffect(() => {
    let live = true;
    void ownerFingerprint(item.agentDid ?? challenge.audience).then(
      (r) => {
        if (live) setAgentFingerprint(r.ok ? shortFingerprint(r.value) : undefined);
      },
      () => {
        if (live) setAgentFingerprint(undefined);
      },
    );
    return () => {
      live = false;
    };
  }, [item.agentDid, challenge.audience]);

  useEffect(() => {
    if (!requestsMandate) return undefined;
    let live = true;
    services.store.listBindings().then(
      (list) => {
        if (live) setUnbound(!list.some((b) => b.agentDid === agentDid));
      },
      () => {
        // Fail closed: if the bindings cannot be read, treat the agent as unbound.
        if (live) setUnbound(true);
      },
    );
    return () => {
      live = false;
    };
  }, [services, requestsMandate, agentDid]);

  /** Posts the already signed response. Retries resend the same response; nothing is signed again. */
  const deliver = async (): Promise<void> => {
    const relay = item.relay;
    const res = signed.current;
    if (relay === undefined || res === undefined || sending.current) return;
    if (services.clock() >= challenge.expiresAt) {
      setDelivery('failed');
      setDeliveryError(relayFailureMessage('expired'));
      return;
    }
    sending.current = true;
    setDelivery('sending');
    setDeliveryError(undefined);
    const r = await postRelayResponse(services.fetch, relay.origin, relay.id, res);
    sending.current = false;
    if (r.ok) {
      setDelivery('delivered');
    } else {
      setDelivery('failed');
      setDeliveryError(relayFailureMessage(r.error.code));
    }
  };

  const flow = useFlow(async (): Promise<FlowOutcome> => {
    setInvalid([]);
    if (requestsMandate && agentDid !== undefined) {
      const r = await approveChallengeWithMandate(
        {
          challenge,
          agentDid,
          limits: toMandateInput(values),
          confirmations: { ...confirmations, unboundAgent: unboundConfirmed },
        },
        services,
      );
      if (r.ok) {
        signed.current = r.value.response;
        setResponse(JSON.stringify(r.value.response));
        setDecision('approved');
        notifyRequestApproved();
        void deliver();
        return { ok: true };
      }
      if (r.error.code === 'invalid_form') setInvalid(r.error.fields);
      if (r.error.code === 'expired') setDecision('expired');
      return fail(mandateErrorMessage(r.error));
    }
    const r = await approveChallenge(challenge, services);
    if (r.ok) {
      signed.current = r.value.response;
      setResponse(JSON.stringify(r.value.response));
      setDecision('approved');
      notifyRequestApproved();
      void deliver();
      return { ok: true };
    }
    if (r.error.code === 'expired') setDecision('expired');
    return fail(challengeErrorMessage(r.error));
  });

  // At expiry the challenge is marked expired and Approve is disabled (Requirement 11.7).
  const expiredHandled = useRef(false);
  useEffect(() => {
    if (!expired || decision !== undefined || flow.running || expiredHandled.current) return;
    expiredHandled.current = true;
    void expireChallenge(challenge, services).then(() => setDecision((d) => d ?? 'expired'));
  }, [expired, decision, flow.running, challenge, services]);

  const allConfirmed = allFieldsConfirmed(confirmations, values.action) && (unbound === false || unboundConfirmed);
  const needsConfirm = requestsMandate && !allConfirmed;
  const approveDisabled = expired || decision !== undefined || needsConfirm;

  const deny = (): void => {
    void denyChallenge(challenge, services).then((result) => {
      setDecision('denied');
      if (result.decline === undefined) return;
      signed.current = result.decline;
      void deliver();
    });
  };

  /** Opens the approval request. A request without an approval link is already on this screen, so focus moves to it. */
  const openRequest = (): void => {
    if (item.relay === undefined) {
      headingRef.current?.focus();
      return;
    }
    window.location.hash = reviewHash(item);
  };

  const title = `${approvalsUi.audience}: ${challenge.audience}`;
  const tag = requestsMandate ? text.requests.paymentTag : item.action !== undefined ? text.requests.commandTag : undefined;
  const cardClass = ['card-v2', 'request-card', first ? 'request-card--first' : ''].filter((c) => c !== '').join(' ');
  return (
    <article
      id={`request-${challenge.nonce}`}
      tabIndex={-1}
      data-testid="challenge-card"
      aria-label={title}
      className={cardClass}
    >
      {tag !== undefined ? <p className="request-tag">{tag}</p> : null}
      <div className="request-card-head">
        <p className="request-card-agent" data-testid="request-agent">
          {text.agents.agentWord} <span className="fingerprint">{agentFingerprint ?? text.agents.unknownFingerprint}</span>
        </p>
        {expired ? null : (
          <span className="pill pill-muted" data-testid="request-time-left">
            {timeLeftLabel(challenge.expiresAt, now)}
          </span>
        )}
      </div>
      {expired || decision !== undefined ? null : (
        <TimeBar remainingMs={challenge.expiresAt - now} totalMs={challenge.expiresAt - mountedAt} />
      )}
      {requestsMandate && decision === undefined ? (
        <p className="request-amount">
          <span className="request-amount-value">{values.maxPerPayment.trim() === '' ? '0' : values.maxPerPayment.trim()}</span>{' '}
          <span className="request-amount-unit">USDC</span>{' '}
          <span className="request-amount-label">{text.requests.perPayment}</span>
        </p>
      ) : null}
      <h2 ref={headingRef} tabIndex={-1}>
        {text.challenge.title}
      </h2>
      <dl>
        <dt>{approvalsUi.audience}</dt>
        <dd data-testid="challenge-audience">{challenge.audience}</dd>
        <dt>{approvalsUi.purpose}</dt>
        <dd data-testid="challenge-purpose">{challenge.purpose}</dd>
        <dt>{text.challenge.action}</dt>
        <dd data-testid="challenge-action">{item.action ?? approvalsUi.noAction}</dd>
        <dt>{approvalsUi.timeLeft}</dt>
        <dd data-testid="challenge-countdown">
          {`${remainingSeconds(challenge.expiresAt, now)} ${approvalsUi.seconds}`}
        </dd>
      </dl>
      {expired ? <p role="status">{approvalsUi.expiredNote}</p> : null}

      {requestsMandate && decision === undefined ? (
        <MandateFields
          idPrefix={`m-${challenge.nonce}`}
          values={values}
          onChange={(field, value) => {
            setValues((v) => ({ ...v, [VALUE_KEY[field]]: value }));
            // A changed value needs a fresh confirmation.
            setConfirmations((c) => ({ ...c, [field]: false }));
            setInvalid((list) => list.filter((f) => f !== field));
          }}
          confirmations={confirmations}
          onConfirm={(field, checked) => setConfirmations((c) => ({ ...c, [field]: checked }))}
          invalid={invalid}
          unbound={unbound}
          unboundConfirmed={unboundConfirmed}
          onUnboundConfirm={setUnboundConfirmed}
          disabled={flow.running}
        />
      ) : null}

      {flow.status.state === 'running' && flow.status.progress ? <p role="status">{flow.status.progress}</p> : null}
      {flow.status.state === 'running' ? (
        <p role="status">{requestsMandate ? text.mandate.signing : text.challenge.signing}</p>
      ) : null}
      {flow.status.state === 'failed' && decision === undefined ? (
        <p role="alert" data-testid="challenge-error">
          {flow.status.reason}
        </p>
      ) : null}
      {decision === 'approved' ? (
        <div role="status">
          <p>{requestsMandate ? text.mandate.done : text.challenge.approved}</p>
          {response !== undefined ? (
            <>
              <details data-testid="challenge-technical">
                <summary>{guardApproval.technicalDetails}</summary>
                <p>{approvalsUi.responseLabel}</p>
                <code data-testid="challenge-response" style={{ overflowWrap: 'anywhere' }}>
                  {response}
                </code>
              </details>
            </>
          ) : null}
        </div>
      ) : null}
      {decision === 'approved' && item.relay !== undefined ? (
        <div role="status" data-testid="relay-delivery">
          {delivery === 'sending' ? <p>{text.challenge.signing}</p> : null}
          {delivery === 'delivered' ? <p>{guardUi.approvalDelivered}</p> : null}
          {delivery === 'failed' ? <p role="alert">{deliveryError}</p> : null}
          {delivery === 'failed' && !expired ? (
            <ProgressButton
              label={labels.retry}
              variant="secondary"
              className="card-button"
              onClick={() => void deliver()}
            />
          ) : null}
        </div>
      ) : null}
      {decision === 'denied' ? <p role="status">{text.challenge.denied}</p> : null}
      {decision === 'denied' && item.relay !== undefined && delivery !== 'idle' ? (
        <div role="status" data-testid="relay-delivery">
          {delivery === 'sending' ? <p>{text.challenge.denying}</p> : null}
          {delivery === 'delivered' ? <p>{text.challenge.denyDelivered}</p> : null}
          {delivery === 'failed' ? <p role="alert">{deliveryError}</p> : null}
          {delivery === 'failed' && !expired ? (
            <ProgressButton
              label={labels.retry}
              variant="secondary"
              className="card-button"
              onClick={() => void deliver()}
            />
          ) : null}
        </div>
      ) : null}
      {decision === 'expired' ? <p role="alert">{errors.challenge.expired}</p> : null}

      <div className="actions">
        <button type="button" className="btn-video-primary card-button" onClick={openRequest}>
          {labels.openRequest}
        </button>
        <ProgressButton
          label={labels.approve}
          busy={flow.running}
          disabled={approveDisabled}
          className="card-button"
          onClick={flow.start}
        />
        <ProgressButton
          label={labels.deny}
          variant="secondary"
          disabled={flow.running || decision !== undefined}
          className="card-button button-danger-outline"
          onClick={deny}
        />
        {flow.running ? (
          <ProgressButton label={labels.cancel} variant="secondary" className="card-button" onClick={flow.cancel} />
        ) : null}
        {decision !== undefined ? (
          <ProgressButton
            label={labels.close}
            variant="secondary"
            className="card-button"
            onClick={() => onClose(challenge.nonce)}
          />
        ) : null}
      </div>
    </article>
  );
}

function allFieldsConfirmed(c: FieldConfirmations, action: string): boolean {
  return mandateFieldsFor(action).every((f) => c[f]);
}

/** Pending challenges with a live countdown, and Approve and Deny (Requirements 11.1 to 11.3, 11.7, 12.1, 12.2, 12.9). */
export function Challenges(): JSX.Element {
  const { services } = useApp();
  const incoming = useIncomingChallenges();
  const [mode, setMode] = useState<UnlockMode | undefined>(undefined);
  const [now, setNow] = useState(() => services.clock());
  const [ready, setReady] = useState<ReadonlySet<string>>(new Set());
  const [rejected, setRejected] = useState<readonly string[]>([]);
  const received = useRef(new Set<string>());

  useEffect(() => {
    let live = true;
    Promise.all([services.store.getPasskey(), services.store.getOwner()]).then(
      ([passkey, owner]) => {
        if (live) setMode(passkey?.mode ?? owner?.mode);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [services]);

  useEffect(() => {
    const id = setInterval(() => setNow(services.clock()), TICK_MS);
    return () => clearInterval(id);
  }, [services]);

  // Each new challenge is validated and recorded as pending before it is shown (Requirements 11.1, 11.9, 11.10).
  useEffect(() => {
    for (const item of incoming) {
      const nonce = item.challenge.nonce;
      if (received.current.has(nonce)) continue;
      received.current.add(nonce);
      void receiveChallenge(item.challenge, services).then((r) => {
        if (r.ok) {
          setReady((s) => new Set(s).add(nonce));
        } else {
          setRejected((l) => [...l, challengeErrorMessage(r.error)]);
          removeIncomingChallenge(nonce);
        }
      });
    }
  }, [incoming, services]);

  const shown = incoming.filter((i) => ready.has(i.challenge.nonce));
  const shownKey = shown.map((i) => i.challenge.nonce).join('|');

  // The most recent decisions from the activity log, for the empty state. Reloaded when the list changes.
  const [recent, setRecent] = useState<readonly ActivityEntry[]>([]);
  useEffect(() => {
    let live = true;
    services.store.listActivity().then(
      (list) => {
        if (live) setRecent([...list].sort((a, b) => b.at - a.at).slice(0, 3));
      },
      () => {
        if (live) setRecent([]);
      },
    );
    return () => {
      live = false;
    };
  }, [services, shownKey]);

  // Requests that were already waiting when the screen opened are not announced. A request that arrives
  // while it is open shows the banner, which opens it.
  const [baseline] = useState(() => new Set(incoming.map((i) => i.challenge.nonce)));
  const announced = useRef(new Set<string>());
  const [arrived, setArrived] = useState<string | undefined>(undefined);
  useEffect(() => {
    const nonces = shownKey === '' ? [] : shownKey.split('|');
    const fresh = nonces.filter((n) => !baseline.has(n) && !announced.current.has(n));
    for (const n of fresh) announced.current.add(n);
    if (fresh.length > 0) setArrived(fresh[fresh.length - 1]);
    setArrived((current) => (current !== undefined && !nonces.includes(current) ? undefined : current));
  }, [shownKey, baseline]);

  const openArrived = (): void => {
    if (arrived === undefined) return;
    setArrived(undefined);
    const card = document.getElementById(`request-${arrived}`);
    card?.scrollIntoView?.({ block: 'center' });
    card?.focus();
  };

  const count = shown.length;
  const bubble = count === 1 ? text.requests.bubbleOne : approvalsUi.bubbleFor(countWord(count));

  return (
    <ScreenFrame id="challenges" title={text.requests.title}>
      {arrived !== undefined ? (
        <div className="requests-banner" data-testid="requests-banner">
          <Ghost state="waiting" size="small" />
          <button type="button" className="speech-bubble speech-bubble--waiting requests-banner-open" onClick={openArrived}>
            {text.requests.newBubble}
          </button>
        </div>
      ) : null}
      <p>{text.requests.subtitle}</p>
      {count > 0 ? (
        <p className="pill pill-positive requests-count" data-testid="requests-count">
          {approvalsUi.pillCount(String(count))}
        </p>
      ) : null}
      {mode === 'policy' ? <PolicyNotice /> : null}
      {rejected.map((m, i) => (
        <p key={i} role="alert">
          {m}
        </p>
      ))}
      {count > 0 ? <GhostSpeech state="waiting" size="small" bubble={bubble} /> : null}
      {count === 0 ? (
        <section className="requests-empty" data-testid="requests-empty">
          <GhostSpeech state="idle" bubble={text.requests.allClear} />
          <h2>{text.requests.emptyTitle}</h2>
          <p>{text.requests.emptyBody}</p>
          <div className="card-v2 requests-what">
            <h3 className="section-label">{text.requests.whatTitle}</h3>
            <ul>
              <li>{text.requests.whatPayments}</li>
              <li>{text.requests.whatCommands}</li>
              <li>{text.requests.whatShops}</li>
            </ul>
          </div>
          {recent.length > 0 ? (
            <div className="card-v2 requests-recent">
              <h3 className="section-label">{text.requests.recentTitle}</h3>
              <ul>
                {recent.map((entry, i) => (
                  <li key={i} className={entry.kind === 'approved' ? 'requests-recent--approved' : 'requests-recent--denied'}>
                    <span className="requests-recent-mark" aria-hidden="true">
                      {entry.kind === 'approved' ? '\u2713' : '\u2715'}
                    </span>
                    <span className="requests-recent-text">{recentLine(entry)}</span>
                    <span className="requests-recent-time">{agoLabel(entry.at, now)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}
      {shown.map((item, index) => (
        <DecisionCard
          key={item.challenge.nonce}
          item={item}
          now={now}
          onClose={removeIncomingChallenge}
          first={index === 0}
        />
      ))}
    </ScreenFrame>
  );
}

function recentLabel(kind: ActivityEntry['kind']): string {
  if (kind === 'approved') return text.requests.recentApproved;
  if (kind === 'denied') return text.requests.recentDenied;
  return text.requests.recentExpired;
}

/**
 * "Denied 0.03 USDC · library.pablodrum.xyz" for a payment request. When the stored purpose cannot be read,
 * only the label, so the raw challenge text never reaches the screen.
 */
function recentLine(entry: ActivityEntry): string {
  const label = recentLabel(entry.kind);
  const summary = summarizeRequest(entry.purpose);
  return summary === undefined ? label : approvalsUi.recentLine(label, summary.amount, summary.shop);
}

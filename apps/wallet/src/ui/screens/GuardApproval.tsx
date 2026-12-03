import { useEffect, useRef, useState, type JSX } from 'react';
import { ownerFingerprint, type ChallengeResponse, type Did } from '@trick-or-trust/seal';
import { displayPurpose, inspectPurpose } from '@trick-or-trust/guard/wire';
import { useApp } from '../../app-context.js';
import { approveChallenge, denyChallenge, expireChallenge } from '../../flows/challenge.js';
import type { PendingChallenge } from '../../flows/challenge.js';
import { postRelayResponse } from '../../flows/relay.js';
import { canApprove, canDeny, deliveryView, needsAcknowledgement } from '../approval-gate.js';
import { notifyRequestApproved } from '../../pocket/usePocket.js';
import { challengeErrorMessage, relayFailureMessage } from '../challenge-errors.js';
import { removeIncomingChallenge } from '../challenge-inbox.js';
import { pickBubbleLine, type RandomSource } from '../ghost-bubble.js';
import { approvalsUi, errors, guardApproval, guardUi, labels, paymentUi, text } from '../messages.js';
import { ProgressButton } from '../ProgressButton.js';
import { useRoute } from '../router.js';
import { Ghost, type GhostState, SealStamp, Shield } from '../Ghost.js';
import { TimeBar } from '../TimeBar.js';
import { TICK_MS } from './Challenges.js';
import { PaymentSummary, isTestnetPayment, parseSummaryPurpose } from './PaymentSummary.js';
import { Sheet } from './Sheet.js';

type Decision = 'approved' | 'denied';

/** What the screen shows once a decision exists. */
type After =
  | { kind: 'sending' }
  | { kind: 'final'; message: string }
  | { kind: 'retryable'; message: string }
  | { kind: 'terminal'; message: string };

const secondsRemaining = (expiresAt: number, now: number): number =>
  Math.max(0, Math.ceil((expiresAt - now) / 1000));

/** The seal shows the first two groups of an Owner fingerprint, for example C616-3C8C. */
const sealGroups = (fingerprint: string): string => fingerprint.split('-').slice(0, 2).join('-');

/**
 * The Ghost state for the approval sheet, in this order. The approved state needs the delivered
 * response, so a decision alone never gives it. A terminal delivery failure, or expiry with no
 * decision, gives the expired state. Everything else that is still open gives waiting.
 */
function approvalGhostState(
  decision: Decision | undefined,
  afterKind: After['kind'] | undefined,
  expired: boolean,
): GhostState {
  if (decision === 'approved' && afterKind === 'final') return 'approved';
  if (decision === 'denied') return 'denied';
  if (afterKind === 'terminal' || (expired && decision === undefined)) return 'expired';
  return 'waiting';
}

export interface GuardApprovalProps {
  challenge: PendingChallenge;
  relay: { origin: string; id: string };
  /** Random source for the speech bubble line. Defaults to Math.random. Called only when a decision is reached. */
  random?: RandomSource;
}

/**
 * The approval screen for one Challenge. Mount it with `key={nonce}` so the checkbox and all
 * state start fresh for each Challenge. The signed response is never rendered.
 */
export function GuardApproval({ challenge, relay, random }: GuardApprovalProps): JSX.Element {
  const { services } = useApp();
  const [, navigate] = useRoute();

  const [now, setNow] = useState(() => services.clock());
  // The start of the lifetime the owner sees. A Challenge has no issue time, so the mount time is used.
  const [mountedAt] = useState(() => services.clock());
  const [fingerprint, setFingerprint] = useState<string | undefined>(undefined);
  const [fingerprintDone, setFingerprintDone] = useState(false);
  // The Owner's fingerprint for the seal. Undefined when the Owner cannot be loaded, so no seal shows.
  const [sealFingerprint, setSealFingerprint] = useState<string | undefined>(undefined);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [decision, setDecision] = useState<Decision | undefined>(undefined);
  const [after, setAfter] = useState<After | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  // The speech bubble line. It is picked once, when the decision outcome is reached, and kept in state.
  const [bubble, setBubble] = useState<string | undefined>(undefined);

  const signed = useRef<ChallengeResponse | undefined>(undefined);
  const decisionRef = useRef<Decision | undefined>(undefined);
  const flowRunning = useRef(false);
  const sending = useRef(false);
  const finalRef = useRef<HTMLDivElement | null>(null);

  const inspection = inspectPurpose(challenge.purpose);
  // A payment purpose is shown from its parsed facts only; any other text keeps the plain view.
  const payment = parseSummaryPurpose(challenge.purpose);
  const needsAck = needsAcknowledgement(inspection);
  const expired = now >= challenge.expiresAt;
  const decided = decision !== undefined;
  const audienceKnown = fingerprint !== undefined;

  useEffect(() => {
    let live = true;
    void ownerFingerprint(challenge.audience).then(
      (r) => {
        if (!live) return;
        setFingerprint(r.ok ? r.value : undefined);
        setFingerprintDone(true);
      },
      () => {
        if (live) setFingerprintDone(true);
      },
    );
    return () => {
      live = false;
    };
  }, [challenge.audience]);

  // Loads the Owner the same way the Identity screen does. Any failure leaves no seal (fail closed).
  useEffect(() => {
    let live = true;
    const loadSealFingerprint = async (): Promise<void> => {
      const owner = await services.store.getOwner();
      const fp = owner === undefined ? undefined : await ownerFingerprint(owner.did as Did).catch(() => undefined);
      if (live) setSealFingerprint(fp !== undefined && fp.ok ? sealGroups(fp.value) : undefined);
    };
    void loadSealFingerprint().catch(() => {
      if (live) setSealFingerprint(undefined);
    });
    return () => {
      live = false;
    };
  }, [services]);

  // The countdown runs until a decision or the end of the Challenge.
  useEffect(() => {
    if (decided) return undefined;
    const id = setInterval(() => setNow(services.clock()), TICK_MS);
    return () => clearInterval(id);
  }, [services, decided]);

  // At expiry the Challenge is marked expired in the store, once.
  const expiredHandled = useRef(false);
  useEffect(() => {
    if (!expired || decided || busy || expiredHandled.current) return;
    expiredHandled.current = true;
    void expireChallenge(challenge, services);
  }, [expired, decided, busy, challenge, services]);

  // A transient failure after expiry can no longer be retried (Requirement 4.7).
  const retryExpired = after?.kind === 'retryable' && expired;
  const afterKind = retryExpired ? 'terminal' : after?.kind;
  const showFinal = afterKind === 'final' || afterKind === 'terminal' || (expired && !decided && !busy);
  const finalMessage =
    retryExpired
      ? guardUi.expired
      : after !== undefined && (after.kind === 'final' || after.kind === 'terminal')
        ? after.message
        : guardUi.expired;
  useEffect(() => {
    if (showFinal) finalRef.current?.focus();
  }, [showFinal]);

  /** Posts the already signed response. Retry resends the same response; nothing is signed again. */
  const deliver = async (): Promise<void> => {
    const res = signed.current;
    const kind = decisionRef.current;
    if (res === undefined || kind === undefined || sending.current) return;
    sending.current = true;
    setAfter({ kind: 'sending' });
    const r = await postRelayResponse(services.fetch, relay.origin, relay.id, res);
    sending.current = false;
    if (r.ok) {
      // Delivered: an approval gets its line here. A denial already got its line when the Owner denied.
      if (kind === 'approved') setBubble(pickBubbleLine('delivered', random ?? Math.random));
      setAfter({
        kind: 'final',
        message: kind === 'approved' ? guardApproval.approvedFinal : guardApproval.declinedFinal,
      });
      return;
    }
    const view = deliveryView(r.error.code, services.clock(), challenge.expiresAt);
    switch (view.kind) {
      case 'retryable':
        setAfter({ kind: 'retryable', message: relayFailureMessage(r.error.code) });
        break;
      case 'expired':
        setAfter({ kind: 'terminal', message: guardUi.expired });
        break;
      case 'not_found':
        setAfter({ kind: 'terminal', message: guardUi.notFound });
        break;
      default:
        setAfter({ kind: 'terminal', message: relayFailureMessage(r.error.code) });
    }
  };

  const startApprove = async (): Promise<void> => {
    if (flowRunning.current) return;
    flowRunning.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const r = await approveChallenge(challenge, services);
      if (!r.ok) {
        if (r.error.code === 'expired') setNow(services.clock());
        setError(challengeErrorMessage(r.error));
        return;
      }
      signed.current = r.value.response;
      decisionRef.current = 'approved';
      setDecision('approved');
      notifyRequestApproved();
      void deliver();
    } catch {
      setError(errors.challenge.failed);
    } finally {
      flowRunning.current = false;
      setBusy(false);
    }
  };

  const startDeny = async (): Promise<void> => {
    if (flowRunning.current) return;
    flowRunning.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const result = await denyChallenge(challenge, services);
      if (result.recorded === 'failed') {
        setError(errors.challenge.failed);
        return;
      }
      if (result.recorded === 'not_pending') {
        setError(errors.challenge.reused);
        return;
      }
      decisionRef.current = 'denied';
      setDecision('denied');
      setBubble(pickBubbleLine('denied', random ?? Math.random));
      if (result.decline === undefined) {
        setAfter({ kind: 'final', message: guardApproval.declinedNotTold });
        return;
      }
      signed.current = result.decline;
      void deliver();
    } catch {
      setError(errors.challenge.failed);
    } finally {
      flowRunning.current = false;
      setBusy(false);
    }
  };

  const close = (): void => {
    removeIncomingChallenge(challenge.nonce);
    navigate('identity');
  };

  const gate = {
    inspection,
    acknowledged,
    audienceKnown,
    expired,
    decided,
    busy,
    paymentAllowed: payment === undefined || isTestnetPayment(payment),
  };
  const approveEnabled = canApprove(gate);
  const denyEnabled = canDeny(gate);
  const ackHintId = 'approve-ack-hint';
  const denyLineId = 'deny-passkey-line';
  const live = !decided && !expired;

  // Delivered means the approved response was accepted. The Seal_Stamp and the approved Ghost follow it.
  const delivered = decision === 'approved' && afterKind === 'final';
  const ghostState = approvalGhostState(decision, afterKind, expired);
  const remainingMs = challenge.expiresAt - now;
  const totalMs = challenge.expiresAt - mountedAt;

  return (
    <section data-testid="screen-approve" aria-labelledby="screen-approve-title">
      <Sheet
        adornments={
          <>
            <div className="sheet-ghost">
              <Ghost state={ghostState} size="small" lantern={inspection.hiddenFound} />
              {bubble === undefined ? null : (
                <p className="ghost-bubble" aria-hidden="true">
                  {bubble}
                </p>
              )}
            </div>
            {decision === 'denied' ? (
              <div className="sheet-shield">
                <Shield />
              </div>
            ) : null}
          </>
        }
        sheetClassName={delivered ? 'sheet--ghost sheet--thud' : 'sheet--ghost'}
      >
      <h1 id="screen-approve-title" className="sheet-title">
        {payment === undefined ? guardApproval.heading : paymentUi.approvalHeading}
      </h1>
      <div className="sheet-meta">
        <div className="sheet-from">
          <p className="info-label">{guardApproval.from}</p>
          <p className="info-value" data-testid="approve-from">
            {fingerprintDone ? (
              <>
                {`${guardApproval.yourAgent} · `}
                {fingerprint !== undefined ? (
                  <span className="fingerprint">{fingerprint}</span>
                ) : (
                  guardApproval.unknownFingerprint
                )}
              </>
            ) : (
              guardApproval.yourAgent
            )}
          </p>
        </div>
        {live ? (
          <p className="time-left">
            {approvalsUi.timeLeft}:{' '}
            <span className="time-left-value" data-testid="approve-countdown">
              {`${secondsRemaining(challenge.expiresAt, now)} ${approvalsUi.seconds}`}
            </span>
          </p>
        ) : null}
      </div>
      {decided ? null : <TimeBar remainingMs={remainingMs} totalMs={totalMs} />}
      <details className="agent-details">
        <summary>{guardApproval.details}</summary>
        <code data-testid="approve-audience" className="audience-code mono">
          {challenge.audience}
        </code>
      </details>

      {inspection.shortened ? (
        <p role="alert" data-testid="approve-warn-long">
          {guardApproval.warnLong}
        </p>
      ) : null}
      {inspection.hiddenFound ? (
        <p role="alert" data-testid="approve-warn-hidden">
          {guardApproval.warnHidden}
        </p>
      ) : null}
      {inspection.redactedFound ? (
        <p role="alert" data-testid="approve-warn-redacted">
          {guardApproval.warnRedacted}
        </p>
      ) : null}
      {payment === undefined ? (
        <div className="card-v2 mono">
          <pre
            className={inspection.hiddenFound ? 'purpose-text purpose-sweep' : 'purpose-text'}
            data-testid="approve-purpose"
          >
            {displayPurpose(challenge.purpose)}
          </pre>
        </div>
      ) : (
        <PaymentSummary purpose={payment} />
      )}

      {needsAck && live ? (
        <>
          <label className="ack-row">
            <input
              type="checkbox"
              checked={acknowledged}
              disabled={busy}
              onChange={(e) => setAcknowledged(e.currentTarget.checked)}
            />
            <span>{guardApproval.ackLabel}</span>
          </label>
          <p id={ackHintId}>{guardApproval.ackHint}</p>
        </>
      ) : null}

      {error !== undefined && !decided ? (
        <p role="alert" data-testid="approve-error">
          {error}
        </p>
      ) : null}
      {busy && !decided ? <p role="status">{text.challenge.signing}</p> : null}

      {live ? (
        <div className="sheet-actions">
          {audienceKnown ? (
            <ProgressButton
              label={labels.approve}
              busy={busy}
              disabled={!approveEnabled}
              describedBy={needsAck ? ackHintId : undefined}
              onClick={() => void startApprove()}
            />
          ) : null}
          <ProgressButton
            label={labels.deny}
            variant="secondary"
            disabled={!denyEnabled}
            describedBy={denyLineId}
            onClick={() => void startDeny()}
          />
        </div>
      ) : null}
      {live ? (
        <p id={denyLineId} className="sheet-note">
          {guardApproval.denyPasskeyLine}
        </p>
      ) : null}

      {after?.kind === 'sending' ? <p role="status">{guardApproval.sending}</p> : null}
      {after?.kind === 'retryable' && !retryExpired ? (
        <>
          <p role="alert" data-testid="relay-delivery">
            {after.message}
          </p>
          <div className="sheet-actions">
            <ProgressButton label={labels.retry} variant="secondary" onClick={() => void deliver()} />
            <ProgressButton label={labels.close} variant="secondary" onClick={close} />
          </div>
        </>
      ) : null}
      {delivered && sealFingerprint !== undefined ? (
        <div className="seal-slot">
          <SealStamp fingerprint={sealFingerprint} />
        </div>
      ) : null}
      {showFinal ? (
        <>
          <div role="status" tabIndex={-1} ref={finalRef} data-testid="approve-final">
            {finalMessage}
          </div>
          <div className="sheet-actions">
            <ProgressButton label={labels.close} variant="secondary" onClick={close} />
          </div>
        </>
      ) : null}
      </Sheet>
    </section>
  );
}

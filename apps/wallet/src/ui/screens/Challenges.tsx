import { useEffect, useRef, useState, type JSX } from 'react';
import { useApp } from '../../app-context.js';
import { approveChallenge, denyChallenge, expireChallenge, receiveChallenge } from '../../flows/challenge.js';
import type { ChallengeError } from '../../flows/challenge.js';
import { approveChallengeWithMandate } from '../../flows/mandate.js';
import { postRelayResponse, type RelayErrorCode } from '../../flows/relay.js';
import type { ChallengeResponse } from '@trick-or-trust/seal';
import type { MandateField, MandateFlowError } from '../../flows/mandate.js';
import type { UnlockMode } from '../../store/types.js';
import {
  removeIncomingChallenge,
  useIncomingChallenges,
  type IncomingChallenge,
} from '../challenge-inbox.js';
import { approvalsUi, errors, guardUi, labels, text } from '../messages.js';
import { PolicyNotice } from '../PolicyNotice.js';
import { ProgressButton } from '../ProgressButton.js';
import { useFlow, type FlowOutcome } from '../useFlow.js';
import {
  MandateFields,
  NO_CONFIRMATIONS,
  prefillValues,
  toMandateInput,
  type FieldConfirmations,
  type MandateFormValues,
} from './MandateForm.js';
import { ScreenFrame } from './ScreenFrame.js';

/** The countdown refreshes four times a second, so it changes at least once per second. */
export const TICK_MS = 250;

type Decision = 'approved' | 'denied' | 'expired';

type Delivery = 'idle' | 'sending' | 'delivered' | 'failed';

function relayFailureMessage(code: RelayErrorCode | 'expired'): string {
  if (code === 'host_not_allowed') return guardUi.host_not_allowed;
  if (code === 'expired') return guardUi.expired;
  return guardUi.approvalNotDelivered;
}

function unlockMessage(reason: string): string {
  if (reason === 'timeout') return errors.unlock.timeout;
  if (reason === 'no_passkey') return errors.unlock.noPasskey;
  return errors.unlock.notApproved;
}

function challengeErrorMessage(e: ChallengeError): string {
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

function DecisionCard({
  item,
  now,
  onClose,
}: {
  item: IncomingChallenge;
  now: number;
  onClose: (nonce: string) => void;
}): JSX.Element {
  const { services } = useApp();
  const { challenge, agentDid } = item;
  const requestsMandate = item.mandate !== undefined && agentDid !== undefined;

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

  const expired = now >= challenge.expiresAt;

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

  const allConfirmed = allFieldsConfirmed(confirmations) && (unbound === false || unboundConfirmed);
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

  const title = `${approvalsUi.audience}: ${challenge.audience}`;
  return (
    <article data-testid="challenge-card" aria-label={title}>
      <h2>{text.challenge.title}</h2>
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
            const key = field === 'maxDurationMinutes' ? 'maxDuration' : field;
            setValues((v) => ({ ...v, [key]: value }));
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
              <p>{approvalsUi.responseLabel}</p>
              <code data-testid="challenge-response" style={{ overflowWrap: 'anywhere' }}>
                {response}
              </code>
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
            <ProgressButton label={labels.retry} variant="secondary" onClick={() => void deliver()} />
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
            <ProgressButton label={labels.retry} variant="secondary" onClick={() => void deliver()} />
          ) : null}
        </div>
      ) : null}
      {decision === 'expired' ? <p role="alert">{errors.challenge.expired}</p> : null}

      <div className="actions">
        <ProgressButton
          label={labels.approve}
          busy={flow.running}
          disabled={approveDisabled}
          onClick={flow.start}
        />
        <ProgressButton
          label={labels.deny}
          variant="secondary"
          disabled={flow.running || decision !== undefined}
          onClick={deny}
        />
        {flow.running ? <ProgressButton label={labels.cancel} variant="secondary" onClick={flow.cancel} /> : null}
        {decision !== undefined ? (
          <ProgressButton label={labels.close} variant="secondary" onClick={() => onClose(challenge.nonce)} />
        ) : null}
      </div>
    </article>
  );
}

function allFieldsConfirmed(c: FieldConfirmations): boolean {
  return c.action && c.counterparty && c.maxDurationMinutes && c.notBefore && c.notAfter;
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

  return (
    <ScreenFrame id="challenges" title={text.challenge.title}>
      {mode === 'policy' ? <PolicyNotice /> : null}
      <p>{text.challenge.intro}</p>
      {rejected.map((m, i) => (
        <p key={i} role="alert">
          {m}
        </p>
      ))}
      {shown.length === 0 ? <p>{approvalsUi.empty}</p> : null}
      {shown.map((item) => (
        <DecisionCard key={item.challenge.nonce} item={item} now={now} onClose={removeIncomingChallenge} />
      ))}
    </ScreenFrame>
  );
}

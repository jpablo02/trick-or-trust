import { useEffect, useState, type JSX } from 'react';
import { PAYMENT_ACTION, formatUsdc, ownerFingerprint, type Did } from '@trick-or-trust/seal';
import { decodeConnectPayload } from '@trick-or-trust/guard/wire';
import { useApp } from '../../app-context.js';
import { hasUnexpiredPerson } from '../../flows/bind-agent.js';
import {
  deliverConnect,
  prepareConnectOffer,
  proposedLimitsFrom,
  retryConnectMandate,
  validateConnectForm,
} from '../../flows/connect.js';
import { CONNECT_DAYS, isConnectDays } from '../../flows/connect.js';
import {
  browserNotificationPort,
  browserPushPort,
  subscribeAndSend,
  turnOnAlerts,
  type AlertPermission,
  type NotificationPort,
  type PushPort,
} from '../../flows/connect-push.js';
import type { ConnectField, ConnectOffer, DeliverConnectError, RetryConnectError } from '../../flows/connect.js';
import type { MandateField, PaymentMandateForm } from '../../flows/mandate.js';
import { publishDepsFrom } from '../../flows/revocation-triggers.js';
import { approvalsUi, bindScreen, connectUi, guardUi, labels, paymentUi, text } from '../messages.js';
import { clearPendingConnect, peekPendingConnect } from '../pending-connect.js';
import { ProgressButton } from '../ProgressButton.js';
import { routeHash } from '../router.js';
import { GhostSpeech } from '../SpeechBubble.js';
import { useFlow, type FlowOutcome } from '../useFlow.js';
import { shortFingerprint } from './home-tiles.js';
import { ScreenFrame } from './ScreenFrame.js';
import { Sheet } from './Sheet.js';
import { VALUE_KEY, amountForms, toMandateInput } from './MandateForm.js';
import type { MandateFormValues } from './MandateForm.js';

/** Browser ports for alerts, injectable for tests. */
export interface AlertPorts {
  notification: NotificationPort;
  push: PushPort;
}

const DAY_MS = 86_400_000;
const NO_AMOUNT = '–';

/** The validity the Owner sees, as a whole number of days (NaN when the text is not one). */
function parseDays(value: string): number {
  return /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
}

const FIELD_NAME: Record<ConnectField, string> = {
  validity: connectUi.validity,
  action: approvalsUi.mandateAction,
  counterparty: paymentUi.originLabel,
  maxDurationMinutes: approvalsUi.mandateDuration,
  notBefore: approvalsUi.mandateNotBefore,
  notAfter: approvalsUi.mandateNotAfter,
  maxAmountPerPayment: paymentUi.maxPerPayment,
  maxAmountPerDay: paymentUi.maxPerDay,
  payerAddress: paymentUi.payerLabel,
};

/** Names of the invalid limits; `validity` alone when the days are not 7, 30 or 90. */
function invalidNames(limits: PaymentMandateForm, daysText: string, now: number): string[] {
  const result = validateConnectForm(limits, now, parseDays(daysText));
  return result.ok ? [] : result.error.fields.map((f) => FIELD_NAME[f]);
}

const amountOrEmpty = (units: number): string => formatUsdc(units);

/** The calendar day of a stored time, in UTC, as YYYY-MM-DD. */
const dayOf = (ms: number): string => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : NO_AMOUNT);

function draftFrom(limits: PaymentMandateForm): MandateFormValues {
  return {
    action: PAYMENT_ACTION,
    counterparty: limits.counterparty,
    maxDuration: '',
    notBefore: '',
    notAfter: '',
    maxPerPayment: amountOrEmpty(limits.maxAmountPerPayment),
    maxPerDay: amountOrEmpty(limits.maxAmountPerDay),
    payerAddress: limits.payerAddress,
  };
}

function deliverErrorMessage(error: DeliverConnectError | RetryConnectError): string {
  switch (error.code) {
    case 'host_not_allowed':
      return paymentUi.hostNotAllowed;
    case 'no_person':
      return connectUi.needPerson;
    case 'no_owner':
      return guardUi.noOwnerKey;
    case 'own_key':
      return bindScreen.ownKey;
    case 'invalid_form':
      return paymentUi.invalidLimits;
    case 'unlock_denied':
      return guardUi.unlock_denied;
    case 'binding_not_signed':
      return error.cause.code === 'no_owner' ? guardUi.noOwnerKey : guardUi.bindingNotSigned;
    case 'binding_rejected':
      return error.status === 404 || error.status === 409 ? connectUi.qrExpired : guardUi.bindingRejected;
    case 'binding_unreachable':
      return guardUi.bindingUnreachable;
    case 'mandate_offer_gone':
      return connectUi.offerGone;
    case 'mandate_rejected':
      return paymentUi.rejected;
    case 'mandate_unreachable':
      return paymentUi.unreachable;
    case 'mandate_not_saved':
      return paymentUi.notSaved;
    default:
      return paymentUi.notSigned;
  }
}

type View =
  | { kind: 'checking' }
  | { kind: 'blocked'; message: string }
  | { kind: 'ready'; offer: ConnectOffer; fingerprint: string };

/**
 * The one-QR Connect screen: who is knocking, the proposed limits, the "Share my name" switch and one button.
 * The payload is untrusted: everything is checked on mount and again by the flows before anything is signed.
 */
export function Connect({ payload, alerts }: { payload?: string; alerts?: AlertPorts }): JSX.Element {
  const { services } = useApp();
  const [ports] = useState<AlertPorts>(() => alerts ?? { notification: browserNotificationPort(), push: browserPushPort() });
  const [permission, setPermission] = useState<AlertPermission>(() => ports.notification.current());
  const [initial] = useState<string | undefined>(() => payload ?? peekPendingConnect());
  const [view, setView] = useState<View>({ kind: 'checking' });
  const [limits, setLimits] = useState<PaymentMandateForm | undefined>(undefined);
  const [daysText, setDaysText] = useState('');
  const [share, setShare] = useState(true);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<MandateFormValues | undefined>(undefined);
  const [draftDays, setDraftDays] = useState('');
  const [draftInvalid, setDraftInvalid] = useState<string[]>([]);
  const [partial, setPartial] = useState(false);
  const [done, setDone] = useState<string | undefined>(undefined);
  /** The Owner pressed "All set" on the Last check screen. Only the screen changes; nothing is sent. */
  const [confirmed, setConfirmed] = useState(false);
  const [ownerFp, setOwnerFp] = useState<string | undefined>(undefined);

  // The Owner's own fingerprint, from the local store, for the Last check comparison.
  useEffect(() => {
    if (done === undefined) return undefined;
    let live = true;
    void services.store
      .getOwner()
      .then(async (owner) => {
        if (owner === undefined) return;
        const fp = await ownerFingerprint(owner.did as Did);
        if (live && fp.ok) setOwnerFp(fp.value);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [services, done]);

  useEffect(() => {
    let live = true;
    const show = (next: View): void => {
      if (live) setView(next);
    };
    (async () => {
      const raw = (initial ?? '').trim();
      const decoded = decodeConnectPayload(raw);
      if (!decoded.ok) return show({ kind: 'blocked', message: guardUi.qrNotValid });
      const owner = await services.store.getOwner();
      const hosts = new Set(await services.store.getHosts());
      const hasPerson = await hasUnexpiredPerson(services.store, services.clock);
      const now = services.clock();
      const prepared = prepareConnectOffer(raw, hosts, owner?.did as Did | undefined, hasPerson, now);
      let offer: ConnectOffer;
      if (prepared.ok) {
        offer = prepared.value;
      } else if (prepared.error === 'invalid_limits') {
        // The host, own-key and person checks already passed. The Owner fixes the limits in the form.
        const p = decoded.value;
        offer = {
          agentDid: p.did as Did,
          relayOrigin: p.relay,
          bindingOfferId: p.bindingId,
          mandateOfferId: p.mandateId,
          payerAddress: p.payer,
          proposedLimits: proposedLimitsFrom(p, now),
          ...(p.pushId !== undefined && p.vapidKey !== undefined && p.pushSecret !== undefined
            ? { push: { id: p.pushId, vapidKey: p.vapidKey, secret: p.pushSecret } }
            : {}),
        };
      } else {
        const message =
          prepared.error === 'host_not_allowed'
            ? paymentUi.hostNotAllowed
            : prepared.error === 'no_owner'
              ? guardUi.noOwnerKey
              : prepared.error === 'own_key'
                ? bindScreen.ownKey
                : prepared.error === 'no_person'
                  ? connectUi.needPerson
                  : guardUi.qrNotValid;
        return show({ kind: 'blocked', message });
      }
      const fp = await ownerFingerprint(offer.agentDid);
      if (!fp.ok) return show({ kind: 'blocked', message: guardUi.qrNotValid });
      if (!live) return;
      setLimits(offer.proposedLimits);
      setDaysText(decoded.value.days);
      show({ kind: 'ready', offer, fingerprint: fp.value });
    })()
      .catch(() => show({ kind: 'blocked', message: guardUi.qrNotValid }))
      .finally(() => clearPendingConnect());
    return () => {
      live = false;
    };
  }, [services, initial]);

  const deps = (validityDays: number) => {
    const publish = publishDepsFrom(services);
    return {
      gate: services.gate,
      ledger: services.ledger,
      store: services.store,
      clock: services.clock,
      fetch: services.fetch,
      sharePerson: share,
      validityDays,
      ...(publish !== undefined ? { publish } : {}),
    };
  };

  const maxPerDayText = (l: PaymentMandateForm): string => {
    const t = formatUsdc(l.maxAmountPerDay);
    return t === '' ? NO_AMOUNT : `${t} USDC`;
  };

  const connectFlow = useFlow(async (): Promise<FlowOutcome> => {
    if (view.kind !== 'ready' || limits === undefined) return { ok: false, reason: guardUi.qrNotValid };
    const result = await deliverConnect(view.offer, limits, deps(parseDays(daysText)));
    if (result.ok || result.bindingDelivered) {
      // Alerts are a bonus: nothing here may change the connect outcome.
      try {
        await subscribeAndSend(view.offer, { ...ports, fetch: services.fetch });
      } catch {
        /* ignored */
      }
    }
    if (!result.ok) {
      if (result.bindingDelivered) setPartial(true);
      return { ok: false, reason: deliverErrorMessage(result.error) };
    }
    setDone(connectUi.connectedSuccess(view.fingerprint, maxPerDayText(limits)));
    return { ok: true };
  });

  const retryFlow = useFlow(async (): Promise<FlowOutcome> => {
    if (view.kind !== 'ready' || limits === undefined) return { ok: false, reason: guardUi.qrNotValid };
    const hostSet = new Set(await services.store.getHosts());
    const result = await retryConnectMandate(view.offer, limits, {
      ...deps(parseDays(daysText)),
      hosts: () => hostSet,
    });
    if (!result.ok) return { ok: false, reason: deliverErrorMessage(result.error) };
    setPartial(false);
    setDone(connectUi.connectedSuccess(view.fingerprint, maxPerDayText(limits)));
    return { ok: true };
  });

  const running = connectFlow.running || retryFlow.running;
  const invalid = limits === undefined ? [] : invalidNames(limits, daysText, services.clock());
  const canConnect = view.kind === 'ready' && limits !== undefined && invalid.length === 0 && !editing && !running;

  const startEdit = (): void => {
    if (limits === undefined) return;
    setDraft(draftFrom(limits));
    setDraftDays(daysText);
    setDraftInvalid([]);
    setEditing(true);
  };

  const saveEdit = (): void => {
    if (draft === undefined) return;
    const next = toMandateInput(draft);
    if (!('maxAmountPerPayment' in next)) return;
    const now = services.clock();
    const names = invalidNames(next, draftDays, now);
    if (names.length > 0) {
      setDraftInvalid(names);
      return;
    }
    // The dates are derived, never typed: the flow derives them again from one clock reading at signing time.
    const days = parseDays(draftDays);
    setLimits({ ...next, notBefore: now, notAfter: now + days * DAY_MS });
    setDaysText(String(days));
    setEditing(false);
  };

  const setField = (field: MandateField, value: string): void => {
    setDraft((d) => (d === undefined ? d : { ...d, [VALUE_KEY[field]]: value }));
  };

  const failure =
    done !== undefined || partial
      ? undefined
      : connectFlow.status.state === 'failed'
        ? connectFlow.status.reason
        : undefined;
  const retryFailure = retryFlow.status.state === 'failed' ? retryFlow.status.reason : undefined;
  const bindingDays = parseDays(daysText);

  /** Ask: the offer. Check: sent, waiting for the Owner's look at the PC. Connected: the Owner pressed All set. */
  const stage = done === undefined ? 'ask' : confirmed ? 'connected' : 'check';
  const title =
    stage === 'check' ? connectUi.lastCheckTitle : stage === 'connected' ? connectUi.connectedTitle : connectUi.whosKnocking;

  return (
    <ScreenFrame id="connect" title={title} className={stage === 'connected' ? 'connect-screen connect-screen--connected' : 'connect-screen'}>
      {view.kind === 'checking' ? <p role="status">{text.progress.working}</p> : null}

      {view.kind === 'blocked' ? (
        <>
          <p role="alert" data-testid="connect-blocked">
            {view.message}
          </p>
          <ProgressButton label={connectUi.connectButton(NO_AMOUNT)} disabled />
        </>
      ) : null}

      {view.kind === 'ready' && limits !== undefined && done === undefined ? (
        <div className="connect-stack">
          <div className="card-v2 card-positive connect-fingerprint-card">
            <p className="connect-label">{bindScreen.agentFingerprint}</p>
            <p data-testid="connect-fingerprint" className="fingerprint-display">
              <code>{view.fingerprint}</code>
            </p>
          </div>

          {!partial ? (
            <section aria-labelledby="connect-limits-title" data-testid="connect-limits" className="card-v2">
              <div className="connect-card-head">
                <h2 id="connect-limits-title">{connectUi.spendingLimits}</h2>
                {!editing ? (
                  <ProgressButton label={connectUi.edit} variant="secondary" disabled={running} onClick={startEdit} />
                ) : null}
              </div>
              {!editing ? (
                <>
                  <dl className="connect-limits-grid">
                    <dt>{paymentUi.originLabel}</dt>
                    <dd data-testid="connect-counterparty">{limits.counterparty}</dd>
                    <dt>{paymentUi.maxPerPayment}</dt>
                    <dd data-testid="connect-max-payment">
                      {formatUsdc(limits.maxAmountPerPayment) === '' ? NO_AMOUNT : `${formatUsdc(limits.maxAmountPerPayment)} USDC`}
                    </dd>
                    <dt>{paymentUi.maxPerDay}</dt>
                    <dd data-testid="connect-max-day">{maxPerDayText(limits)}</dd>
                    <dt>{connectUi.validity}</dt>
                    <dd data-testid="connect-days">{connectUi.days(daysText)}</dd>
                  </dl>
                  <p className="connect-label">{paymentUi.testOnly}</p>
                </>
              ) : draft !== undefined ? (
                <Sheet>
                <form
                  data-testid="connect-form"
                  className="sheet-stack"
                  onSubmit={(e) => {
                    e.preventDefault();
                    saveEdit();
                  }}
                >
                  <div className="field">
                    <label htmlFor="connect-counterparty">{paymentUi.originLabel}</label>
                    <input
                      id="connect-counterparty"
                      name="counterparty"
                      type="text"
                      value={draft.counterparty}
                      onChange={(e) => setField('counterparty', e.target.value)}
                    />
                  </div>
                  {(['maxAmountPerPayment', 'maxAmountPerDay'] as const).map((field) => {
                    const forms = amountForms(draft[VALUE_KEY[field]]);
                    return (
                      <div key={field} className="field">
                        <label htmlFor={`connect-${field}`}>{FIELD_NAME[field]}</label>
                        <input
                          id={`connect-${field}`}
                          name={field}
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          value={draft[VALUE_KEY[field]]}
                          onChange={(e) => setField(field, e.target.value)}
                        />
                        <p>{paymentUi.amountHelp}</p>
                        {forms !== undefined ? <p>{forms}</p> : null}
                      </div>
                    );
                  })}
                  <div role="group" aria-labelledby="connect-validity-label" className="field" data-testid="connect-validity">
                    <span id="connect-validity-label">{connectUi.validityChoices}</span>
                    {CONNECT_DAYS.map((n) => (
                      <button
                        key={n}
                        type="button"
                        className="btn-video-secondary"
                        aria-pressed={parseDays(draftDays) === n}
                        data-testid={`connect-validity-${n}`}
                        onClick={() => setDraftDays(String(n))}
                      >
                        {connectUi.days(String(n))}
                      </button>
                    ))}
                  </div>
                  <p>{paymentUi.payerHelp}</p>
                  <p>
                    <code className="fingerprint-display">{draft.payerAddress}</code>
                  </p>
                  {draftInvalid.length > 0 ? (
                    <p role="alert" data-testid="connect-form-invalid">
                      {connectUi.invalidFields(draftInvalid.join(', '))}
                    </p>
                  ) : null}
                  <ProgressButton type="submit" label={connectUi.saveLimits} />
                  <ProgressButton label={labels.cancel} variant="secondary" onClick={() => setEditing(false)} />
                </form>
                </Sheet>
              ) : null}
              {invalid.length > 0 && !editing ? (
                <p role="alert" data-testid="connect-invalid">
                  {connectUi.invalidFields(invalid.join(', '))}
                </p>
              ) : null}
            </section>
          ) : null}

          {!partial ? (
            <>
              <label data-testid="connect-share" className="card-v2 connect-share">
                <span className="connect-share-text">{connectUi.shareName}</span>
                <input
                  type="checkbox"
                  role="switch"
                  className="connect-switch"
                  checked={share}
                  disabled={running}
                  onChange={(e) => setShare(e.target.checked)}
                />
              </label>
              {connectFlow.status.state === 'running' ? <p role="status">{connectUi.connecting}</p> : null}
              {view.offer.push !== undefined && permission !== 'granted' ? (
                <>
                  <p className="connect-label">{connectUi.alertsHelp}</p>
                  <ProgressButton
                    label={connectUi.turnOnAlerts}
                    variant="secondary"
                    disabled={running}
                    onClick={() => {
                      void turnOnAlerts(ports).then(setPermission);
                    }}
                  />
                </>
              ) : null}
              <ProgressButton
                label={connectUi.connectButton(maxPerDayText(limits))}
                busy={connectFlow.running}
                disabled={!canConnect || !isConnectDays(bindingDays)}
                onClick={connectFlow.start}
              />
            </>
          ) : (
            <section data-testid="connect-partial">
              <p role="alert">{connectUi.connectedLimitsMissing}</p>
              {retryFlow.status.state === 'running' ? <p role="status">{connectUi.connecting}</p> : null}
              <ProgressButton label={connectUi.tryAgain} busy={retryFlow.running} onClick={retryFlow.start} />
              {retryFailure !== undefined ? <p role="alert">{retryFailure}</p> : null}
            </section>
          )}
        </div>
      ) : null}

      {done !== undefined && !confirmed ? (
        <div className="connect-check">
          <p role="status" data-testid="connect-done">
            {done}
          </p>
          <GhostSpeech state="waiting" bubble={connectUi.lastCheckBubble} />
          <ol className="card-v2 connect-steps">
            <li className="connect-step connect-step--done">
              <span className="connect-step-mark" aria-hidden="true">
                {'\u2713'}
              </span>
              <span>{connectUi.stepSent}</span>
            </li>
            <li className="connect-step connect-step--active">
              <span className="connect-step-mark connect-ring" aria-hidden="true" />
              <div className="connect-step-body">
                <p>{connectUi.stepCompare}</p>
                <div className="connect-compare-box">
                  <p className="connect-compare-label">{connectUi.ownerFingerprint}</p>
                  <p className="connect-compare-value" data-testid="connect-owner-fingerprint">
                    <code>{ownerFp ?? NO_AMOUNT}</code>
                  </p>
                </div>
                <p className="connect-label">{connectUi.compareHelp}</p>
              </div>
            </li>
            <li className="connect-step connect-step--pending">
              <span className="connect-step-mark" aria-hidden="true" />
              <div className="connect-step-body">
                <p>{connectUi.stepConnected}</p>
                <p className="connect-label">{connectUi.stepConnectedHelp}</p>
              </div>
            </li>
          </ol>
          <p className="connect-label">{connectUi.whyStep}</p>
          <ProgressButton label={connectUi.allSet} className="card-button" onClick={() => setConfirmed(true)} />
          <p className="connect-label connect-confirmed-line">{connectUi.confirmedLine}</p>
        </div>
      ) : null}

      {done !== undefined && confirmed && view.kind === 'ready' && limits !== undefined ? (
        <div className="connect-connected">
          <GhostSpeech state="approved" bubble={connectUi.connectedBubble} />
          <section className="card-v2 card-positive connect-summary" data-testid="connect-summary">
            <dl className="connect-summary-grid">
              <dt>{connectUi.summaryAgent}</dt>
              <dd data-testid="summary-agent">{shortFingerprint(view.fingerprint)}</dd>
              <dt>{connectUi.summaryPerPayment}</dt>
              <dd data-testid="summary-per-payment">{`${formatUsdc(limits.maxAmountPerPayment)} USDC`}</dd>
              <dt>{connectUi.summaryPerDay}</dt>
              <dd data-testid="summary-per-day">{maxPerDayText(limits)}</dd>
              <dt>{connectUi.summaryShop}</dt>
              <dd data-testid="summary-shop">{limits.counterparty}</dd>
              <dt>{connectUi.summaryUntil}</dt>
              <dd data-testid="summary-until">{dayOf(limits.notAfter)}</dd>
            </dl>
          </section>
          <p>{connectUi.summaryLimitsNote}</p>
          <ProgressButton
            label={connectUi.goHome}
            className="card-button"
            onClick={() => {
              window.location.hash = routeHash('identity');
            }}
          />
          <a className="connect-see-agents" href={routeHash('agents')}>
            {connectUi.seeAgents}
          </a>
        </div>
      ) : null}

      {failure !== undefined ? <p role="alert">{failure}</p> : null}
    </ScreenFrame>
  );
}

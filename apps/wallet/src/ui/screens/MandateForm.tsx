import { useEffect, useState, type JSX } from 'react';
import { PAYMENT_ACTION, PAYMENT_ASSET, PAYMENT_NETWORK, canonicalOrigin, formatUsdc, parseUsdc } from '@trick-or-trust/seal';
import { useApp } from '../../app-context.js';
import { deliverMandate, findSharablePerson, prepareMandateOffer } from '../../flows/mandate-offer.js';
import type { DeliveryNotice } from '../../flows/mandate-offer.js';
import { firstListDue, publishDepsFrom, publishOnFirstMandate } from '../../flows/revocation-triggers.js';
import type { DeliverMandateError, MandateOffer as MandateOfferData, MandateOfferError } from '../../flows/mandate-offer.js';
import { isPaymentAction, mandateFieldsFor } from '../../flows/mandate.js';
import type { MandateField, MandateForm as MandateFormInput } from '../../flows/mandate.js';
import type { StoredMandate } from '../../store/types.js';
import type { MandatePrefill } from '../challenge-inbox.js';
import { approvalsUi, explanations, guardUi, labels, paymentUi, text } from '../messages.js';
import { ProgressButton } from '../ProgressButton.js';
import { clearPendingMandate, peekPendingMandate } from '../pending-mandate.js';
import { useFlow, type FlowOutcome } from '../useFlow.js';
import { ScreenFrame } from './ScreenFrame.js';
/** What the Owner sees and edits. Dates use the `datetime-local` format; amounts are USDC text like `0.05`. */
export interface MandateFormValues {
  action: string;
  counterparty: string;
  maxDuration: string;
  notBefore: string;
  notAfter: string;
  maxPerPayment: string;
  maxPerDay: string;
  payerAddress: string;
}
/** The action fields. A payment mandate shows `mandateFieldsFor(PAYMENT_ACTION)` instead. */
export const MANDATE_FIELDS: readonly MandateField[] = mandateFieldsFor('');
export type FieldConfirmations = Record<MandateField, boolean>;
export const NO_CONFIRMATIONS: FieldConfirmations = {
  action: false,
  counterparty: false,
  maxDurationMinutes: false,
  notBefore: false,
  notAfter: false,
  maxAmountPerPayment: false,
  maxAmountPerDay: false,
  payerAddress: false,
};
const pad = (n: number): string => String(n).padStart(2, '0');
/** Epoch ms to the local `YYYY-MM-DDTHH:mm` text of a datetime-local input. */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** Local datetime-local text to epoch ms. Empty or invalid text gives NaN, which the flow rejects. */
export function fromLocalInput(s: string): number {
  return s === '' ? Number.NaN : new Date(s).getTime();
}
/** Fills each value the challenge provides and leaves the others empty (Requirement 12.1). */
export function prefillValues(p: MandatePrefill | undefined, payerAddress = ''): MandateFormValues {
  return {
    action: p?.action ?? '',
    counterparty: p?.counterparty ?? '',
    maxDuration: p?.maxDurationMinutes === undefined ? '' : String(p.maxDurationMinutes),
    notBefore: p?.notBefore === undefined ? '' : toLocalInput(p.notBefore),
    notAfter: p?.notAfter === undefined ? '' : toLocalInput(p.notAfter),
    maxPerPayment: '',
    maxPerDay: '',
    payerAddress,
  };
}
/** The empty payment form with the payer from the offer (Requirement 14.5). */
export function paymentValues(payerAddress: string): MandateFormValues {
  return { ...prefillValues(undefined, payerAddress), action: PAYMENT_ACTION };
}
/**
 * Values to the flow input. A payment mandate gets only payment fields (never `maxDurationMinutes`),
 * the counterparty as its canonical origin, and each amount converted by `parseUsdc` (NaN when invalid).
 */
export function toMandateInput(v: MandateFormValues): MandateFormInput {
  if (isPaymentAction(v.action)) {
    const origin = canonicalOrigin(v.counterparty.trim());
    return {
      action: PAYMENT_ACTION,
      counterparty: origin.ok ? origin.value : v.counterparty,
      maxAmountPerPayment: parseUsdc(v.maxPerPayment.trim()) ?? Number.NaN,
      maxAmountPerDay: parseUsdc(v.maxPerDay.trim()) ?? Number.NaN,
      payerAddress: v.payerAddress.trim(),
      notBefore: fromLocalInput(v.notBefore),
      notAfter: fromLocalInput(v.notAfter),
    };
  }
  return {
    action: v.action,
    counterparty: v.counterparty,
    maxDurationMinutes: v.maxDuration === '' ? Number.NaN : Number(v.maxDuration),
    notBefore: fromLocalInput(v.notBefore),
    notAfter: fromLocalInput(v.notAfter),
  };
}
/** Which value a field edits. */
export const VALUE_KEY: Record<MandateField, keyof MandateFormValues> = {
  action: 'action',
  counterparty: 'counterparty',
  maxDurationMinutes: 'maxDuration',
  notBefore: 'notBefore',
  notAfter: 'notAfter',
  maxAmountPerPayment: 'maxPerPayment',
  maxAmountPerDay: 'maxPerDay',
  payerAddress: 'payerAddress',
};
const LABEL: Record<MandateField, string> = {
  action: approvalsUi.mandateAction,
  counterparty: text.mandate.counterparty,
  maxDurationMinutes: approvalsUi.mandateDuration,
  notBefore: approvalsUi.mandateNotBefore,
  notAfter: approvalsUi.mandateNotAfter,
  maxAmountPerPayment: paymentUi.maxPerPayment,
  maxAmountPerDay: paymentUi.maxPerDay,
  payerAddress: paymentUi.payerLabel,
};
/** Both forms of an amount: `0.05 USDC (50000 base units)`, or undefined when the text is not a valid amount. */
export function amountForms(textValue: string): string | undefined {
  const units = parseUsdc(textValue.trim());
  return units === undefined ? undefined : `${formatUsdc(units)} USDC (${units} ${paymentUi.baseUnits})`;
}
export interface MandateFieldsProps {
  idPrefix: string;
  values: MandateFormValues;
  onChange: (field: MandateField, value: string) => void;
  confirmations: FieldConfirmations;
  onConfirm: (field: MandateField, checked: boolean) => void;
  /** Fields the flow rejected. */
  invalid: readonly MandateField[];
  /** True when the requesting agent has no stored binding; undefined while that is being checked. */
  unbound: boolean | undefined;
  unboundConfirmed: boolean;
  onUnboundConfirm: (checked: boolean) => void;
  disabled?: boolean;
  /** The action is fixed text (the mandate offer flow). */
  fixedAction?: boolean;
  /** Hide the unbound-agent block (the agent is known to be bound). */
  hideUnbound?: boolean;
}
/**
 * The mandate limits with one confirmation each, and the unbound-agent warning (Requirements 12.1, 12.2, 12.9).
 * An action mandate shows five fields. A payment mandate shows its own seven (no duration), the fixed network
 * and asset, and the canonical origin of the shop (Requirements 14.1 to 14.6).
 */
export function MandateFields(props: MandateFieldsProps): JSX.Element {
  const { idPrefix, values, confirmations, invalid, unbound, disabled = false } = props;
  const payment = isPaymentAction(values.action);
  const origin = payment ? canonicalOrigin(values.counterparty.trim()) : undefined;
  return (
    <fieldset disabled={disabled} data-testid="mandate-fields">
      <legend>{payment ? paymentUi.offerTitle : text.mandate.title}</legend>
      <p>{explanations.whyMandate}</p>
      {payment ? <p data-testid="payment-test-only">{paymentUi.testOnly}</p> : null}
      {mandateFieldsFor(values.action).map((field) => {
        const id = `${idPrefix}-${field}`;
        const bad = invalid.includes(field);
        const type = field === 'notBefore' || field === 'notAfter' ? 'datetime-local' : field === 'maxDurationMinutes' ? 'number' : 'text';
        const label = payment && field === 'counterparty' ? paymentUi.originLabel : LABEL[field];
        const isAmount = field === 'maxAmountPerPayment' || field === 'maxAmountPerDay';
        const forms = isAmount ? amountForms(values[VALUE_KEY[field]]) : undefined;
        return (
          <div key={field} className="field">
            <label htmlFor={id}>{label}</label>
            <input
              id={id}
              name={field}
              type={type}
              {...(type === 'number' ? { min: 1, max: 1440, step: 1, inputMode: 'numeric' as const } : {})}
              {...(isAmount ? { inputMode: 'decimal' as const, autoComplete: 'off' } : {})}
              {...(field === 'payerAddress' ? { autoComplete: 'off', spellCheck: false } : {})}
              {...(field === 'action' && props.fixedAction === true ? { readOnly: true } : {})}
              value={values[VALUE_KEY[field]]}
              aria-invalid={bad}
              aria-describedby={bad ? `${id}-error` : undefined}
              onChange={(e) => props.onChange(field, e.target.value)}
            />
            {payment && field === 'counterparty' ? (
              <>
                <p>{paymentUi.originHelp}</p>
                {origin !== undefined && origin.ok ? (
                  <p data-testid="mandate-origin">
                    {paymentUi.originLabel}: <code>{origin.value}</code>
                  </p>
                ) : values.counterparty.trim() !== '' ? (
                  <p role="alert" data-testid="mandate-origin-invalid">
                    {paymentUi.originInvalid}
                  </p>
                ) : null}
              </>
            ) : null}
            {isAmount ? (
              <>
                <p>{paymentUi.amountHelp}</p>
                {forms !== undefined ? <p data-testid={`amount-forms-${field}`}>{forms}</p> : null}
              </>
            ) : null}
            {field === 'payerAddress' ? (
              <>
                <p>{paymentUi.payerHelp}</p>
                <p data-testid="mandate-payer">
                  <code style={{ overflowWrap: 'anywhere' }}>{values.payerAddress}</code>
                </p>
              </>
            ) : null}
            {bad ? (
              <p id={`${id}-error`} role="alert">
                {approvalsUi.fieldInvalid}
              </p>
            ) : null}
            <label>
              <input
                type="checkbox"
                aria-label={`${label}: ${approvalsUi.confirmField}`}
                checked={confirmations[field]}
                onChange={(e) => props.onConfirm(field, e.target.checked)}
              />
              <span>{approvalsUi.confirmField}</span>
            </label>
          </div>
        );
      })}
      {payment ? (
        <>
          <p data-testid="mandate-network">
            {paymentUi.networkLabel}: {paymentUi.networkValue} ({PAYMENT_NETWORK})
          </p>
          <p data-testid="mandate-asset">
            {paymentUi.assetLabel}: {paymentUi.assetValue} (<code style={{ overflowWrap: 'anywhere' }}>{PAYMENT_ASSET}</code>)
          </p>
        </>
      ) : null}
      {props.hideUnbound === true ? null : unbound === undefined ? <p role="status">{approvalsUi.loadingBindings}</p> : null}
      {props.hideUnbound !== true && unbound === true ? (
        <div role="alert" data-testid="unbound-warning">
          <p>{approvalsUi.unboundWarning}</p>
          <label>
            <input
              type="checkbox"
              aria-label={approvalsUi.unboundConfirm}
              checked={props.unboundConfirmed}
              onChange={(e) => props.onUnboundConfirm(e.target.checked)}
            />
            <span>{approvalsUi.unboundConfirm}</span>
          </label>
        </div>
      ) : null}
    </fieldset>
  );
}
function offerErrorMessage(error: MandateOfferError): string {
  switch (error) {
    case 'host_not_allowed':
      return paymentUi.hostNotAllowed;
    case 'agent_not_bound':
      return paymentUi.notBound;
    default:
      return guardUi.qrNotValid;
  }
}
function deliveryErrorMessage(error: DeliverMandateError): string {
  switch (error.code) {
    case 'invalid_form':
      return paymentUi.invalidLimits;
    case 'not_confirmed':
      return paymentUi.notConfirmed;
    case 'unlock_denied':
      return guardUi.unlock_denied;
    case 'host_not_allowed':
      return paymentUi.hostNotAllowed;
    case 'relay_rejected':
      return paymentUi.rejected;
    case 'relay_unreachable':
      return paymentUi.unreachable;
    case 'not_saved':
      return paymentUi.notSaved;
    default:
      return paymentUi.notSigned;
  }
}
const PAYMENT_FIELDS = mandateFieldsFor(PAYMENT_ACTION);
const NOTICE_TEXT: Record<DeliveryNotice, string> = {
  no_person: paymentUi.noticeNoPerson,
  too_large: paymentUi.noticeTooLarge,
  not_shared: paymentUi.noticeNotShared,
};
/**
 * A payment mandate offer (Requirement 8.4): read the agent's text, show the limits form with one confirmation
 * per field, sign with one passkey check and send the mandate to the Relay. No Challenge is involved.
 */
export function MandateOffer({ onDelivered }: { onDelivered?: () => void }): JSX.Element {
  const { services } = useApp();
  const [initialPending] = useState<string | undefined>(() => peekPendingMandate());
  const [pasted, setPasted] = useState(initialPending ?? '');
  const [offer, setOffer] = useState<MandateOfferData | undefined>(undefined);
  const [values, setValues] = useState<MandateFormValues>(() => paymentValues(''));
  const [confirmations, setConfirmations] = useState<FieldConfirmations>(NO_CONFIRMATIONS);
  const [invalid, setInvalid] = useState<readonly MandateField[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  const [delivered, setDelivered] = useState(false);
  /** The name that would travel with the mandate, when a valid person credential exists (Requirement 16.3). */
  const [sharedName, setSharedName] = useState<string | undefined>(undefined);
  const [shareAgreed, setShareAgreed] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  useEffect(() => {
    setShareAgreed(false);
    if (offer === undefined) {
      setSharedName(undefined);
      return;
    }
    let live = true;
    void findSharablePerson(services.store, services.clock()).then((p) => {
      if (live) setSharedName(p?.name);
    });
    return () => {
      live = false;
    };
  }, [offer, services]);
  /** Validates the text and, when it is good, opens the form. Nothing is sent or unlocked here. */
  const check = async (raw: string): Promise<void> => {
    try {
      const hosts = new Set(services.hostList?.() ?? (await services.store.getHosts()));
      const bindings = await services.store.listBindings();
      const prepared = prepareMandateOffer(raw, hosts, bindings, services.clock());
      if (!prepared.ok) {
        setError(offerErrorMessage(prepared.error));
        return;
      }
      setError(undefined);
      setOffer(prepared.value);
      setValues(paymentValues(prepared.value.payerAddress));
      setConfirmations(NO_CONFIRMATIONS);
      setInvalid([]);
    } catch {
      setError(guardUi.qrNotValid);
    }
  };
  // Text handed over by the Scan screen: check it, then consume it.
  useEffect(() => {
    if (initialPending === undefined) return;
    void check(initialPending).finally(() => clearPendingMandate());
    // Runs once on mount; `check` only reads services and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const flow = useFlow(async (): Promise<FlowOutcome> => {
    if (offer === undefined) return { ok: false, reason: guardUi.qrNotValid };
    setInvalid([]);
    // Requirement 13.5: when the first list is due, one passkey check covers the mandate and that list.
    const publishDeps = publishDepsFrom(services);
    const due = publishDeps !== undefined && (await firstListDue(services.store));
    const result = await deliverMandate(offer, toMandateInput(values), confirmations, {
      ...(due ? { withListGrant: true as const } : {}),
      gate: services.gate,
      ledger: services.ledger,
      store: services.store,
      clock: services.clock,
      fetch: services.fetch,
      sharePerson: shareAgreed && sharedName !== undefined,
      onDelivery: (report) => setNotice(report.notice === undefined ? undefined : NOTICE_TEXT[report.notice]),
    });
    if (!result.ok) {
      if (result.error.code === 'invalid_form') setInvalid(result.error.fields);
      return { ok: false, reason: deliveryErrorMessage(result.error) };
    }
    setDelivered(true);
    setOffer(undefined);
    // A list exists before the first mandate is used. Failure never blocks the delivery.
    if (publishDeps !== undefined) await publishOnFirstMandate(publishDeps, result.value.grant);
    onDelivered?.();
    return { ok: true };
  });
  const allConfirmed = PAYMENT_FIELDS.every((f) => confirmations[f]) && (sharedName === undefined || shareAgreed);
  const failure = flow.status.state === 'failed' ? flow.status.reason : error;
  return (
    <section aria-labelledby="mandate-offer-title" data-testid="mandate-offer">
      <h2 id="mandate-offer-title">{paymentUi.offerTitle}</h2>
      {offer === undefined && !delivered ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void check(pasted);
          }}
        >
          <p>{paymentUi.offerIntro}</p>
          <label className="field">
            {paymentUi.offerField}
            <input
              type="text"
              value={pasted}
              maxLength={10_000}
              onChange={(e) => setPasted(e.target.value)}
              aria-describedby="mandate-paste-help"
            />
          </label>
          <p id="mandate-paste-help">{paymentUi.offerPasteHelp}</p>
          <ProgressButton type="submit" label={paymentUi.offerNext} disabled={pasted.trim() === ''} />
        </form>
      ) : null}
      {offer !== undefined ? (
        <div data-testid="mandate-offer-review">
          <p>
            {paymentUi.offerAgent}: <code data-testid="mandate-agent" style={{ overflowWrap: 'anywhere' }}>{offer.agentDid}</code>
          </p>
          <MandateFields
            idPrefix="offer"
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
            unbound={false}
            unboundConfirmed={false}
            onUnboundConfirm={() => undefined}
            hideUnbound
            fixedAction
            disabled={flow.running}
          />
          {sharedName !== undefined ? (
            <label data-testid="mandate-share">
              <input
                type="checkbox"
                checked={shareAgreed}
                disabled={flow.running}
                onChange={(e) => setShareAgreed(e.target.checked)}
              />{' '}
              {paymentUi.shareConfirm}
              <br />
              {paymentUi.shareLead} <strong data-testid="mandate-share-name">{sharedName}</strong>
              {paymentUi.shareTail}
            </label>
          ) : null}
          {flow.status.state === 'running' ? <p role="status">{paymentUi.signing}</p> : null}
          <ProgressButton label={paymentUi.sign} busy={flow.running} disabled={!allConfirmed} onClick={flow.start} />
          <ProgressButton
            label={labels.cancel}
            variant="secondary"
            onClick={() => {
              if (flow.running) flow.cancel();
              else {
                setOffer(undefined);
                setError(undefined);
              }
            }}
          />
        </div>
      ) : null}
      {delivered ? (
        <p role="status" data-testid="mandate-delivered">
          {paymentUi.delivered}
        </p>
      ) : null}
      {delivered && notice !== undefined ? (
        <p role="status" data-testid="mandate-notice">
          {notice}
        </p>
      ) : null}
      {failure !== undefined ? <p role="alert">{failure}</p> : null}
    </section>
  );
}
/** The mandate route: a payment mandate offer when one was scanned or pasted, and the list of stored mandates. */
export function MandateForm(): JSX.Element {
  const { services } = useApp();
  const [mandates, setMandates] = useState<StoredMandate[] | undefined>(undefined);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    services.store.listMandates().then(
      (list) => {
        if (live) setMandates(list);
      },
      () => {
        if (live) setMandates([]);
      },
    );
    return () => {
      live = false;
    };
  }, [services, version]);
  return (
    <ScreenFrame id="mandate" title={text.mandate.title}>
      <MandateOffer onDelivered={() => setVersion((v) => v + 1)} />
      <h2>{text.mandate.list}</h2>
      {mandates === undefined ? <p role="status">{text.progress.working}</p> : null}
      {mandates !== undefined && mandates.length === 0 ? <p>{text.mandate.listEmpty}</p> : null}
      {mandates !== undefined && mandates.length > 0 ? (
        <ul>
          {mandates.map((m) => (
            <li key={m.id}>
              {m.limits.action} / {m.limits.counterparty}, {approvalsUi.mandateValidUntil}{' '}
              {new Date(m.expiresAt).toLocaleString()}
            </li>
          ))}
        </ul>
      ) : null}
    </ScreenFrame>
  );
}

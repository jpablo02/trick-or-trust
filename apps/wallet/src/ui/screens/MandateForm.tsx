import { useEffect, useState, type JSX } from 'react';
import { useApp } from '../../app-context.js';
import type { MandateField, MandateForm as MandateFormInput } from '../../flows/mandate.js';
import type { StoredMandate } from '../../store/types.js';
import type { MandatePrefill } from '../challenge-inbox.js';
import { approvalsUi, explanations, text } from '../messages.js';
import { ScreenFrame } from './ScreenFrame.js';

/** What the Owner sees and edits. Dates use the `datetime-local` format. */
export interface MandateFormValues {
  action: string;
  counterparty: string;
  maxDuration: string;
  notBefore: string;
  notAfter: string;
}

export const MANDATE_FIELDS: readonly MandateField[] = [
  'action',
  'counterparty',
  'maxDurationMinutes',
  'notBefore',
  'notAfter',
];

export type FieldConfirmations = Record<MandateField, boolean>;

export const NO_CONFIRMATIONS: FieldConfirmations = {
  action: false,
  counterparty: false,
  maxDurationMinutes: false,
  notBefore: false,
  notAfter: false,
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
export function prefillValues(p: MandatePrefill | undefined): MandateFormValues {
  return {
    action: p?.action ?? '',
    counterparty: p?.counterparty ?? '',
    maxDuration: p?.maxDurationMinutes === undefined ? '' : String(p.maxDurationMinutes),
    notBefore: p?.notBefore === undefined ? '' : toLocalInput(p.notBefore),
    notAfter: p?.notAfter === undefined ? '' : toLocalInput(p.notAfter),
  };
}

export function toMandateInput(v: MandateFormValues): MandateFormInput {
  return {
    action: v.action,
    counterparty: v.counterparty,
    maxDurationMinutes: v.maxDuration === '' ? Number.NaN : Number(v.maxDuration),
    notBefore: fromLocalInput(v.notBefore),
    notAfter: fromLocalInput(v.notAfter),
  };
}

const VALUE_KEY: Record<MandateField, keyof MandateFormValues> = {
  action: 'action',
  counterparty: 'counterparty',
  maxDurationMinutes: 'maxDuration',
  notBefore: 'notBefore',
  notAfter: 'notAfter',
};

const LABEL: Record<MandateField, string> = {
  action: approvalsUi.mandateAction,
  counterparty: text.mandate.counterparty,
  maxDurationMinutes: approvalsUi.mandateDuration,
  notBefore: approvalsUi.mandateNotBefore,
  notAfter: approvalsUi.mandateNotAfter,
};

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
}

/** The five mandate limits with one confirmation each, and the unbound-agent warning (Requirements 12.1, 12.2, 12.9). */
export function MandateFields(props: MandateFieldsProps): JSX.Element {
  const { idPrefix, values, confirmations, invalid, unbound, disabled = false } = props;
  return (
    <fieldset disabled={disabled} data-testid="mandate-fields">
      <legend>{text.mandate.title}</legend>
      <p>{explanations.whyMandate}</p>
      {MANDATE_FIELDS.map((field) => {
        const id = `${idPrefix}-${field}`;
        const bad = invalid.includes(field);
        const type = field === 'notBefore' || field === 'notAfter' ? 'datetime-local' : field === 'maxDurationMinutes' ? 'number' : 'text';
        return (
          <div key={field} className="field">
            <label htmlFor={id}>{LABEL[field]}</label>
            <input
              id={id}
              name={field}
              type={type}
              {...(type === 'number' ? { min: 1, max: 1440, step: 1, inputMode: 'numeric' as const } : {})}
              value={values[VALUE_KEY[field]]}
              aria-invalid={bad}
              aria-describedby={bad ? `${id}-error` : undefined}
              onChange={(e) => props.onChange(field, e.target.value)}
            />
            {bad ? (
              <p id={`${id}-error`} role="alert">
                {approvalsUi.fieldInvalid}
              </p>
            ) : null}
            <label>
              <input
                type="checkbox"
                aria-label={`${LABEL[field]}: ${approvalsUi.confirmField}`}
                checked={confirmations[field]}
                onChange={(e) => props.onConfirm(field, e.target.checked)}
              />
              <span>{approvalsUi.confirmField}</span>
            </label>
          </div>
        );
      })}
      {unbound === undefined ? <p role="status">{approvalsUi.loadingBindings}</p> : null}
      {unbound === true ? (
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

/** The mandate route: lists the mandates stored in this Wallet. */
export function MandateForm(): JSX.Element {
  const { services } = useApp();
  const [mandates, setMandates] = useState<StoredMandate[] | undefined>(undefined);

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
  }, [services]);

  return (
    <ScreenFrame id="mandate" title={text.mandate.title}>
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

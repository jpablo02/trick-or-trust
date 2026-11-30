import type { JSX } from 'react';
import {
  PAYMENT_ASSET,
  PAYMENT_NETWORK,
  formatUsdc,
  parseGatekeeperPurpose,
  type GatekeeperPurpose,
} from '@trick-or-trust/seal';
import { parsePaymentPurpose, type ParsedPurpose } from '@trick-or-trust/guard/wire';
import { paymentUi } from '../messages.js';

/** The facts of a `ttt-pay/1` or a `ttt-pay/2` purpose. */
export type SummaryPurpose = ParsedPurpose | GatekeeperPurpose;

/** Parses `ttt-pay/1` or `ttt-pay/2` text. Anything else, or any text around it, gives `undefined`. */
export function parseSummaryPurpose(text: string): SummaryPurpose | undefined {
  return parsePaymentPurpose(text) ?? parseGatekeeperPurpose(text);
}
/** True only for the test network and its test USDC (the asset ignores letter case). Anything else cannot be approved. */
export function isTestnetPayment(p: Pick<ParsedPurpose, 'network' | 'asset'>): boolean {
  return p.network === PAYMENT_NETWORK && p.asset.toLowerCase() === PAYMENT_ASSET.toLowerCase();
}
/** The amount in both forms: `0.05 USDC (50000 base units)`. */
export function paymentAmountText(units: number): string {
  return `${formatUsdc(units)} USDC (${units} ${paymentUi.baseUnits})`;
}
/**
 * What the Owner approves for one payment. Every value comes from the parsed, signed purpose
 * (`parsePaymentPurpose`), never from agent text. The pay-to address and the asset are shown in full.
 */
export function PaymentSummary({ purpose }: { purpose: SummaryPurpose }): JSX.Element {
  const allowed = isTestnetPayment(purpose);
  // A `ttt-pay/2` purpose carries a nonce. It is for the shop's machine check and is never shown.
  const shopApproval = 'nonce' in purpose;
  return (
    <section data-testid="payment-summary" aria-label={paymentUi.approvalHeading} className="sheet-stack">
      <p className="amount-row" aria-hidden="true">
        <span className="figure-amount">{formatUsdc(purpose.amount)}</span>
        <span className="amount-asset">{allowed ? paymentUi.assetValue : ''}</span>
      </p>
      <div className="info-grid">
        <div className="card-v2 span-2">
          <p className="info-label">{paymentUi.reason}</p>
          <p className="info-value" data-testid="payment-reason">
            {paymentUi.reasons[purpose.reason]}
          </p>
        </div>
        <div className="card-v2">
          <p className="info-label">{paymentUi.store}</p>
          <p className="info-value" data-testid="payment-store">
            {purpose.origin}
          </p>
        </div>
        <div className="card-v2">
          <p className="info-label">{paymentUi.amount}</p>
          <p className="info-value" data-testid="payment-amount">
            {paymentAmountText(purpose.amount)}
          </p>
        </div>
        <div className="card-v2">
          <p className="info-label">{paymentUi.asset}</p>
          <p className="info-value mono" data-testid="payment-asset">
            {allowed ? `${paymentUi.assetValue} ` : ''}
            {purpose.asset}
          </p>
        </div>
        <div className="card-v2">
          <p className="info-label">{paymentUi.network}</p>
          <p className="info-value" data-testid="payment-network">
            {allowed ? `${paymentUi.networkValue} ` : ''}
            {purpose.network}
          </p>
        </div>
        <div className="card-v2 span-2">
          <p className="info-label">{paymentUi.payTo}</p>
          <p className="info-value mono" data-testid="payment-payto">
            {purpose.payTo}
          </p>
        </div>
      </div>
      <p className="sheet-note" data-testid="payment-one-only">{shopApproval ? paymentUi.oneOnlyShop : paymentUi.oneOnly}</p>
      {allowed ? null : (
        <p role="alert" data-testid="payment-not-testnet">
          {paymentUi.notTestNetwork}
        </p>
      )}
    </section>
  );
}

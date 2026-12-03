import type { JSX } from 'react';
import { formatUsdc } from '@trick-or-trust/seal';
import type { OutgoingTransfer } from '../pocket/chain.js';
import {
  basescanTxUrl,
  BUDGET_ALERT_PERCENT,
  budgetPercent,
  formatUsdcCents,
  purchaseTime,
  shortAddress,
  signedUsdc,
} from '../pocket/format.js';
import { text } from './messages.js';
import { TabIcon } from './TabIcons.js';

/** The PURCHASES card lists at most this many transfers, newest first. */
export const PURCHASES_SHOWN = 20;

/**
 * The share of the daily budget that is spent, as a native progress bar (10 px tall). It turns red from 90 percent.
 * With no figure yet, the bar is empty.
 */
export function PocketBar({ spent, max, testId }: { spent: number | undefined; max: number; testId?: string }): JSX.Element {
  const percent = spent === undefined ? 0 : (budgetPercent(spent, max) ?? 0);
  return (
    <progress
      className={percent >= BUDGET_ALERT_PERCENT ? 'pocket-bar pocket-bar--alert' : 'pocket-bar'}
      max={100}
      value={percent}
      aria-label={text.pocket.budgetToday}
      data-testid={testId}
    />
  );
}

export interface PocketCardProps {
  /** Test USDC base units, or undefined before a successful read. */
  balance: number | undefined;
  /** Spent in the rolling 24 hours, in base units, or undefined before a successful read. */
  spentToday: number | undefined;
  /** Daily maximum of the active mandate, in base units. */
  maxAmountPerDay: number;
  /** Per-payment maximum of the active mandate, in base units. */
  maxAmountPerPayment: number;
  /** Short fingerprint of the agent, or undefined while it loads. */
  agentFingerprint: string | undefined;
}

/**
 * "YOUR AGENT'S POCKET" on Home: the balance, the spend against the daily maximum, the per-payment maximum and the
 * agent. Figures that are not known yet show the unknown mark.
 */
export function PocketCard(props: PocketCardProps): JSX.Element {
  const { balance, spentToday, maxAmountPerDay, maxAmountPerPayment, agentFingerprint } = props;
  const spentText = spentToday === undefined ? text.pocket.unknown : formatUsdc(spentToday);
  return (
    <section className="card-v2 pocket-card" data-testid="home-pocket" aria-labelledby="home-pocket-title">
      <div className="pocket-head">
        <h2 id="home-pocket-title" className="pocket-title">
          {text.pocket.title}
        </h2>
        <span className="home-tile-tag">{text.pocket.tag}</span>
      </div>
      <p className="pocket-balance" data-testid="home-pocket-balance">
        <span className="pocket-balance-value">{balance === undefined ? text.pocket.unknown : formatUsdcCents(balance)}</span>{' '}
        <span className="pocket-balance-unit">{text.pocket.usdc}</span>
      </p>
      <p className="pocket-budget" data-testid="home-pocket-budget">
        <span className="pocket-budget-label">{text.pocket.budgetToday}</span>
        <span className="pocket-budget-value">
          <span className="pocket-spent" data-testid="home-pocket-spent">
            {spentText}
          </span>{' '}
          {`${text.pocket.of} ${formatUsdc(maxAmountPerDay)} ${text.pocket.usdc}`}
        </span>
      </p>
      <PocketBar spent={spentToday} max={maxAmountPerDay} testId="home-pocket-bar" />
      <div className="pocket-foot">
        <span className="pocket-limit" data-testid="home-pocket-per-payment">
          {`${text.pocket.upTo} ${formatUsdc(maxAmountPerPayment)} ${text.pocket.perPayment}`}
        </span>
        <span className="pocket-agent" data-testid="home-pocket-agent">
          <span className="pocket-dot" aria-hidden="true" />
          {text.agents.agentWord} <span className="fingerprint">{agentFingerprint ?? text.agents.unknownFingerprint}</span>
        </span>
      </div>
    </section>
  );
}

export interface PurchasesCardProps {
  /** Outgoing transfers of the pocket, newest first, or undefined before a successful read. */
  transfers: readonly OutgoingTransfer[] | undefined;
  /** Epoch milliseconds, for the "today" and "yesterday" labels. */
  now: number;
}

/**
 * PURCHASES on Agents, tagged "from the public chain". Each row is an outgoing transfer of the pocket. The chain
 * does not say who approved a payment or what it bought, so the row shows only the receiver, the time, the amount
 * and the transaction link.
 */
export function PurchasesCard({ transfers, now }: PurchasesCardProps): JSX.Element {
  return (
    <section className="card-v2 purchases-card" data-testid="purchases-card" aria-labelledby="purchases-title">
      <div className="purchases-head">
        <h2 id="purchases-title" className="agent-title">
          {text.pocket.purchasesTitle}
        </h2>
        <span className="purchases-tag">{text.pocket.purchasesTag}</span>
      </div>
      {transfers === undefined ? (
        <p className="agent-note" data-testid="purchases-unknown">
          {text.pocket.unknown}
        </p>
      ) : transfers.length === 0 ? (
        <p className="agent-note" data-testid="purchases-empty">
          {text.pocket.noPurchases}
        </p>
      ) : (
        <ul className="purchases-list" data-testid="purchases-list">
          {transfers.slice(0, PURCHASES_SHOWN).map((transfer) => (
            <li key={transfer.hash} className="purchase-row" data-testid="purchase-row">
              <span className="purchase-icon" aria-hidden="true">
                <TabIcon name="shop" />
              </span>
              <span className="purchase-main">
                <span className="purchase-to" data-testid="purchase-to">
                  {shortAddress(transfer.to)}
                </span>
                <time className="purchase-time" dateTime={new Date(transfer.at).toISOString()} data-testid="purchase-time">
                  {purchaseTime(transfer.at, now, text.pocket)}
                </time>
              </span>
              <span className="purchase-amount" data-testid="purchase-amount">
                {signedUsdc(transfer.amount)}
              </span>
              <a
                className="purchase-link"
                href={basescanTxUrl(transfer.hash)}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="purchase-link"
              >
                {text.pocket.viewTx}
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

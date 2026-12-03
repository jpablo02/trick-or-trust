import { useCallback, useEffect, useState, type JSX } from 'react';
import {
  formatUsdc,
  isPaymentLimits,
  ownerFingerprint,
  type Did,
  type MandateLimits,
  type RevocationList,
} from '@trick-or-trust/seal';
import { useApp } from '../../app-context.js';
import {
  credentialStatus,
  loadRevocationState,
  resetRevocationList,
  revokeCredential,
  type CredentialStatus,
  type RevocationFlowError,
} from '../../flows/revocation.js';
import {
  publishDepsFrom,
  revokeAndPublish,
  retryPublish,
  syncOnOpen,
} from '../../flows/revocation-triggers.js';
import type { UnlockDenial } from '../../unlock/gate.js';
import { agentsUi, errors, labels, paymentUi, text } from '../messages.js';
import { PolicyNotice } from '../PolicyNotice.js';
import { PublishStatus, stateFromOutcome, stateFromSync, type PublishState } from '../PublishStatus.js';
import { ProgressButton } from '../ProgressButton.js';
import { routeHash } from '../router.js';
import { TabIcon } from '../TabIcons.js';
import { useFlow, type FlowOutcome } from '../useFlow.js';
import { groupBindingsByAgent } from './agents-grouping.js';
import { computeHomeTiles, shortFingerprint, type PaymentTile, type TileMandate } from './home-tiles.js';
import { formatUsdcCents } from '../../pocket/format.js';
import { usePocket } from '../../pocket/usePocket.js';
import { PocketBar, PurchasesCard } from '../Pocket.js';
import { ScreenFrame } from './ScreenFrame.js';

interface Item {
  id: string;
  kind: 'binding' | 'mandate';
  agentDid: Did;
  expiresAt: number;
  createdAt: number;
  /** The signed mandate text, kept for the Copy mandate action. Mandates only. */
  credential?: string;
  /** Mandates only. */
  limits?: MandateLimits;
}

const dateOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** The short fingerprint of an agent, or the unknown label while it is still loading. */
const fingerprintLabel = (fp: string | undefined): string =>
  fp !== undefined ? shortFingerprint(fp) : text.agents.unknownFingerprint;

type Loaded =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; items: Item[]; list: RevocationList; listText: string }
  | { state: 'damaged'; items: Item[] };

function denialMessage(reason: UnlockDenial): string {
  switch (reason) {
    case 'prf_missing':
    case 'unwrap_failed':
      return errors.unlock.cannotUnlock;
    case 'no_passkey':
      return errors.unlock.noPasskey;
    case 'timeout':
      return errors.unlock.timeout;
    default:
      return errors.unlock.notApproved;
  }
}

function flowErrorMessage(error: RevocationFlowError): string {
  switch (error.code) {
    case 'damaged':
      return errors.revocation.listDamaged;
    case 'invalid_input':
      return errors.revocation.unknownTarget;
    case 'not_approved':
      return denialMessage(error.reason);
    default:
      return errors.revocation.failed;
  }
}

interface AgentCard {
  agentDid: Did;
  /** `unknown`: the revocation list is damaged, so no status can be derived. */
  state: 'connected' | 'taken_back' | 'ended' | 'unknown';
  newest?: Item;
  older: Item[];
  /** The agent's most recent mandate, with its derived status. */
  mandate?: Item;
  mandateActive: boolean;
  /** Active mandates of this agent other than the latest one, newest first. Each can be taken back alone. */
  olderMandates: Item[];
}

/** One card per agent. Only active bindings count; an agent with none is dimmed. Pure. */
function buildCards(items: readonly Item[], list: RevocationList | undefined, now: number): AgentCard[] {
  const statusOf = (item: Item): CredentialStatus | undefined =>
    list === undefined ? undefined : credentialStatus(list, item, now);
  const bindings = items.filter((i) => i.kind === 'binding');
  const mandates = items.filter((i) => i.kind === 'mandate');
  const active = bindings.filter((b) => list === undefined || statusOf(b) === 'active');
  const groups = groupBindingsByAgent(active);
  const agents = new Map<Did, Item[]>();
  for (const b of bindings) agents.set(b.agentDid, [...(agents.get(b.agentDid) ?? []), b]);

  const cards: AgentCard[] = [];
  for (const [agentDid, own] of agents) {
    const ofAgent = mandates
      .filter((m) => m.agentDid === agentDid)
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
    const latest = ofAgent.find((m) => m.limits !== undefined && isPaymentLimits(m.limits));
    const olderMandates = ofAgent.filter((m) => m !== (latest ?? ofAgent[0]) && list !== undefined && statusOf(m) === 'active');
    const base = { agentDid, olderMandates, ...(latest !== undefined ? { mandate: latest } : {}), mandateActive: latest !== undefined && statusOf(latest) === 'active' };
    const group = groups.get(agentDid);
    if (group !== undefined) {
      cards.push({ ...base, state: list === undefined ? 'unknown' : 'connected', newest: group.newest, older: group.older });
    } else {
      const revoked = own.some((b) => statusOf(b) === 'revoked');
      cards.push({ ...base, state: revoked ? 'taken_back' : 'ended', older: [] });
    }
  }
  const rank = (c: AgentCard): number => (c.newest === undefined ? 1 : 0);
  return cards.sort((a, b) => rank(a) - rank(b) || (b.newest?.createdAt ?? 0) - (a.newest?.createdAt ?? 0));
}

/**
 * The pocket of the Agents list: the payment tile Home shows for the same bindings, mandates and revocation list.
 * Undefined when no payment mandate of a connected agent is active. Pure.
 */
function pocketFrom(items: readonly Item[], list: RevocationList, now: number): PaymentTile | undefined {
  const bindings = items
    .filter((i) => i.kind === 'binding')
    .map((i) => ({ id: i.id, agentDid: i.agentDid, expiresAt: i.expiresAt, createdAt: i.createdAt }));
  const mandates: TileMandate[] = [];
  for (const i of items) {
    if (i.kind === 'mandate' && i.limits !== undefined) {
      mandates.push({ id: i.id, agentDid: i.agentDid, expiresAt: i.expiresAt, createdAt: i.createdAt, limits: i.limits });
    }
  }
  const tiles = computeHomeTiles({ bindings, mandates, list, now });
  return tiles.state === 'ready' ? tiles.payment : undefined;
}

/** Bindings and mandates with their derived status, revocation and the revocation list (Requirements 13.x). */
export function Agents(): JSX.Element {
  const { services } = useApp();
  const { store, gate, ledger, clock } = services;
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [policy, setPolicy] = useState(false);
  const [target, setTarget] = useState<Item | undefined>(undefined);
  const [alsoMandates, setAlsoMandates] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [pub, setPub] = useState<PublishState>({ status: 'unknown' });
  const [pubVersion, setPubVersion] = useState<number | undefined>(undefined);
  const [pubBusy, setPubBusy] = useState(false);
  const [pubFailed, setPubFailed] = useState(false);
  const [fingerprints, setFingerprints] = useState<Record<string, string>>({});

  const refreshVersion = useCallback(async (): Promise<void> => {
    try {
      setPubVersion(await store.getPublishedVersion());
    } catch {
      setPubVersion(undefined);
    }
  }, [store]);

  const load = useCallback(async (): Promise<Loaded> => {
    try {
      const [bindings, mandates, rev] = await Promise.all([
        store.listBindings(),
        store.listMandates(),
        loadRevocationState(store),
      ]);
      const items: Item[] = [
        ...bindings.map((b): Item => ({ id: b.id, kind: 'binding', agentDid: b.agentDid, expiresAt: b.expiresAt, createdAt: b.createdAt })),
        ...mandates.map((m): Item => ({
          id: m.id,
          kind: 'mandate',
          agentDid: m.agentDid,
          expiresAt: m.expiresAt,
          createdAt: m.createdAt,
          credential: m.credential,
          limits: m.limits,
        })),
      ];
      if (rev.state === 'damaged') return { state: 'damaged', items };
      return { state: 'ready', items, list: rev.list, listText: rev.text };
    } catch {
      return { state: 'failed' };
    }
  }, [store]);

  useEffect(() => {
    let live = true;
    void load().then((next) => {
      if (live) setLoaded(next);
    });
    void gate.mode().then(
      (m) => {
        if (live) setPolicy(m === 'policy');
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [load, gate]);

  // Requirement 13.11: show the published version and whether the host has the list.
  useEffect(() => {
    let live = true;
    void (async () => {
      await refreshVersion();
      const deps = publishDepsFrom(services);
      if (deps === undefined) return;
      const outcome = await syncOnOpen(deps);
      const rev = await loadRevocationState(store).catch(() => undefined);
      const listHasIds = rev !== undefined && rev.state === 'ready' && rev.list.ids.length > 0;
      if (!live) return;
      setPub(stateFromSync(outcome, listHasIds));
      await refreshVersion();
    })();
    return () => {
      live = false;
    };
  }, [services, store, refreshVersion]);

  const retry = async (): Promise<void> => {
    const deps = publishDepsFrom(services);
    if (deps === undefined || pub.status !== 'not_published') return;
    setPubBusy(true);
    setPubFailed(false);
    const outcome = await retryPublish(deps, pub.retry);
    setPub(stateFromOutcome(outcome));
    setPubFailed(!outcome.ok);
    await refreshVersion();
    setPubBusy(false);
  };

  const flow = useFlow(async (): Promise<FlowOutcome> => {
    if (target === undefined) return { ok: false, reason: errors.revocation.failed };
    const args = {
      id: target.id,
      ...(alsoMandates && target.kind === 'binding' ? { alsoMandatesFor: target.agentDid } : {}),
    };
    // Requirement 13.3, with one Passkey check for the revoke, the signature and the publish.
    // Without publish settings, only the local revocation runs, as before.
    const publishDeps = publishDepsFrom(services);
    const { result, publish } =
      publishDeps !== undefined
        ? await revokeAndPublish(args, publishDeps)
        : { result: await revokeCredential(args, { gate, store, ledger }), publish: undefined };
    if (!result.ok) return { ok: false, reason: flowErrorMessage(result.error) };
    setLoaded(await load());
    setTarget(undefined);
    setAlsoMandates(false);
    setMessage({ ok: true, text: text.revocation.done });
    // A failed publish keeps the id in the local list; the next open retries (13.7).
    if (publish !== undefined) {
      setPub(stateFromOutcome(publish));
      setPubFailed(false);
      await refreshVersion();
    }
    return { ok: true };
  });

  const openDialog = (item: Item): void => {
    setMessage(undefined);
    setAlsoMandates(false);
    setTarget(item);
  };

  /** Dismissing never reaches the gate, so no Passkey check is requested (Requirement 13.12). */
  const dismiss = (): void => {
    setTarget(undefined);
    setAlsoMandates(false);
  };

  const copyList = async (listText: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(listText);
      setMessage({ ok: true, text: text.revocation.listCopied });
    } catch {
      setMessage({ ok: false, text: errors.revocation.copyFailed });
    }
  };

  /** Fallback for 	tt-pay mandate import: puts the signed mandate on the clipboard. */
  const copyMandate = async (credential: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(credential);
      setMessage({ ok: true, text: paymentUi.mandateCopied });
    } catch {
      setMessage({ ok: false, text: paymentUi.copyFailed });
    }
  };
  const exportList = (listText: string): void => {
    const a = document.createElement('a');
    a.href = `data:application/json;charset=utf-8,${encodeURIComponent(listText)}`;
    a.download = 'revocation-list.txt';
    a.click();
    setMessage({ ok: true, text: text.revocation.listExported });
  };

  const confirmReset = async (): Promise<void> => {
    const ok = await resetRevocationList(store, true);
    if (ok) {
      setLoaded(await load());
      setMessage({ ok: true, text: text.revocation.resetDone });
    } else {
      setMessage({ ok: false, text: errors.revocation.resetFailed });
    }
    setResetting(false);
  };

  const now = clock();
  const items = loaded.state === 'ready' || loaded.state === 'damaged' ? loaded.items : [];
  // The pocket is the payment mandate Home shows. Its balance and spend are read only while there is one.
  const pocketPayment = loaded.state === 'ready' ? pocketFrom(items, loaded.list, now) : undefined;
  const pocket = usePocket(services, pocketPayment?.payer);
  const hasMandates = (agentDid: Did): boolean => items.some((i) => i.kind === 'mandate' && i.agentDid === agentDid);
  const ready = loaded.state === 'ready' || loaded.state === 'damaged';
  const cards = ready ? buildCards(items, loaded.state === 'ready' ? loaded.list : undefined, now) : [];

  // Connected agents whose active mandate can be copied. Their Copy mandate buttons sit in the one Advanced row.
  const copyable = cards.filter((c) => c.state === 'connected' && c.mandateActive && c.mandate?.credential !== undefined);
  const agentKey = cards.map((c) => c.agentDid).join('|');
  useEffect(() => {
    let live = true;
    const dids = agentKey === '' ? [] : agentKey.split('|');
    void Promise.all(
      dids.map(async (did): Promise<[string, string | undefined]> => {
        const fp = await ownerFingerprint(did as Did).catch(() => undefined);
        return [did, fp !== undefined && fp.ok ? fp.value : undefined];
      }),
    ).then((pairs) => {
      if (live) setFingerprints(Object.fromEntries(pairs.filter((p): p is [string, string] => p[1] !== undefined)));
    });
    return () => {
      live = false;
    };
  }, [agentKey]);

  return (
    <ScreenFrame id="agents" title={text.binding.list}>
      {policy ? <PolicyNotice /> : null}
      <ProgressButton
        label={labels.bindNewAgent}
        className="card-button"
        onClick={() => {
          window.location.hash = routeHash('scan');
        }}
      />
      {loaded.state === 'loading' ? <p role="status">{text.revocation.loading}</p> : null}
      {loaded.state === 'failed' ? <p role="alert">{errors.revocation.loadFailed}</p> : null}
      {message !== undefined ? <p role={message.ok ? 'status' : 'alert'}>{message.text}</p> : null}
      {flow.status.state === 'failed' ? <p role="alert">{flow.status.reason}</p> : null}

      {loaded.state === 'damaged' ? (
        <div data-testid="list-damaged">
          <p role="alert">{errors.revocation.listDamaged}</p>
          <ProgressButton label={labels.resetList} variant="secondary" onClick={() => setResetting(true)} />
        </div>
      ) : null}

      {ready && cards.length === 0 ? <p data-testid="agents-empty">{text.revocation.listEmpty}</p> : null}

      {ready ? (
        <ul className="agent-list">
          {cards.map((card) => {
            const fp = fingerprints[card.agentDid];
            const dimmed = card.newest === undefined;
            const limits = card.mandate?.limits;
            const payment = limits !== undefined && isPaymentLimits(limits) ? limits : undefined;
            return (
              <li
                key={card.agentDid}
                data-testid="agent-card"
                className={dimmed ? 'card-v2 card-dimmed' : 'card-v2'}
              >
                <div className="agent-head">
                  <span className="agent-icon-tile" aria-hidden="true">
                    <TabIcon name="agents" />
                  </span>
                  <h2 className="agent-title">
                    {text.agents.agentName}{' '}
                    <code data-testid="agent-fingerprint" className="agent-fingerprint fingerprint">
                      {fp !== undefined ? shortFingerprint(fp) : text.agents.unknownFingerprint}
                    </code>
                  </h2>
                  {card.state !== 'unknown' ? (
                    <span
                      data-testid="agent-status"
                      className={card.state === 'connected' ? 'pill pill-positive' : 'pill pill-muted'}
                    >
                      {card.state === 'connected'
                        ? text.agents.pillConnected
                        : card.state === 'taken_back'
                          ? text.agents.pillTakenBack
                          : text.agents.pillEnded}
                    </span>
                  ) : null}
                </div>
                {card.newest !== undefined ? (
                  <>
                    <p className="agent-section-label">{text.agents.itCanSpend}</p>
                    <div className="agent-limits" data-testid="agent-limits">
                      {payment !== undefined ? (
                        <p className="agent-spend">
                          <span data-testid="limit-per-day">{formatUsdc(payment.maxAmountPerDay)}</span>{' '}
                          <span className="agent-spend-unit">
                            {text.agents.usdc} {text.agents.aDay}
                          </span>
                        </p>
                      ) : (
                        <p className="agent-note">{text.agents.noLimits}</p>
                      )}
                      {payment !== undefined ? (
                        <p className="agent-origin" data-testid="agent-origin">
                          {agentsUi.onlyAt(payment.counterparty)}
                        </p>
                      ) : null}
                      <dl className="agent-tiles">
                        {payment !== undefined ? (
                          <div className="agent-tile">
                            <dt>{text.agents.perPayment}</dt>
                            <dd>
                              <span data-testid="limit-per-payment">{formatUsdc(payment.maxAmountPerPayment)}</span>{' '}
                              <span className="agent-tile-unit">{text.agents.usdc}</span>
                            </dd>
                          </div>
                        ) : null}
                        <div className="agent-tile">
                          <dt>{text.agents.validUntil}</dt>
                          <dd data-testid="agent-until">
                            <time dateTime={new Date(card.newest.expiresAt).toISOString()}>{dateOf(card.newest.expiresAt)}</time>
                          </dd>
                        </div>
                        {pocketPayment !== undefined && card.agentDid === pocketPayment.agentDid ? (
                          <>
                            <div className="agent-tile" data-testid="agent-tile-pocket">
                              <dt>{text.pocket.pocketLabel}</dt>
                              <dd data-testid="agent-pocket-balance">
                                {pocket.balance === undefined ? text.pocket.unknown : formatUsdcCents(pocket.balance)}{' '}
                                <span className="agent-tile-unit">{text.pocket.usdc}</span>
                              </dd>
                            </div>
                            <div className="agent-tile" data-testid="agent-tile-spent">
                              <dt>{text.pocket.spentToday}</dt>
                              <dd data-testid="agent-spent-today">
                                {pocket.spentToday === undefined ? text.pocket.unknown : formatUsdc(pocket.spentToday)}{' '}
                                <span className="agent-tile-unit">{`${text.pocket.of} ${formatUsdc(pocketPayment.maxAmountPerDay)}`}</span>
                              </dd>
                            </div>
                          </>
                        ) : null}
                      </dl>
                      {pocketPayment !== undefined && card.agentDid === pocketPayment.agentDid ? (
                        <PocketBar spent={pocket.spentToday} max={pocketPayment.maxAmountPerDay} testId="agent-pocket-bar" />
                      ) : null}
                    </div>
                    <p className="agent-note">{text.agents.replaceNote}</p>
                    <div className="agent-actions">
                      {card.state === 'connected' ? (
                        <ProgressButton
                          label={labels.revoke}
                          variant="secondary"
                          className="card-button button-danger-outline"
                          onClick={() => openDialog(card.newest as Item)}
                        />
                      ) : null}
                    </div>
                    {card.older.length > 0 || card.olderMandates.length > 0 ? (
                      <details data-testid="older-connections" className="agent-details">
                        <summary>{text.agents.olderTitle}</summary>
                        <ul className="agent-older">
                          {card.older.map((b) => (
                            <li key={b.id} data-testid="older-connection">
                              <p className="agent-note">
                                {text.agents.connectedUntil}{' '}
                                <time dateTime={new Date(b.expiresAt).toISOString()}>{dateOf(b.expiresAt)}</time>
                              </p>
                              {card.state === 'connected' ? (
                                <ProgressButton
                                  label={labels.revoke}
                                  variant="secondary"
                                  className="card-button"
                                  onClick={() => openDialog(b)}
                                />
                              ) : null}
                            </li>
                          ))}
                          {card.olderMandates.map((m) => (
                            <li key={m.id} data-testid="older-mandate">
                              <p className="agent-note">
                                {m.limits !== undefined && isPaymentLimits(m.limits)
                                  ? `${text.agents.perPayment} ${formatUsdc(m.limits.maxAmountPerPayment)}, ${text.agents.perDay} ${formatUsdc(m.limits.maxAmountPerDay)}. `
                                  : ''}
                                {text.agents.connectedUntil}{' '}
                                <time dateTime={new Date(m.expiresAt).toISOString()}>{dateOf(m.expiresAt)}</time>
                              </p>
                              <ProgressButton
                                label={labels.revoke}
                                variant="secondary"
                                className="card-button"
                                onClick={() => openDialog(m)}
                              />
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                  </>
                ) : (
                  <p className="agent-note">
                    {card.state === 'taken_back' ? text.agents.takenBackNote : text.agents.endedNote}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}

      {ready && pocketPayment !== undefined ? <PurchasesCard transfers={pocket.transfers} now={now} /> : null}
      {ready && !cards.some((c) => c.state === 'taken_back') ? (
        <section className="card-v2 agents-nothing-taken" data-testid="nothing-taken-back">
          <h2 className="agent-title">{text.agents.nothingTitle}</h2>
          <p className="agent-note">{text.agents.nothingBody}</p>
        </section>
      ) : null}

      {copyable.length > 0 || loaded.state === 'ready' ? (
        <details className="agent-details" data-testid="advanced-list">
          <summary>{text.agents.advanced}</summary>
          {copyable.map((card) => (
            <div key={card.agentDid} className="agent-advanced-copy" data-testid="card-advanced">
              <p className="agent-note">
                {text.agents.agentName}{' '}
                <code className="agent-fingerprint fingerprint">{fingerprintLabel(fingerprints[card.agentDid])}</code>
              </p>
              <ProgressButton
                label={paymentUi.copyMandate}
                variant="secondary"
                className="card-button"
                onClick={() => void copyMandate(card.mandate?.credential as string)}
              />
            </div>
          ))}
          {loaded.state === 'ready' ? (
            <section aria-labelledby="revocation-list-title" className="card-v2 taken-back-list">
            <h2 id="revocation-list-title" className="agent-title">{text.agents.listHeading}</h2>
            <PublishStatus state={pub} version={pubVersion} busy={pubBusy} failed={pubFailed} onRetry={() => void retry()} />
            <details data-testid="technical-details" className="agent-details">
              <summary>{text.agents.technicalDetails}</summary>
              <p className="muted-label">{text.revocation.listTitle}</p>
              <pre data-testid="revocation-list-text" className="list-text">
                {loaded.listText}
              </pre>
              <div className="list-actions">
                <ProgressButton
                  label={labels.copyList}
                  variant="secondary"
                  className="card-button"
                  onClick={() => void copyList(loaded.listText)}
                />
                <ProgressButton
                  label={labels.exportList}
                  variant="secondary"
                  className="card-button"
                  onClick={() => exportList(loaded.listText)}
                />
              </div>
            </details>
            </section>
          ) : null}
        </details>
      ) : null}

      {target !== undefined ? (
        <div role="dialog" aria-modal="true" aria-labelledby="revoke-title" data-testid="revoke-dialog">
          <h2 id="revoke-title">
            {target.kind === 'binding' ? text.revocation.confirmBinding : text.revocation.confirmMandate}
          </h2>
          <p className="list-text">
            {target.id} · {target.agentDid}
          </p>
          {target.kind === 'binding' && hasMandates(target.agentDid) ? (
            <label>
              <input
                type="checkbox"
                checked={alsoMandates}
                disabled={flow.running}
                onChange={(e) => setAlsoMandates(e.target.checked)}
              />{' '}
              {text.revocation.alsoMandates}
            </label>
          ) : null}
          {flow.running ? <p role="status">{text.revocation.signing}</p> : null}
          <ProgressButton label={labels.revoke} busy={flow.running} onClick={flow.start} />
          <ProgressButton label={labels.cancel} variant="secondary" disabled={flow.running} onClick={dismiss} />
        </div>
      ) : null}

      {resetting ? (
        <div role="dialog" aria-modal="true" aria-labelledby="reset-list-title" data-testid="reset-list-dialog">
          <h2 id="reset-list-title">{text.revocation.resetTitle}</h2>
          <p>{text.revocation.resetBody}</p>
          <ProgressButton label={labels.confirmResetList} onClick={() => void confirmReset()} />
          <ProgressButton label={labels.cancel} variant="secondary" onClick={() => setResetting(false)} />
        </div>
      ) : null}
    </ScreenFrame>
  );
}

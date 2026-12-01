import { useEffect, useState, type JSX, type MouseEvent } from 'react';
import { formatUsdc, ownerFingerprint, type Did } from '@trick-or-trust/seal';
import { buildApprovalLink } from '@trick-or-trust/guard/wire';
import { useApp } from '../../app-context.js';
import { isExpired } from '../../flows/challenge.js';
import { loadRevocationState } from '../../flows/revocation.js';
import type { KeyStore, UnlockMode } from '../../store/types.js';
import { useIncomingChallenges, type IncomingChallenge } from '../challenge-inbox.js';
import { errors, labels, text } from '../messages.js';
import { Ghost } from '../Ghost.js';
import { useInstallPrompt } from '../InstallButton.js';
import { PolicyNotice } from '../PolicyNotice.js';
import { ProgressButton } from '../ProgressButton.js';
import { routeHash } from '../router.js';
import { computeHomeTiles, shortFingerprint, UNKNOWN_HOME_TILES, type HomeTiles } from './home-tiles.js';

type State =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error' }
  | {
      readonly kind: 'ready';
      readonly did: string;
      readonly mode: UnlockMode;
      readonly hasPerson: boolean;
      /** Short fingerprint of the Owner DID; undefined when it cannot be computed. */
      readonly fingerprint: string | undefined;
    };

/**
 * Nonces of the listed requests the store has already decided (approved, denied or expired). A decision
 * is only recorded against a stored challenge, so a listed request with no stored record is still waiting.
 * A read that fails leaves the request counted, so a store error never hides a pending request.
 */
async function decidedNonces(
  store: Pick<KeyStore, 'getChallenge'>,
  nonces: readonly string[],
): Promise<ReadonlySet<string>> {
  const records = await Promise.all(
    nonces.map(async (nonce) => {
      try {
        return { nonce, record: await store.getChallenge(nonce) };
      } catch {
        return { nonce, record: undefined };
      }
    }),
  );
  return new Set(
    records.filter((r) => r.record !== undefined && r.record.state !== 'pending').map((r) => r.nonce),
  );
}

/**
 * Hash that Review opens. A request that came through a Relay opens the approval route, which fetches it
 * again. A request from a QR code or channel has no approval link, so Review opens the Requests tab.
 */
function reviewHash(item: IncomingChallenge): string {
  if (item.relay === undefined) return routeHash('challenges');
  const link = buildApprovalLink(window.location.href, { relay: item.relay.origin, id: item.relay.id });
  return new URL(link).hash;
}

/**
 * Status card under the slogan (wallet-ghost-polish 8.2). Gray dot when nothing waits. With one or more
 * pending requests: an orange pulsing dot, an orange border and a Review button for the first one.
 */
function HomeStatus({ waiting }: { waiting: readonly IncomingChallenge[] }): JSX.Element {
  const first = waiting[0];
  const count = waiting.length;
  const waitingTitle =
    count === 1 ? text.home.waitingOne : text.home.waitingMany.replace('N', String(count));
  const title = count === 0 ? text.home.quietTitle : waitingTitle;
  const line = count === 0 ? text.home.quietLine : text.home.waitingLine;
  const classes = count === 0 ? 'card-v2 home-status' : 'card-v2 home-status home-status--waiting';
  const dotClass =
    count === 0 ? 'home-status-dot home-status-dot--quiet' : 'home-status-dot home-status-dot--waiting';

  return (
    <section className={classes} data-testid="home-status" data-state={count === 0 ? 'quiet' : 'waiting'}>
      <div className="home-status-row">
        <span className={dotClass} aria-hidden="true" />
        <div className="home-status-text">
          <p className="home-status-title">{title}</p>
          <p className="home-status-line">{line}</p>
        </div>
      </div>
      {first !== undefined ? (
        <button
          type="button"
          className="btn-video-primary home-status-review"
          onClick={() => {
            window.location.hash = reviewHash(first);
          }}
        >
          {text.home.review}
        </button>
      ) : null}
    </section>
  );
}

/**
 * Install strip at the foot of Home (wallet-ghost-polish 8.4). It shows only when the browser can install the
 * Wallet, and its Install action calls the same handler as the large Install button.
 */
function HomeInstallStrip(): JSX.Element | null {
  const { canInstall, install } = useInstallPrompt();
  if (!canInstall) return null;
  return (
    <section className="home-install-strip" data-testid="home-install-strip">
      <p className="home-install-text">{text.home.installStrip}</p>
      <button type="button" className="home-install-action" onClick={() => install()}>
        {text.home.installAction}
      </button>
    </section>
  );
}

/** Tile data: the derived tiles plus the short fingerprint of the newest connected agent. */
interface TileData {
  readonly tiles: HomeTiles;
  readonly newestFingerprint: string | undefined;
}

const UNKNOWN_TILE_DATA: TileData = { tiles: UNKNOWN_HOME_TILES, newestFingerprint: undefined };

/** Opens the Agents screen. Both tiles use it. */
function openAgents(): void {
  window.location.hash = routeHash('agents');
}

/** Opens Scan for the "Connect an agent" link. */
function openScan(event: MouseEvent<HTMLAnchorElement>): void {
  event.preventDefault();
  window.location.hash = routeHash('scan');
}

/** A tap on a tile opens Agents, except a tap on the "Connect an agent" link, which has its own target. */
function openAgentsFromTile(event: MouseEvent<HTMLDivElement>): void {
  if (event.target instanceof Element && event.target.closest('a') !== null) return;
  openAgents();
}

/**
 * Two tiles side by side under the status card (wallet-ghost-polish 8.3). Agents connected shows the count
 * of agents with an active binding and the newest one's fingerprint. Payments shows the newest active
 * payment mandate's daily maximum. Both tiles open Agents.
 */
function HomeTiles({ data }: { data: TileData }): JSX.Element {
  const { tiles, newestFingerprint } = data;
  const count = tiles.state === 'ready' ? tiles.agentCount : undefined;
  return (
    <div className="home-tiles">
      <div className="card-v2 home-tile" data-testid="home-tile-agents" onClick={openAgentsFromTile}>
        <button type="button" className="home-tile-open">
          <span className="home-tile-label">{text.home.agentsLabel}</span>
          <span className="home-tile-count" data-testid="home-agents-count">
            {count === undefined ? text.home.unknownCount : count}
          </span>
          {count !== undefined && count > 0 ? (
            <span className="home-tile-note home-tile-newest" data-testid="home-agents-newest">
              {`${text.agents.agentWord} ${newestFingerprint ?? text.agents.unknownFingerprint}`}
            </span>
          ) : null}
          {tiles.state === 'unknown' ? <span className="home-tile-note">{text.home.checkAgents}</span> : null}
        </button>
        {count === 0 ? (
          <a className="home-tile-link" href={routeHash('scan')} onClick={openScan}>
            {text.home.connectAgent}
          </a>
        ) : null}
      </div>
      <div className="card-v2 home-tile" data-testid="home-tile-payments" onClick={openAgentsFromTile}>
        <button type="button" className="home-tile-open">
          <span className="home-tile-tag">{text.home.x402}</span>
          <span className="home-tile-label">{text.home.paymentsLabel}</span>
          {tiles.state === 'unknown' ? (
            <span className="home-tile-note">{text.home.checkAgents}</span>
          ) : tiles.payment === undefined ? (
            <span className="home-tile-empty" data-testid="home-payments-empty">
              {text.home.noPayments}
            </span>
          ) : (
            <>
              {/* The value and the unit are separate elements, each on its own line. The space keeps the
                  combined text "0.2 USDC/day" for readers of the wrapper. */}
              <span className="home-tile-amount" data-testid="home-payments-amount">
                <span className="home-tile-amount-value" data-testid="home-payments-value">
                  {formatUsdc(tiles.payment.maxAmountPerDay)}
                </span>{' '}
                <span className="home-tile-amount-unit" data-testid="home-payments-unit">
                  {text.home.perDayUnit}
                </span>
              </span>
              <span className="home-tile-note">{text.home.aboveLimit}</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}

/**
 * The first tab, labeled "Home". Shows the Ghost with its speech button, the wordmark, the slogan and the
 * status card for pending requests, then the Owner fingerprint, the credential status and, in Policy_Mode,
 * the persistent notice.
 */
export function Identity(): JSX.Element {
  const { services } = useApp();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  // The pending requests are the same list the Requests tab shows (the challenge inbox).
  const incoming = useIncomingChallenges();
  const [, setTick] = useState(0);

  // While requests are listed, re-render each second so a request that expires leaves the count.
  useEffect(() => {
    if (incoming.length === 0) return undefined;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [incoming.length]);

  // Which listed requests the store has already decided. Undefined until the first read finishes.
  const [decided, setDecided] = useState<ReadonlySet<string> | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void decidedNonces(services.store, incoming.map((i) => i.challenge.nonce)).then((set) => {
      if (live) setDecided(set);
    });
    return () => {
      live = false;
    };
  }, [services, incoming]);

  // Waiting means not expired and not decided in the store. Closing a request removes it from the list.
  const now = services.clock();
  const waiting = incoming.filter(
    (i) => !isExpired(i.challenge, now) && !(decided?.has(i.challenge.nonce) ?? false),
  );
  const [tileData, setTileData] = useState<TileData | undefined>(undefined);

  // The tiles read what the Agents screen reads: bindings, mandates and the revocation list. A list that
  // cannot be read gives the unknown tiles, so nothing is shown as active.
  useEffect(() => {
    let live = true;
    (async () => {
      const at = services.clock();
      let data = UNKNOWN_TILE_DATA;
      try {
        const [bindings, mandates, revocation] = await Promise.all([
          services.store.listBindings(),
          services.store.listMandates(),
          loadRevocationState(services.store),
        ]);
        if (revocation.state === 'ready') {
          const tiles = computeHomeTiles({ bindings, mandates, list: revocation.list, now: at });
          const fp =
            tiles.state === 'ready' && tiles.newestAgent !== undefined
              ? await ownerFingerprint(tiles.newestAgent).catch(() => undefined)
              : undefined;
          data = { tiles, newestFingerprint: fp !== undefined && fp.ok ? shortFingerprint(fp.value) : undefined };
        }
      } catch {
        data = UNKNOWN_TILE_DATA;
      }
      if (live) setTileData(data);
    })();
    return () => {
      live = false;
    };
  }, [services]);

  const copyDid = async (did: string): Promise<void> => {
    try {
      if (navigator.clipboard === undefined) throw new Error('no clipboard');
      await navigator.clipboard.writeText(did);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  };

  /** Opens the "What I do" page. The page content comes in sub-task 8.5. */
  const openExplain = (): void => {
    window.location.hash = routeHash('explain');
  };

  useEffect(() => {
    let live = true;
    (async () => {
      const [owner, persons] = await Promise.all([services.store.getOwner(), services.store.listPersons()]);
      if (!live) return;
      if (owner === undefined) {
        setState({ kind: 'error' });
        return;
      }
      const fp = await ownerFingerprint(owner.did as Did).catch(() => undefined);
      if (!live) return;
      setState({
        kind: 'ready',
        did: owner.did,
        mode: owner.mode,
        hasPerson: persons.length > 0,
        fingerprint: fp !== undefined && fp.ok ? fp.value : undefined,
      });
    })().catch(() => {
      if (live) setState({ kind: 'error' });
    });
    return () => {
      live = false;
    };
  }, [services]);

  return (
    <section data-testid="screen-identity" aria-labelledby="screen-identity-title">
      {state.kind === 'ready' ? (
        <div className="home-ghost">
          <Ghost state={waiting.length > 0 ? 'waiting' : 'idle'} />
          <button type="button" className="home-ghost-bubble" onClick={openExplain}>
            {text.home.bubble} <span className="home-ghost-bubble-accent">{text.home.bubbleAction}</span>
          </button>
        </div>
      ) : null}
      <h1 id="screen-identity-title" className="home-wordmark">
        {text.home.wordmarkStart} <span className="home-wordmark-accent">{text.home.wordmarkAccent}</span>{' '}
        {text.home.wordmarkEnd}
      </h1>
      {state.kind === 'ready' ? <p className="home-slogan">{text.home.slogan}</p> : null}
      {state.kind === 'ready' && decided !== undefined ? <HomeStatus waiting={waiting} /> : null}
      {state.kind === 'ready' && tileData !== undefined ? <HomeTiles data={tileData} /> : null}
      {state.kind === 'loading' ? <p role="status">{text.progress.working}</p> : null}
      {state.kind === 'error' ? <p role="alert">{errors.unlock.keyMissing}</p> : null}
      {state.kind === 'ready' ? (
        <>
          {state.fingerprint !== undefined ? (
            <section className="card-v2 identity-fingerprint-card">
              <div className="owner-row-top" data-testid="owner-row-top">
                <p className="identity-fingerprint-label">{text.home.ownerLabel}</p>
                {state.hasPerson ? (
                  <span className="owner-row-pill" data-testid="owner-credential-pill">
                    <span className="owner-row-check" aria-hidden="true">
                      ✓
                    </span>{' '}
                    {text.home.credentialPill}
                  </span>
                ) : null}
              </div>
              <code data-testid="owner-fingerprint" className="fingerprint-display">
                {state.fingerprint}
              </code>
            </section>
          ) : null}
          {state.hasPerson ? null : <p>{text.identity.noCredential}</p>}
          {state.mode === 'policy' ? <PolicyNotice /> : null}
          <details data-testid="identity-technical-details" className="agent-details">
            <summary>{text.agents.technicalDetails}</summary>
            <p>{text.identity.didLabel}</p>
            <code data-testid="owner-did" className="identity-did">
              {state.did}
            </code>
            <ProgressButton
              label={labels.copy}
              variant="secondary"
              className="identity-copy"
              onClick={() => void copyDid(state.did)}
            />
            {copy === 'copied' ? <p role="status">{text.identity.copied}</p> : null}
            {copy === 'failed' ? <p role="alert">{errors.identity.copyFailed}</p> : null}
          </details>
          <HomeInstallStrip />
        </>
      ) : null}
    </section>
  );
}

import { useEffect, useState, type JSX, type MouseEvent } from 'react';
import { ownerFingerprint, type Did } from '@trick-or-trust/seal';
import { useApp } from '../../app-context.js';
import { isExpired } from '../../flows/challenge.js';
import { loadRevocationState } from '../../flows/revocation.js';
import { usePocket, type PocketView } from '../../pocket/usePocket.js';
import type { KeyStore, UnlockMode } from '../../store/types.js';
import { useIncomingChallenges, type IncomingChallenge } from '../challenge-inbox.js';
import { errors, labels, text } from '../messages.js';
import { Ghost } from '../Ghost.js';
import { useInstallPrompt } from '../InstallButton.js';
import { PocketCard } from '../Pocket.js';
import { PolicyNotice } from '../PolicyNotice.js';
import { ProgressButton } from '../ProgressButton.js';
import { reviewHash } from '../review-target.js';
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
          className="btn-video-primary home-status-review card-button"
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

/** Home data: the active payment tile and the short fingerprint of the agent whose pocket is shown. */
interface TileData {
  readonly tiles: HomeTiles;
  readonly pocketFingerprint: string | undefined;
}

const UNKNOWN_TILE_DATA: TileData = { tiles: UNKNOWN_HOME_TILES, pocketFingerprint: undefined };

/** Opens Scan for the "Connect an agent" link. */
function openScan(event: MouseEvent<HTMLAnchorElement>): void {
  event.preventDefault();
  window.location.hash = routeHash('scan');
}

/**
 * The money block under the status card. With an active payment mandate it is the pocket card. Without one it
 * keeps the "No payments yet" wording, and the link to connect an agent while no agent is connected.
 */
function HomePocket({ data, pocket }: { data: TileData; pocket: PocketView }): JSX.Element {
  const { tiles, pocketFingerprint } = data;
  if (tiles.state === 'ready' && tiles.payment !== undefined) {
    return (
      <PocketCard
        balance={pocket.balance}
        spentToday={pocket.spentToday}
        maxAmountPerDay={tiles.payment.maxAmountPerDay}
        maxAmountPerPayment={tiles.payment.maxAmountPerPayment}
        agentFingerprint={pocketFingerprint}
      />
    );
  }
  return (
    <section className="card-v2 home-pocket-empty" data-testid="home-pocket-empty">
      <p className="home-tile-empty" data-testid="home-payments-empty">
        {text.home.noPayments}
      </p>
      {tiles.state === 'unknown' ? <p className="home-tile-note">{text.home.checkAgents}</p> : null}
      {tiles.state === 'ready' && tiles.agentCount === 0 ? (
        <a className="home-tile-link" href={routeHash('scan')} onClick={openScan}>
          {text.home.connectAgent}
        </a>
      ) : null}
    </section>
  );
}

/**
 * The first tab, labeled "Home". Shows the Ghost with its speech button, the wordmark, the slogan and the
 * status card for pending requests, then the agent pocket, the Owner fingerprint, the credential status and, in
 * Policy_Mode, the persistent notice.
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
  const firstWaiting = waiting[0];
  const [tileData, setTileData] = useState<TileData | undefined>(undefined);

  // The pocket reads the payer of the active payment mandate. Nothing is read while there is no such mandate.
  const pocket = usePocket(services, tileData?.tiles.state === 'ready' ? tileData.tiles.payment?.payer : undefined);

  // The pocket reads what the Agents screen reads: bindings, mandates and the revocation list. A list that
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
          const agent = tiles.state === 'ready' && tiles.payment !== undefined ? tiles.payment.agentDid : undefined;
          const fp = agent !== undefined ? await ownerFingerprint(agent).catch(() => undefined) : undefined;
          data = { tiles, pocketFingerprint: fp !== undefined && fp.ok ? shortFingerprint(fp.value) : undefined };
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
    <section data-testid="screen-identity" aria-labelledby="screen-identity-title" className="home-screen">
      {state.kind === 'ready' ? (
        <div className="home-ghost">
          <Ghost state={waiting.length > 0 ? 'waiting' : 'idle'} />
          {firstWaiting !== undefined ? (
            <button
              type="button"
              className="home-ghost-bubble home-ghost-bubble--request"
              data-testid="home-ghost-bubble"
              onClick={() => {
                window.location.hash = reviewHash(firstWaiting);
              }}
            >
              {text.home.requestBubble}
            </button>
          ) : (
            <button type="button" className="home-ghost-bubble" data-testid="home-ghost-bubble" onClick={openExplain}>
              {text.home.bubble} <span className="home-ghost-bubble-accent">{text.home.bubbleAction}</span>
            </button>
          )}
        </div>
      ) : null}
      <h1 id="screen-identity-title" className="home-wordmark">
        {text.home.wordmarkStart} <span className="home-wordmark-accent">{text.home.wordmarkAccent}</span>{' '}
        {text.home.wordmarkEnd}
      </h1>
      {state.kind === 'ready' ? <p className="home-slogan">{text.home.slogan}</p> : null}
      {state.kind === 'ready' && decided !== undefined ? <HomeStatus waiting={waiting} /> : null}
      {state.kind === 'ready' && tileData !== undefined ? <HomePocket data={tileData} pocket={pocket} /> : null}
      {state.kind === 'loading' ? <p role="status">{text.progress.working}</p> : null}
      {state.kind === 'error' ? <p role="alert">{errors.unlock.keyMissing}</p> : null}
      {state.kind === 'ready' ? (
        <>
          {state.fingerprint !== undefined ? (
            <section className="card-v2 identity-fingerprint-card" aria-label={text.home.ownerLabel}>
              <div className="owner-row-top" data-testid="owner-row-top">
                <code data-testid="owner-fingerprint" className="fingerprint-display">
                  {state.fingerprint}
                </code>
                {state.hasPerson ? (
                  <span className="owner-row-pill" data-testid="owner-credential-pill">
                    <span className="owner-row-check" aria-hidden="true">
                      ✓
                    </span>{' '}
                    {text.home.credentialPill}
                  </span>
                ) : null}
              </div>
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

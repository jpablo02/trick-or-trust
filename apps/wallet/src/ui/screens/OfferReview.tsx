import { useEffect, useRef, useState, type JSX } from 'react';
import { useApp } from '../../app-context.js';
import { checkOfferIssuer, parseOffer, type CredentialOffer } from '../../flows/offer.js';
import { runIssuance, type IssuanceResult } from '../../flows/issuance.js';
import { errors, labels, text } from '../messages.js';
import { clearPendingOffer, markOfferIssued, offerWasIssued, peekPendingOffer, readLaunchOffer } from '../pending-offer.js';
import { ProgressButton } from '../ProgressButton.js';
import { routeHash } from '../router.js';
import { GhostSpeech } from '../SpeechBubble.js';
import { useFlow, type FlowOutcome } from '../useFlow.js';
import { FingerprintIcon } from './Onboarding.js';
import { ScreenFrame } from './ScreenFrame.js';

/** Maps a failed issuance to its message (Requirements 6, 7, 8). */
export function issuanceMessage(result: Extract<IssuanceResult, { ok: false }>): string {
  switch (result.code) {
    case 'issuer_not_allowed':
      return errors.offer.unknownIssuer;
    case 'issuer_mismatch':
      return errors.offerFlow.issuerMismatch;
    case 'endpoint_not_allowed':
    case 'host_not_allowed':
      return errors.offerFlow.endpointNotAllowed;
    case 'retry_limit':
      return errors.offerFlow.retryLimit;
    case 'code_spent':
      return errors.offerFlow.codeSpent;
    case 'replace_declined':
      return errors.offerFlow.replaceDeclined;
    case 'timeout':
    case 'network':
    case 'unreachable':
      return errors.issuance.network;
    case 'store_error':
      return errors.issuance.storeFailed;
    default:
      break;
  }
  if (result.stage === 'unlock') return errors.offerFlow.unlockFailed;
  if (result.stage === 'sign') return errors.unlock.signFailed;
  if (result.stage === 'nonce') return errors.issuance.nonceFailed;
  if (result.stage === 'verify') return errors.issuance.invalidCredential;
  if (result.stage === 'store') return errors.issuance.storeFailed;
  if (result.stage === 'token' || result.stage === 'credential') return errors.issuance.denied;
  return errors.network.generic;
}

type Loaded =
  | { state: 'checking' }
  | { state: 'none' }
  /** The offer was consumed by a successful issuance. The result is shown, not the invalid-offer message. */
  | { state: 'issued' }
  | { state: 'invalid'; message: string }
  | { state: 'ready'; offer: CredentialOffer; issuer: string };

function loadOffer(hosts: ReadonlySet<string>): Loaded {
  const raw = peekPendingOffer() ?? readLaunchOffer(window.location.search);
  if (raw === undefined) return offerWasIssued() ? { state: 'issued' } : { state: 'none' };
  const parsed = parseOffer(raw);
  if (!parsed.ok) return { state: 'invalid', message: errors.offer.invalidOffer };
  const allowed = checkOfferIssuer(parsed.value, hosts);
  if (!allowed.ok) {
    return { state: 'invalid', message: `${errors.offer.unknownIssuer} ${allowed.error.issuer ?? ''}`.trim() };
  }
  return { state: 'ready', offer: parsed.value, issuer: new URL(parsed.value.credential_issuer).origin };
}

/** Offer review: shows the issuer and runs the issuance on confirm (Requirements 5.3 to 5.9, 8.6). */
export function OfferReview(): JSX.Element {
  const { services, issuance } = useApp();
  const [loaded, setLoaded] = useState<Loaded>({ state: 'checking' });
  const [confirming, setConfirming] = useState(false);
  const resolver = useRef<((replace: boolean) => void) | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void services.store.getHosts().then(
      (hosts) => {
        if (!live) return;
        const all = new Set(hosts);
        if (services.config.ok) all.add(services.config.value.registryOrigin);
        setLoaded(loadOffer(all));
      },
      () => {
        if (live) setLoaded({ state: 'invalid', message: errors.storage.unavailable });
      },
    );
    return () => {
      live = false;
    };
  }, [services]);

  const flow = useFlow(async (ctx): Promise<FlowOutcome> => {
    if (loaded.state !== 'ready' || !services.config.ok) return { ok: false, reason: errors.offer.invalidOffer };
    ctx.progress(text.offer.issuing);
    const result = await runIssuance(
      loaded.offer,
      {
        config: services.config.value,
        fetch: services.fetch,
        gate: services.gate,
        ledger: services.ledger,
        store: services.store,
        clock: services.clock,
      },
      {
        confirmReplace: () =>
          new Promise<boolean>((resolve) => {
            resolver.current = (v) => {
              resolver.current = undefined;
              setConfirming(false);
              resolve(v);
            };
            setConfirming(true);
          }),
      },
    );
    resolver.current?.(false);
    if (result.ok) {
      markOfferIssued();
      clearPendingOffer();
      return { ok: true };
    }
    return { ok: false, reason: issuanceMessage(result) };
  });

  const answer = (replace: boolean): void => resolver.current?.(replace);

  const body = ((): JSX.Element => {
    if (loaded.state === 'checking') return <p role="status">{text.offer.fetching}</p>;
    if (loaded.state === 'none') return <p role="alert">{errors.offer.invalidOffer}</p>;
    if (loaded.state === 'invalid') return <p role="alert">{loaded.message}</p>;
    if (loaded.state === 'issued' || flow.status.state === 'done') {
      return (
        <>
          <GhostSpeech state="approved" bubble={text.offer.verifiedBubble} />
          <p role="status">{text.offer.done}</p>
          <section className="card-v2 card-positive verified-card" data-testid="verified-card">
            <h2 className="agent-title">{text.offer.cardTitle}</h2>
            <p className="verified-mark">{text.offer.verifiedMark}</p>
            <p className="verified-issuer">
              {text.offer.issuedBy} {text.offer.registryName}
            </p>
          </section>
          <p>{text.offer.nextStep}</p>
          <button
            type="button"
            className="btn btn-primary card-button"
            onClick={() => (window.location.hash = routeHash('scan'))}
          >
            {text.offer.connectAgent}
          </button>
        </>
      );
    }
    // The issuer card names the Registry only when the offer comes from the configured Registry origin. Any
    // other allowed issuer shows its origin alone.
    const isRegistry = services.config.ok && loaded.issuer === services.config.value.registryOrigin;
    return (
      <>
        <GhostSpeech state="idle" bubble={text.offer.readyBubble} />
        <p className="offer-intro">{text.offer.intro}</p>
        <section className="card-v2 offer-card" aria-labelledby="offer-card-title">
          <h2 id="offer-card-title" className="pocket-title">
            {text.offer.cardTitle}
          </h2>
          <div className="offer-row">
            <p className="muted-label">{text.offer.from}</p>
            {isRegistry ? <p className="offer-name">{text.offer.registryName}</p> : null}
            <code className="offer-origin" data-testid="offer-issuer">
              {loaded.issuer}
            </code>
          </div>
          {isRegistry ? (
            <>
              <hr className="offer-divider" />
              <div className="offer-row">
                <p className="muted-label">{text.offer.itSays}</p>
                <p className="offer-name">{text.offer.claimName}</p>
              </div>
            </>
          ) : null}
        </section>
        {flow.status.state === 'running' && flow.status.progress !== undefined ? (
          <p role="status">{flow.status.progress}</p>
        ) : null}
        {flow.status.state === 'failed' ? <p role="alert">{flow.status.reason}</p> : null}
        {!issuance.enabled ? <p role="alert">{issuance.reason}</p> : null}
        <ProgressButton
          label={labels.getCredential}
          busy={flow.running}
          disabled={!issuance.enabled}
          onClick={flow.start}
          className="card-button"
          icon={<FingerprintIcon />}
        />
        <p className="offer-hint">{text.offer.fingerprintHint}</p>
        {flow.running ? (
          <ProgressButton
            label={labels.cancel}
            variant="secondary"
            onClick={() => {
              answer(false);
              flow.cancel();
            }}
          />
        ) : null}
      </>
    );
  })();

  return (
    <ScreenFrame id="offer" title={text.offer.title}>
      {body}
      {confirming ? (
        <div role="dialog" aria-modal="true" aria-labelledby="replace-title" data-testid="replace-dialog">
          <h2 id="replace-title">{text.offerReview.replaceTitle}</h2>
          <p>{text.offerReview.replaceBody}</p>
          <ProgressButton label={labels.replaceCredential} onClick={() => answer(true)} />
          <ProgressButton label={labels.keepCredential} variant="secondary" onClick={() => answer(false)} />
        </div>
      ) : null}
    </ScreenFrame>
  );
}

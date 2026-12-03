import { useEffect, useRef, useState, type JSX } from 'react';
import { ownerFingerprint, type Did } from '@trick-or-trust/seal';
import { useApp } from '../../app-context.js';
import {
  deliverBinding,
  hasUnexpiredPerson,
  prepareBindOffer,
  type BindOffer,
  type BindOfferError,
  type DeliverBindingError,
} from '../../flows/bind-agent.js';
import { openCamera, scanQr } from '../../qr/scan.js';
import type { UnlockMode } from '../../store/types.js';
import { bindScreen, errors, guardUi, labels, text } from '../messages.js';
import { clearPendingBind, peekPendingBind } from '../pending-bind.js';
import { PolicyNotice } from '../PolicyNotice.js';
import { ProgressButton } from '../ProgressButton.js';
import { useFlow, type FlowOutcome } from '../useFlow.js';
import { ScreenFrame } from './ScreenFrame.js';

function offerErrorMessage(error: BindOfferError): string {
  switch (error) {
    case 'host_not_allowed':
      return guardUi.host_not_allowed;
    case 'no_owner':
      return guardUi.noOwnerKey;
    case 'own_key':
      return bindScreen.ownKey;
    case 'no_person':
      return errors.binding.noPerson;
    default:
      return guardUi.qrNotValid;
  }
}

function deliveryErrorMessage(error: DeliverBindingError): string {
  switch (error.code) {
    case 'host_not_allowed':
      return guardUi.host_not_allowed;
    case 'no_person':
      return errors.binding.noPerson;
    case 'relay_rejected':
      return guardUi.bindingRejected;
    case 'relay_unreachable':
      return guardUi.bindingUnreachable;
    default:
      return error.cause.code === 'no_owner' ? guardUi.noOwnerKey : guardUi.bindingNotSigned;
  }
}

interface Review {
  offer: BindOffer;
  fingerprint: string;
  agentFingerprint: string;
}

/** Binding screen: read the agent QR, show what will be signed, confirm with the passkey, deliver to the Relay. */
export function Bind(): JSX.Element {
  const { services } = useApp();
  const [mode, setMode] = useState<UnlockMode | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [initialPending] = useState<string | undefined>(() => peekPendingBind());
  const [pasted, setPasted] = useState(initialPending ?? '');
  const [review, setReview] = useState<Review | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraDenied, setCameraDenied] = useState(false);
  const [delivered, setDelivered] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const owner = await services.store.getOwner();
      if (!live) return;
      if (owner === undefined) setLoadFailed(true);
      else setMode(owner.mode);
    })().catch(() => {
      if (live) setLoadFailed(true);
    });
    return () => {
      live = false;
    };
  }, [services]);

  /** Validates the payload and, when it is good, shows the confirmation. Nothing is sent or unlocked here. */
  const check = async (raw: string): Promise<boolean> => {
    const owner = await services.store.getOwner();
    const hosts = new Set(services.hostList?.() ?? (await services.store.getHosts()));
    const hasPerson = await hasUnexpiredPerson(services.store, services.clock);
    const prepared = prepareBindOffer(raw.trim(), hosts, owner?.did as Did | undefined, hasPerson);
    if (!prepared.ok) {
      setError(offerErrorMessage(prepared.error));
      return false;
    }
    const fp = await ownerFingerprint(prepared.value.ownerDid);
    const agentFp = await ownerFingerprint(prepared.value.agentDid as Did);
    if (!fp.ok || !agentFp.ok) {
      setError(guardUi.qrNotValid);
      return false;
    }
    setError(undefined);
    setReview({ offer: prepared.value, fingerprint: fp.value, agentFingerprint: agentFp.value });
    return true;
  };

  // Text handed over by the Scan screen: prefill, check, then consume it.
  useEffect(() => {
    if (initialPending === undefined) return;
    void check(initialPending).finally(() => clearPendingBind());
    // Runs once on mount; `check` only reads services and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const waitingForInput = mode !== undefined && review === undefined && !delivered;
  useEffect(() => {
    if (!waitingForInput) return undefined;
    const video = videoRef.current;
    if (video === null) return undefined;
    const abort = new AbortController();
    let stream: MediaStream | undefined;
    void (async () => {
      stream = await openCamera(video);
      if (abort.signal.aborted) {
        stream?.getTracks().forEach((t) => t.stop());
        return;
      }
      if (stream === undefined) {
        setCameraDenied(true);
        return;
      }
      setCameraOn(true);
      for await (const code of scanQr(video, { signal: abort.signal })) {
        if (await check(code)) return;
      }
    })();
    return () => {
      abort.abort();
      stream?.getTracks().forEach((t) => t.stop());
    };
    // `check` only reads services and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingForInput]);

  const flow = useFlow(async (): Promise<FlowOutcome> => {
    if (review === undefined) return { ok: false, reason: guardUi.qrNotValid };
    const result = await deliverBinding(review.offer, {
      gate: services.gate,
      ledger: services.ledger,
      store: services.store,
      clock: services.clock,
      fetch: services.fetch,
      recordDelivered: () => setDelivered(true),
    });
    if (!result.ok) return { ok: false, reason: deliveryErrorMessage(result.error) };
    return { ok: true };
  });

  const cancel = (): void => {
    if (flow.running) {
      flow.cancel();
      return;
    }
    setReview(undefined);
    setError(undefined);
  };

  const failure = flow.status.state === 'failed' ? flow.status.reason : error;

  return (
    <ScreenFrame id="bind" title={text.binding.title}>
      {loadFailed ? <p role="alert">{guardUi.noOwnerKey}</p> : null}
      {mode === undefined && !loadFailed ? <p role="status">{text.progress.working}</p> : null}
      {mode === 'policy' ? <PolicyNotice /> : null}

      {waitingForInput ? (
        <>
          <p>{text.binding.intro}</p>
          <video ref={videoRef} data-testid="bind-video" playsInline muted hidden={!cameraOn} />
          {cameraOn ? <p>{text.scan.hint}</p> : null}
          {cameraDenied ? (
            <p role="status" data-testid="camera-denied">
              {text.scan.cameraDenied}
            </p>
          ) : null}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void check(pasted);
            }}
          >
            <label className="field">
              {bindScreen.agentField}
              <input
                type="text"
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
                aria-describedby="bind-paste-help"
              />
            </label>
            <p id="bind-paste-help">{bindScreen.pasteHelp}</p>
            <ProgressButton type="submit" label={bindScreen.next} disabled={pasted.trim() === ''} />
          </form>
        </>
      ) : null}

      {review !== undefined && !delivered ? (
        <section aria-labelledby="bind-confirm-title" data-testid="bind-confirm">
          <h2 id="bind-confirm-title">{bindScreen.confirmTitle}</h2>
          <p>
            {bindScreen.agent}: <code data-testid="bind-agent">{review.offer.agentDid}</code>
          </p>
          <p>
            {bindScreen.agentFingerprint}:{' '}
            <code data-testid="bind-agent-fingerprint" className="fingerprint">{review.agentFingerprint}</code>
          </p>
          <p>
            {bindScreen.fingerprint}: <code data-testid="bind-fingerprint" className="fingerprint">{review.fingerprint}</code>
          </p>
          <p>{bindScreen.checkAgentFingerprint}</p>
          <p data-testid="bind-lifetime">
            {bindScreen.validity}: {bindScreen.validityOption[30]}
          </p>
          {flow.status.state === 'running' ? <p role="status">{text.binding.signing}</p> : null}
          <ProgressButton label={labels.bind} busy={flow.running} onClick={flow.start} />
          <ProgressButton label={labels.cancel} variant="secondary" onClick={cancel} />
        </section>
      ) : null}

      {delivered ? (
        <section data-testid="bind-done">
          <p role="status">{guardUi.bindingDelivered}</p>
        </section>
      ) : null}

      {failure !== undefined ? <p role="alert">{failure}</p> : null}
    </ScreenFrame>
  );
}

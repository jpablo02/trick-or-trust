import { useEffect, useRef, useState, type JSX } from 'react';
import type { Did } from '@trick-or-trust/seal';
import { useApp } from '../../app-context.js';
import {
  issueOwnerBinding,
  prepareBinding,
  type BindingFlowError,
  type BindingPreview,
} from '../../flows/binding.js';
import { openCamera, scanQr } from '../../qr/scan.js';
import type { UnlockMode } from '../../store/types.js';
import type { UnlockDenial } from '../../unlock/gate.js';
import { bindScreen, errors, labels, text } from '../messages.js';
import { PolicyNotice } from '../PolicyNotice.js';
import { ProgressButton } from '../ProgressButton.js';
import { useFlow, type FlowOutcome } from '../useFlow.js';
import { ScreenFrame } from './ScreenFrame.js';

type Validity = 1 | 7 | 30;
const VALIDITY_CHOICES: readonly Validity[] = [1, 7, 30];
const DEFAULT_VALIDITY: Validity = 30;

/** Shows the start and end of a long DID, e.g. `did:jwk:eyJhb…x9Q`. */
export function shortenDid(did: string): string {
  return did.length <= 20 ? did : `${did.slice(0, 12)}…${did.slice(-6)}`;
}

function denialMessage(reason: UnlockDenial): string {
  return reason === 'timeout' ? errors.unlock.timeout : errors.unlock.notApproved;
}

function flowErrorMessage(error: BindingFlowError): string {
  switch (error.code) {
    case 'invalid_agent':
      return errors.binding.invalidRequest;
    case 'own_key':
      return bindScreen.ownKey;
    case 'not_confirmed':
      return denialMessage(error.reason);
    case 'no_owner':
      return errors.unlock.keyMissing;
    default:
      return errors.binding.failed;
  }
}

interface Context {
  mode: UnlockMode;
  ownerDid: string;
  ownerName: string | undefined;
}

/** Binding screen: read the Agent_Did, confirm it, sign the binding, then copy or share it. */
export function Bind(): JSX.Element {
  const { services } = useApp();
  const [context, setContext] = useState<Context | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [pasted, setPasted] = useState('');
  const [preview, setPreview] = useState<BindingPreview | undefined>(undefined);
  const [validity, setValidity] = useState<Validity>(DEFAULT_VALIDITY);
  const [error, setError] = useState<string | undefined>(undefined);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraDenied, setCameraDenied] = useState(false);
  const [issued, setIssued] = useState<string | undefined>(undefined);
  const [copyNote, setCopyNote] = useState<string | undefined>(undefined);
  const videoRef = useRef<HTMLVideoElement>(null);
  const contextRef = useRef<Context | undefined>(undefined);
  contextRef.current = context;

  useEffect(() => {
    let live = true;
    (async () => {
      const [owner, persons] = await Promise.all([services.store.getOwner(), services.store.listPersons()]);
      if (!live) return;
      if (owner === undefined) setLoadFailed(true);
      else setContext({ mode: owner.mode, ownerDid: owner.did, ownerName: persons[0]?.name });
    })().catch(() => {
      if (live) setLoadFailed(true);
    });
    return () => {
      live = false;
    };
  }, [services]);

  const review = (raw: string): boolean => {
    const ctx = contextRef.current;
    if (ctx === undefined) return false;
    if (ctx.ownerName === undefined) {
      setError(errors.binding.noPerson);
      return false;
    }
    const prepared = prepareBinding(raw.trim(), ctx.ownerDid as Did, { name: ctx.ownerName });
    if (!prepared.ok) {
      setError(prepared.error === 'own_key' ? bindScreen.ownKey : errors.binding.invalidRequest);
      return false;
    }
    setError(undefined);
    setPreview(prepared.value);
    return true;
  };

  const waitingForInput = context !== undefined && preview === undefined && issued === undefined;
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
        if (review(code)) return;
      }
    })();
    return () => {
      abort.abort();
      stream?.getTracks().forEach((t) => t.stop());
    };
    // `review` only reads refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingForInput]);

  const flow = useFlow(async (): Promise<FlowOutcome> => {
    if (preview === undefined) return { ok: false, reason: errors.binding.invalidRequest };
    const result = await issueOwnerBinding(
      { agentDid: preview.agentDid, validityDays: validity },
      { gate: services.gate, ledger: services.ledger, store: services.store, clock: services.clock },
    );
    if (!result.ok) return { ok: false, reason: flowErrorMessage(result.error) };
    setIssued(result.value.credential);
    return { ok: true };
  });

  const cancel = (): void => {
    if (flow.running) {
      flow.cancel();
      return;
    }
    setPreview(undefined);
    setError(undefined);
  };

  const copy = async (): Promise<void> => {
    if (issued === undefined) return;
    try {
      await navigator.clipboard.writeText(issued);
      setCopyNote(bindScreen.copied);
    } catch {
      setCopyNote(bindScreen.copyFailed);
    }
  };

  const share = async (): Promise<void> => {
    if (issued === undefined) return;
    if (typeof navigator.share !== 'function') {
      await copy();
      return;
    }
    try {
      await navigator.share({ text: issued });
    } catch {
      // Dismissing the share sheet is not an error.
    }
  };

  const failure = flow.status.state === 'failed' ? flow.status.reason : error;

  return (
    <ScreenFrame id="bind" title={text.binding.title}>
      {loadFailed ? <p role="alert">{errors.unlock.keyMissing}</p> : null}
      {context === undefined && !loadFailed ? <p role="status">{text.progress.working}</p> : null}
      {context?.mode === 'policy' ? <PolicyNotice /> : null}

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
              review(pasted);
            }}
          >
            <label>
              {bindScreen.agentField}
              <input
                type="text"
                value={pasted}
                maxLength={2048}
                onChange={(e) => setPasted(e.target.value)}
                aria-describedby="bind-paste-help"
              />
            </label>
            <p id="bind-paste-help">{bindScreen.pasteHelp}</p>
            <ProgressButton type="submit" label={bindScreen.next} disabled={pasted.trim() === ''} />
          </form>
        </>
      ) : null}

      {preview !== undefined && issued === undefined ? (
        <section aria-labelledby="bind-confirm-title" data-testid="bind-confirm">
          <h2 id="bind-confirm-title">{bindScreen.confirmTitle}</h2>
          <p>
            {bindScreen.agent}: <code data-testid="bind-agent">{shortenDid(preview.agentDid)}</code>
          </p>
          <p>
            {bindScreen.owner}: <span data-testid="bind-owner">{preview.ownerName}</span>
          </p>
          <fieldset disabled={flow.running}>
            <legend>{bindScreen.validity}</legend>
            {VALIDITY_CHOICES.map((days) => (
              <label key={days}>
                <input
                  type="radio"
                  name="bind-validity"
                  value={days}
                  checked={validity === days}
                  onChange={() => setValidity(days)}
                />
                {bindScreen.validityOption[days]}
              </label>
            ))}
          </fieldset>
          {flow.status.state === 'running' ? <p role="status">{text.binding.signing}</p> : null}
          <ProgressButton label={labels.bind} busy={flow.running} onClick={flow.start} />
          <ProgressButton label={labels.cancel} variant="secondary" onClick={cancel} />
        </section>
      ) : null}

      {issued !== undefined ? (
        <section data-testid="bind-done">
          <p role="status">{text.binding.done}</p>
          <p>{bindScreen.issuedHint}</p>
          <textarea
            readOnly
            aria-label={bindScreen.bindingField}
            value={issued}
            data-testid="bind-credential"
          />
          <ProgressButton label={bindScreen.copy} variant="secondary" onClick={() => void copy()} />
          <ProgressButton label={bindScreen.share} variant="secondary" onClick={() => void share()} />
          {copyNote !== undefined ? <p role="status">{copyNote}</p> : null}
        </section>
      ) : null}

      {failure !== undefined ? <p role="alert">{failure}</p> : null}
    </ScreenFrame>
  );
}

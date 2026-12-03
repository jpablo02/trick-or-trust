import { useEffect, useRef, useState, type JSX } from 'react';
import { parseOffer } from '../../flows/offer.js';
import { openCamera, scanQr } from '../../qr/scan.js';
import { errors, guardUi, labels, text } from '../messages.js';
import { Ghost } from '../Ghost.js';
import { GhostSpeech } from '../SpeechBubble.js';
import { setPendingBind } from '../pending-bind.js';
import { setPendingConnect } from '../pending-connect.js';
import { setPendingMandate } from '../pending-mandate.js';
import { setPendingOffer } from '../pending-offer.js';
import { classifyScanned } from '../scan-input.js';
import { ProgressButton } from '../ProgressButton.js';
import { routeHash } from '../router.js';
import { ScreenFrame } from './ScreenFrame.js';

/** Routes a scanned or pasted text: binding text to the Bind screen, anything else as an offer. */
function openScanned(raw: string): string | undefined {
  const kind = classifyScanned(raw);
  if (kind.kind === 'bind') {
    setPendingBind(kind.text);
    window.location.hash = routeHash('bind');
    return undefined;
  }
  if (kind.kind === 'mandate') {
    setPendingMandate(kind.text);
    window.location.hash = routeHash('mandate');
    return undefined;
  }
  if (kind.kind === 'connect') {
    setPendingConnect(kind.text);
    window.location.hash = routeHash('connect');
    return undefined;
  }
  if (kind.kind === 'bind_invalid' || kind.kind === 'mandate_invalid' || kind.kind === 'connect_invalid') {
    return guardUi.qrNotValid;
  }
  const parsed = parseOffer(raw);
  if (!parsed.ok) return errors.offer.invalidOffer;
  setPendingOffer(raw);
  window.location.hash = routeHash('offer');
  return undefined;
}

/** Scan screen: camera QR decoding plus a paste field that always stays usable (Requirement 5.10). */
export function Scan(): JSX.Element {
  const videoRef = useRef<HTMLVideoElement>(null);
  const pasteRef = useRef<HTMLTextAreaElement>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraDenied, setCameraDenied] = useState(false);
  /** Counts the "Try the camera again" presses, so the camera starts again. */
  const [attempt, setAttempt] = useState(0);
  const [pasted, setPasted] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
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
        const problem = openScanned(code);
        if (problem === undefined) return;
        setError(problem);
      }
    })();
    return () => {
      abort.abort();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [attempt]);

  const submit = (): void => setError(openScanned(pasted));
  const retry = (): void => {
    setError(undefined);
    setCameraDenied(false);
    setAttempt((n) => n + 1);
  };

  return (
    <ScreenFrame id="scan" title={text.scan.title}>
      <p>{text.scan.intro}</p>
      <div className="viewfinder" hidden={cameraDenied}>
        <div className="viewfinder-frame">
          <video ref={videoRef} data-testid="scan-video" playsInline muted hidden={!cameraOn} className="viewfinder-video" />
          <span className="vf-corner vf-tl" aria-hidden="true" />
          <span className="vf-corner vf-tr" aria-hidden="true" />
          <span className="vf-corner vf-bl" aria-hidden="true" />
          <span className="vf-corner vf-br" aria-hidden="true" />
          <span className="vf-scanline" aria-hidden="true" />
        </div>
        <Ghost state="waiting" size="small" className="viewfinder-peek" />
      </div>
      <div className="scan-stack">
        {cameraDenied ? (
          <>
            <GhostSpeech state="denied" bubble={text.scan.noCameraBubble} />
            <div className="card-v2 scan-blocked" role="status" data-testid="camera-denied">
              <h2>{text.scan.blockedTitle}</h2>
              <p>{text.scan.blockedBody}</p>
            </div>
          </>
        ) : (
          <>
            <p className="scan-status">
              <span className="scan-dot" aria-hidden="true" />
              {text.scan.looking}
            </p>
            <div className="card-v2 scan-where">
              <h2>{text.scan.whereTitle}</h2>
              <p>{text.scan.whereBody}</p>
              <code className="mono">{text.scan.whereCommand}</code>
            </div>
            <button type="button" className="btn btn-secondary card-button" onClick={() => pasteRef.current?.focus()}>
              {text.scan.pasteInstead}
            </button>
          </>
        )}
        <form
          className="card-v2 scan-form"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label className="field">
            {labels.linkField}
            <textarea
              ref={pasteRef}
              rows={3}
              value={pasted}
              maxLength={10_000}
              onChange={(e) => setPasted(e.target.value)}
              aria-describedby="scan-paste-help"
            />
          </label>
          <p id="scan-paste-help">{text.scan.pasteHelp}</p>
          <ProgressButton type="submit" label={labels.openOffer} className="card-button" disabled={pasted.trim() === ''} />
          {cameraDenied ? (
            <button type="button" className="btn btn-secondary card-button" onClick={retry}>
              {text.scan.tryAgain}
            </button>
          ) : null}
        </form>
        {error !== undefined ? <p role="alert">{error}</p> : null}
      </div>
    </ScreenFrame>
  );
}

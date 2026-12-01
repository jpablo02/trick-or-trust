import { useEffect, useRef, useState, type JSX } from 'react';
import { parseOffer } from '../../flows/offer.js';
import { openCamera, scanQr } from '../../qr/scan.js';
import { errors, guardUi, labels, text } from '../messages.js';
import { Ghost } from '../Ghost.js';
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
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraDenied, setCameraDenied] = useState(false);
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
  }, []);

  const submit = (): void => setError(openScanned(pasted));

  return (
    <ScreenFrame
      id="scan"
      title={labels.scanQr}
      lead={
        <div className="scan-ghost">
          <Ghost state="idle" />
        </div>
      }
    >
      <p>{text.scan.intro}</p>
      <video ref={videoRef} data-testid="scan-video" playsInline muted hidden={!cameraOn} />
      {cameraOn ? <p>{text.scan.hint}</p> : null}
      {cameraDenied ? <p role="status" data-testid="camera-denied">{text.scan.cameraDenied}</p> : null}
      <form
        className="card-v2 scan-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="field">
          {labels.linkField}
          <input
            type="text"
            value={pasted}
            maxLength={10_000}
            onChange={(e) => setPasted(e.target.value)}
            aria-describedby="scan-paste-help"
          />
        </label>
        <p id="scan-paste-help">{text.scan.pasteHelp}</p>
        <ProgressButton type="submit" label={labels.openOffer} className="card-button" disabled={pasted.trim() === ''} />
      </form>
      {error !== undefined ? <p role="alert">{error}</p> : null}
    </ScreenFrame>
  );
}

/**
 * QR decoding from a camera stream (Requirement 5.1, 5.2). Frames are drawn to a canvas and
 * decoded with `jsqr`. No network access.
 */
import jsQR from 'jsqr';

export interface ScanOptions {
  /** Stops the iteration when aborted. */
  signal?: AbortSignal;
  /** Milliseconds between decode attempts. Default 100, so a visible code is read well within 2 s. */
  intervalMs?: number;
}

/** Decodes one RGBA frame. Returns the QR text or undefined. */
export function decodeFrame(data: Uint8ClampedArray, width: number, height: number): string | undefined {
  const found = jsQR(data, width, height, { inversionAttempts: 'dontInvert' });
  return found === null || found.data === '' ? undefined : found.data;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Yields the text of each QR code seen in the video, until the signal aborts. */
export async function* scanQr(video: HTMLVideoElement, options: ScanOptions = {}): AsyncIterable<string> {
  const { signal, intervalMs = 100 } = options;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx === null) return;
  let last: string | undefined;
  while (signal?.aborted !== true) {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (video.readyState >= 2 && w > 0 && h > 0) {
      canvas.width = w;
      canvas.height = h;
      ctx.drawImage(video, 0, 0, w, h);
      const text = decodeFrame(ctx.getImageData(0, 0, w, h).data, w, h);
      if (text === undefined) last = undefined;
      else if (text !== last) {
        last = text;
        yield text;
      }
    }
    await sleep(intervalMs);
  }
}

/** Opens the rear camera. Resolves undefined when denied or missing. */
export async function openCamera(video: HTMLVideoElement): Promise<MediaStream | undefined> {
  const devices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
  if (devices === undefined || typeof devices.getUserMedia !== 'function') return undefined;
  try {
    const stream = await devices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    video.srcObject = stream;
    await video.play().catch(() => undefined);
    return stream;
  } catch {
    return undefined;
  }
}

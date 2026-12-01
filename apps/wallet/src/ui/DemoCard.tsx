import { useEffect, useState, type JSX } from 'react';
import { SealStamp } from './Ghost.js';
import { demoCard } from './messages.js';

/** Time each demo case stays on screen, in milliseconds (about 4.6 s). */
export const DEMO_STEP_MS = 4600;

/** One demo case as it is stored in messages.ts. `warning` is the accent line, shown only when it is set. */
interface DemoCase {
  readonly title: string;
  readonly line: string;
  readonly warning?: string;
  readonly fingerprint: boolean;
  readonly approved: string;
}

const cases: readonly DemoCase[] = demoCard.cases;

/** The case at `index`. The index always comes from the cycle, so it is inside the list. */
function caseAt(index: number): DemoCase {
  const found = cases[index];
  if (found === undefined) throw new Error(`no demo case at index ${index}`);
  return found;
}

/** True when the user asks for reduced motion. Same query as the Ghost. */
export function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/**
 * Index of the case on screen. The index moves only inside the timer callback, never during render.
 * When `enabled` is false no timer runs, so the index stays at its starting value.
 */
export function useDemoCycle(count: number, stepMs: number, enabled: boolean): number {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setInterval(() => {
      setIndex((current) => (current + 1) % count);
    }, stepMs);
    return () => clearInterval(timer);
  }, [count, stepMs, enabled]);
  return index;
}

/** Fingerprint line icon (three nested arcs), the same drawing as the button icon on the welcome screen. */
function FingerprintGlyph(): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width="28"
      height="28"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4.5 11.5a7.5 7.5 0 0 1 15 0" />
      <path d="M7.5 13.5a4.5 4.5 0 0 1 9 0v2.5" />
      <path d="M10.5 13.5a1.5 1.5 0 0 1 3 0V19" />
    </svg>
  );
}

/**
 * "How it feels" demo card (wallet-ghost-polish 12.2). It is decorative and cycles three cases.
 * With reduce motion on, it shows case 1 in its final state and runs no timer, and it adds no animation classes.
 */
export function DemoCard(): JSX.Element {
  const [reduced] = useState(prefersReducedMotion);
  const motion = !reduced;
  const index = useDemoCycle(cases.length, DEMO_STEP_MS, motion);
  const current = caseAt(index);

  /** Adds the motion class only when motion is on. Without motion the base class alone is used. */
  const withMotion = (base: string, animated: string): string => (motion ? `${base} ${animated}` : base);

  // The fingerprint circle only plays as motion. In reduce motion, case 1 goes straight to the seal.
  const showFingerprint = motion && current.fingerprint;

  return (
    <div className="card-v2 demo-card" aria-hidden="true">
      <div className="demo-head">
        <span className="demo-label">{demoCard.label}</span>
        <span className="demo-dots">
          {cases.map((_, dot) => (
            <span key={dot} className={dot === index ? 'demo-dot demo-dot--on' : 'demo-dot'} />
          ))}
        </span>
      </div>
      {/* The key restarts the case animations each time the case changes. */}
      <div key={index} className={`demo-case demo-case--${index + 1}`}>
        <div className="demo-body">
          <div className="demo-text">
            <p className="demo-title">{current.title}</p>
            <p className="demo-line">
              <strong>{current.line}</strong>
            </p>
            {current.warning !== undefined ? (
              <p className={withMotion('demo-warning', 'demo-warning--fade')}>{current.warning}</p>
            ) : null}
          </div>
          {/* The seal slot is always in the layout. Without a fingerprint (case 3) it stays empty and hidden, so the
              green line keeps the same place in every case. */}
          {current.fingerprint ? (
            <div className="demo-visual">
              {showFingerprint ? (
                <span className={withMotion('demo-fingerprint', 'demo-fingerprint--pulse')}>
                  <FingerprintGlyph />
                </span>
              ) : null}
              <SealStamp fingerprint="DEMO" className={withMotion('demo-seal', 'demo-seal--drop')} />
            </div>
          ) : (
            <div className="demo-visual demo-visual--empty" />
          )}
        </div>
        <p className={withMotion('demo-approved', 'demo-approved--fade')}>
          <span className="demo-check" aria-hidden="true">
            {'\u2713'}
          </span>
          <span>{current.approved}</span>
        </p>
      </div>
    </div>
  );
}

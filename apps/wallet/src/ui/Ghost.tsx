import { useEffect, useId, useRef, type JSX, type Ref } from 'react';
import { clampEye } from './ghost-math.js';

export type GhostState = 'idle' | 'waiting' | 'approved' | 'denied' | 'expired';

export interface GhostProps {
  state: GhostState;
  /** `normal` is 96 px (Identity). `small` is 60 px (the approval sheet). */
  size?: 'normal' | 'small';
  /** Shows the Lantern the Ghost holds (the Guard flagged hidden characters). */
  lantern?: boolean;
  className?: string;
}

export interface GhostArtProps {
  state: GhostState;
  /** Receives the eyes group that follows the pointer. Omit it when the eyes do not follow. */
  eyesRef?: Ref<SVGGElement> | undefined;
}

/** Side of the drawing grid in units (ghost.svg uses a 96 x 96 viewBox). */
const GRID = 96;
const INK = '#1B1026';
const CHEEK = '#FF9A4D';

/** Body outline from ghost.svg: dome on top, scalloped hem at the bottom. */
const BODY_PATH =
  'M14 44A34 34 0 0 1 82 44V76Q82 86 74 84Q68 82 64 86Q58 92 52 86Q48 82 44 86Q38 92 32 86Q28 82 22 84Q14 86 14 76Z';

const round2 = (value: number): number => Math.round(value * 100) / 100;

function Cheeks({ opacity }: { opacity: number }): JSX.Element {
  return (
    <>
      <ellipse fill={CHEEK} opacity={opacity} cx="29" cy="55" rx="5.5" ry="3.2" />
      <ellipse fill={CHEEK} opacity={opacity} cx="67" cy="55" rx="5.5" ry="3.2" />
    </>
  );
}

/** Round open eyes with highlights. The outer group blinks, the inner group follows the pointer. */
function Eyes({ eyesRef }: { eyesRef?: Ref<SVGGElement> | undefined }): JSX.Element {
  return (
    <g className="ghost-eyes">
      <g ref={eyesRef} transform="translate(0 0)">
        <ellipse fill={INK} cx="38" cy="45" rx="4.6" ry="5.8" />
        <circle fill="#FFFFFF" cx="36.4" cy="42.6" r="1.7" />
        <ellipse fill={INK} cx="58" cy="45" rx="4.6" ry="5.8" />
        <circle fill="#FFFFFF" cx="56.4" cy="42.6" r="1.7" />
      </g>
    </g>
  );
}

/** One face per state, from ghost-faces.svg. Only the face for `state` is drawn. */
function Face({ state, eyesRef }: { state: GhostState; eyesRef?: Ref<SVGGElement> | undefined }): JSX.Element {
  switch (state) {
    case 'idle':
      return (
        <g className="ghost-face ghost-face--idle" data-face="idle">
          <Cheeks opacity={0.22} />
          <Eyes eyesRef={eyesRef} />
          <path d="M43 57q5 5 10 0" fill="none" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
        </g>
      );
    case 'waiting':
      return (
        <g className="ghost-face ghost-face--waiting" data-face="waiting">
          <Cheeks opacity={0.22} />
          <Eyes eyesRef={eyesRef} />
          <ellipse fill={INK} cx="48" cy="59" rx="3" ry="3.8" />
        </g>
      );
    case 'approved':
      return (
        <g className="ghost-face ghost-face--approved" data-face="approved">
          <Cheeks opacity={0.55} />
          <path
            d="M33.5 47q4.5-7 9 0M53.5 47q4.5-7 9 0"
            fill="none"
            stroke={INK}
            strokeWidth="3"
            strokeLinecap="round"
          />
          <path d="M42 55q6 7 12 0" fill="none" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
        </g>
      );
    case 'denied':
      return (
        <g className="ghost-face ghost-face--denied" data-face="denied">
          <Cheeks opacity={0.22} />
          <Eyes eyesRef={eyesRef} />
          <path d="M43 59h10" fill="none" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
        </g>
      );
    case 'expired':
      return (
        <g className="ghost-face ghost-face--expired" data-face="expired">
          <ellipse fill={INK} cx="38" cy="45" rx="4.6" ry="1.5" />
          <ellipse fill={INK} cx="58" cy="45" rx="4.6" ry="1.5" />
          <path d="M43 59h10" fill="none" stroke={INK} strokeWidth="2.6" strokeLinecap="round" />
        </g>
      );
  }
}

/**
 * Ghost body, gradients and face for one state, in 96-unit grid coordinates.
 * Used by the Ghost component and by the ghost Illustration.
 */
export function GhostArt({ state, eyesRef }: GhostArtProps): JSX.Element {
  // useId can contain characters that are not valid inside url(#...). Keep letters, digits, - and _.
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const bodyGradient = `ghost-body-${uid}`;
  const shadeGradient = `ghost-shade-${uid}`;
  const shineGradient = `ghost-shine-${uid}`;
  return (
    <>
      <defs>
        <linearGradient id={bodyGradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#FFFFFF" />
          <stop offset=".6" stopColor="#EFEAF9" />
          <stop offset="1" stopColor="#CBBFE6" />
        </linearGradient>
        <radialGradient id={shadeGradient} cx=".36" cy=".28" r=".9">
          <stop offset=".5" stopColor="#7E6CA8" stopOpacity="0" />
          <stop offset="1" stopColor="#7E6CA8" stopOpacity=".38" />
        </radialGradient>
        <radialGradient id={shineGradient} cx=".5" cy=".5" r=".5">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity=".95" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path fill={`url(#${bodyGradient})`} d={BODY_PATH} />
      <path fill={`url(#${shadeGradient})`} d={BODY_PATH} />
      <ellipse fill={`url(#${shineGradient})`} cx="33" cy="25" rx="12" ry="7" transform="rotate(-32 33 25)" />
      <Face state={state} eyesRef={eyesRef} />
    </>
  );
}

/**
 * Lantern from lantern.svg (30 x 42 units), held at the Ghost's right side. The drawing is scaled
 * by 0.6 and placed in the 96-unit grid, so it stays inside the viewBox.
 */
function LanternSlot(): JSX.Element {
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const lampGradient = `ghost-lamp-${uid}`;
  return (
    <g className="ghost-lantern" data-slot="lantern" transform="translate(76 58) scale(0.6)">
      <defs>
        <radialGradient id={lampGradient} cx=".5" cy=".55" r=".6">
          <stop offset="0" stopColor="#FFF6D6" />
          <stop offset=".6" stopColor="#FFC46B" />
          <stop offset="1" stopColor="#FF9A4D" />
        </radialGradient>
      </defs>
      <path d="M9 8q6-9 12 0" fill="none" stroke="#B9B2C4" strokeWidth="2" />
      <rect x="7" y="8" width="16" height="4" rx="1.5" fill="#3A3344" />
      <rect x="8" y="12" width="14" height="20" rx="3" fill={`url(#${lampGradient})`} />
      <path d="M15 12v20" stroke="#3A3344" strokeWidth="1.2" />
      <rect x="7" y="32" width="16" height="4" rx="1.5" fill="#3A3344" />
    </g>
  );
}

function moveEyes(eyes: SVGGElement, clientX: number, clientY: number): void {
  const svg = eyes.ownerSVGElement;
  if (svg === null) return;
  const box = svg.getBoundingClientRect();
  if (!(box.width > 0 && box.height > 0)) return;
  const dx = (clientX - (box.left + box.width / 2)) * (GRID / box.width);
  const dy = (clientY - (box.top + box.height / 2)) * (GRID / box.height);
  const { x, y } = clampEye(dx, dy);
  eyes.setAttribute('transform', `translate(${round2(x)} ${round2(y)})`);
}

/**
 * Decorative Ghost mascot. The eyes follow the pointer or finger, except when the user asks
 * for reduced motion. All motion is in theme.css.
 */
export function Ghost({ state, size = 'normal', lantern = false, className }: GhostProps): JSX.Element {
  const eyesRef = useRef<SVGGElement>(null);

  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true) return undefined;
    const onPointer = (event: PointerEvent): void => {
      const eyes = eyesRef.current;
      if (eyes !== null) moveEyes(eyes, event.clientX, event.clientY);
    };
    const onTouch = (event: TouchEvent): void => {
      const eyes = eyesRef.current;
      const touch = event.touches.item(0);
      if (eyes !== null && touch !== null) moveEyes(eyes, touch.clientX, touch.clientY);
    };
    window.addEventListener('pointermove', onPointer, { passive: true });
    window.addEventListener('touchmove', onTouch, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('touchmove', onTouch);
    };
  }, []);

  const classes = [
    'ghost',
    `ghost--${state}`,
    size === 'small' ? 'ghost--small' : '',
    lantern ? 'ghost--lantern' : '',
    className ?? '',
  ]
    .filter((c) => c !== '')
    .join(' ');

  return (
    <div className={classes} aria-hidden="true">
      {state === 'expired' ? null : <div className="ghost-aura" />}
      <div className="ghost-motion">
        <svg className="ghost-art" viewBox="0 0 96 96" width={GRID} height={GRID} aria-hidden="true" focusable="false">
          <GhostArt state={state} eyesRef={eyesRef} />
          {lantern ? <LanternSlot /> : null}
        </svg>
      </div>
    </div>
  );
}

export interface SealStampProps {
  /** Owner's short fingerprint, shown as the text at the bottom of the seal. */
  fingerprint: string;
  className?: string;
}

/** Wax seal from seal.svg. The bottom text is the Owner's short fingerprint. */
export function SealStamp({ fingerprint, className }: SealStampProps): JSX.Element {
  const font = 'JetBrains Mono, monospace';
  return (
    <svg
      className={className ?? 'seal-stamp'}
      viewBox="0 0 100 100"
      width="100"
      height="100"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="50" cy="50" r="40" fill="#FF9A4D" stroke="#FF9A4D" strokeWidth="9" strokeDasharray="7 5" strokeLinecap="round" />
      <circle cx="50" cy="50" r="31" fill="none" stroke="#C9672A" strokeWidth="1.5" />
      <ellipse cx="36" cy="30" rx="14" ry="7" fill="#FFFFFF" opacity=".16" transform="rotate(-30 36 30)" />
      <text x="50" y="40" fontFamily={font} fontWeight="700" fontSize="8" letterSpacing="1.5" textAnchor="middle" fill="#24140A">
        SEALED
      </text>
      <path d="M42 66V53a8 8 0 0 1 16 0v13l-2.7-2-2.6 2-2.7-2-2.7 2-2.6-2z" fill="#24140A" opacity=".85" />
      <text x="50" y="80" fontFamily={font} fontWeight="700" fontSize="7.5" textAnchor="middle" fill="#24140A">
        {fingerprint}
      </text>
    </svg>
  );
}

export interface ShieldProps {
  className?: string;
}

/** Shield raised when the Owner denies a request, from shield.svg. */
export function Shield({ className }: ShieldProps): JSX.Element {
  return (
    <svg
      className={className ?? 'shield'}
      viewBox="0 0 96 96"
      width="96"
      height="96"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M48 8 80 20v26c0 21-14 35-32 42C30 81 16 67 16 46V20z"
        fill="#241F2B"
        stroke="#FF9A4D"
        strokeWidth="4"
        strokeLinejoin="round"
      />
      <circle cx="48" cy="42" r="8" fill="#FF9A4D" />
      <path d="M44 46h8l3 18H41z" fill="#FF9A4D" />
    </svg>
  );
}

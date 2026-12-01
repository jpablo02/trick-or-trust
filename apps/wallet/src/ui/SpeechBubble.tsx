import type { JSX, ReactNode } from 'react';
import { Ghost, type GhostState } from './Ghost.js';

/** The border color of a speech bubble: orange while waiting, green when approved, red when denied. */
export type BubbleTone = 'waiting' | 'approved' | 'denied';

/** The tone that goes with a Ghost face. Idle and waiting share the orange tone. */
export function bubbleToneFor(state: GhostState): BubbleTone {
  if (state === 'approved') return 'approved';
  if (state === 'denied' || state === 'expired') return 'denied';
  return 'waiting';
}

export interface SpeechBubbleProps {
  tone?: BubbleTone;
  children: ReactNode;
  className?: string;
}

/** A bordered speech bubble with a tail that points down. It is text, so it is not hidden from screen readers. */
export function SpeechBubble({ tone = 'waiting', children, className }: SpeechBubbleProps): JSX.Element {
  const classes = ['speech-bubble', `speech-bubble--${tone}`, className ?? ''].filter((c) => c !== '').join(' ');
  return <p className={classes}>{children}</p>;
}

export interface GhostSpeechProps {
  state: GhostState;
  /** The line the bubble shows, above the Ghost. */
  bubble: ReactNode;
  size?: 'normal' | 'small';
  className?: string;
}

/** The Ghost with its speech bubble centered above it. The bubble tone follows the Ghost face. */
export function GhostSpeech({ state, bubble, size, className }: GhostSpeechProps): JSX.Element {
  const classes = ['ghost-speech', className ?? ''].filter((c) => c !== '').join(' ');
  return (
    <div className={classes}>
      <SpeechBubble tone={bubbleToneFor(state)}>{bubble}</SpeechBubble>
      <Ghost state={state} {...(size === undefined ? {} : { size })} />
    </div>
  );
}

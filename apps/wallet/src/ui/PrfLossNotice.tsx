import type { JSX } from 'react';
import { explanations } from './messages.js';

/** The PRF_Mode key-loss notice (Requirement 2.14). Shown only in PRF_Mode, at setup and in settings. */
export function PrfLossNotice(): JSX.Element {
  return (
    <aside className="notice" role="note" data-testid="prf-loss-notice">
      <p>{explanations.prfLossNotice}</p>
    </aside>
  );
}

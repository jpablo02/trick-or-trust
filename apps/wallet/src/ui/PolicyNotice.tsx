import type { JSX } from 'react';
import { explanations } from './messages.js';

/**
 * The Policy_Mode notice (Requirement 2.11). Every approval, binding, mandate and
 * revocation screen includes this one component, so a test can assert its presence.
 */
export function PolicyNotice(): JSX.Element {
  return (
    <aside className="notice" role="note" data-testid="policy-notice">
      <p>{explanations.policyModeNotice}</p>
    </aside>
  );
}

import type { JSX } from 'react';
import { pwaUi } from './messages.js';

export interface UpdatePromptProps {
  /** True while a new version waits to be applied. */
  visible: boolean;
  /** Owner accepted: apply the update (reloads the page). */
  onAccept: () => void;
  /** Owner dismissed: keep the current version. The notice returns on the next load. */
  onDismiss: () => void;
}

/** Tells the Owner a new version exists. Nothing is applied until the Owner accepts (Requirements 15.7, 15.8). */
export function UpdatePrompt({ visible, onAccept, onDismiss }: UpdatePromptProps): JSX.Element | null {
  if (!visible) return null;
  return (
    <div className="banner update-banner" role="status" data-testid="update-prompt">
      <span>{pwaUi.updateAvailable}</span>{' '}
      <button type="button" className="btn btn-primary" onClick={onAccept}>
        {pwaUi.updateNow}
      </button>{' '}
      <button type="button" className="btn btn-secondary" onClick={onDismiss}>
        {pwaUi.updateLater}
      </button>
    </div>
  );
}

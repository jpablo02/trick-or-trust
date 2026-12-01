import type { JSX } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { UpdatePrompt } from '../ui/UpdatePrompt.js';

/**
 * Registers the service worker and renders the update notice.
 * The install button is rendered by `App`, which knows when the Home screen is showing.
 * Lives outside `App` because `virtual:pwa-register/react` exists only in the Vite build.
 * A dismissed notice only hides it for this page load; the waiting worker is kept,
 * so the notice shows again on the next load (Requirement 15.8).
 */
export function PwaHost(): JSX.Element {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();
  return (
    <div className="shell-host">
      <UpdatePrompt
        visible={needRefresh}
        onAccept={() => void updateServiceWorker(true)}
        onDismiss={() => setNeedRefresh(false)}
      />
    </div>
  );
}

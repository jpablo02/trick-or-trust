import type { JSX } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { InstallButton } from '../ui/InstallButton.js';
import { UpdatePrompt } from '../ui/UpdatePrompt.js';

/**
 * Registers the service worker and renders the update notice and the install button.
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
      <InstallButton />
    </div>
  );
}

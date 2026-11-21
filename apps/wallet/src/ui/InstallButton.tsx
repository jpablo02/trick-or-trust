import { useEffect, useState, type JSX } from 'react';
import { pwaUi } from './messages.js';

/** The non-standard event Chromium fires when the app can be installed. */
export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
}

/** True when the app already runs as an installed app (Requirement 15.10). */
export function isStandalone(win: Window = window): boolean {
  const nav = win.navigator as Navigator & { standalone?: boolean };
  return win.matchMedia?.('(display-mode: standalone)').matches === true || nav.standalone === true;
}

/** Shows an install button only when the browser allows installation and the app is not installed yet. */
export function InstallButton(): JSX.Element | null {
  const [event, setEvent] = useState<BeforeInstallPromptEvent | undefined>(undefined);
  const [standalone, setStandalone] = useState(() => isStandalone());

  useEffect(() => {
    const onPrompt = (e: Event): void => {
      e.preventDefault();
      setEvent(e as BeforeInstallPromptEvent);
    };
    const onInstalled = (): void => {
      setEvent(undefined);
      setStandalone(true);
    };
    const media = window.matchMedia?.('(display-mode: standalone)');
    const onMedia = (): void => setStandalone(isStandalone());
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    media?.addEventListener?.('change', onMedia);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
      media?.removeEventListener?.('change', onMedia);
    };
  }, []);

  if (standalone || event === undefined) return null;
  const install = (): void => {
    const pending = event;
    setEvent(undefined); // The browser allows one prompt per event.
    void pending.prompt().catch(() => undefined);
  };
  return (
    <button type="button" className="btn btn-primary" data-testid="install-button" onClick={install}>
      {pwaUi.install}
    </button>
  );
}

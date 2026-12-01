import { useSyncExternalStore, type JSX } from 'react';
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

/*
 * One install prompt for the whole page. The browser fires `beforeinstallprompt` once and the page must keep
 * that event, so the listeners attach on first use and stay attached. The Home strip and the large button
 * read the same state, and a prompt captured on one screen is still there on another.
 */
type Listener = () => void;

const listeners = new Set<Listener>();
let deferred: BeforeInstallPromptEvent | undefined;
let attached = false;

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function attach(): void {
  if (attached) return;
  attached = true;
  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = undefined;
    notify();
  });
  window.matchMedia?.('(display-mode: standalone)')?.addEventListener?.('change', notify);
}

function subscribe(listener: Listener): () => void {
  attach();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Installable: the browser has offered a prompt and the app is not installed yet. */
function isInstallable(): boolean {
  return deferred !== undefined && !isStandalone();
}

function install(): void {
  const pending = deferred;
  if (pending === undefined) return;
  deferred = undefined; // The browser allows one prompt per event.
  notify();
  void pending.prompt().catch(() => undefined);
}

export interface InstallPrompt {
  /** True only when the browser allows installation and the app is not installed yet. */
  readonly canInstall: boolean;
  /** Opens the browser's install prompt. Does nothing when `canInstall` is false. */
  readonly install: () => void;
}

/** Reads the shared install prompt. Every caller gets the same `install` handler. */
export function useInstallPrompt(): InstallPrompt {
  const canInstall = useSyncExternalStore(subscribe, isInstallable, isInstallable);
  return { canInstall, install };
}

/**
 * The large Install button. It renders only when the browser allows installation. Pass `suppressed` on a
 * screen that has its own install strip (the Home screen), so the button is not rendered there.
 */
export function InstallButton({ suppressed = false }: { readonly suppressed?: boolean }): JSX.Element | null {
  const { canInstall, install: onInstall } = useInstallPrompt();
  if (suppressed || !canInstall) return null;
  return (
    <button type="button" className="btn btn-primary" data-testid="install-button" onClick={onInstall}>
      {pwaUi.install}
    </button>
  );
}

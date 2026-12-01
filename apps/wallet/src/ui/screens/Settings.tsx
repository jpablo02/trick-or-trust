import { useCallback, useEffect, useState, type JSX } from 'react';
import { useApp } from '../../app-context.js';
import { parseHostOrigin } from '../../hosts.js';
import type { UnlockMode } from '../../store/types.js';
import type { UnlockDenial } from '../../unlock/gate.js';
import { errors, explanations, hostErrorMessage, labels, text } from '../messages.js';
import { OWNER_CHANGED_EVENT, routeHash } from '../router.js';
import { PrfLossNotice } from '../PrfLossNotice.js';
import { ProgressButton } from '../ProgressButton.js';
import { ScreenFrame } from './ScreenFrame.js';

const DEV = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;

function denialMessage(reason: UnlockDenial): string {
  switch (reason) {
    case 'prf_missing':
    case 'unwrap_failed':
      return errors.unlock.cannotUnlock;
    case 'no_passkey':
      return errors.unlock.noPasskey;
    case 'timeout':
      return errors.unlock.timeout;
    default:
      return errors.unlock.notApproved;
  }
}

/** Settings: unlock mode, Counterparty_Hosts and delete-all (Requirements 2.10, 2.14, 2.15, 3.6 to 3.9). */
export function Settings(): JSX.Element {
  const { services } = useApp();
  const { store } = services;
  const [mode, setMode] = useState<UnlockMode | undefined>(undefined);
  const [hosts, setHosts] = useState<string[]>([]);
  const [hostInput, setHostInput] = useState('');
  const [hostError, setHostError] = useState<string | undefined>(undefined);
  const [unlockMessage, setUnlockMessage] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [testing, setTesting] = useState(false);
  /** True when an unlock failed because the PRF output is missing or the unwrap failed. */
  const [cannotUnlock, setCannotUnlock] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [resetMessage, setResetMessage] = useState<{ ok: boolean; text: string } | undefined>(undefined);

  useEffect(() => {
    let live = true;
    Promise.all([store.getPasskey(), store.getOwner(), store.getHosts()]).then(
      ([passkey, owner, list]) => {
        if (!live) return;
        setMode(passkey?.mode ?? owner?.mode);
        setHosts(list);
      },
      () => {
        if (live) setHostError(errors.network.generic);
      },
    );
    return () => {
      live = false;
    };
  }, [store]);

  const saveHosts = useCallback(
    async (next: string[]): Promise<boolean> => {
      try {
        await store.setHosts(next);
        await services.refreshHosts();
        setHosts(next);
        return true;
      } catch {
        setHostError(errors.network.generic);
        return false;
      }
    },
    [store, services],
  );

  const addHost = async (): Promise<void> => {
    const parsed = parseHostOrigin(hostInput, DEV);
    if (!parsed.ok) {
      // Rejected: the stored list stays unchanged (3.7).
      setHostError(hostErrorMessage(parsed.error));
      return;
    }
    setHostError(undefined);
    if (hosts.includes(parsed.value)) {
      setHostInput('');
      return;
    }
    if (await saveHosts([...hosts, parsed.value])) setHostInput('');
  };

  const removeHost = async (host: string): Promise<void> => {
    setHostError(undefined);
    await saveHosts(hosts.filter((h) => h !== host));
  };

  const testUnlock = async (): Promise<void> => {
    setTesting(true);
    setUnlockMessage(undefined);
    try {
      const result = await services.gate.request(['proof']);
      if (result.ok) {
        setCannotUnlock(false);
        setUnlockMessage({ ok: true, text: text.settings.unlockWorks });
      } else {
        // Only PRF_Mode can fail this way. Nothing is deleted here (2.15).
        const lost = mode === 'prf' && (result.reason === 'prf_missing' || result.reason === 'unwrap_failed');
        setCannotUnlock(lost);
        setUnlockMessage({ ok: false, text: lost ? errors.unlock.cannotUnlock : denialMessage(result.reason) });
      }
    } catch {
      setUnlockMessage({ ok: false, text: errors.unlock.notApproved });
    } finally {
      setTesting(false);
    }
  };

  const cancelReset = (): void => {
    setConfirming(false);
    setResetMessage({ ok: false, text: errors.reset.nothingDeleted });
  };

  const confirmReset = async (): Promise<void> => {
    setDeleting(true);
    try {
      await store.deleteAll();
    } catch {
      setDeleting(false);
      setConfirming(false);
      setResetMessage({ ok: false, text: errors.reset.nothingDeleted });
      return;
    }
    try {
      await services.refreshHosts();
    } catch {
      // The data is gone; the host list refreshes on the next load.
    }
    setDeleting(false);
    setConfirming(false);
    setMode(undefined);
    setHosts([]);
    setCannotUnlock(false);
    setUnlockMessage(undefined);
    setResetMessage({ ok: true, text: text.settings.deleted });
    window.location.hash = routeHash('onboarding');
    window.dispatchEvent(new Event(OWNER_CHANGED_EVENT));
  };

  return (
    <ScreenFrame id="settings" title={text.settings.title}>
      <div className="settings-stack">
        <section className="card-v2" aria-labelledby="settings-security-title" data-testid="settings-security">
          <h2 id="settings-security-title" className="agent-title">
            {text.settings.security}
          </h2>
          <p className="settings-label">{text.settings.unlockMode}</p>
          <p data-testid="unlock-mode" className="settings-mode">
            {mode === 'prf' ? labels.unlockMode.prf : mode === 'policy' ? labels.unlockMode.policy : ''}
          </p>
          {mode === 'prf' ? <p>{explanations.unlockModePrf}</p> : null}
          {mode === 'policy' ? <p>{explanations.unlockModePolicy}</p> : null}
          {mode === 'prf' ? <PrfLossNotice /> : null}
          {mode !== undefined ? (
            <ProgressButton
              label={labels.testUnlock}
              variant="secondary"
              className="card-button"
              busy={testing}
              onClick={() => void testUnlock()}
            />
          ) : null}
          {unlockMessage !== undefined ? (
            <p role={unlockMessage.ok ? 'status' : 'alert'} data-testid="unlock-message">
              {unlockMessage.text}
            </p>
          ) : null}
        </section>

        <section className="card-v2" aria-labelledby="settings-hosts-title" data-testid="settings-hosts">
          <h2 id="settings-hosts-title" className="agent-title">
            {text.settings.hosts}
          </h2>
          <p>{explanations.hostsHelp}</p>
          {hosts.length === 0 ? <p>{text.settings.hostsEmpty}</p> : null}
          <ul data-testid="host-list" className="host-list">
            {hosts.map((host) => (
              <li key={host} className="host-row">
                <span className="host-text">{host}</span>
                <button
                  type="button"
                  className="host-remove"
                  aria-label={`${labels.removeHost}: ${host}`}
                  onClick={() => void removeHost(host)}
                >
                  {labels.removeHost}
                </button>
              </li>
            ))}
          </ul>
          <label className="field">
            {labels.hostField}
            <input
              type="text"
              value={hostInput}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(e) => setHostInput(e.target.value)}
            />
          </label>
          <ProgressButton label={labels.addHost} className="card-button" onClick={() => void addHost()} />
          {hostError !== undefined ? (
            <p role="alert" data-testid="host-error">
              {hostError}
            </p>
          ) : null}
        </section>

        {cannotUnlock ? <p role="alert">{errors.unlock.cannotUnlock}</p> : null}

        <section className="card-v2" aria-labelledby="settings-delete-title" data-testid="settings-delete">
          <h2 id="settings-delete-title" className="agent-title">
            {text.settings.resetTitle}
          </h2>
          {confirming ? null : <p>{text.settings.resetConfirm}</p>}
          {confirming ? null : (
            <ProgressButton
              label={labels.reset}
              variant={cannotUnlock ? 'primary' : 'secondary'}
              className="card-button button-danger-outline"
              onClick={() => {
                setResetMessage(undefined);
                setConfirming(true);
              }}
            />
          )}
          {confirming ? (
            <div role="alertdialog" aria-label={text.settings.resetTitle} data-testid="reset-confirm">
              <p>{text.settings.resetConfirm}</p>
              <div className="confirm-actions">
                <ProgressButton
                  label={labels.confirmReset}
                  className="card-button"
                  busy={deleting}
                  onClick={() => void confirmReset()}
                />
                <ProgressButton
                  label={labels.cancel}
                  variant="secondary"
                  className="card-button"
                  disabled={deleting}
                  onClick={cancelReset}
                />
              </div>
            </div>
          ) : null}
          {resetMessage !== undefined ? (
            <p role={resetMessage.ok ? 'status' : 'alert'} data-testid="reset-message">
              {resetMessage.text}
            </p>
          ) : null}
        </section>
      </div>
    </ScreenFrame>
  );
}

import { useCallback, useEffect, useState, type JSX } from 'react';
import { useApp } from '../../app-context.js';
import type { ConfigResult } from '../../config.js';
import type { StoredPerson } from '../../store/types.js';
import { errors, labels, text } from '../messages.js';
import { ProgressButton } from '../ProgressButton.js';
import { routeHash } from '../router.js';
import { ScreenFrame } from './ScreenFrame.js';

type Loaded = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; persons: StoredPerson[] };

/**
 * Label for the issuer of a person credential. It is the Registry label only when the
 * configuration is valid and the issuer equals the configured Registry DID (fail closed).
 */
export function issuerLabel(issuer: string, config: ConfigResult): string {
  return config.ok && issuer === config.value.registryDid
    ? text.credentials.issuedByRegistry
    : text.credentials.issuedByUnknown;
}

/** Credentials list read from the Key_Store only. It makes no network request (Requirement 9.2). */
export function Credentials(): JSX.Element {
  const { services } = useApp();
  const { store, clock } = services;
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [pendingDelete, setPendingDelete] = useState<StoredPerson | undefined>(undefined);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | undefined>(undefined);

  const load = useCallback(async (): Promise<Loaded> => {
    try {
      return { state: 'ready', persons: await store.listPersons() };
    } catch {
      return { state: 'failed' };
    }
  }, [store]);

  useEffect(() => {
    let live = true;
    void load().then((next) => {
      if (live) setLoaded(next);
    });
    return () => {
      live = false;
    };
  }, [load]);

  const confirmDelete = async (): Promise<void> => {
    if (pendingDelete === undefined) return;
    setDeleting(true);
    setDeleteError(undefined);
    try {
      await store.deletePerson(pendingDelete.id);
      const id = pendingDelete.id;
      setLoaded((prev) =>
        prev.state === 'ready' ? { state: 'ready', persons: prev.persons.filter((p) => p.id !== id) } : prev,
      );
      setPendingDelete(undefined);
    } catch {
      // The credential stays stored and displayed (Requirement 9.7).
      setDeleteError(errors.credentials.deleteFailed);
      setPendingDelete(undefined);
    } finally {
      setDeleting(false);
    }
  };

  const now = clock();

  return (
    <ScreenFrame id="credentials" title={text.credentials.title}>
      {loaded.state === 'loading' ? <p role="status">{text.credentials.loading}</p> : null}
      {loaded.state === 'failed' ? <p role="alert">{errors.credentials.loadFailed}</p> : null}
      {deleteError !== undefined ? <p role="alert">{deleteError}</p> : null}
      {loaded.state === 'ready' && loaded.persons.length === 0 ? (
        <div data-testid="credentials-empty">
          <p>{text.credentials.empty}</p>
          <ProgressButton
            label={labels.scanQr}
            onClick={() => {
              window.location.hash = routeHash('scan');
            }}
          />
        </div>
      ) : null}
      {loaded.state === 'ready' ? (
        <ul>
          {loaded.persons.map((p) => (
            <li key={p.id} data-testid="credential">
              <dl>
                <dt>{text.credentials.name}</dt>
                <dd>{p.name}</dd>
                <dt>{text.credentials.issuer}</dt>
                <dd>
                  <details>
                    <summary data-testid="issuer-label">{issuerLabel(p.issuer, services.config)}</summary>
                    <code style={{ overflowWrap: 'anywhere' }}>{p.issuer}</code>
                  </details>
                </dd>
                <dt>{text.credentials.expires}</dt>
                <dd>
                  <time dateTime={new Date(p.expiresAt).toISOString()}>
                    {new Date(p.expiresAt).toISOString().slice(0, 10)}
                  </time>
                  {now > p.expiresAt ? <strong data-testid="expired-label"> {text.credentials.expired}</strong> : null}
                </dd>
              </dl>
              <ProgressButton
                label={labels.deleteCredential}
                variant="secondary"
                onClick={() => {
                  setDeleteError(undefined);
                  setPendingDelete(p);
                }}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {pendingDelete !== undefined ? (
        <div role="dialog" aria-modal="true" aria-labelledby="delete-title" data-testid="delete-dialog">
          <h2 id="delete-title">{text.offerReview.deleteTitle}</h2>
          <p>
            {pendingDelete.name} · {pendingDelete.issuer}
          </p>
          <ProgressButton label={labels.confirmDelete} busy={deleting} onClick={() => void confirmDelete()} />
          <ProgressButton label={labels.cancel} variant="secondary" disabled={deleting} onClick={() => setPendingDelete(undefined)} />
        </div>
      ) : null}
    </ScreenFrame>
  );
}

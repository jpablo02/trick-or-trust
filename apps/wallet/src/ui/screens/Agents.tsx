import { useCallback, useEffect, useState, type JSX } from 'react';
import type { Did, RevocationList } from '@trick-or-trust/seal';
import { useApp } from '../../app-context.js';
import {
  credentialStatus,
  loadRevocationState,
  resetRevocationList,
  revokeCredential,
  type CredentialStatus,
  type RevocationFlowError,
} from '../../flows/revocation.js';
import {
  publishDepsFrom,
  revokeAndPublish,
  retryPublish,
  syncOnOpen,
} from '../../flows/revocation-triggers.js';
import type { UnlockDenial } from '../../unlock/gate.js';
import { errors, labels, paymentUi, text } from '../messages.js';
import { PolicyNotice } from '../PolicyNotice.js';
import { PublishStatus, stateFromOutcome, stateFromSync, type PublishState } from '../PublishStatus.js';
import { ProgressButton } from '../ProgressButton.js';
import { routeHash } from '../router.js';
import { useFlow, type FlowOutcome } from '../useFlow.js';
import { ScreenFrame } from './ScreenFrame.js';

interface Item {
  id: string;
  kind: 'binding' | 'mandate';
  agentDid: Did;
  expiresAt: number;
  /** The signed mandate text, kept for the Copy mandate action. Mandates only. */
  credential?: string;
}

type Loaded =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; items: Item[]; list: RevocationList; listText: string }
  | { state: 'damaged'; items: Item[] };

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

function flowErrorMessage(error: RevocationFlowError): string {
  switch (error.code) {
    case 'damaged':
      return errors.revocation.listDamaged;
    case 'invalid_input':
      return errors.revocation.unknownTarget;
    case 'not_approved':
      return denialMessage(error.reason);
    default:
      return errors.revocation.failed;
  }
}

const STATUS_TEXT: Record<CredentialStatus, string> = {
  active: text.revocation.statusActive,
  expired: text.revocation.statusExpired,
  revoked: text.revocation.statusRevoked,
};

/** Bindings and mandates with their derived status, revocation and the revocation list (Requirements 13.x). */
export function Agents(): JSX.Element {
  const { services } = useApp();
  const { store, gate, ledger, clock } = services;
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [policy, setPolicy] = useState(false);
  const [target, setTarget] = useState<Item | undefined>(undefined);
  const [alsoMandates, setAlsoMandates] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [pub, setPub] = useState<PublishState>({ status: 'unknown' });
  const [pubVersion, setPubVersion] = useState<number | undefined>(undefined);
  const [pubBusy, setPubBusy] = useState(false);
  const [pubFailed, setPubFailed] = useState(false);

  const refreshVersion = useCallback(async (): Promise<void> => {
    try {
      setPubVersion(await store.getPublishedVersion());
    } catch {
      setPubVersion(undefined);
    }
  }, [store]);

  const load = useCallback(async (): Promise<Loaded> => {
    try {
      const [bindings, mandates, rev] = await Promise.all([
        store.listBindings(),
        store.listMandates(),
        loadRevocationState(store),
      ]);
      const items: Item[] = [
        ...bindings.map((b): Item => ({ id: b.id, kind: 'binding', agentDid: b.agentDid, expiresAt: b.expiresAt })),
        ...mandates.map((m): Item => ({ id: m.id, kind: 'mandate', agentDid: m.agentDid, expiresAt: m.expiresAt, credential: m.credential })),
      ];
      if (rev.state === 'damaged') return { state: 'damaged', items };
      return { state: 'ready', items, list: rev.list, listText: rev.text };
    } catch {
      return { state: 'failed' };
    }
  }, [store]);

  useEffect(() => {
    let live = true;
    void load().then((next) => {
      if (live) setLoaded(next);
    });
    void gate.mode().then(
      (m) => {
        if (live) setPolicy(m === 'policy');
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [load, gate]);

  // Requirement 13.11: show the published version and whether the host has the list.
  useEffect(() => {
    let live = true;
    void (async () => {
      await refreshVersion();
      const deps = publishDepsFrom(services);
      if (deps === undefined) return;
      const outcome = await syncOnOpen(deps);
      const rev = await loadRevocationState(store).catch(() => undefined);
      const listHasIds = rev !== undefined && rev.state === 'ready' && rev.list.ids.length > 0;
      if (!live) return;
      setPub(stateFromSync(outcome, listHasIds));
      await refreshVersion();
    })();
    return () => {
      live = false;
    };
  }, [services, store, refreshVersion]);

  const retry = async (): Promise<void> => {
    const deps = publishDepsFrom(services);
    if (deps === undefined || pub.status !== 'not_published') return;
    setPubBusy(true);
    setPubFailed(false);
    const outcome = await retryPublish(deps, pub.retry);
    setPub(stateFromOutcome(outcome));
    setPubFailed(!outcome.ok);
    await refreshVersion();
    setPubBusy(false);
  };

  const flow = useFlow(async (): Promise<FlowOutcome> => {
    if (target === undefined) return { ok: false, reason: errors.revocation.failed };
    const args = {
      id: target.id,
      ...(alsoMandates && target.kind === 'binding' ? { alsoMandatesFor: target.agentDid } : {}),
    };
    // Requirement 13.3, with one Passkey check for the revoke, the signature and the publish.
    // Without publish settings, only the local revocation runs, as before.
    const publishDeps = publishDepsFrom(services);
    const { result, publish } =
      publishDeps !== undefined
        ? await revokeAndPublish(args, publishDeps)
        : { result: await revokeCredential(args, { gate, store, ledger }), publish: undefined };
    if (!result.ok) return { ok: false, reason: flowErrorMessage(result.error) };
    setLoaded(await load());
    setTarget(undefined);
    setAlsoMandates(false);
    setMessage({ ok: true, text: text.revocation.done });
    // A failed publish keeps the id in the local list; the next open retries (13.7).
    if (publish !== undefined) {
      setPub(stateFromOutcome(publish));
      setPubFailed(false);
      await refreshVersion();
    }
    return { ok: true };
  });

  const openDialog = (item: Item): void => {
    setMessage(undefined);
    setAlsoMandates(false);
    setTarget(item);
  };

  /** Dismissing never reaches the gate, so no Passkey check is requested (Requirement 13.12). */
  const dismiss = (): void => {
    setTarget(undefined);
    setAlsoMandates(false);
  };

  const copyList = async (listText: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(listText);
      setMessage({ ok: true, text: text.revocation.listCopied });
    } catch {
      setMessage({ ok: false, text: errors.revocation.copyFailed });
    }
  };

  /** Fallback for 	tt-pay mandate import: puts the signed mandate on the clipboard. */
  const copyMandate = async (credential: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(credential);
      setMessage({ ok: true, text: paymentUi.mandateCopied });
    } catch {
      setMessage({ ok: false, text: paymentUi.copyFailed });
    }
  };
  const exportList = (listText: string): void => {
    const a = document.createElement('a');
    a.href = `data:application/json;charset=utf-8,${encodeURIComponent(listText)}`;
    a.download = 'revocation-list.txt';
    a.click();
    setMessage({ ok: true, text: text.revocation.listExported });
  };

  const confirmReset = async (): Promise<void> => {
    const ok = await resetRevocationList(store, true);
    if (ok) {
      setLoaded(await load());
      setMessage({ ok: true, text: text.revocation.resetDone });
    } else {
      setMessage({ ok: false, text: errors.revocation.resetFailed });
    }
    setResetting(false);
  };

  const now = clock();
  const items = loaded.state === 'ready' || loaded.state === 'damaged' ? loaded.items : [];
  const hasMandates = (agentDid: Did): boolean => items.some((i) => i.kind === 'mandate' && i.agentDid === agentDid);

  return (
    <ScreenFrame id="agents" title={text.binding.list}>
      {policy ? <PolicyNotice /> : null}
      <ProgressButton
        label={labels.bindNewAgent}
        onClick={() => {
          window.location.hash = routeHash('bind');
        }}
      />
      {loaded.state === 'loading' ? <p role="status">{text.revocation.loading}</p> : null}
      {loaded.state === 'failed' ? <p role="alert">{errors.revocation.loadFailed}</p> : null}
      {message !== undefined ? <p role={message.ok ? 'status' : 'alert'}>{message.text}</p> : null}
      {flow.status.state === 'failed' ? <p role="alert">{flow.status.reason}</p> : null}

      {loaded.state === 'damaged' ? (
        <div data-testid="list-damaged">
          <p role="alert">{errors.revocation.listDamaged}</p>
          <ProgressButton label={labels.resetList} variant="secondary" onClick={() => setResetting(true)} />
        </div>
      ) : null}

      {(loaded.state === 'ready' || loaded.state === 'damaged') && items.length === 0 ? (
        <p data-testid="agents-empty">{text.revocation.listEmpty}</p>
      ) : null}

      {loaded.state === 'ready' || loaded.state === 'damaged' ? (
        <ul>
          {items.map((item) => {
            const status: CredentialStatus | undefined =
              loaded.state === 'ready' ? credentialStatus(loaded.list, item, now) : undefined;
            return (
              <li key={`${item.kind}:${item.id}`} data-testid="agent-item">
                <dl>
                  <dt>{item.kind === 'binding' ? text.revocation.kindBinding : text.revocation.kindMandate}</dt>
                  <dd data-testid="item-kind">{item.kind}</dd>
                  <dt>{text.revocation.idLabel}</dt>
                  <dd data-testid="item-id" style={{ overflowWrap: 'anywhere' }}>{item.id}</dd>
                  <dt>{text.revocation.agentLabel}</dt>
                  <dd data-testid="item-agent" style={{ overflowWrap: 'anywhere' }}>{item.agentDid}</dd>
                  <dt>{text.revocation.expiresLabel}</dt>
                  <dd>
                    <time dateTime={new Date(item.expiresAt).toISOString()}>
                      {new Date(item.expiresAt).toISOString().slice(0, 10)}
                    </time>
                  </dd>
                  {status !== undefined ? (
                    <dd data-testid="item-status">{STATUS_TEXT[status]}</dd>
                  ) : null}
                </dl>
                {status === 'active' && item.kind === 'mandate' && item.credential !== undefined ? (
                  <ProgressButton
                    label={paymentUi.copyMandate}
                    variant="secondary"
                    onClick={() => void copyMandate(item.credential as string)}
                  />
                ) : null}
                {status === 'active' ? (
                  <ProgressButton label={labels.revoke} variant="secondary" onClick={() => openDialog(item)} />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {loaded.state === 'ready' ? (
        <section aria-labelledby="revocation-list-title">
          <h2 id="revocation-list-title">{text.revocation.listTitle}</h2>
          <PublishStatus state={pub} version={pubVersion} busy={pubBusy} failed={pubFailed} onRetry={() => void retry()} />
          <pre data-testid="revocation-list-text" style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
            {loaded.listText}
          </pre>
          <ProgressButton label={labels.copyList} variant="secondary" onClick={() => void copyList(loaded.listText)} />
          <ProgressButton label={labels.exportList} variant="secondary" onClick={() => exportList(loaded.listText)} />
        </section>
      ) : null}

      {target !== undefined ? (
        <div role="dialog" aria-modal="true" aria-labelledby="revoke-title" data-testid="revoke-dialog">
          <h2 id="revoke-title">
            {target.kind === 'binding' ? text.revocation.confirmBinding : text.revocation.confirmMandate}
          </h2>
          <p style={{ overflowWrap: 'anywhere' }}>
            {target.id} · {target.agentDid}
          </p>
          {target.kind === 'binding' && hasMandates(target.agentDid) ? (
            <label>
              <input
                type="checkbox"
                checked={alsoMandates}
                disabled={flow.running}
                onChange={(e) => setAlsoMandates(e.target.checked)}
              />{' '}
              {text.revocation.alsoMandates}
            </label>
          ) : null}
          {flow.running ? <p role="status">{text.revocation.signing}</p> : null}
          <ProgressButton label={labels.revoke} busy={flow.running} onClick={flow.start} />
          <ProgressButton label={labels.cancel} variant="secondary" disabled={flow.running} onClick={dismiss} />
        </div>
      ) : null}

      {resetting ? (
        <div role="dialog" aria-modal="true" aria-labelledby="reset-list-title" data-testid="reset-list-dialog">
          <h2 id="reset-list-title">{text.revocation.resetTitle}</h2>
          <p>{text.revocation.resetBody}</p>
          <ProgressButton label={labels.confirmResetList} onClick={() => void confirmReset()} />
          <ProgressButton label={labels.cancel} variant="secondary" onClick={() => setResetting(false)} />
        </div>
      ) : null}
    </ScreenFrame>
  );
}

import { useEffect, useState, type JSX } from 'react';
import { ownerFingerprint, type Did } from '@trick-or-trust/seal';
import { useApp } from '../../app-context.js';
import type { UnlockMode } from '../../store/types.js';
import { errors, labels, text } from '../messages.js';
import { PolicyNotice } from '../PolicyNotice.js';
import { ProgressButton } from '../ProgressButton.js';
import { ScreenFrame } from './ScreenFrame.js';

type State =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error' }
  | {
      readonly kind: 'ready';
      readonly did: string;
      readonly mode: UnlockMode;
      readonly hasPerson: boolean;
      /** Short fingerprint of the Owner DID; undefined when it cannot be computed. */
      readonly fingerprint: string | undefined;
    };

/** Shows the full Owner_Did, the credential status and, in Policy_Mode, the persistent notice. */
export function Identity(): JSX.Element {
  const { services } = useApp();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');

  const copyDid = async (did: string): Promise<void> => {
    try {
      if (navigator.clipboard === undefined) throw new Error('no clipboard');
      await navigator.clipboard.writeText(did);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  };

  useEffect(() => {
    let live = true;
    (async () => {
      const [owner, persons] = await Promise.all([services.store.getOwner(), services.store.listPersons()]);
      if (!live) return;
      if (owner === undefined) {
        setState({ kind: 'error' });
        return;
      }
      const fp = await ownerFingerprint(owner.did as Did).catch(() => undefined);
      if (!live) return;
      setState({
        kind: 'ready',
        did: owner.did,
        mode: owner.mode,
        hasPerson: persons.length > 0,
        fingerprint: fp !== undefined && fp.ok ? fp.value : undefined,
      });
    })().catch(() => {
      if (live) setState({ kind: 'error' });
    });
    return () => {
      live = false;
    };
  }, [services]);

  return (
    <ScreenFrame id="identity" title={text.identity.title}>
      {state.kind === 'loading' ? <p role="status">{text.progress.working}</p> : null}
      {state.kind === 'error' ? <p role="alert">{errors.unlock.keyMissing}</p> : null}
      {state.kind === 'ready' ? (
        <>
          {state.mode === 'policy' ? <PolicyNotice /> : null}
          <p>{text.identity.didLabel}</p>
          <code data-testid="owner-did" style={{ overflowWrap: 'anywhere' }}>
            {state.did}
          </code>
          <ProgressButton label={labels.copy} variant="secondary" onClick={() => void copyDid(state.did)} />
          {copy === 'copied' ? <p role="status">{text.identity.copied}</p> : null}
          {copy === 'failed' ? <p role="alert">{errors.identity.copyFailed}</p> : null}
          {state.fingerprint !== undefined ? (
            <p data-testid="owner-fingerprint">
              {text.identity.fingerprintLabel}: <code>{state.fingerprint}</code>
            </p>
          ) : null}
          <p>{state.hasPerson ? text.identity.hasCredential : text.identity.noCredential}</p>
        </>
      ) : null}
    </ScreenFrame>
  );
}

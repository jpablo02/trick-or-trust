import { useEffect, useState, type JSX } from 'react';
import { useApp } from '../../app-context.js';
import type { UnlockMode } from '../../store/types.js';
import { errors, text } from '../messages.js';
import { PolicyNotice } from '../PolicyNotice.js';
import { ScreenFrame } from './ScreenFrame.js';

type State =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error' }
  | { readonly kind: 'ready'; readonly did: string; readonly mode: UnlockMode; readonly hasPerson: boolean };

/** Shows the full Owner_Did, the credential status and, in Policy_Mode, the persistent notice. */
export function Identity(): JSX.Element {
  const { services } = useApp();
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    (async () => {
      const [owner, persons] = await Promise.all([services.store.getOwner(), services.store.listPersons()]);
      if (!live) return;
      if (owner === undefined) setState({ kind: 'error' });
      else setState({ kind: 'ready', did: owner.did, mode: owner.mode, hasPerson: persons.length > 0 });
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
          <p>{state.hasPerson ? text.identity.hasCredential : text.identity.noCredential}</p>
        </>
      ) : null}
    </ScreenFrame>
  );
}

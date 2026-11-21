import { useState, type JSX } from 'react';
import { useApp } from '../../app-context.js';
import { runSetup, type SetupResult } from '../../flows/setup.js';
import type { UnlockMode } from '../../store/types.js';
import { errors, labels, text } from '../messages.js';
import { OWNER_CHANGED_EVENT, routeHash } from '../router.js';
import { PolicyNotice } from '../PolicyNotice.js';
import { PrfLossNotice } from '../PrfLossNotice.js';
import { ProgressButton } from '../ProgressButton.js';
import { useFlow, type FlowOutcome } from '../useFlow.js';
import { ScreenFrame } from './ScreenFrame.js';

function failureMessage(result: Extract<SetupResult, { ok: false }>): string {
  const { error } = result;
  switch (error.code) {
    // Names the missing capability (Requirement 1.9).
    case 'missing_capability':
      return error.message;
    case 'passkey_not_registered':
    case 'passkey_check_failed':
      return errors.setup.passkeyNotRegistered;
    default:
      return errors.setup.setupFailed;
  }
}

/**
 * First-run setup. Once the mode is known (after `runSetup`), the matching notice is shown
 * and the Owner can only continue after seeing it (Requirements 2.11, 2.14).
 */
export function Onboarding(): JSX.Element {
  const { services } = useApp();
  const [mode, setMode] = useState<UnlockMode | undefined>(undefined);

  const flow = useFlow(async (ctx): Promise<FlowOutcome> => {
    ctx.progress(text.setup.registering);
    const result = await runSetup({
      port: services.port,
      store: services.store,
      clock: services.clock,
      origin: window.location.origin,
      rpId: window.location.hostname,
    });
    if (!result.ok) return { ok: false, reason: failureMessage(result) };
    setMode(result.owner.mode);
    return { ok: true };
  });

  const finished = flow.status.state === 'done' && mode !== undefined;

  const onContinue = (): void => {
    window.location.hash = routeHash('identity');
    window.dispatchEvent(new Event(OWNER_CHANGED_EVENT));
  };

  return (
    <ScreenFrame id="onboarding" title={text.setup.title}>
      <p>{text.setup.intro}</p>
      {finished ? (
        <>
          <p role="status">{text.setup.done}</p>
          {mode === 'prf' ? <PrfLossNotice /> : <PolicyNotice />}
          <ProgressButton label={labels.continue} onClick={onContinue} />
        </>
      ) : (
        <>
          {flow.status.state === 'running' ? (
            <p role="status">{flow.status.progress ?? text.progress.working}</p>
          ) : null}
          {flow.status.state === 'failed' ? <p role="alert">{flow.status.reason}</p> : null}
          <ProgressButton label={labels.startSetup} busy={flow.running} onClick={flow.start} />
        </>
      )}
    </ScreenFrame>
  );
}

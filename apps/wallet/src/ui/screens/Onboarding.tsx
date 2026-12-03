import { useState, type JSX } from 'react';
import { useApp } from '../../app-context.js';
import { runSetup, type SetupResult } from '../../flows/setup.js';
import type { UnlockMode } from '../../store/types.js';
import { errors, labels, text } from '../messages.js';
import { DemoCard } from '../DemoCard.js';
import { Ghost, type GhostState } from '../Ghost.js';
import { useInstallPrompt } from '../InstallButton.js';
import { OWNER_CHANGED_EVENT, routeHash } from '../router.js';
import { PolicyNotice } from '../PolicyNotice.js';
import { PrfLossNotice } from '../PrfLossNotice.js';
import { ProgressButton } from '../ProgressButton.js';
import { useFlow, type FlowOutcome } from '../useFlow.js';
import { ScreenFrame } from './ScreenFrame.js';

/** Fingerprint line icon: three nested arcs. Decorative, so it is hidden from assistive technology. */
export function FingerprintIcon(): JSX.Element {
  return (
    <svg
      className="welcome-fingerprint"
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4.5 11.5a7.5 7.5 0 0 1 15 0" />
      <path d="M7.5 13.5a4.5 4.5 0 0 1 9 0v2.5" />
      <path d="M10.5 13.5a1.5 1.5 0 0 1 3 0V19" />
    </svg>
  );
}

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
  const running = flow.status.state === 'running';
  const { canInstall, install } = useInstallPrompt();

  const onContinue = (): void => {
    window.location.hash = routeHash('identity');
    window.dispatchEvent(new Event(OWNER_CHANGED_EVENT));
  };

  // The Ghost and its speech cloud follow the setup step: waiting while it runs, approved when the key is ready
  // (wallet-ghost-polish 12.3).
  // The welcome view is the idle or failed look, before the setup starts. Its title and intro line are not shown
  // (wallet-ghost-polish 12.1). The running and done steps keep them.
  const welcomeView = !running && !finished;
  const ghostState: GhostState = finished ? 'approved' : running ? 'waiting' : 'idle';
  const bubble = finished ? text.setup.bubbleDone : running ? text.setup.bubbleWaiting : text.setup.bubble;

  // The status line sits centered under the slogan. While the setup runs, three small dots pulse beside it.
  const statusLine = finished ? (
    <p role="status" className="welcome-status">
      {text.setup.done}
    </p>
  ) : flow.status.state === 'running' ? (
    <>
      <p role="status" className="welcome-status">
        {flow.status.progress ?? text.progress.working}
      </p>
      <span className="welcome-dots" aria-hidden="true">
        <span className="welcome-dot" />
        <span className="welcome-dot" />
        <span className="welcome-dot" />
      </span>
    </>
  ) : null;

  // The top of the welcome view: the Ghost with its speech cloud, the wordmark, the slogan and the status line
  // (wallet-ghost-polish 12.1 and 12.3).
  const welcomeHeader = (
    <>
      <div className="home-ghost">
        <Ghost state={ghostState} className="welcome-ghost" />
        <p className="home-ghost-bubble welcome-bubble">{bubble}</p>
      </div>
      <p className="home-wordmark">
        {text.home.wordmarkStart} <span className="home-wordmark-accent">{text.home.wordmarkAccent}</span>{' '}
        {text.home.wordmarkEnd}
      </p>
      <p className="home-slogan">{text.home.slogan}</p>
      {statusLine}
    </>
  );

  return (
    <ScreenFrame
      id="onboarding"
      title={text.setup.title}
      className={welcomeView ? 'welcome-screen welcome-idle' : 'welcome-screen'}
      lead={welcomeHeader}
    >
      {welcomeView ? null : <p className="welcome-intro">{text.setup.intro}</p>}
      {finished ? (
        <>
          {mode === 'prf' ? <PrfLossNotice /> : <PolicyNotice />}
          {/* The Owner must read the notice above before continuing, so this button stays (wallet-ghost-polish 12.3). */}
          <ProgressButton label={labels.continue} onClick={onContinue} className="welcome-continue" />
        </>
      ) : (
        <>
          {flow.status.state === 'failed' ? <p role="alert">{flow.status.reason}</p> : null}
          {/* Container for the "How it feels" demo card (wallet-ghost-polish 12.2). It sits above the button with a gap.
              While the setup runs it stays in place but is invisible, so the layout does not jump (wallet-ghost-polish 12.3). */}
          <div
            className={running ? 'welcome-demo-slot welcome-hidden' : 'welcome-demo-slot'}
            data-testid="welcome-demo-slot"
          >
            <DemoCard />
          </div>
          <ProgressButton
            label={labels.startSetup}
            busy={flow.running}
            onClick={flow.start}
            className={running ? 'welcome-create welcome-hidden' : 'welcome-create'}
            icon={<FingerprintIcon />}
          />
          <p className="welcome-note" data-testid="welcome-note">
            {text.setup.keyNote}
            {canInstall ? (
              <>
                {text.setup.noteSeparator}
                <button type="button" className="welcome-install" onClick={() => install()}>
                  {text.setup.installAction}
                </button>
              </>
            ) : null}
          </p>
        </>
      )}
    </ScreenFrame>
  );
}

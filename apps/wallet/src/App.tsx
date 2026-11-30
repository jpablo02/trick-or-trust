import { useEffect, useState, type JSX } from 'react';
import { AppProvider, useApp, type AppServices } from './app-context.js';
import { publishDepsFrom, syncOnOpen } from './flows/revocation-triggers.js';
import { labels, text } from './ui/messages.js';
import { OfflineBanner } from './ui/OfflineBanner.js';
import { OWNER_CHANGED_EVENT, useRoute, type Route } from './ui/router.js';
import { Agents } from './ui/screens/Agents.js';
import { Approve } from './ui/screens/Approve.js';
import { Bind } from './ui/screens/Bind.js';
import { Challenges } from './ui/screens/Challenges.js';
import { Connect } from './ui/screens/Connect.js';
import { Credentials } from './ui/screens/Credentials.js';
import { Identity } from './ui/screens/Identity.js';
import { MandateForm } from './ui/screens/MandateForm.js';
import { OfferReview } from './ui/screens/OfferReview.js';
import { Onboarding } from './ui/screens/Onboarding.js';
import { Scan } from './ui/screens/Scan.js';
import { Settings } from './ui/screens/Settings.js';

const SCREENS: Record<Route, () => JSX.Element> = {
  onboarding: Onboarding,
  identity: Identity,
  credentials: Credentials,
  scan: Scan,
  offer: OfferReview,
  bind: Bind,
  challenges: Challenges,
  approve: Approve,
  mandate: MandateForm,
  connect: () => <Connect />,
  agents: Agents,
  settings: Settings,
};

const NAV: ReadonlyArray<readonly [Route, string]> = [
  ['identity', labels.nav.identity],
  ['scan', labels.nav.scan],
  ['challenges', labels.nav.approvals],
  ['agents', labels.nav.agents],
  ['settings', labels.nav.settings],
];

function Shell(): JSX.Element {
  const { services, online, issuance } = useApp();
  const [route, navigate] = useRoute();
  const [hasOwner, setHasOwner] = useState<boolean | undefined>(undefined);
  const [ownerVersion, setOwnerVersion] = useState(0);

  useEffect(() => {
    const bump = (): void => setOwnerVersion((v) => v + 1);
    window.addEventListener(OWNER_CHANGED_EVENT, bump);
    return () => window.removeEventListener(OWNER_CHANGED_EVENT, bump);
  }, []);

  useEffect(() => {
    let live = true;
    services.store.getOwner().then(
      (owner) => {
        if (live) setHasOwner(owner !== undefined);
      },
      () => {
        if (live) setHasOwner(false);
      },
    );
    return () => {
      live = false;
    };
  }, [services, route, ownerVersion]);

  // Requirement 13.4: once per start, when an Owner exists, compare with the host and re-send if behind.
  useEffect(() => {
    if (hasOwner !== true) return;
    const deps = publishDepsFrom(services);
    if (deps !== undefined) void syncOnOpen(deps);
  }, [hasOwner, services]);

  if (hasOwner === undefined) return <p role="status">{text.progress.working}</p>;
  // Without a key, only onboarding makes sense.
  const active: Route = hasOwner ? route : 'onboarding';
  const Screen = SCREENS[active];

  return (
    <>
      <OfflineBanner online={online} />
      {!issuance.enabled ? (
        <div className="banner" role="alert" data-testid="issuance-disabled">
          {issuance.reason}
        </div>
      ) : null}
      {hasOwner ? (
        <nav aria-label={text.appName} className="tab-bar">
          {NAV.map(([target, label]) => (
            <button
              key={target}
              type="button"
              className="tab"
              aria-current={active === target ? 'page' : undefined}
              onClick={() => navigate(target)}
            >
              {label}
            </button>
          ))}
        </nav>
      ) : null}
      <div className="shell">
        <main>
          <Screen />
        </main>
      </div>
    </>
  );
}

export function App({ services }: { services?: AppServices } = {}): JSX.Element {
  return (
    <AppProvider {...(services === undefined ? {} : { services })}>
      <Shell />
    </AppProvider>
  );
}

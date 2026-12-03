import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { AppProvider, useApp, type AppServices } from './app-context.js';
import { useRequestAnnouncements } from './ui/request-announce.js';
import { useWaitingRequests } from './ui/waiting-requests.js';
import { publishDepsFrom, syncOnOpen } from './flows/revocation-triggers.js';
import { InstallButton } from './ui/InstallButton.js';
import { labels, text } from './ui/messages.js';
import { OfflineBanner } from './ui/OfflineBanner.js';
import { OWNER_CHANGED_EVENT, useRoute, type Route } from './ui/router.js';
import { TabIcon, type TabIconName } from './ui/TabIcons.js';
import { Agents } from './ui/screens/Agents.js';
import { Approve } from './ui/screens/Approve.js';
import { Bind } from './ui/screens/Bind.js';
import { Challenges } from './ui/screens/Challenges.js';
import { Connect } from './ui/screens/Connect.js';
import { Credentials } from './ui/screens/Credentials.js';
import { Explain } from './ui/screens/Explain.js';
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
  explain: Explain,
};

const NAV: ReadonlyArray<readonly [Route, string, TabIconName]> = [
  ['identity', labels.nav.home, 'home'],
  ['scan', labels.nav.scan, 'scan'],
  ['challenges', labels.nav.approvals, 'requests'],
  ['agents', labels.nav.agents, 'agents'],
  ['settings', labels.nav.settings, 'settings'],
];

/** The tab that is current on a route. The "What I do" page is opened from Home, so it highlights Home. */
function tabFor(route: Route): Route {
  return route === 'explain' ? 'identity' : route;
}

/** The number of requests waiting, on the Requests tab. Hidden when none waits, so the tab label is unchanged then. */
function RequestsBadge(): JSX.Element | null {
  const { services } = useApp();
  const { waiting } = useWaitingRequests(services);
  if (waiting.length === 0) return null;
  const count = waiting.length > 99 ? '99+' : String(waiting.length);
  return (
    <span className="tab-badge" data-testid="requests-tab-badge" aria-hidden="true">
      {count}
    </span>
  );
}

function Shell(): JSX.Element {
  const { services, online, issuance } = useApp();
  // A request the service worker announces is listed on whatever screen is open.
  useRequestAnnouncements(services);
  const [route, navigate] = useRoute();
  // A new screen opens at the top of the page, at once and without animation. Only a route change scrolls. State
  // changes inside a screen, such as opening a section, keep the position. The first render keeps the browser's own.
  const shownRoute = useRef(route);
  useLayoutEffect(() => {
    if (shownRoute.current === route) return;
    shownRoute.current = route;
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [route]);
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
  const currentTab = tabFor(active);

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
          {NAV.map(([target, label, icon]) => (
            <button
              key={target}
              type="button"
              className={currentTab === target ? 'tab active' : 'tab'}
              aria-current={currentTab === target ? 'page' : undefined}
              onClick={() => navigate(target)}
            >
              <span className="tab-pill">
                <TabIcon name={icon} />
                <span className="tab-label">{label}</span>
                {target === 'challenges' ? <RequestsBadge /> : null}
              </span>
            </button>
          ))}
        </nav>
      ) : null}
      <div className={active === 'identity' ? 'shell shell--home' : 'shell'}>
        <main>
          <Screen />
        </main>
      </div>
      <div className="shell-host">
        {/* Home has its own install strip, and the first-run setup has its own install line, so the large button is not rendered on either. */}
        <InstallButton suppressed={active === 'identity' || active === 'onboarding'} />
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

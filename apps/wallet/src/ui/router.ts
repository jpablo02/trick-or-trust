import { useCallback, useEffect, useState } from 'react';

export const ROUTES = [
  'onboarding',
  'identity',
  'credentials',
  'scan',
  'offer',
  'bind',
  'challenges',
  'approve',
  'mandate',
  'connect',
  'agents',
  'settings',
  'explain',
] as const;

export type Route = (typeof ROUTES)[number];

export const DEFAULT_ROUTE: Route = 'identity';

/** Fired on `window` after setup or delete-all, so the shell re-reads whether an Owner exists. */
export const OWNER_CHANGED_EVENT = 'wallet:owner-changed';

/** Parses `#/name`. Unknown or empty hashes give the default route. */
export function parseRoute(hash: string): Route {
  const name = hash.replace(/^#\/?/, '').split(/[/?]/)[0] ?? '';
  return (ROUTES as readonly string[]).includes(name) ? (name as Route) : DEFAULT_ROUTE;
}

export function routeHash(route: Route): string {
  return `#/${route}`;
}

/** A tiny hash router: no dependency, works offline in the PWA. */
export function useRoute(): [Route, (route: Route) => void] {
  // Keep the full hash so a change that only touches the query (a new approval
  // link) still re-renders; screens such as Approve read the hash on render.
  const [hash, setHash] = useState<string>(() => window.location.hash);
  useEffect(() => {
    const onChange = (): void => setHash(window.location.hash);
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  const route = parseRoute(hash);
  const navigate = useCallback((next: Route) => {
    window.location.hash = routeHash(next);
  }, []);
  return [route, navigate];
}

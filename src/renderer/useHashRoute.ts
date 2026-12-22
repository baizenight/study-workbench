import { useEffect, useState } from 'react';
import { ROUTES, resolveHashRoute } from './router';

export function useHashRoute(): string {
  const [route, setRoute] = useState<string>(() => resolveHashRoute(window.location.hash));

  useEffect(() => {
    const rawHash = window.location.hash;
    if (rawHash === '' || rawHash === '#' || rawHash === '#/') {
      window.history.replaceState(null, '', `#${ROUTES.home}`);
    }

    const handleHashChange = (): void => {
      setRoute(resolveHashRoute(window.location.hash));
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  return route;
}

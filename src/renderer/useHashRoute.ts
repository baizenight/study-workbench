import { useEffect, useRef, useState } from 'react';
import { ROUTES, resolveHashRoute } from './router';
import type { UnsavedGuardRegistry } from './unsaved-guard';

/**
 * 同步 hash 路由到应用；当存在未保存修改守卫时，先询问确认再提交路由，
 * 覆盖侧边栏点击、浏览器前进/后退及任何直接修改 hash 的导航来源。
 */
export function useHashRoute(guard?: UnsavedGuardRegistry | null): string {
  const [route, setRoute] = useState<string>(() => resolveHashRoute(window.location.hash));
  const routeRef = useRef(route);
  routeRef.current = route;
  const guardRef = useRef<UnsavedGuardRegistry | null | undefined>(guard);
  guardRef.current = guard;
  const pendingRef = useRef(false);

  useEffect(() => {
    const rawHash = window.location.hash;
    if (rawHash === '' || rawHash === '#' || rawHash === '#/') {
      window.history.replaceState(null, '', `#${ROUTES.home}`);
    }

    const handleHashChange = (): void => {
      const nextRoute = resolveHashRoute(window.location.hash);
      const currentRoute = routeRef.current;
      if (nextRoute === currentRoute) return;
      const activeGuard = guardRef.current;
      if (!activeGuard || !activeGuard.isActive()) {
        routeRef.current = nextRoute;
        setRoute(nextRoute);
        return;
      }
      if (pendingRef.current) {
        window.history.replaceState(null, '', `#${currentRoute}`);
        return;
      }
      pendingRef.current = true;
      window.history.replaceState(null, '', `#${currentRoute}`);
      void activeGuard.confirmLeave().then((allowed) => {
        pendingRef.current = false;
        if (!allowed) return;
        window.history.replaceState(null, '', `#${nextRoute}`);
        routeRef.current = nextRoute;
        setRoute(nextRoute);
      });
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  return route;
}

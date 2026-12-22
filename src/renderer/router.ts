export const ROUTES = {
  home: '/home',
  todo: '/todo',
  timer: '/timer',
  stats: '/stats',
  inspiration: '/inspiration',
  management: '/management',
  library: '/library',
  profile: '/profile',
  workspace: '/workspace'
} as const;

export type RoutePath = (typeof ROUTES)[keyof typeof ROUTES];

export const DEFAULT_ROUTE: RoutePath = ROUTES.home;

export const MORE_ROUTES: readonly RoutePath[] = [ROUTES.stats, ROUTES.inspiration, ROUTES.management];

const KNOWN_ROUTES: ReadonlySet<string> = new Set(Object.values(ROUTES));

export function resolveHashRoute(hash: string): string {
  const withoutHash = hash.startsWith('#') ? hash.slice(1) : hash;
  const pathOnly = withoutHash.split('?')[0] ?? '';
  if (pathOnly.trim() === '' || pathOnly === '/') {
    return DEFAULT_ROUTE;
  }
  return pathOnly.startsWith('/') ? pathOnly : `/${pathOnly}`;
}

export function isKnownRoute(path: string): path is RoutePath {
  return KNOWN_ROUTES.has(path);
}

export function isMoreRoute(path: string): boolean {
  return (MORE_ROUTES as readonly string[]).includes(path);
}

export function navigate(path: string): void {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const nextHash = `#${normalized}`;
  if (window.location.hash !== nextHash) {
    window.location.hash = nextHash;
  }
  window.dispatchEvent(new Event('hashchange'));
}

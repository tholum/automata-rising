// Lightweight History API client-side router.

export type RouteMatch =
  | { page: 'home' }
  | { page: 'arena'; matchId?: string; tick?: number; seat?: number }
  | { page: 'lobby' }
  | { page: 'ladder' }
  | { page: 'profile'; name: string }
  | { page: 'replays' }
  | { page: 'lab' }
  | { page: 'account'; invite?: string }
  | { page: 'admin' }
  | { page: 'invite'; code: string };

export function parseRoute(pathname: string, search: string): RouteMatch {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const qs = new URLSearchParams(search);

  if (clean === '/' || clean === '/home') return { page: 'home' };

  if (clean === '/arena') {
    const t = qs.get('t');
    const s = qs.get('seat');
    return {
      page: 'arena',
      matchId: qs.get('match') ?? undefined,
      tick: t !== null && !Number.isNaN(Number(t)) ? Number(t) : undefined,
      seat: s !== null && !Number.isNaN(Number(s)) ? Number(s) : undefined,
    };
  }

  const matchM = clean.match(/^\/matches\/([^/]+)$/);
  if (matchM) {
    const t = qs.get('t');
    const s = qs.get('seat');
    return {
      page: 'arena',
      matchId: decodeURIComponent(matchM[1]),
      tick: t !== null && !Number.isNaN(Number(t)) ? Number(t) : undefined,
      seat: s !== null && !Number.isNaN(Number(s)) ? Number(s) : undefined,
    };
  }

  if (clean === '/lobby') return { page: 'lobby' };
  if (clean === '/ladder') return { page: 'ladder' };

  const profM = clean.match(/^\/players\/([^/]+)$/);
  if (profM) return { page: 'profile', name: decodeURIComponent(profM[1]) };

  if (clean === '/replays') return { page: 'replays' };
  if (clean === '/lab') return { page: 'lab' };

  if (clean === '/account') {
    return { page: 'account', invite: qs.get('invite') ?? undefined };
  }

  if (clean === '/admin') return { page: 'admin' };

  const invM = clean.match(/^\/i\/([^/]+)$/);
  if (invM) return { page: 'invite', code: decodeURIComponent(invM[1]) };

  return { page: 'home' };
}

type Listener = (route: RouteMatch) => void;
const listeners: Listener[] = [];

export function navigate(path: string, replace = false): void {
  const url = new URL(path, window.location.origin);
  const full = url.pathname + url.search + url.hash;
  if (replace) {
    window.history.replaceState(null, '', full);
  } else {
    window.history.pushState(null, '', full);
  }
  const route = parseRoute(url.pathname, url.search);
  for (const fn of listeners) fn(route);
}

export function onRoute(fn: Listener): () => void {
  listeners.push(fn);
  return () => {
    const idx = listeners.indexOf(fn);
    if (idx >= 0) listeners.splice(idx, 1);
  };
}

export function currentRoute(): RouteMatch {
  return parseRoute(window.location.pathname, window.location.search);
}

let initialized = false;
export function initRouter(): void {
  if (initialized) return;
  initialized = true;
  window.addEventListener('popstate', () => {
    const route = currentRoute();
    for (const fn of listeners) fn(route);
  });
}

export function navLink(
  href: string,
  text: string,
  className = ''
): HTMLAnchorElement {
  const a = document.createElement('a');
  a.href = href;
  if (className) a.className = className;
  a.textContent = text;
  a.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigate(href);
  });
  return a;
}

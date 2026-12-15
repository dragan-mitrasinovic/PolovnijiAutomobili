import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react';

export type Route =
  | { page: 'search' }
  | { page: 'feed' }
  | { page: 'listing'; id: number }
  | { page: 'compare' }
  | { page: 'market' }
  | { page: 'alerts'; tab: 'inbox' | 'searches' }
  | { page: 'favorites' }
  | { page: 'profile' }
  | { page: 'admin' };

export function parseRoute(pathname: string): Route {
  const p = pathname.replace(/\/+$/, '') || '/';
  const listing = /^\/oglas\/(\d{1,12})$/.exec(p);
  if (listing) return { page: 'listing', id: Number(listing[1]) };
  switch (p) {
    case '/feed':
      return { page: 'feed' };
    case '/uporedi':
      return { page: 'compare' };
    case '/trziste':
      return { page: 'market' };
    case '/alarmi':
      return { page: 'alerts', tab: 'inbox' };
    case '/alarmi/pretrage':
      return { page: 'alerts', tab: 'searches' };
    case '/omiljeni':
      return { page: 'favorites' };
    case '/profil':
      return { page: 'profile' };
    case '/admin':
      return { page: 'admin' };
    default:
      return { page: 'search' };
  }
}

const listeners = new Set<() => void>();
const scrolls = new Map<string, number>();

const IN_APP = { inApp: true };

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (to === location.pathname + location.search) return;
  scrolls.set(location.pathname, window.scrollY);
  if (opts.replace) history.replaceState(history.state ?? null, '', to);
  else history.pushState(IN_APP, '', to);
  listeners.forEach((l) => l());
}

export function savedScroll(pathname: string): number {
  return scrolls.get(pathname) ?? 0;
}

export function forgetScroll(pathname: string): void {
  scrolls.delete(pathname);
}

// A direct link has no in-app history to go back to.
export function back(fallback = '/'): void {
  if ((history.state as { inApp?: boolean } | null)?.inApp) history.back();
  else navigate(fallback, { replace: true });
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.pathname));
  useEffect(() => {
    const update = () => setRoute(parseRoute(location.pathname));
    listeners.add(update);
    window.addEventListener('popstate', update);
    return () => {
      listeners.delete(update);
      window.removeEventListener('popstate', update);
    };
  }, []);
  return route;
}

export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(href);
  };
  return <a href={href} onClick={handle} {...rest} />;
}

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

/** Pages opened inside the app carry this state, so "back" knows it stays in the app. */
const IN_APP = { inApp: true };

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (to === location.pathname + location.search) return;
  scrolls.set(location.pathname, window.scrollY);
  if (opts.replace) history.replaceState(history.state ?? null, '', to);
  else history.pushState(IN_APP, '', to);
  listeners.forEach((l) => l());
}

/** Where a page was scrolled when the user left it (restored when coming back). */
export function savedScroll(pathname: string): number {
  return scrolls.get(pathname) ?? 0;
}

/** The page starts over from the top next time (e.g. its list was reloaded). */
export function forgetScroll(pathname: string): void {
  scrolls.delete(pathname);
}

/** Back within the app; a page opened directly (e.g. from an email) goes to `fallback` instead of leaving. */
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

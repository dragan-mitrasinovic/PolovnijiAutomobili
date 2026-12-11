import { BarChart3, Bell, Newspaper, Search, Star, User } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect } from 'react';
import { Link, type Route, savedScroll, useRoute } from './lib/router';
import { feedUnseenState } from './lib/feed';
import { collectorPausedState, compareState, unseenState, updateState } from './lib/state';
import { useStore } from './lib/store';
import { AdminScreen } from './screens/Admin';
import { AlertsScreen } from './screens/Alerts';
import { CompareScreen } from './screens/Compare';
import { FavoritesScreen } from './screens/Favorites';
import { FeedScreen } from './screens/Feed';
import { ListingScreen } from './screens/Listing';
import { MarketScreen } from './screens/Market';
import { ProfileScreen } from './screens/Profile';
import { SearchScreen } from './screens/Search';

const TABS = [
  { href: '/', label: 'Pretraga', icon: Search, match: (r: Route) => r.page === 'search' },
  { href: '/feed', label: 'Feed', icon: Newspaper, match: (r: Route) => r.page === 'feed' },
  { href: '/trziste', label: 'Tržište', icon: BarChart3, match: (r: Route) => r.page === 'market' },
  { href: '/omiljeni', label: 'Omiljeni', icon: Star, match: (r: Route) => r.page === 'favorites' || r.page === 'compare' },
  { href: '/alarmi', label: 'Alarmi', icon: Bell, match: (r: Route) => r.page === 'alerts' },
  { href: '/profil', label: 'Profil', icon: User, match: (r: Route) => r.page === 'profile' || r.page === 'admin' },
];

function BottomNav({ route }: { route: Route }) {
  const badges: Record<string, number> = { '/alarmi': useStore(unseenState), '/feed': useStore(feedUnseenState) };
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] transition-[background-color]" aria-label="Glavni meni">
      <ul className="mx-auto flex max-w-2xl">
        {TABS.map((t) => {
          const active = t.match(route);
          const Icon = t.icon;
          return (
            <li key={t.href} className="flex-1">
              <Link href={t.href} aria-current={active ? 'page' : undefined} className={`relative flex flex-col items-center gap-0.5 py-2 text-[11px] font-semibold transition-colors ${active ? 'text-accent-text' : 'text-text-muted'}`}>
                <span className={`flex h-7 w-12 items-center justify-center rounded-full transition-colors ${active ? 'bg-accent-tint' : ''}`}>
                  <Icon size={21} strokeWidth={active ? 2.4 : 2} />
                </span>
                {t.label}
                {(badges[t.href] ?? 0) > 0 && (
                  <span className="absolute top-1 left-1/2 ml-2 min-w-5 rounded-full bg-bad px-1.5 text-[11px] leading-5 font-bold text-white">{badges[t.href]! > 99 ? '99+' : badges[t.href]}</span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function CompareTray({ route }: { route: Route }) {
  const ids = useStore(compareState);
  const show = ids.length > 0 && (route.page === 'listing' || route.page === 'search');
  return (
    <AnimatePresence>
      {show && (
        <motion.div initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }} className="fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+4.25rem)] z-30 flex justify-center px-4">
          <Link href="/uporedi" className="btn-primary rounded-full px-5 shadow-lg">
            ⇄ Uporedi ({ids.length})
          </Link>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function UpdatePrompt() {
  const version = useStore(updateState);
  if (!version) return null;
  return (
    <button type="button" onClick={() => location.reload()} className="fixed inset-x-4 top-[calc(env(safe-area-inset-top)+0.5rem)] z-[85] mx-auto max-w-sm rounded-2xl bg-accent px-4 py-3 text-sm font-bold text-on-accent shadow-xl">
      ✨ Stigla je nova verzija (v{version}). Dodirni za osvežavanje.
    </button>
  );
}

function PausedBanner() {
  if (!useStore(collectorPausedState)) return null;
  return (
    <div role="status" className="bg-warn-tint px-4 pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-2 text-center text-xs font-semibold text-warn-text">
      ⏸️ Prikupljanje oglasa je privremeno pauzirano. Novi oglasi i promene cena trenutno ne stižu.
    </div>
  );
}

export function App({ onSignOut }: { onSignOut: () => void }) {
  const route = useRoute();

  // The search list and the feed stay mounted under other pages, so coming back keeps their place.
  useEffect(() => {
    if (route.page === 'search') requestAnimationFrame(() => window.scrollTo({ top: savedScroll('/') }));
    else if (route.page === 'feed') requestAnimationFrame(() => window.scrollTo({ top: savedScroll('/feed') }));
    else if (route.page !== 'listing') window.scrollTo({ top: 0 });
  }, [route]);

  return (
    <>
      <PausedBanner />
      <div hidden={route.page !== 'search'}>
        <SearchScreen active={route.page === 'search'} />
      </div>
      <div hidden={route.page !== 'feed'}>
        <FeedScreen active={route.page === 'feed'} />
      </div>
      {route.page === 'listing' && <ListingScreen key={route.id} id={route.id} />}
      {route.page === 'compare' && <CompareScreen />}
      {route.page === 'market' && <MarketScreen />}
      {route.page === 'alerts' && <AlertsScreen tab={route.tab} />}
      {route.page === 'favorites' && <FavoritesScreen />}
      {route.page === 'profile' && <ProfileScreen onSignOut={onSignOut} />}
      {route.page === 'admin' && <AdminScreen />}
      <CompareTray route={route} />
      <BottomNav route={route} />
      <UpdatePrompt />
    </>
  );
}

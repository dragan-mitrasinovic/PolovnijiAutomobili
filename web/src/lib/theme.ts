import { useSyncExternalStore } from 'react';

// Keep in sync with web/public/theme.js, which applies the theme before first paint.
type Theme = 'light' | 'dark';

const THEME_KEY = 'polovnijiautomobili.theme';
const THEME_COLOR: Record<Theme, string> = { light: '#f3f4f9', dark: '#0f1222' };
const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)');

function storedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

let chosen: Theme | null = storedTheme();
const listeners = new Set<() => void>();

function isDark(): boolean {
  return chosen ? chosen === 'dark' : darkQuery().matches;
}

function changed(): void {
  const dark = isDark();
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[dark ? 'dark' : 'light']);
  for (const listener of listeners) listener();
}

const onSystemChange = () => {
  if (!chosen) changed();
};
const onStorage = (event: StorageEvent) => {
  if (event.key !== THEME_KEY) return;
  chosen = storedTheme();
  changed();
};

function subscribe(listener: () => void): () => void {
  if (!listeners.size) {
    darkQuery().addEventListener('change', onSystemChange);
    window.addEventListener('storage', onStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    darkQuery().removeEventListener('change', onSystemChange);
    window.removeEventListener('storage', onStorage);
  };
}

export function toggleTheme(): void {
  chosen = isDark() ? 'light' : 'dark';
  try {
    localStorage.setItem(THEME_KEY, chosen);
  } catch {
    // private mode: the choice lasts until reload
  }
  changed();
}

export function useTheme(): [dark: boolean, toggle: () => void] {
  return [useSyncExternalStore(subscribe, isDark), toggleTheme];
}

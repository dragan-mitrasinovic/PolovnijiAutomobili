import { useSyncExternalStore } from 'react';
import { load, save } from './storage';

export interface Store<T> {
  get(): T;
  set(next: T | ((prev: T) => T)): void;
  subscribe(fn: () => void): () => void;
}

/** A tiny shared state, optionally remembered in localStorage under `key`. */
export function createStore<T>(initial: T, key?: string, validate: (v: T) => T = (v) => v): Store<T> {
  let value = key ? validate(load(key, initial)) : initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      value = typeof next === 'function' ? (next as (prev: T) => T)(value) : next;
      if (key) save(key, value);
      listeners.forEach((l) => l());
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

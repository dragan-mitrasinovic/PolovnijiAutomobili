import { get } from './api';
import { createStore } from './store';

export const feedUnseenState = createStore(0);

let timer: ReturnType<typeof setTimeout> | null = null;

export function refreshFeedCount(): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    get<{ unseen: number }>('/api/feed/count')
      .then((r) => feedUnseenState.set(r.unseen))
      .catch(() => {
        // signed out or offline: the next refresh tries again
      });
  }, 300);
}

// A version change invalidates the feed without disturbing the current scroll position.
export const feedSearchesState = createStore(0);

export function searchesChanged(): void {
  feedSearchesState.set((n) => n + 1);
  refreshFeedCount();
}

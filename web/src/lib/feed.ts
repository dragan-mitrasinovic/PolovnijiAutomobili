import { get } from './api';
import { createStore } from './store';

/** Cars in the feed published since the person last opened it (the badge on its tab). */
export const feedUnseenState = createStore(0);

let timer: ReturnType<typeof setTimeout> | null = null;

/** Asks for the feed's unread count soon (several reasons in a row make one request). */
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

/** Bumped when saved searches change (saved, edited, deleted, put in or left out of the feed). */
export const feedSearchesState = createStore(0);

/** Saved searches changed: the feed reloads next time it's opened, and its badge is asked for again. */
export function searchesChanged(): void {
  feedSearchesState.set((n) => n + 1);
  refreshFeedCount();
}

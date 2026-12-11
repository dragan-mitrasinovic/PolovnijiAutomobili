import type { StreamMessage } from '../../../shared/types';
import { refreshFeedCount } from './feed';
import { collectorPausedState, freshState, unseenState, updateState } from './state';
import { APP_VERSION, compareVersions } from './version';

let source: EventSource | null = null;

/** Opens the live stream (new cars, inbox count, new versions); EventSource reconnects by itself. */
export function startLive(): void {
  if (source) return;
  source = new EventSource('/api/stream');
  source.onmessage = (e) => {
    let msg: StreamMessage;
    try {
      msg = JSON.parse(e.data) as StreamMessage;
    } catch {
      return;
    }
    if (msg.type === 'hello' && APP_VERSION !== 'dev' && compareVersions(msg.version, APP_VERSION) > 0) updateState.set(msg.version);
    // Connected (again) or new cars arrived: the feed's badge may have changed.
    if (msg.type === 'hello' || msg.type === 'listings') refreshFeedCount();
    if (msg.type === 'hello') collectorPausedState.set(msg.collectorPaused);
    if (msg.type === 'collector') collectorPausedState.set(msg.paused);
    if (msg.type === 'inbox') unseenState.set(msg.unseen);
    if (msg.type === 'listings') freshState.set((n) => n + msg.added);
  };
}

export function stopLive(): void {
  source?.close();
  source = null;
}

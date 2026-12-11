import type { ServerResponse } from 'node:http';
import type { StreamMessage } from '../shared/types';

interface Client {
  id: number;
  ip: string;
  /** null: not signed in (gets only hello/ping, nothing about listings or people). */
  userId: number | null;
  res: ServerResponse;
}

/** Drop clients that stop reading instead of buffering for them forever. */
const MAX_BUFFERED_BYTES = 1 << 20;

/** Server-Sent Events: tells open apps about new cars and new inbox items. */
export class Hub {
  private readonly clients = new Map<number, Client>();
  private nextId = 1;
  private readonly heartbeat: NodeJS.Timeout;
  private added = 0;
  private addedTimer: NodeJS.Timeout | null = null;

  constructor(
    heartbeatMs = 20_000,
    private readonly addedDebounceMs = 15_000,
  ) {
    this.heartbeat = setInterval(() => this.broadcast({ type: 'ping', serverNow: Date.now() }), heartbeatMs);
    this.heartbeat.unref();
  }

  get size(): number {
    return this.clients.size;
  }

  countForIp(ip: string): number {
    let n = 0;
    for (const c of this.clients.values()) if (c.ip === ip) n++;
    return n;
  }

  add(res: ServerResponse, ip: string, userId: number | null): number {
    const id = this.nextId++;
    this.clients.set(id, { id, ip, userId, res });
    const remove = () => this.clients.delete(id);
    res.once('close', remove);
    res.once('error', remove);
    return id;
  }

  send(id: number, msg: StreamMessage): void {
    const client = this.clients.get(id);
    if (client) this.write(client, frame(msg));
  }

  sendToUser(userId: number, msg: StreamMessage): void {
    const data = frame(msg);
    for (const c of [...this.clients.values()]) if (c.userId === userId) this.write(c, data);
  }

  /** Signed-in clients hear that new cars arrived, batched (a sweep can add hundreds in a minute). */
  listingsAdded(count: number): void {
    this.added += count;
    if (this.addedTimer) return;
    this.addedTimer = setTimeout(() => {
      this.addedTimer = null;
      const data = frame({ type: 'listings', added: this.added, at: Date.now() });
      this.added = 0;
      for (const c of [...this.clients.values()]) if (c.userId !== null) this.write(c, data);
    }, this.addedDebounceMs);
    this.addedTimer.unref();
  }

  broadcast(msg: StreamMessage): void {
    const data = frame(msg);
    for (const c of [...this.clients.values()]) this.write(c, data);
  }

  close(): void {
    clearInterval(this.heartbeat);
    if (this.addedTimer) clearTimeout(this.addedTimer);
    for (const c of this.clients.values()) c.res.end();
    this.clients.clear();
  }

  private write(c: Client, data: string): void {
    if (c.res.destroyed || c.res.writableEnded) {
      this.clients.delete(c.id);
      return;
    }
    if (c.res.writableLength > MAX_BUFFERED_BYTES) {
      c.res.destroy();
      this.clients.delete(c.id);
      return;
    }
    c.res.write(data);
  }
}

/** JSON never contains raw newlines, so every message is a single `data:` line. */
function frame(msg: StreamMessage): string {
  return `data: ${JSON.stringify(msg)}\n\n`;
}

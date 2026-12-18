// Lower numbers run first, FIFO within a priority.
export const PRIO = { probe: 0, urgent: 1, sweep: 2, backfill: 3 } as const;

interface Waiter {
  prio: number;
  seq: number;
  resolve: () => void;
  reject: (err: Error) => void;
}

export class ClosedError extends Error {
  constructor() {
    super('closed');
  }
}

export class Throttle {
  private waiters: Waiter[] = [];
  private lastAt: number | null = null;
  private pausedUntil = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  private closed = false;

  constructor(
    private interval: number,
    private readonly clock: () => number = Date.now,
  ) {}

  get intervalMs(): number {
    return this.interval;
  }

  set intervalMs(ms: number) {
    this.interval = ms;
    this.reschedule();
  }

  get queued(): number {
    return this.waiters.length;
  }

  get pausedUntilAt(): number | null {
    return this.pausedUntil > this.clock() ? this.pausedUntil : null;
  }

  acquire(prio: number): Promise<void> {
    if (this.closed) return Promise.reject(new ClosedError());
    return new Promise((resolve, reject) => {
      this.waiters.push({ prio, seq: this.seq++, resolve, reject });
      this.schedule();
    });
  }

  pause(untilAt: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, untilAt);
    this.reschedule();
  }

  resume(): void {
    this.pausedUntil = 0;
    this.reschedule();
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const w of this.waiters) w.reject(new ClosedError());
    this.waiters = [];
  }

  private reschedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.schedule();
  }

  private schedule(): void {
    if (this.timer || this.waiters.length === 0 || this.closed) return;
    const nextAt = Math.max(this.lastAt === null ? 0 : this.lastAt + this.intervalMs, this.pausedUntil);
    const wait = Math.max(0, nextAt - this.clock());
    this.timer = setTimeout(() => {
      this.timer = null;
      if (nextAt > this.clock()) return this.schedule();
      let best = 0;
      for (let i = 1; i < this.waiters.length; i++) {
        const w = this.waiters[i]!;
        const b = this.waiters[best]!;
        if (w.prio < b.prio || (w.prio === b.prio && w.seq < b.seq)) best = i;
      }
      const [w] = this.waiters.splice(best, 1);
      this.lastAt = this.clock();
      w!.resolve();
      this.schedule();
    }, wait);
    this.timer.unref?.();
  }
}

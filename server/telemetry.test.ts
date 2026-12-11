import { describe, expect, it } from 'vitest';
import { DAY, HOUR, MINUTE } from '../shared/time';
import { Store } from './db';
import { Telemetry, describeRefusal } from './telemetry';

const H0 = Date.UTC(2026, 11, 9, 10);

function setup() {
  const store = new Store(':memory:');
  const now = { t: H0 + 5 * MINUTE };
  return { store, now, telemetry: new Telemetry(store, () => now.t) };
}

const refusal = { status: 403, url: 'https://core.polovniautomobili.com/api/v1/classifieds/car/1', server: 'cloudflare', cfRay: 'r1', cfMitigated: null, retryAfter: null, contentType: 'text/html; charset=UTF-8', body: 'Attention Required! | Cloudflare' };

describe('telemetry', () => {
  it('counts requests per hour by outcome, with response times, new cars and minutes in trouble', () => {
    const { telemetry, now } = setup();
    telemetry.request('ok', 300);
    telemetry.request('ok', 500);
    telemetry.request('server_error', 100);
    telemetry.newCars(2);
    telemetry.sample('backoff');
    telemetry.sample('running');
    now.t += HOUR;
    telemetry.request('refused', 50, refusal);
    telemetry.request('network_error', 25_000);
    telemetry.sample('paused');

    expect(telemetry.since(H0)).toEqual({ requests: 5, refused: 1, serverErrors: 1, networkErrors: 1, avgMs: 5190, newCars: 2, backoffMin: 1, pausedMin: 1 });
    expect(telemetry.since(now.t)).toMatchObject({ requests: 2, refused: 1, networkErrors: 1, serverErrors: 0 });
  });

  it('reports every bucket of the period, empty ones too, and the events in it newest first', () => {
    const { telemetry, now } = setup();
    telemetry.event('start', 'v1');
    telemetry.request('ok', 100);
    now.t += 3 * HOUR;
    telemetry.request('refused', 10, refusal);
    const r = telemetry.report(2);
    expect(r.bucketMs).toBe(HOUR);
    expect(r.buckets).toHaveLength(48);
    expect(r.buckets.at(-1)).toMatchObject({ at: H0 + 3 * HOUR, requests: 1, refused: 1 });
    expect(r.buckets.at(-3)).toMatchObject({ at: H0 + HOUR, requests: 0, avgMs: null });
    expect(r.totals.requests).toBe(2);
    expect(r.events.map((e) => e.kind)).toEqual(['refused', 'start']);
    expect(r.events[0]!.detail).toBe(describeRefusal(refusal));

    const month = telemetry.report(30);
    expect(month.bucketMs).toBe(6 * HOUR);
    expect(month.buckets).toHaveLength(120);
    expect(month.buckets.slice(-2).map((b) => [b.at, b.requests])).toEqual([
      [H0 - 4 * HOUR, 1],
      [H0 + 2 * HOUR, 1],
    ]);
  });

  it('describes a refusal by what tells Cloudflare from PA', () => {
    expect(describeRefusal(refusal)).toBe('HTTP 403 · server cloudflare · cf-ray r1 · text/html · „Attention Required! | Cloudflare“ · core/api/v1/classifieds/car/1');
  });

  it('records a burst of refusals once, and forgets what is older than 90 days', () => {
    const { telemetry, store, now } = setup();
    for (let i = 0; i < 5; i++) telemetry.request('refused', 10, refusal);
    expect(store.get('SELECT COUNT(*) AS n FROM collector_events')).toEqual({ n: 1 });
    now.t += 91 * DAY;
    telemetry.event('start');
    telemetry.prune();
    expect(store.get('SELECT COUNT(*) AS n FROM pa_hourly')).toEqual({ n: 0 });
    expect(store.all('SELECT kind FROM collector_events')).toEqual([{ kind: 'start' }]);
  });
});

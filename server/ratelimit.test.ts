import { describe, expect, it } from 'vitest';
import { addressGroup } from './net';
import { RateLimiter } from './ratelimit';

describe('rate limiter', () => {
  it('allows a burst, then refills over the window', () => {
    const now = { t: 0 };
    const limiter = new RateLimiter(() => now.t);
    for (let i = 0; i < 3; i++) expect(limiter.take('a', 3, 60_000)).toBe(true);
    expect(limiter.take('a', 3, 60_000)).toBe(false);
    now.t += 20_000;
    expect(limiter.take('a', 3, 60_000)).toBe(true);
    expect(limiter.take('a', 3, 60_000)).toBe(false);
    expect(limiter.take('b', 3, 60_000)).toBe(true);
  });

  it('forgets idle clients once a minute, and the least recently seen ones beyond the cap', () => {
    const now = { t: 0 };
    const limiter = new RateLimiter(() => now.t, 3);
    for (const key of ['a', 'b', 'c']) limiter.take(key, 1, 60_000);
    limiter.take('a', 1, 60_000); // 'a' is now the most recent (and empty)
    limiter.take('d', 1, 60_000); // over the cap: 'b' goes
    expect(limiter.size).toBe(3);
    expect(limiter.take('a', 1, 60_000)).toBe(false);
    expect(limiter.take('b', 1, 60_000)).toBe(true);

    now.t += 61_000;
    limiter.take('e', 1, 60_000);
    expect(limiter.size).toBe(1);
  });
});

describe('address groups', () => {
  it('keeps IPv4 addresses and groups IPv6 by /64', () => {
    expect(addressGroup('203.0.113.7')).toBe('203.0.113.7');
    expect(addressGroup('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(addressGroup('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(addressGroup('2001:db8:1:2::9')).toBe('2001:db8:1:2::/64');
    expect(addressGroup('2001:DB8::1')).toBe('2001:db8:0:0::/64');
    expect(addressGroup('2001:db8:0:0:ffff::')).toBe('2001:db8:0:0::/64');
    expect(addressGroup('64:ff9b::192.0.2.33')).toBe('64:ff9b:0:0::/64');
    expect(addressGroup('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(addressGroup('::1')).toBe('0:0:0:0::/64');
    expect(addressGroup('local')).toBe('local');
  });
});

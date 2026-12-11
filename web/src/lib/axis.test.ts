import { describe, expect, it } from 'vitest';
import { compact, ticks } from './axis';

describe('chart axes', () => {
  it('picks round ticks and never prints a negative zero', () => {
    expect(ticks(0, 100_000)).toEqual([0, 50_000, 100_000]);
    expect(ticks(-0.5, 3)).toEqual([0, 1, 2, 3]);
    expect(Object.is(ticks(-2800, 77_000)[0], -0)).toBe(false);
    expect(compact(12_490)).toBe('12,5k');
    expect(compact(950)).toBe('950');
  });
});

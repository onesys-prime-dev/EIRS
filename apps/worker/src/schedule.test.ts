import { describe, expect, it } from 'vitest';
import { nextDailyPht } from './schedule.js';

describe('nextDailyPht', () => {
  it('runs later the same Philippine day', () => {
    // 00:00 PHT on 17 Dec is 16:00 UTC on 16 Dec.
    expect(nextDailyPht(0, 30, new Date('2026-12-16T16:00:00Z')).toISOString()).toBe(
      '2026-12-16T16:30:00.000Z',
    );
  });

  it('moves to the next Philippine day once the time has passed', () => {
    expect(nextDailyPht(0, 30, new Date('2026-12-16T17:00:00Z')).toISOString()).toBe(
      '2026-12-17T16:30:00.000Z',
    );
  });

  it('never returns the current instant', () => {
    expect(nextDailyPht(1, 30, new Date('2026-12-16T17:30:00Z')).toISOString()).toBe(
      '2026-12-17T17:30:00.000Z',
    );
  });

  it('handles the UTC date change (08:00 PHT is midnight UTC)', () => {
    expect(nextDailyPht(1, 30, new Date('2026-12-31T23:59:00Z')).toISOString()).toBe(
      '2027-01-01T17:30:00.000Z',
    );
  });
});

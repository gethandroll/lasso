import { describe, expect, it, vi } from 'vitest';
import { laterTimes } from '../src/later';

vi.stubEnv('TZ', 'America/Los_Angeles');

const byLabel = (now: Date) => Object.fromEntries(laterTimes(now).map((time) => [time.label, time.until]));

describe('laterTimes', () => {
  it('offers four times in order, with ISO strings', () => {
    const times = laterTimes(new Date('2026-12-09T20:30:00.000Z'));
    expect(times.map((time) => time.label)).toEqual(['1 hour', 'This evening', 'In the morning', 'In a week']);
    for (const time of times) expect(new Date(time.until).toISOString()).toBe(time.until);
  });

  it('computes them in the local time zone from a morning clock', () => {
    // 10:00 in Los Angeles, 9 December 2026.
    const times = byLabel(new Date('2026-12-09T18:00:00.000Z'));
    expect(times['1 hour']).toBe('2026-12-09T19:00:00.000Z');
    expect(times['This evening']).toBe('2026-12-10T02:00:00.000Z');
    expect(times['In the morning']).toBe('2026-12-10T16:00:00.000Z');
    expect(times['In a week']).toBe('2026-12-16T16:00:00.000Z');
  });

  it('after 18:00 the evening is tomorrow’s', () => {
    // 19:30 in Los Angeles, 9 December 2026.
    const times = byLabel(new Date('2026-12-10T03:30:00.000Z'));
    expect(times['1 hour']).toBe('2026-12-10T04:30:00.000Z');
    expect(times['This evening']).toBe('2026-12-11T02:00:00.000Z');
    expect(times['In the morning']).toBe('2026-12-10T16:00:00.000Z');
    expect(times['In a week']).toBe('2026-12-16T16:00:00.000Z');
  });

  it('before 08:00 the morning is today’s', () => {
    // 06:15 in Los Angeles, 9 December 2026.
    const times = byLabel(new Date('2026-12-09T14:15:00.000Z'));
    expect(times['In the morning']).toBe('2026-12-09T16:00:00.000Z');
    expect(times['This evening']).toBe('2026-12-10T02:00:00.000Z');
    expect(times['In a week']).toBe('2026-12-16T16:00:00.000Z');
  });

  it('a week on keeps 08:00 local across the clocks changing', () => {
    // 10:00 in Los Angeles, 28 October 2026: the clocks go back on 1 November, inside the week.
    const times = byLabel(new Date('2026-10-28T17:00:00.000Z'));
    expect(times['In a week']).toBe('2026-11-04T16:00:00.000Z');
  });
});

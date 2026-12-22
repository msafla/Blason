import { describe, expect, it } from 'vitest';
import { localMoment } from '../../src/server/clock';
import { addDays, diffDays } from '../../src/server/domain/civil-date';
import { dedupeKey } from '../../src/server/engine/alerts';
import { reachedThreshold } from '../../src/server/engine/expiry';
import { random } from '../helpers/harness';

const DEFAULT = [30, 14, 7, 3, 1, 0];

describe('reachedThreshold', () => {
  it('gives the reference table of the specification', () => {
    const at = (today: string) => reachedThreshold('2026-01-20', '2027-01-20', today, DEFAULT, 7);
    expect(at('2026-12-20')).toBeNull();
    expect(at('2026-12-21')).toBe(30);
    expect(at('2027-01-09')).toBe(14);
    expect(at('2027-01-20')).toBe(0);
    expect(at('2027-01-21')).toBe(-1);
    expect(at('2027-01-27')).toBe(-1);
    expect(at('2027-01-28')).toBe(-8);
  });

  it('A4: a 5-day key never reaches D-30, D-14 nor D-7', () => {
    const seen = new Set<number | null>();
    for (let day = 0; day <= 5; day += 1) {
      seen.add(
        reachedThreshold('2026-03-01', '2026-03-06', addDays('2026-03-01', day), DEFAULT, 7),
      );
    }
    expect([...seen]).toEqual([null, 3, 1, 0]);
  });

  it('never goes back, over 20,000 random calendars of outages', () => {
    const next = random(20_261_222);
    for (let run = 0; run < 20_000; run += 1) {
      const lifetime = 1 + Math.floor(next() * 400);
      const issued = '2026-01-01';
      const due = addDays(issued, lifetime);
      let today = issued;
      let previous = Number.POSITIVE_INFINITY;
      for (let step = 0; step < 12; step += 1) {
        const threshold = reachedThreshold(issued, due, today, DEFAULT, 7);
        if (threshold !== null) {
          expect(threshold).toBeLessThanOrEqual(previous);
          previous = threshold;
        }
        today = addDays(today, 1 + Math.floor(next() * 60));
      }
    }
  });
});

describe('civil dates (A17)', () => {
  it('counts exact days across daylight saving and a leap day', () => {
    expect(diffDays('2027-03-29', '2027-03-27')).toBe(2);
    expect(diffDays('2027-11-01', '2027-10-30')).toBe(2);
    expect(diffDays('2028-03-01', '2028-02-28')).toBe(2);
    expect(diffDays('2027-03-01', '2027-02-28')).toBe(1);
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('reads the wall clock of the zone, on both sides of the change', () => {
    expect(localMoment('2027-03-28T00:59:00Z', 'Europe/Paris')).toMatchObject({ time: '01:59' });
    expect(localMoment('2027-03-28T01:00:00Z', 'Europe/Paris')).toMatchObject({ time: '03:00' });
    expect(localMoment('2026-12-31T23:30:00Z', 'Europe/Paris')).toEqual({
      date: '2027-01-01',
      time: '00:30',
      weekday: 5,
    });
    expect(localMoment('2027-01-01T03:00:00Z', 'America/New_York').date).toBe('2026-12-31');
  });
});

describe('deduplication key', () => {
  const base = {
    version_id: 'v',
    kind: 'expiry',
    due_on: '2027-01-20',
    threshold: 7,
    episode: 'e',
    target: 'C1',
  };
  it('is stable, and changes with every part', () => {
    expect(dedupeKey({ ...base })).toBe(dedupeKey(base));
    const variants = [
      { version_id: 'w' },
      { kind: 'review' },
      { due_on: '2027-01-21' },
      { threshold: 3 },
      { episode: 'f' },
      { target: 'C2' },
    ].map((change) => dedupeKey({ ...base, ...change }));
    expect(new Set([dedupeKey(base), ...variants]).size).toBe(7);
  });
});

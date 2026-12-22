import type { CivilDate } from '../shared/schemas';

export type Clock = {
  nowUtc(): string;
  monotonicMs(): number;
};

export type LocalMoment = { date: CivilDate; time: string; weekday: number };

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
  let format = formatters.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timezone, format);
  }
  return format;
}

/** Civil date and wall-clock time of an instant in a zone, daylight saving included. */
export function localMoment(nowUtc: string, timezone: string): LocalMoment {
  const parts = formatter(timezone).formatToParts(new Date(nowUtc));
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  const date = `${value('year')}-${value('month')}-${value('day')}`;
  return { date, time: `${value('hour')}:${value('minute')}`, weekday: weekdayOf(date) };
}

/** ISO weekday: Monday is 1, Sunday is 7. */
export function weekdayOf(date: CivilDate): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
}

export function systemClock(): Clock {
  return {
    nowUtc: () => new Date().toISOString(),
    monotonicMs: () => performance.now(),
  };
}

/** Clock that starts at a chosen moment, then runs: demo mode. */
export function startingClock(from: string): Clock {
  const offset = Date.parse(from) - Date.now();
  return {
    nowUtc: () => new Date(Date.now() + offset).toISOString(),
    monotonicMs: () => performance.now(),
  };
}

/** Clock moved by hand: tests and demo data, where nothing ever waits. */
export class ManualClock implements Clock {
  private ms: number;
  constructor(nowUtc: string) {
    this.ms = Date.parse(nowUtc);
  }
  nowUtc(): string {
    return new Date(this.ms).toISOString();
  }
  monotonicMs(): number {
    return this.ms;
  }
  set(nowUtc: string): void {
    this.ms = Date.parse(nowUtc);
  }
  advance(ms: number): void {
    this.ms += ms;
  }
}

import { type CivilDate, daysInMonth } from '../../shared/schemas';

export type CivilDateParts = { year: number; month: number; day: number };

export function parseCivilDate(value: string): CivilDateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

export function formatCivilDate(parts: CivilDateParts): CivilDate {
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(
    parts.day,
  ).padStart(2, '0')}`;
}

/** Days since 1970-01-01, from calendar arithmetic only (no zone, no DST). */
function dayNumber(date: CivilDate): number {
  const parts = parseCivilDate(date);
  if (!parts) throw new Error('invalid_date');
  return Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000;
}

/** Whole days from `b` to `a`: positive when `a` is later. */
export function diffDays(a: CivilDate, b: CivilDate): number {
  return dayNumber(a) - dayNumber(b);
}

export function addDays(date: CivilDate, days: number): CivilDate {
  return new Date((dayNumber(date) + days) * 86_400_000).toISOString().slice(0, 10);
}

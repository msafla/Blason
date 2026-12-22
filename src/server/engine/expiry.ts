import type { CivilDate } from '../../shared/schemas';
import { diffDays } from '../domain/civil-date';

/**
 * Most urgent threshold already reached, or null. Negative values are the
 * expired alert (-1) and its repeats. Pure: no clock, no database.
 */
export function reachedThreshold(
  issuedOn: CivilDate,
  dueOn: CivilDate,
  today: CivilDate,
  thresholds: number[],
  repeatDays: number,
): number | null {
  const left = diffDays(dueOn, today);
  if (left < 0) return -1 - repeatDays * Math.floor((-left - 1) / repeatDays);

  // A 5-day token must not raise a "30 days left" alert on creation.
  const lifetime = diffDays(dueOn, issuedOn);
  const reached = thresholds
    .filter((threshold) => threshold === 0 || threshold < lifetime)
    .filter((threshold) => threshold >= left);
  return reached.length > 0 ? Math.min(...reached) : null;
}

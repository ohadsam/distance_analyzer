// The cool-down walk after a run, measured by itself (pure: no DOM, no storage, time is passed in). It starts when the run is saved and ends after a long stop
// (a few minutes without moving), on the person's tap, or after a cap. It is saved WITH the run (record.cooldown) and never added to the run's own totals.
import { newWorkout, addFix, kcal } from './workout.js';

export const COOL = { stopMs: 180000, maxMs: 40 * 60000, minM: 20 };

export const newCool = (now) => ({ w: newWorkout('walk', now), startedAt: now, lastMoveAt: now });

/** Feeds a GPS fix; the last time the person actually moved is remembered (an idle tail is not part of the walk). Returns true when the fix was used. */
export function coolFix(c, fix) {
  const d0 = c.w.distanceM, ok = addFix(c.w, fix);
  if (ok && c.w.distanceM > d0 && fix.t > c.lastMoveAt) c.lastMoveAt = fix.t;
  return ok;
}
/** True once the walk is over by itself: a long stop, or the cap. */
export const coolOver = (c, now) => now - c.lastMoveAt >= COOL.stopMs || now - c.startedAt >= COOL.maxMs;
/** What the walk comes to so far, or null while it is too short to keep: { distM, movingMs, elapsedMs (up to the last movement), kcal }. */
export function coolResult(c, weightKg = 70) {
  const distM = Math.round(c.w.distanceM); if (distM < COOL.minM) return null;
  return { distM, movingMs: Math.round(c.w.movingMs), elapsedMs: Math.max(0, Math.round(c.lastMoveAt - c.startedAt)), kcal: kcal(c.w, weightKg) };
}

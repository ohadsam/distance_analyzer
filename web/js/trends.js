// Pure numbers for the History charts (no DOM, no storage): one value per workout or per period (progress), the same values per group (comparison), and the filters the charts share
// with the list (year, distance range). A value of 0 means "no value" (a pace needs at least 20 m).
import { paceSec, weekStart } from './stats.js';
import { kcal } from './workout.js';
import { hasAnyTag, NONE } from './tags.js';

export const METRICS = ['pace', 'speed', 'distance', 'avgDistance', 'time', 'kcal', 'count'];
export const BUCKETS = ['workout', 'week', 'month', 'year'];
export const SPLITS = ['none', 'kind', 'tag'];
export const BY = ['workout', 'tag', 'kind', 'year', 'month', 'band'];
/** Distance ranges (metres, [from, to)). */
export const BANDS = [[0, 3000], [3000, 7000], [7000, 15000], [15000, Infinity]];
export const MAX_COMPARE = 12;

export const bandOf = (m) => BANDS.findIndex(([a, b]) => m >= a && m < b);
export const inBand = (w, band) => band === '' || band == null || bandOf(w.distanceM) === Number(band);
/** The calendar years that have workouts, newest first. */
export const yearsOf = (rows) => [...new Set(rows.map((w) => new Date(w.startedAt).getFullYear()))].sort((a, b) => b - a);
export const inYear = (w, year) => !year || new Date(w.startedAt).getFullYear() === Number(year);

/** One value (and how many workouts it covers) for a set of workouts. Pace and speed are weighted by distance and time, the rest add up (avgDistance averages). */
export function aggregate(rows, metric, weightKg = 70) {
  const n = rows.length; if (!n) return { value: 0, n: 0 };
  const m = rows.reduce((s, w) => s + w.distanceM, 0), ms = rows.reduce((s, w) => s + w.movingMs, 0); let value = 0;
  if (metric === 'pace') value = m >= 20 ? ms / 1000 / (m / 1000) : 0;
  else if (metric === 'speed') value = ms > 0 ? m / 1000 / (ms / 3600000) : 0;
  else if (metric === 'distance') value = m / 1000;
  else if (metric === 'avgDistance') value = m / 1000 / n;
  else if (metric === 'time') value = ms / 60000;
  else if (metric === 'kcal') value = rows.reduce((s, w) => s + kcal(w, weightKg), 0);
  else if (metric === 'count') value = n;
  return { value: Number.isFinite(value) ? value : 0, n };
}

/** The start (ms) of the period a workout belongs to: itself, its week (Sunday), month or year. */
export function bucketStart(ts, bucket) {
  const d = new Date(ts);
  if (bucket === 'week') return weekStart(ts);
  if (bucket === 'month') return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  if (bucket === 'year') return new Date(d.getFullYear(), 0, 1).getTime();
  return ts;
}

/** Splits the workouts into the lines of the chart: [{ key, rows }]. split: 'none' | 'kind' | 'tag' (tag ids from `tagIds`; "no tag" as NONE; a workout with two tags is in both). */
export function splitRows(rows, split, tagIds = []) {
  if (split === 'kind') return ['walk', 'run'].map((k) => ({ key: k, rows: rows.filter((w) => w.kind === k) })).filter((g) => g.rows.length);
  if (split === 'tag') return [...tagIds, NONE].map((id) => ({ key: id, rows: rows.filter((w) => hasAnyTag(w, [id])) })).filter((g) => g.rows.length);
  return [{ key: 'all', rows }];
}

/** The progress lines: [{ key, points: [{ t, value, n }] }] oldest first; a period without a value is left out. */
export function progress(rows, { metric = 'pace', bucket = 'month', split = 'none', tagIds = [], weightKg = 70 } = {}) {
  return splitRows(rows, split, tagIds).map(({ key, rows: r }) => {
    const by = new Map(); for (const w of r) { const t = bucketStart(w.startedAt, bucket); (by.get(t) || by.set(t, []).get(t)).push(w); }
    const points = [...by].sort((a, b) => a[0] - b[0]).map(([t, list]) => ({ t, ...aggregate(list, metric, weightKg) })).filter((p) => p.value > 0);
    return { key, points };
  }).filter((s) => s.points.length);
}

/** First and last value of a line and the difference: null with fewer than two points. */
export function change(points) { return points.length < 2 ? null : { from: points[0].value, to: points[points.length - 1].value, delta: points[points.length - 1].value - points[0].value }; }

/** The bars of the comparison: [{ key, n, value, t? }]. by: 'workout' (the latest MAX_COMPARE), 'tag', 'kind', 'year', 'month' (the latest MAX_COMPARE), 'band'. */
export function groups(rows, by, { metric = 'pace', tagIds = [], weightKg = 70 } = {}) {
  let list = [];
  if (by === 'workout') list = [...rows].sort((a, b) => a.startedAt - b.startedAt).slice(-MAX_COMPARE).map((w) => ({ key: String(w.startedAt), t: w.startedAt, rows: [w] }));
  else if (by === 'tag' || by === 'kind') list = splitRows(rows, by, tagIds);
  else if (by === 'year' || by === 'month') {
    const m = new Map(); for (const w of rows) { const t = bucketStart(w.startedAt, by); (m.get(t) || m.set(t, []).get(t)).push(w); }
    list = [...m].sort((a, b) => a[0] - b[0]).map(([t, r]) => ({ key: String(t), t, rows: r })); if (by === 'month') list = list.slice(-MAX_COMPARE);
  } else if (by === 'band') list = BANDS.map((_, i) => ({ key: String(i), rows: rows.filter((w) => bandOf(w.distanceM) === i) }));
  return list.map(({ key, t, rows: r }) => ({ key, ...(t ? { t } : {}), ...aggregate(r, metric, weightKg) })).filter((g) => g.n > 0 && g.value > 0);
}

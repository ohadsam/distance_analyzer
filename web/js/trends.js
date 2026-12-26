// Pure numbers for the History charts (no DOM, no storage): one value per workout or per period (progress), the same values per group (comparison), and the filters the charts share
// with the list (year, distance range). A value of 0 means "no value" (a pace needs at least 20 m).
import { paceSec, weekStart, weatherBucket, WEATHER_BUCKETS } from './stats.js';
import { kcal, markRows } from './workout.js';
import { hasAnyTag, NONE } from './tags.js';

export const METRICS = ['pace', 'speed', 'distance', 'avgDistance', 'time', 'kcal', 'count'];
export const BUCKETS = ['workout', 'week', 'month', 'year'];
export const SPLITS = ['none', 'kind', 'tag', 'daypart', 'weekday', 'weather', 'band'];
export const BY = ['workout', 'tag', 'kind', 'year', 'month', 'band', 'daypart', 'weekday', 'weather'];
export const TAG_MODES = ['any', 'all', 'none'];
export const DAYPARTS = ['morning', 'afternoon', 'evening', 'night'];
export const MAX_KM = 42, MAX_LAYERS = 3, MAX_LINES = 8; // eight line styles exist (colour AND dash pattern): a week of days fits
/** Distance ranges (metres, [from, to)). */
export const BANDS = [[0, 3000], [3000, 7000], [7000, 15000], [15000, Infinity]];
export const MAX_COMPARE = 12;

/** Time of day of a start: morning 05-12, afternoon 12-17, evening 17-21, night 21-05. */
export const daypartOf = (ts) => { const h = new Date(ts).getHours(); return h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 17 ? 'afternoon' : h >= 17 && h < 21 ? 'evening' : 'night'; };
/** Does the workout match the chosen tags: 'any' of them, 'all' of them, or 'none' of them ("no tag" = NONE counts as a tag); nothing chosen matches everything. */
export function tagMatch(w, ids, mode = 'any') {
  if (!ids?.length) return true; const has = (id) => (id === NONE ? !w.tags?.length : !!w.tags?.includes(id));
  return mode === 'all' ? ids.every(has) : mode === 'none' ? !ids.some(has) : ids.some(has);
}
/** Free filters of the History: dates ('YYYY-MM-DD', the end day included), distance in km, weather bucket. Empty = off. */
/** Midnight that ends the 'YYYY-MM-DD' day, by the calendar (a 23 or 25 hour day on a clock change is still one day); NaN for a bad date. */
const dayAfter = (iso) => { const [y, m, d] = String(iso).split('-').map(Number); return new Date(y, m - 1, d + 1).getTime(); };
export function inRange(w, { from = '', to = '', minKm = '', maxKm = '', weather = '' } = {}) {
  const km = w.distanceM / 1000;
  if (from && w.startedAt < new Date(`${from}T00:00:00`).getTime()) return false;
  if (to && w.startedAt >= dayAfter(to)) return false;
  if (minKm !== '' && Number.isFinite(Number(minKm)) && km < Number(minKm)) return false;
  if (maxKm !== '' && Number.isFinite(Number(maxKm)) && km > Number(maxKm)) return false;
  return !weather || weatherBucket(w.weather) === weather;
}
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
  if (split === 'daypart') return DAYPARTS.map((k) => ({ key: k, rows: rows.filter((w) => daypartOf(w.startedAt) === k) })).filter((g) => g.rows.length);
  if (split === 'weekday') return [0, 1, 2, 3, 4, 5, 6].map((d) => ({ key: `d${d}`, rows: rows.filter((w) => new Date(w.startedAt).getDay() === d) })).filter((g) => g.rows.length);
  if (split === 'weather') return WEATHER_BUCKETS.map((k) => ({ key: k, rows: rows.filter((w) => weatherBucket(w.weather) === k) })).filter((g) => g.rows.length);
  if (split === 'band') return BANDS.map((_, i) => ({ key: `b${i}`, rows: rows.filter((w) => bandOf(w.distanceM) === i) })).filter((g) => g.rows.length);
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
  else if (['tag', 'kind', 'daypart', 'weekday', 'weather'].includes(by)) list = splitRows(rows, by, tagIds);
  else if (by === 'year' || by === 'month') {
    const m = new Map(); for (const w of rows) { const t = bucketStart(w.startedAt, by); (m.get(t) || m.set(t, []).get(t)).push(w); }
    list = [...m].sort((a, b) => a[0] - b[0]).map(([t, r]) => ({ key: String(t), t, rows: r })); if (by === 'month') list = list.slice(-MAX_COMPARE);
  } else if (by === 'band') list = BANDS.map((_, i) => ({ key: String(i), rows: rows.filter((w) => bandOf(w.distanceM) === i) }));
  return list.map(({ key, t, rows: r }) => ({ key, ...(t ? { t } : {}), ...aggregate(r, metric, weightKg) })).filter((g) => g.n > 0 && g.value > 0);
}

/** Several numbers on one chart: one set of lines per metric (at most MAX_LAYERS metrics and MAX_LINES lines in all). Each line says which metric it is. */
export function progressLayers(rows, { metrics = ['pace'], ...rest } = {}) {
  const list = [...new Set(metrics)].slice(0, MAX_LAYERS), per = Math.floor(MAX_LINES / list.length), out = []; let limited = false;
  for (const metric of list) {
    const lines = progress(rows, { ...rest, metric }), keep = lines.length > per ? new Set([...lines].sort((a, b) => b.points.reduce((s, p) => s + p.n, 0) - a.points.reduce((s, p) => s + p.n, 0)).slice(0, per)) : null;
    if (keep) limited = true; for (const s of lines) if (!keep || keep.has(s)) out.push({ ...s, metric }); // too many groups for the styles: the ones with the most workouts stay
  }
  out.limited = limited; return out;
}

/** The pace (seconds per kilometre) of every full kilometre of a workout, from its kilometre splits (cumulative moving time); implausible values are left out. */
export function kmPaces(w) {
  if (!Array.isArray(w.splits) || !w.splits.length) return [];
  let prev = 0; return w.splits.slice(0, MAX_KM).map((s) => { const sec = (s.atMs - prev) / 1000; prev = s.atMs; return { km: s.km, sec }; }).filter((x) => Number.isFinite(x.sec) && x.sec >= 60 && x.sec <= 1800);
}
/** Average pace of kilometre 1, 2, 3... over the workouts (per line of the split): [{ key, points: [{ x: km, value, n }] }]. */
export function kmProfile(rows, split = 'none', tagIds = []) {
  let lines = splitRows(rows, split, tagIds); if (lines.length > MAX_LINES) lines = [...lines].sort((a, b) => b.rows.length - a.rows.length).slice(0, MAX_LINES); // too many for the styles: the groups with the most workouts stay
  return lines.map(({ key, rows: r }) => {
    const by = new Map(); for (const w of r) for (const k of kmPaces(w)) (by.get(k.km) || by.set(k.km, []).get(k.km)).push(k.sec);
    return { key, points: [...by].sort((a, b) => a[0] - b[0]).map(([x, a]) => ({ x, value: a.reduce((s, v) => s + v, 0) / a.length, n: a.length })) };
  }).filter((s) => s.points.length);
}
/** Even or negative splits: of the workouts with at least 4 kilometres, how many were faster in the second half, and by how much on average (seconds per km, negative = faster). */
export function splitTrend(rows) {
  let n = 0, negative = 0, sum = 0;
  for (const w of rows) {
    const k = kmPaces(w); if (k.length < 4) continue; const half = Math.floor(k.length / 2), avg = (a) => a.reduce((s, x) => s + x.sec, 0) / a.length, d = avg(k.slice(k.length - half)) - avg(k.slice(0, half));
    n++; sum += d; if (d < 0) negative++;
  }
  return { n, negative, avgDelta: n ? sum / n : 0 };
}
/** One workout cut up: its kilometres and the stretches between its interim finish points ({ n, distM, elapsedMs, kcal, segM, segMs, segPaceSec, segKcal }). */
export function breakdown(w) { return { km: kmPaces(w), segments: Array.isArray(w.marks) ? markRows(w.marks) : [] }; }

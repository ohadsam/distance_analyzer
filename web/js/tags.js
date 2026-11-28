// Tags for workouts (running alone, with a friend, a group, a race...): the person's own list [{ id, name }], and statistics per tag so that workouts of
// different kinds are not compared by mistake. Pure: no DOM, no storage (the list is kept by ui/tags.js).
import { paceSec } from './stats.js';
import { kcal } from './workout.js';

export const MAX_TAGS = 30, NAME_MAX = 20, NONE = '_none';
const clean = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
export const tagName = clean;

/** Untrusted list -> [{ id, name }]: valid ids, non-empty names, no duplicate id or name (ignoring case), at most MAX_TAGS. */
export function sanitizeTags(list) {
  if (!Array.isArray(list)) return []; const ids = new Set(), names = new Set(), out = [];
  for (const x of list) {
    const id = typeof x?.id === 'string' && /^t[a-z0-9]{2,10}$/.test(x.id) ? x.id : '', name = clean(x?.name);
    if (!id || !name || ids.has(id) || names.has(name.toLowerCase())) continue; ids.add(id); names.add(name.toLowerCase()); out.push({ id, name }); if (out.length >= MAX_TAGS) break;
  }
  return out;
}
/** A new tag id that is not in the list yet. */
export function newTagId(list, rnd = Math.random) { let id; do id = `t${Math.floor(rnd() * 36 ** 5).toString(36).padStart(3, '0')}`; while (list.some((x) => x.id === id)); return id; }
/** Adds a tag by name; returns { list, tag } (an existing name returns that tag), or null for an empty name or a full list. */
export function addTag(list, name, rnd) {
  const n = clean(name); if (!n) return null; const have = list.find((x) => x.name.toLowerCase() === n.toLowerCase()); if (have) return { list, tag: have };
  if (list.length >= MAX_TAGS) return null; const tag = { id: newTagId(list, rnd), name: n }; return { list: [...list, tag], tag };
}
/** Renames a tag; null when the name is empty or taken by another tag. */
export function renameTag(list, id, name) {
  const n = clean(name); if (!n || list.some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) return null;
  return list.map((x) => (x.id === id ? { id, name: n } : x));
}
export const removeTag = (list, id) => list.filter((x) => x.id !== id);

/** True when the workout has any of the chosen tags (NONE matches an untagged workout); an empty choice matches everything. */
export const hasAnyTag = (w, ids) => !ids?.length || ids.some((id) => (id === NONE ? !w.tags?.length : w.tags?.includes(id)));

/** Per tag (and for the untagged workouts when `withNone`): the numbers to compare. [{ id, n, distanceM, movingMs, avgPaceSec, bestPaceSec, avgKm, longestM, kcal }] */
export function tagStats(rows, ids, weightKg = 70) {
  return ids.map((id) => {
    const r = rows.filter((w) => hasAnyTag(w, [id])), d = r.reduce((s, w) => s + w.distanceM, 0), m = r.reduce((s, w) => s + w.movingMs, 0), ps = r.map(paceSec).filter((p) => p > 0);
    return { id, n: r.length, distanceM: d, movingMs: m, avgPaceSec: d >= 20 ? m / 1000 / (d / 1000) : 0, bestPaceSec: ps.length ? Math.min(...ps) : 0, avgKm: r.length ? d / 1000 / r.length : 0, longestM: r.reduce((x, w) => Math.max(x, w.distanceM), 0), kcal: r.reduce((s, w) => s + kcal(w, weightKg), 0) };
  });
}

// ---------- suggestions: does this workout look like one of your tags, or different from your usual? (all pure; thresholds are deliberately cautious) ----------
export const MIN_TAG_N = 3, MIN_BASE_N = 5, MIN_SUGGEST_M = 1000;
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const sd = (a, med) => 1.4826 * median(a.map((x) => Math.abs(x - med)));            // a robust spread (median absolute deviation)
const usable = (w) => w.distanceM >= MIN_SUGGEST_M && paceSec(w) > 0;
/** The typical pace (s/km) and distance (m) of some workouts, and how much they vary: { n, pace, paceSd, dist, logSd } (n = 0 when nothing is usable). */
export function profileOf(rows) {
  const r = rows.filter(usable); if (!r.length) return { n: 0, pace: 0, paceSd: 0, dist: 0, logSd: 0 };
  const ps = r.map(paceSec), ls = r.map((w) => Math.log(w.distanceM)), pm = median(ps), lm = median(ls);
  return { n: r.length, pace: pm, paceSd: sd(ps, pm), dist: Math.exp(lm), logSd: sd(ls, lm) };
}
const clampN = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
/** The existing tag (not already on the workout) whose workouts are the most like this one in pace AND distance, or null. Needs MIN_TAG_N tagged workouts of the same kind. */
export function fittingTag(w, past, tags) {
  if (!usable(w)) return null; let best = null;
  for (const tag of tags) {
    if (w.tags?.includes(tag.id)) continue;
    const p = profileOf(past.filter((x) => x.kind === w.kind && x.tags?.includes(tag.id) && x.startedAt !== w.startedAt)); if (p.n < MIN_TAG_N) continue;
    const paceTol = clampN((2 * p.paceSd) / p.pace, 0.07, 0.2), distTol = clampN(2 * p.logSd, 0.25, 0.7), dp = (paceSec(w) - p.pace) / p.pace, dd = Math.log(w.distanceM / p.dist);
    if (Math.abs(dp) > paceTol || Math.abs(dd) > distTol) continue;
    const score = Math.hypot(dp / paceTol, dd / distTol); if (!best || score < best.score) best = { tag, score };
  }
  return best ? best.tag : null;
}
/** How this workout stands against the person's usual (same kind and the same tags; untagged ones against the untagged, or all, workouts): null when it is ordinary, else { faster, byPace, longer, byDist, pace, usualPace }. */
export function differsFromUsual(w, past) {
  if (!usable(w)) return null; const same = past.filter((x) => x.kind === w.kind && x.startedAt !== w.startedAt && usable(x));
  let base = w.tags?.length ? same.filter((x) => w.tags.some((id) => x.tags?.includes(id))) : same.filter((x) => !x.tags?.length);
  if (!w.tags?.length && base.length < MIN_BASE_N) base = same; if (base.length < (w.tags?.length ? MIN_TAG_N : MIN_BASE_N)) return null; // a tag needs 3 of its own workouts, a plain comparison 5
  const p = profileOf(base), dp = (paceSec(w) - p.pace) / p.pace, dd = Math.log(w.distanceM / p.dist);
  const zp = (paceSec(w) - p.pace) / Math.max(p.paceSd, 0.04 * p.pace), zd = dd / Math.max(p.logSd, 0.15);
  const byPace = Math.abs(dp) >= 0.12 && Math.abs(zp) >= 2.5, byDist = Math.abs(dd) >= 0.5 && Math.abs(zd) >= 2.5; if (!byPace && !byDist) return null;
  return { byPace, byDist, faster: dp < 0, longer: dd > 0, pace: Math.round(paceSec(w)), usualPace: Math.round(p.pace) };
}
/** What to suggest for a saved workout: { type: 'fits', tag } (it looks like that tag's workouts: tag it), { type: 'differs', ...how } (different from your usual: a different kind of workout?), or null. */
export function suggestTag(w, past, tags) {
  const diff = differsFromUsual(w, past);
  if (!w.tags?.length) { const f = fittingTag(w, past, tags); return f ? { type: 'fits', tag: f } : diff ? { type: 'differs', ...diff } : null; } // untagged: a matching tag first
  if (!diff) return null; const f = fittingTag(w, past, tags); return f ? { type: 'fits', tag: f } : { type: 'differs', ...diff }; // tagged and unusual: maybe another tag fits better
}

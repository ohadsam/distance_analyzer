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

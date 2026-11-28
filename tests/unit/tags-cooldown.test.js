import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeTags, addTag, renameTag, removeTag, hasAnyTag, tagStats, newTagId, NONE, MAX_TAGS } from '../../web/js/tags.js';
import { filterWorkouts } from '../../web/js/stats.js';
import { newWorkout, addFix, addMark, markRows, sanitizeMarks, sanitizeWorkout, summarize, sanitizeActive, sanitizeCooldown, sanitizeTagIds, kcal, finish } from '../../web/js/workout.js';
import { newCool, coolFix, coolOver, coolResult, COOL } from '../../web/js/cooldown.js';

const fix = (x, t) => ({ lat: 32, lon: 34.8 + x / 94400, t, acc: 5 });

test('tag list: add (case-insensitive duplicates return the same tag), rename (no clash), remove, bounded and sanitised', () => {
  let l = []; const a = addTag(l, '  With a friend  ', () => 0.1); l = a.list; assert.equal(l[0].name, 'With a friend'); assert.match(l[0].id, /^t[a-z0-9]{3,5}$/);
  assert.equal(addTag(l, 'with a FRIEND').tag.id, l[0].id); assert.equal(addTag(l, '   '), null);
  l = addTag(l, 'Alone', () => 0.5).list; assert.equal(l.length, 2); assert.equal(renameTag(l, l[0].id, 'alone'), null, 'taken'); assert.equal(renameTag(l, l[0].id, 'Group')[0].name, 'Group');
  assert.deepEqual(removeTag(l, l[0].id).map((x) => x.name), ['Alone']);
  const dirty = sanitizeTags([{ id: '__proto__', name: 'x' }, { id: 'tabc', name: 'a‮b\n' }, { id: 'tabc', name: 'dup' }, { id: 'tdef', name: 'AB' }, null, ...Array.from({ length: 60 }, (_, i) => ({ id: `t${String(i).padStart(3, '0')}`, name: `n${i}` }))]);
  assert.equal(dirty[0].name, 'ab'); assert.equal(dirty.length, MAX_TAGS);
  let full = []; for (let i = 0; i < MAX_TAGS; i++) full = addTag(full, `t${i}`).list; assert.equal(addTag(full, 'one more'), null);
  const seq = [13368 / 36 ** 5, 20000 / 36 ** 5]; assert.notEqual(newTagId([{ id: 'tabc' }], () => seq.shift()), 'tabc', 'a taken id is skipped');
});
test('workout tags: only valid ids, at most 8, kept by summarize / sanitizeWorkout / sanitizeActive', () => {
  assert.deepEqual(sanitizeTagIds(['tabc', 'tabc', '__proto__', 5, 'Tabc', 'tdef']), ['tabc', 'tdef']); assert.equal(sanitizeTagIds(Array.from({ length: 30 }, (_, i) => `t${String(i).padStart(3, '0')}`)).length, 8); assert.deepEqual(sanitizeTagIds('x'), []);
  const w = newWorkout('run', 1.7e12); for (let s = 0; s <= 30; s++) addFix(w, fix(3 * s, 1.7e12 + s * 1000)); w.tags = ['tabc']; finish(w, 1.7e12 + 40000);
  assert.deepEqual(sanitizeWorkout(summarize(w)).tags, ['tabc']); assert.deepEqual(sanitizeActive({ kind: 'run', startedAt: 1.7e12, tags: ['tabc', 'bad!'] }).tags, ['tabc']); assert.equal(sanitizeWorkout(summarize({ ...w, tags: [] })).tags, undefined);
});
test('filter and stats by tags: any of the chosen, "no tag" for the untagged, nothing chosen = all', () => {
  const rows = [{ startedAt: 1, kind: 'run', distanceM: 5000, movingMs: 1500000, tags: ['ta1'] }, { startedAt: 2, kind: 'run', distanceM: 10000, movingMs: 3300000, tags: ['ta1', 'tb2'] }, { startedAt: 3, kind: 'run', distanceM: 3000, movingMs: 1000000 }];
  assert.equal(filterWorkouts(rows, { tags: ['ta1'] }).length, 2); assert.equal(filterWorkouts(rows, { tags: ['tb2', NONE] }).length, 2); assert.equal(filterWorkouts(rows, { tags: [] }).length, 3);
  assert.ok(hasAnyTag(rows[2], [NONE]) && !hasAnyTag(rows[0], [NONE]));
  const [a, b, none] = tagStats(rows, ['ta1', 'tb2', NONE]); assert.equal(a.n, 2); assert.equal(a.distanceM, 15000); assert.equal(Math.round(a.avgPaceSec), 320); assert.equal(Math.round(a.bestPaceSec), 300); assert.equal(b.n, 1); assert.equal(none.n, 1); assert.ok(a.kcal > b.kcal);
  assert.equal(tagStats([], ['ta1'])[0].avgPaceSec, 0);
});
test('interim finish point: energy so far is stored, the stretch since the last point is derived, old marks without energy still work', () => {
  const w = newWorkout('run', 0); for (let s = 0; s <= 100; s++) addFix(w, fix(3 * s, s * 1000)); const m1 = addMark(w, 101000, 80); assert.equal(m1.kcal, kcal(w, 80)); assert.ok(m1.kcal > 0);
  for (let s = 101; s <= 200; s++) addFix(w, fix(3 * s, s * 1000)); const m2 = addMark(w, 201000, 80); const rows = markRows(w.marks); assert.equal(rows[1].kcal, m2.kcal); assert.equal(rows[1].segKcal, m2.kcal - m1.kcal);
  assert.equal(sanitizeMarks([{ lat: 32, lon: 34, kcal: 1e9 }])[0].kcal, 20000); assert.equal(markRows([{ n: 1, lat: 32, lon: 34, distM: 100, movingMs: 30000, elapsedMs: 30000 }])[0].kcal, 0);
});
test('cool-down walk: counts the distance, ignores the idle tail, ends after a long stop or the cap, is too short to keep under 20 m', () => {
  const c = newCool(0); assert.equal(coolResult(c), null); for (let s = 1; s <= 120; s++) coolFix(c, fix(1.4 * s, s * 1000)); // 120 s at 1.4 m/s: ~168 m
  const r = coolResult(c, 70); assert.ok(r.distM > 150 && r.distM < 180, `dist ${r.distM}`); assert.ok(r.kcal > 0 && r.elapsedMs >= 118000 && r.elapsedMs <= 121000);
  assert.equal(coolOver(c, 125000), false); assert.equal(coolOver(c, 120000 + COOL.stopMs), true, 'a few minutes without moving'); assert.equal(coolOver(newCool(0), COOL.maxMs), true, 'the cap');
  for (let s = 121; s <= 300; s++) coolFix(c, fix(168, s * 1000)); const r2 = coolResult(c, 70); assert.equal(r2.distM, r.distM, 'standing still adds nothing'); assert.ok(r2.elapsedMs <= 121000, 'the idle tail is not part of the walk');
  const small = newCool(0); for (let s = 1; s <= 5; s++) coolFix(small, fix(2 * s, s * 1000)); assert.equal(coolResult(small), null);
  assert.equal(sanitizeCooldown({ distM: 5, movingMs: 1, elapsedMs: 1, kcal: 1 }), null); assert.deepEqual(sanitizeCooldown({ distM: 100, movingMs: 1e12, elapsedMs: -5, kcal: 9 }), { distM: 100, movingMs: 1e8, elapsedMs: 0, kcal: 9 });
  const rec = sanitizeWorkout({ kind: 'run', startedAt: 1.7e12, endedAt: 1.7e12 + 1, cooldown: { distM: 300, movingMs: 200000, elapsedMs: 210000, kcal: 15 } }); assert.equal(rec.cooldown.distM, 300);
});

import { profileOf, fittingTag, differsFromUsual, suggestTag } from '../../web/js/tags.js';
const run = (i, km, min, tags) => ({ startedAt: 1.7e12 + i * 86400000, kind: 'run', distanceM: km * 1000, movingMs: min * 60000, ...(tags ? { tags } : {}) });
const TAGS = [{ id: 'tfr', name: 'With a friend' }, { id: 'tal', name: 'Alone' }];
test('tag suggestions: a workout that looks like a tag is offered that tag; an unusual one is offered a different kind of workout; ordinary and tiny ones nothing', () => {
  const past = [...[0, 1, 2, 3].map((i) => run(i, 5 + (i % 2) * 0.3, 25 + (i % 2), ['tfr'])), ...[4, 5, 6, 7, 8, 9].map((i) => run(i, 8 + (i % 3) * 0.2, 52 + (i % 3), ['tal']))];
  assert.equal(profileOf([]).n, 0); assert.ok(Math.abs(profileOf(past.slice(0, 4)).pace - 300) < 12);
  assert.equal(suggestTag(run(20, 5.1, 25.5), past, TAGS).tag.id, 'tfr', 'a 5 km run at a friend pace fits "With a friend"');
  assert.equal(suggestTag(run(21, 8.2, 53), past, TAGS).tag.id, 'tal', 'an 8 km run at the usual alone pace fits "Alone"');
  assert.equal(suggestTag(run(22, 5, 25.5, ['tfr']), past, TAGS), null, 'already tagged and ordinary for that tag: nothing');
  const odd = suggestTag(run(23, 5, 40, ['tfr']), past, TAGS); assert.equal(odd.type, 'differs'); assert.equal(odd.faster, false); assert.ok(odd.byPace);
  assert.equal(suggestTag(run(24, 5, 20, ['tfr']), past, TAGS).faster, true, 'much faster than the usual for its tag');
  assert.equal(suggestTag(run(25, 0.6, 3), past, TAGS), null, 'under 1 km: no pace to judge');
  assert.equal(suggestTag(run(26, 5, 25), past.slice(0, 2), TAGS), null, 'too little history: nothing');
  assert.equal(fittingTag(run(27, 5, 25), past, [{ id: 'tzz', name: 'x' }]), null, 'a tag without workouts');
  const base = [0, 1, 2, 3, 4, 5].map((i) => run(i, 5, 31 + (i % 2)));          // six untagged runs at about 6:20 /km
  assert.equal(differsFromUsual(run(40, 5, 31.5), base), null); assert.equal(differsFromUsual(run(41, 5, 24), base).faster, true); assert.equal(differsFromUsual(run(42, 14, 88), base).longer, true);
  assert.equal(differsFromUsual({ ...run(43, 5, 31.5), kind: 'walk' }, base), null, 'other kinds are not compared');
});

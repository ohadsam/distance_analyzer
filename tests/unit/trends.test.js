import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, bucketStart, progress, change, groups, splitRows, bandOf, inBand, yearsOf, inYear, MAX_COMPARE } from '../../web/js/trends.js';
import { NONE } from '../../web/js/tags.js';

const day = (y, m, d, h = 8) => new Date(y, m, d, h).getTime();
const w = (start, km, min, extra = {}) => ({ kind: 'run', startedAt: start, endedAt: start + min * 60000, distanceM: km * 1000, movingMs: min * 60000, ...extra });
const rows = [
  w(day(2025, 0, 6), 5, 30, { tags: ['tfr'] }), w(day(2025, 0, 8), 10, 55, { tags: ['tal'] }), w(day(2025, 1, 3), 5, 28, { tags: ['tfr'] }),
  w(day(2026, 0, 5), 5, 26, { tags: ['tfr'] }), w(day(2026, 0, 7), 3, 20, { kind: 'walk' }), w(day(2026, 2, 2), 12, 60, { tags: ['tal', 'tfr'] }),
];

test('aggregate: pace and speed are weighted by distance and time, the rest add up; nothing gives 0', () => {
  assert.equal(aggregate([], 'pace').n, 0);
  const r = rows.slice(0, 2); // 5 km in 30 min + 10 km in 55 min = 15 km in 85 min
  assert.equal(Math.round(aggregate(r, 'pace').value), 340); assert.ok(Math.abs(aggregate(r, 'speed').value - 10.59) < 0.01); assert.equal(aggregate(r, 'distance').value, 15); assert.equal(aggregate(r, 'avgDistance').value, 7.5);
  assert.equal(aggregate(r, 'time').value, 85); assert.equal(aggregate(r, 'count').value, 2); assert.ok(aggregate(r, 'kcal').value > 0);
  assert.equal(aggregate([w(1, 0.01, 1)], 'pace').value, 0, 'under 20 m has no pace');
});
test('periods: week starts on Sunday, month and year at the first day', () => {
  assert.equal(bucketStart(day(2026, 0, 7), 'month'), day(2026, 0, 1, 0)); assert.equal(bucketStart(day(2026, 5, 7), 'year'), day(2026, 0, 1, 0)); assert.equal(bucketStart(day(2026, 0, 7, 9), 'workout'), day(2026, 0, 7, 9));
  assert.equal(new Date(bucketStart(day(2026, 0, 7), 'week')).getDay(), 0);
});
test('progress: one line over time, grouped per period; by kind and by tag several lines (a two-tag workout is in both)', () => {
  const m = progress(rows, { metric: 'distance', bucket: 'month' })[0].points; assert.deepEqual(m.map((p) => p.value), [15, 5, 8, 12], 'Jan 25, Feb 25, Jan 26, Mar 26'); assert.deepEqual(m.map((p) => p.n), [2, 1, 2, 1]);
  const y = progress(rows, { metric: 'distance', bucket: 'year' })[0].points; assert.deepEqual(y.map((p) => p.value), [20, 20]);
  assert.equal(progress(rows, { bucket: 'workout' })[0].points.length, 6, 'one point per workout');
  assert.deepEqual(progress(rows, { split: 'kind', bucket: 'year' }).map((s) => s.key), ['walk', 'run']);
  const t = progress(rows, { split: 'tag', tagIds: ['tfr', 'tal'], bucket: 'year', metric: 'count' }); assert.deepEqual(t.map((s) => [s.key, s.points.map((p) => p.value)]), [['tfr', [2, 2]], ['tal', [1, 1]], [NONE, [0]].slice(0, 0).length ? [] : [NONE, [1]]].filter((x) => x.length));
  assert.deepEqual(progress([], {}), []);
});
test('change: first to last, nothing for a single point', () => {
  assert.deepEqual(change([{ value: 6 }, { value: 5 }, { value: 4.5 }]), { from: 6, to: 4.5, delta: -1.5 }); assert.equal(change([{ value: 1 }]), null);
});
test('groups: by tag / kind / year / month / distance range / latest workouts', () => {
  assert.deepEqual(groups(rows, 'kind', { metric: 'count' }).map((g) => [g.key, g.value]), [['walk', 1], ['run', 5]]);
  assert.deepEqual(groups(rows, 'year', { metric: 'distance' }).map((g) => g.value), [20, 20]);
  const tag = groups(rows, 'tag', { metric: 'avgDistance', tagIds: ['tfr', 'tal'] }); assert.deepEqual(tag.map((g) => [g.key, g.n]), [['tfr', 4], ['tal', 2], [NONE, 1]]);
  assert.deepEqual(groups(rows, 'band', { metric: 'count' }).map((g) => [g.key, g.value]), [['1', 4], ['2', 2]], 'under 3 km has none; 3 km is in 3-7');
  const many = Array.from({ length: 30 }, (_, i) => w(day(2026, 0, 1) + i * 86400000, 5, 30)); assert.equal(groups(many, 'workout').length, MAX_COMPARE); assert.equal(groups(many, 'workout')[0].t, many[30 - MAX_COMPARE].startedAt);
  assert.deepEqual(groups([], 'tag'), []);
});
test('filters shared with the list: distance range and year', () => {
  assert.equal(bandOf(2999), 0); assert.equal(bandOf(3000), 1); assert.equal(bandOf(15000), 3); assert.ok(inBand(rows[1], '2') && !inBand(rows[1], '1') && inBand(rows[1], '') && inBand(rows[1], null));
  assert.deepEqual(yearsOf(rows), [2026, 2025]); assert.ok(inYear(rows[0], '2025') && !inYear(rows[0], 2026) && inYear(rows[0], ''));
  assert.deepEqual(splitRows(rows, 'none')[0].rows.length, 6);
});

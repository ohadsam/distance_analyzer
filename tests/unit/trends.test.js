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

import { tagMatch, inRange, daypartOf, progressLayers, kmPaces, kmProfile, splitTrend, breakdown, MAX_LINES } from '../../web/js/trends.js';
const withSplits = (start, secs, extra = {}) => { let at = 0; return w(start, secs.length, secs.reduce((a, b) => a + b, 0) / 60, { splits: secs.map((s, i) => ({ km: i + 1, atMs: (at += s * 1000) })), ...extra }); };
test('tag modes: any / all / none of the chosen tags, "no tag" counts as a tag', () => {
  const a = { tags: ['x', 'y'] }, b = { tags: ['x'] }, c = {};
  assert.deepEqual([a, b, c].map((r) => tagMatch(r, ['x', 'y'], 'any')), [true, true, false]); assert.deepEqual([a, b, c].map((r) => tagMatch(r, ['x', 'y'], 'all')), [true, false, false]);
  assert.deepEqual([a, b, c].map((r) => tagMatch(r, ['y'], 'none')), [false, true, true]); assert.deepEqual([a, b, c].map((r) => tagMatch(r, [NONE], 'any')), [false, false, true]); assert.ok(tagMatch(a, [], 'all'));
});
test('free filters: dates (end day included), distance in km, weather; and the time of day', () => {
  const r = w(day(2026, 5, 10, 7), 5, 30, { weather: { tempC: 30, cond: 'clear' } });
  assert.ok(inRange(r, {}) && inRange(r, { from: '2026-06-10', to: '2026-06-10' }) && !inRange(r, { from: '2026-06-11' }) && !inRange(r, { to: '2026-06-09' }));
  assert.ok(inRange(r, { minKm: '5', maxKm: '5' }) && !inRange(r, { minKm: '5.1' }) && !inRange(r, { maxKm: '4.9' }) && inRange(r, { minKm: 'abc' }), 'a bad number is ignored');
  assert.ok(inRange(r, { weather: 'hot' }) && !inRange(r, { weather: 'cold' }));
  assert.deepEqual([4, 5, 11, 12, 16, 17, 20, 21, 23].map((h) => daypartOf(day(2026, 0, 1, h))), ['night', 'morning', 'morning', 'afternoon', 'afternoon', 'evening', 'evening', 'night', 'night']);
});
test('more cuts: lines and bars by time of day, weekday, weather and distance range; several layers at once', () => {
  const rs = [w(day(2026, 0, 5, 7), 5, 30), w(day(2026, 0, 6, 18), 5, 28, { weather: { tempC: 10, cond: 'clear' } }), w(day(2026, 0, 12, 7), 10, 55)];
  assert.deepEqual(splitRows(rs, 'daypart').map((g) => [g.key, g.rows.length]), [['morning', 2], ['evening', 1]]); assert.deepEqual(splitRows(rs, 'weekday').map((g) => g.key), ['d1', 'd2']);
  assert.deepEqual(splitRows(rs, 'weather').map((g) => g.key), ['cool']); assert.deepEqual(splitRows(rs, 'band').map((g) => [g.key, g.rows.length]), [['b1', 2], ['b2', 1]]);
  assert.deepEqual(groups(rs, 'weekday', { metric: 'count' }).map((g) => [g.key, g.value]), [['d1', 2], ['d2', 1]]);
  const L = progressLayers(rs, { metrics: ['pace', 'distance', 'pace', 'count', 'kcal'], bucket: 'month' }); assert.deepEqual(L.map((s) => s.metric), ['pace', 'distance', 'count'], 'a metric once, at most three');
  const many = progressLayers(rs, { metrics: ['pace', 'distance', 'count'], split: 'weekday', bucket: 'workout' }); assert.ok(many.length <= MAX_LINES);
});
test('kilometres: pace of each full kilometre, the average per kilometre number, negative splits, and one workout cut up', () => {
  const a = withSplits(day(2026, 0, 5), [330, 320, 310, 300]), b = withSplits(day(2026, 0, 7), [340, 330, 320, 310, 305]), c = withSplits(day(2026, 0, 9), [300, 310, 320, 330]);
  assert.deepEqual(kmPaces(a).map((k) => k.sec), [330, 320, 310, 300]); assert.deepEqual(kmPaces(w(1, 2, 12)), [], 'no splits: nothing'); assert.deepEqual(kmPaces(withSplits(1, [5, 4000])), [], 'implausible kilometres are dropped');
  const p = kmProfile([a, b, c], 'none')[0].points; assert.deepEqual(p.map((x) => x.x), [1, 2, 3, 4, 5]); assert.equal(Math.round(p[0].value), 323); assert.deepEqual(p.map((x) => x.n), [3, 3, 3, 3, 1]);
  const t = splitTrend([a, b, c]); assert.equal(t.n, 3); assert.equal(t.negative, 2, 'two of the three were faster in the second half'); assert.ok(t.avgDelta < 0);
  const mk = [{ n: 1, lat: 32, lon: 34, t: 1, distM: 1000, movingMs: 300000, elapsedMs: 300000, paceSec: 300, kcal: 50 }, { n: 2, lat: 32, lon: 34, t: 2, distM: 2500, movingMs: 780000, elapsedMs: 780000, paceSec: 312, kcal: 130 }];
  const bd = breakdown({ ...a, marks: mk }); assert.equal(bd.km.length, 4); assert.deepEqual(bd.segments.map((s) => [s.segM, s.segPaceSec]), [[1000, 300], [1500, 320]]); assert.deepEqual(breakdown(w(1, 1, 6)).segments, []);
});

test('too many lines: the groups with the most workouts stay and the result says it was limited; the end date is a calendar day', () => {
  const many = []; for (let d = 0; d < 7; d++) for (let k = 0; k < d + 1; k++) many.push(w(day(2026, 0, 4 + d, 8) + k * 3600000, 5, 30)); // 7 weekdays, 1..7 workouts
  const one = progressLayers(many, { metrics: ['pace'], split: 'weekday', bucket: 'workout' }); assert.equal(one.length, 7); assert.ok(!one.limited, 'seven days fit the eight styles');
  const three = progressLayers(many, { metrics: ['pace', 'distance', 'count'], split: 'weekday', bucket: 'workout' }); assert.equal(three.length, 6, 'two lines per layer'); assert.ok(three.limited);
  assert.ok(three.filter((s) => s.metric === 'pace').every((s) => ['d5', 'd6'].includes(s.key)));
  assert.ok(inRange(w(new Date(2026, 9, 24, 23, 30).getTime(), 5, 30), { to: '2026-10-24' }) && !inRange(w(new Date(2026, 9, 25, 0, 30).getTime(), 5, 30), { to: '2026-10-24' }));
});

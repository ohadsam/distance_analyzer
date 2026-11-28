import test from 'node:test';
import assert from 'node:assert/strict';
import { weekStart, dayStart, bucketize, streak, personalBests, weatherBucket, paceByWeather, filterWorkouts, totals, DAY } from '../../web/js/stats.js';
import { estimateSteps, qualityFactor, daySteps, stepSeries, recommendedSteps, baseDailySteps } from '../../web/js/steps.js';
import { effortMinutes, weeklyTarget, checkWorkout, weekStatus, guideFor } from '../../web/js/effort.js';
import { sanitizeReminders, sanitizeSmart, dueReminders, smartNudge } from '../../web/js/reminders.js';
import { sanitizeAlerts, addAlert, unreadCount, markAllRead } from '../../web/js/alerts.js';
import { normalize, buildIndex, search } from '../../web/js/search.js';

const NOW = new Date(2026, 10, 12, 10, 0).getTime(); // Thursday 12 Nov 2026, 10:00
const at = (daysAgo, h = 7) => { const d = new Date(NOW); d.setDate(d.getDate() - daysAgo); d.setHours(h, 0, 0, 0); return d.getTime(); };
const wk = (daysAgo, km, min, kind = 'run', extra = {}) => ({ kind, startedAt: at(daysAgo), distanceM: km * 1000, movingMs: min * 60000, elapsedMs: min * 60000 * 1.02, splits: [], ...extra });

// a workout in the Nth complete week before this one (1 = last week) on weekday `dow` (0 = Sunday)
const inWeek = (n, dow, km, min, kind = 'run', extra = {}) => { const d = new Date(weekStart(NOW)); d.setDate(d.getDate() - 7 * n + dow); d.setHours(7, 0, 0, 0); return { kind, startedAt: d.getTime(), distanceM: km * 1000, movingMs: min * 60000, elapsedMs: min * 60000 * 1.02, splits: [], ...extra }; };
const history = (weeks, km = 5, min = 30) => { const h = []; for (let n = 1; n <= weeks; n++) for (const dow of [0, 2, 4]) h.push(inWeek(n, dow, km, min)); return h; };

test('week starts on Sunday; buckets include empty days; streak counts back from today or yesterday', () => {
  assert.equal(new Date(weekStart(NOW)).getDay(), 0); assert.equal(new Date(weekStart(NOW)).getDate(), 8);
  const rows = [wk(0, 5, 30), wk(1, 3, 20), wk(2, 4, 25), wk(5, 6, 40)];
  const b = bucketize(rows, 'day', 7, NOW); assert.equal(b.length, 7); assert.equal(b[6].n, 1); assert.equal(b[3].n, 0); assert.equal(b[1].n, 1);
  assert.equal(streak(rows, NOW), 3); assert.equal(streak([wk(1, 3, 20)], NOW), 1); assert.equal(streak([wk(3, 3, 20)], NOW), 0);
});
test('personal bests: longest, fastest average pace, fastest km from splits', () => {
  const a = wk(3, 10, 60, 'run', { splits: [{ km: 1, atMs: 380000 }, { km: 2, atMs: 700000 }] }), b = wk(2, 5, 24);
  const pb = personalBests([a, b]); assert.equal(pb.longest, a); assert.equal(pb.fastest, b); assert.equal(pb.bestKm.ms, 320000); assert.equal(pb.bestKm.km, 2);
});
test('weather buckets and pace by weather ignore missing weather and short workouts', () => {
  assert.equal(weatherBucket(null), 'none'); assert.equal(weatherBucket({ tempC: 5 }), 'cold'); assert.equal(weatherBucket({ tempC: 30, cond: 'rain' }), 'rain'); assert.equal(weatherBucket({ tempC: 27 }), 'hot');
  const rows = [wk(1, 5, 30, 'run', { weather: { tempC: 30 } }), wk(2, 5, 25, 'run', { weather: { tempC: 12 } }), wk(3, 0.5, 5, 'run', { weather: { tempC: 12 } }), wk(4, 5, 28)];
  const r = paceByWeather(rows); assert.deepEqual(r.map((x) => x.bucket), ['cool', 'hot']); assert.ok(r[1].paceSec > r[0].paceSec);
});
test('filterWorkouts by period, kind, weather and text; totals', () => {
  const rows = [wk(1, 5, 30, 'run', { weather: { tempC: 30 } }), wk(10, 3, 30, 'walk'), wk(40, 8, 50, 'run')];
  assert.equal(filterWorkouts(rows, { since: at(30) }).length, 2); assert.equal(filterWorkouts(rows, { kind: 'walk' }).length, 1); assert.equal(filterWorkouts(rows, { weather: 'hot' }).length, 1);
  assert.equal(filterWorkouts(rows, { text: 'ZZ' }, () => 'abc zz').length, 3); assert.equal(totals(rows).distanceM, 16000);
});

test('steps: stride grows when running; quality rewards brisk continuous bouts and discounts strolling', () => {
  assert.ok(estimateSteps(wk(0, 5, 60, 'walk'), 170) > estimateSteps(wk(0, 5, 30, 'run'), 170)); assert.equal(estimateSteps({ kind: 'walk', distanceM: 0 }, 170), 0);
  assert.equal(qualityFactor(wk(0, 2, 60, 'walk')), 0.5, 'a 2 km/h stroll'); assert.equal(qualityFactor(wk(0, 5, 60, 'walk')), 1.0 * 1.2, 'brisk and unbroken for 60 min');
  assert.equal(qualityFactor(wk(0, 8, 40, 'run')), 1.2 * 1.2); assert.equal(qualityFactor(wk(0, 5, 60, 'walk', { elapsedMs: 120 * 60000 })), 1, 'many stops: no bonus');
  const d = daySteps([wk(0, 5, 40, 'run')]); assert.ok(d.quality > d.steps && d.brisk === d.steps && d.longestM === 5000 && d.activeMin === 40);
  assert.equal(stepSeries([wk(0, 5, 30)], 14, NOW).length, 14); assert.ok(stepSeries([wk(0, 5, 30)], 14, NOW)[13].steps > 0); assert.equal(stepSeries([wk(0, 5, 30)], 14, NOW)[0].steps, 0);
  assert.equal(baseDailySteps(10), 12000); assert.equal(baseDailySteps(40), 8000); assert.equal(baseDailySteps(70), 7000);
});
test('recommended steps: age base with little data, personalised (+10 %) within 50-150 % of the base otherwise', () => {
  assert.equal(recommendedSteps([], 40), 8000);
  const series = [3, 4, 5, 6].map((d) => ({ quality: 10000 + d * 100 })); const r = recommendedSteps(series, 40); assert.ok(r > 10000 && r <= 12000, `r ${r}`);
  assert.equal(recommendedSteps([1, 2, 3].map(() => ({ quality: 100000 })), 40), 12000);
});

test('effort: minutes count by activity; the bar follows the median of recent weeks +10 %, starts gently, never above the guideline ceiling', () => {
  assert.equal(effortMinutes(wk(0, 5, 30, 'run')), 60); assert.equal(effortMinutes(wk(0, 3, 40, 'walk')), 40, '4.5 km/h is a brisk walk: 1x'); assert.equal(effortMinutes(wk(0, 2.5, 40, 'walk')), 20, 'an easy 3.75 km/h walk: half');
  assert.equal(effortMinutes(wk(0, 1, 60, 'walk')), 0, 'a very slow walk');
  assert.equal(guideFor(10).floor, 420); assert.equal(guideFor(40).ceiling, 300);
  assert.equal(weeklyTarget([], 40, NOW).minutes, 90, 'a beginner starts at 60 % of 150');
  const hist = history(4, 4, 30); // 3 runs of 60 effort-min a week = 180/week
  const p = weeklyTarget(hist, 40, NOW); assert.ok(p.minutes >= 190 && p.minutes <= 205, `target ${p.minutes}`); assert.equal(p.steady, true);
  hist.push(inWeek(1, 6, 30, 200)); assert.ok(weeklyTarget(hist, 40, NOW).minutes <= 300, 'ceiling');
});
test('effort: one huge week cannot drag the bar up (median)', () => {
  const normal = history(3, 4, 30);
  const base = weeklyTarget(normal, 40, NOW).minutes; const withBig = weeklyTarget([...normal, inWeek(4, 3, 40, 300)], 40, NOW).minutes;
  assert.ok(withBig - base <= 25, `${base} -> ${withBig}`);
});
test('effort: a much longer run raises a notice with a gentle new target; a normal run does not', () => {
  const before = history(4, 5, 30);
  assert.equal(checkWorkout(wk(0, 5.5, 33, 'run'), before, 40, NOW), null);
  assert.equal(checkWorkout(wk(0, 2, 20, 'walk'), history(4, 5, 30).map((x) => ({ ...x, startedAt: x.startedAt - 60 * 86400000 })), 40, NOW), null, 'after a long break there is nothing recent to compare with (no false alarm)');
  const c = checkWorkout(wk(0, 12, 70, 'run'), before, 40, NOW); assert.equal(c.id, 'long'); assert.ok(c.params.ratio >= 200 && c.level === 'warn');
  const plan = weeklyTarget(before, 40, NOW).minutes; assert.ok(c.newTarget > plan && c.newTarget <= Math.round(plan * 1.1) + 1, `new ${c.newTarget} vs ${plan}`);
  assert.equal(checkWorkout(wk(0, 12, 70, 'run'), before.slice(0, 2), 40, NOW), null, 'needs a real history');
});
test('effort: fast runs and a surge week are flagged', () => {
  const before = history(4, 5, 30);
  assert.equal(checkWorkout(wk(0, 5, 22, 'run'), before, 40, NOW).id, 'fast');
  const surgeBefore = [...before, inWeek(0, 0, 5, 30), inWeek(0, 1, 5, 30), inWeek(0, 2, 5, 30), inWeek(0, 3, 5, 30)]; // four runs this week already
  const s = checkWorkout(wk(0, 5, 30, 'run'), surgeBefore, 40, NOW); assert.equal(s?.id, 'surge');
  const st = weekStatus(before, 40, NOW); assert.ok(['ahead', 'on', 'behind'].includes(st.status));
});

test('reminders: sanitising, due window (also across midnight), smart nudge rules', () => {
  const list = sanitizeReminders([{ time: '7:05', kind: 'x', days: [1, 1, 9, '2'] }, { time: '25:00' }, 'bad', { time: '18:30', days: [0, 1, 2, 3, 4, 5, 6], on: false }]);
  assert.equal(list.length, 2); assert.equal(list[0].time, '07:05'); assert.equal(list[0].kind, 'walk'); assert.deepEqual(list[0].days, [1, 2]); assert.equal(sanitizeReminders(new Array(50).fill({ time: '08:00' })).length, 12);
  const r = [{ id: 'a', kind: 'walk', time: '10:00', days: [4], on: true }];
  assert.equal(dueReminders(r, NOW - 30000, NOW).length, 1); assert.equal(dueReminders(r, NOW, NOW + 60000).length, 0); assert.equal(dueReminders([{ ...r[0], days: [5] }], NOW - 30000, NOW).length, 0);
  const mid = [{ id: 'm', kind: 'move', time: '23:59', days: [0, 1, 2, 3, 4, 5, 6], on: true }]; const just = new Date(2026, 10, 13, 0, 0, 20).getTime();
  assert.equal(dueReminders(mid, just - 120000, just).length, 1);
  const smart = sanitizeSmart({ on: true, afterMin: 1, maxPerDay: 99 }); assert.equal(smart.afterMin, 30); assert.equal(smart.maxPerDay, 8);
  const s = { ...smart, afterMin: 90 }, ctx = { lastMoveAt: NOW - 2 * 3600000, nudgesToday: 0, lastNudgeAt: 0, stepsToday: 1000, goalSteps: 8000, weekBehind: false, activeNow: false };
  assert.deepEqual(smartNudge(s, ctx, NOW), { kind: 'move', why: 'idle' });
  assert.equal(smartNudge({ ...s, on: false }, ctx, NOW), null); assert.equal(smartNudge(s, { ...ctx, activeNow: true }, NOW), null); assert.equal(smartNudge(s, { ...ctx, lastMoveAt: NOW - 30 * 60000 }, NOW), null);
  assert.equal(smartNudge(s, { ...ctx, stepsToday: 9000 }, NOW), null, 'goal met'); assert.equal(smartNudge({ ...s, maxPerDay: 3 }, { ...ctx, nudgesToday: 3 }, NOW), null); assert.equal(smartNudge(s, { ...ctx, lastNudgeAt: NOW - 30 * 60000 }, NOW), null);
  assert.equal(smartNudge(s, ctx, new Date(2026, 10, 12, 23, 0).getTime()), null, 'quiet at night'); assert.equal(smartNudge(s, ctx, new Date(2026, 10, 12, 6, 0).getTime()), null);
  const late = new Date(2026, 10, 12, 17, 0).getTime(); assert.deepEqual(smartNudge(s, { ...ctx, lastMoveAt: late - 4 * 3600000, weekBehind: true }, late), { kind: 'walk', why: 'behind' });
});
test('sitting reminder: "remind me in ..." is quiet until the chosen time, then reminds again (not at night, not during a workout, not after the goal), outside the daily cap', () => {
  const s = { ...sanitizeSmart({ on: true }), afterMin: 90 }, base = { lastMoveAt: NOW - 20 * 60000, nudgesToday: 3, lastNudgeAt: NOW - 30 * 60000, stepsToday: 1000, goalSteps: 8000, weekBehind: false, activeNow: false };
  assert.equal(smartNudge(s, base, NOW), null, 'capped and only 20 minutes of sitting');
  assert.equal(smartNudge(s, { ...base, snoozeUntil: NOW + 600000 }, NOW), null, 'snoozed: quiet');
  assert.deepEqual(smartNudge(s, { ...base, snoozeUntil: NOW - 1 }, NOW), { kind: 'move', why: 'idle' }, 'the time has come: the cap, the gap and the 90 minutes do not apply');
  assert.equal(smartNudge(s, { ...base, snoozeUntil: NOW - 1 }, new Date(2026, 10, 12, 23, 0).getTime()), null, 'still quiet at night');
  assert.equal(smartNudge(s, { ...base, snoozeUntil: NOW - 1, activeNow: true }, NOW), null); assert.equal(smartNudge(s, { ...base, snoozeUntil: NOW - 1, stepsToday: 9000 }, NOW), null);
  assert.equal(sanitizeSmart({ gapMin: 5 }).gapMin, 30); assert.equal(sanitizeSmart({ gapMin: 45 }).gapMin, 45);
});
test('alerts: sanitised (keys only, safe links), newest first, bounded, unread count', () => {
  const l = sanitizeAlerts([{ id: 'a', ts: 5, kind: 'effort', title: 'eff_long_title', lines: ['eff_long_why', 'bad key!'], params: { km: 12, '__proto__': 1, x: '<b>' }, href: '#/alerts', read: false }, { id: 'b', title: 'bad title!' }, { id: 'c', title: 'ok', href: 'javascript:alert(1)' }]);
  assert.equal(l.length, 2); assert.deepEqual(l[0].lines, ['eff_long_why']); assert.equal(l[0].params.km, 12); assert.equal(Object.hasOwn(l[0].params, '__proto__'), false); assert.equal(l[1].href, '');
  let a = []; for (let i = 0; i < 120; i++) a = addAlert(a, { id: 'i' + i, ts: i, title: 't', lines: [], params: {}, kind: 'info', level: 'notice', href: '', read: false }); assert.equal(a.length, 100); assert.equal(a[0].id, 'i119');
  assert.equal(unreadCount(a), 100); assert.equal(unreadCount(markAllRead(a)), 0);
});
test('search: Hebrew and English, vowel marks, final letters, quotes; ranks title over text', () => {
  assert.equal(normalize('קִצְבָּ ם'), normalize('קצב ם')); assert.equal(normalize('5.20 km.'), '5.20 km'); assert.equal(normalize('ק״מ'), normalize('קמ')); assert.equal(normalize('Pace!'), 'pace');
  const idx = buildIndex([{ id: 1, type: 'setting', title: 'Breathing pattern', text: 'דפוס נשימה breath' }, { id: 2, type: 'workout', title: 'Run 5.20 km', text: 'ריצה run pace', ts: 5 }, { id: 3, type: 'setting', title: 'Pace alerts', text: '' }]);
  assert.deepEqual(search(idx, 'נשימה').map((x) => x.id), [1]); assert.deepEqual(search(idx, 'pace').map((x) => x.id), [3, 2]); assert.deepEqual(search(idx, 'run 5.2').map((x) => x.id), [2]);
  assert.deepEqual(search(idx, '   '), []); assert.deepEqual(search(idx, 'zzz'), []); assert.deepEqual(search(idx, 'breath pat').map((x) => x.id), [1]);
});

test('regression: a low-activity person gets a bar that follows them (not 4.5x), the ceiling raise is not offered, smart hours stay inside one day', () => {
  const light = []; for (let n = 1; n <= 4; n++) light.push(inWeek(n, 2, 2, 10, 'walk')); // ~ 10 effort min a week
  assert.equal(weeklyTarget(light, 40, NOW).minutes, 30, 'minimum bar, not 90');
  const atCeiling = history(4, 12, 75); const w = wk(0, 30, 200, 'run'); const c = checkWorkout(w, atCeiling, 40, NOW); assert.ok(c); assert.ok(c.newTarget === 0 || c.newTarget > c.plan, 'never a no-op raise');
  const s = sanitizeSmart({ on: true, fromHour: 22, toHour: 6 }); assert.ok(s.toHour > s.fromHour);
  assert.equal(weeklyTarget(history(4, 4, 30), 40, NOW, { week: weekStart(NOW), minutes: 200 }).minutes, 200, 'override honoured'); assert.equal(weeklyTarget(history(4, 4, 30), 40, NOW, { week: weekStart(NOW) - 7 * DAY, minutes: 200 }).overridden, false, 'an old override expires');
});

import { blendDay } from '../../web/js/steps.js';
import { reminderEntries, recoEntries, buildSchedule, MAX_ITEMS } from '../../web/js/schedule.js';
test('steps: the phone sensor gives the total; incidental steps count at 70 % on top of the workouts', () => {
  const day = { t: 1, steps: 6000, quality: 7000, brisk: 6000, longestM: 5000, activeMin: 40 };
  assert.deepEqual(blendDay(day, NaN), day, 'no sensor: unchanged'); assert.deepEqual(blendDay(day, 0), day);
  const b = blendDay(day, 10000); assert.equal(b.steps, 10000); assert.equal(b.quality, 7000 + Math.round(4000 * 0.7)); assert.equal(b.sensor, true);
  assert.equal(blendDay(day, 3000).steps, 6000, 'never below the tracked workouts');
  const s = stepSeries([wk(0, 5, 40)], 3, NOW, 170, { '2026-11-12': 9000, '__proto__': 5 }); assert.equal(s[2].sensor, true); assert.ok(s[2].steps >= 9000); assert.equal(s[1].sensor, undefined);
});
test('schedule: fixed reminders expand over the next days, sorted and bounded; recommendations 30 minutes before the usual window', () => {
  const txt = (kind) => ({ title: kind, body: 'b' }), rems = [{ id: 'a', kind: 'walk', time: '18:00', days: [4, 5], on: true }, { id: 'b', kind: 'move', time: '09:00', days: [0, 1, 2, 3, 4, 5, 6], on: false }];
  const f = reminderEntries(rems, NOW, txt); // NOW = Thursday 12 Nov 2026 10:00
  assert.deepEqual(f.map((e) => new Date(e.at).getDay()), [4, 5, 4].slice(0, f.length)); assert.equal(f.length, 3, 'Thu 18:00, Fri 18:00, next Thu 18:00 within 8 days'); assert.ok(f.every((e) => e.at > NOW && e.href === '#/workout/walk'));
  assert.equal(new Set(f.map((e) => e.id)).size, 3);
  const r = recoEntries([{ type: 'habit', day: 0, start: 17, end: 18, comfort: 80, params: { temp: 21 } }, { type: 'habit', day: 0, start: 7, end: 8, comfort: 80, params: {} }, { type: 'best', day: 0, start: 12, end: 13, comfort: 90, params: {} }, { type: 'habit', day: 1, start: 7, end: 8, comfort: 40, params: {} }], NOW, () => ({ title: 't', body: 'b' }));
  assert.equal(r.length, 1, 'only habit windows still ahead with good weather'); assert.equal(new Date(r[0].at).getHours(), 16); assert.equal(new Date(r[0].at).getMinutes(), 30);
  const mk = (n, base) => Array.from({ length: n }, (_, i) => ({ id: `${base}${i}`, at: 1e12 + i, title: 't', body: 'b', href: '' })), many = buildSchedule(mk(200, 'a'), mk(200, 'b'), mk(200, 'c')); assert.equal(many.length, MAX_ITEMS); assert.ok(many[0].at <= many[1].at);
  assert.ok(['a', 'b', 'c'].every((k) => many.some((e) => e.id.startsWith(k))), 'each source keeps a share');
});

import { widgetSnapshot } from '../../web/js/widgetData.js';
test('widget snapshot: rounded goals, translated texts, kind limited to walk/run', () => {
  const t = (k) => `T:${k}`, s = widgetSnapshot({ goalSteps: 7999.6, status: { done: 119.6, plan: { minutes: 180.2 }, status: 'on' }, kind: '../x' }, t);
  assert.deepEqual(s, { stepsGoal: 8000, effortDone: 120, effortPlan: 180, kind: 'walk', stepsTitle: 'T:wSteps', effortTitle: 'T:wEffort', effortSub: 'T:effOn', quickTitle: 'T:qaMeasure', quickHint: 'T:walk', lastTitle: 'T:wLast', lastValue: '–', lastSub: 'T:wLastNone', nextTitle: 'T:wNext', nextValue: '–', nextSub: 'T:wNextNone', weekTitle: 'T:wWeekBars', weekMin: [0, 0, 0, 0, 0, 0, 0], weekToday: 0, weekLabels: ['', '', '', '', '', '', ''], weekStart: 0, weekDesc: '' });
  const full = widgetSnapshot({ goalSteps: 1, status: { done: 0, plan: { minutes: 1 }, status: 'on' }, kind: 'run', last: { value: '5.00 km\n'.repeat(20), sub: '30:00' }, next: { value: 'Easy 30 min', sub: 'Sun' } }, t);
  assert.equal(full.lastValue.length, 40); assert.ok(!/[\n]/.test(full.lastValue)); assert.equal(full.nextValue, 'Easy 30 min');
  assert.equal(widgetSnapshot({ goalSteps: -5, status: { done: 0, plan: { minutes: 30 }, status: 'behind' }, kind: 'run' }, t).stepsGoal, 0);
});

import { weekDays } from '../../web/js/widgetData.js';
test('week bars: minutes per day of this week (Sunday first), today index, hostile week input bounded', () => {
  const now = new Date(2026, 10, 11, 12, 0).getTime(); // Wednesday
  const at = (dayOffset, h) => new Date(2026, 10, 8 + dayOffset, h).getTime(); // 8 Nov 2026 is a Sunday
  const wk = weekDays([{ startedAt: at(0, 7) }, { startedAt: at(0, 18) }, { startedAt: at(3, 7) }, { startedAt: at(-1, 7) }, { startedAt: at(8, 7) }], now, () => 20);
  assert.deepEqual(wk, { mins: [40, 0, 0, 20, 0, 0, 0], today: 3 });
  const s = widgetSnapshot({ goalSteps: 1, status: { done: 0, plan: { minutes: 1 }, status: 'on' }, kind: 'walk', week: { mins: [5000, -3, 'x', 1, 2, 3, 4], today: 99, labels: ['S', 'M', 'T', 'W', 'T', 'F', 'Sabbath'] } }, (k) => k);
  assert.deepEqual(s.weekMin, [1000, 0, 0, 1, 2, 3, 4]); assert.equal(s.weekToday, 6); assert.equal(s.weekLabels[6], 'Sab');
});

import { monthSeries } from '../../web/js/stats.js';
test('monthSeries: calendar months ending now, oldest first, empty months included, across a year boundary', () => {
  const now = new Date(2026, 0, 15, 12).getTime(); // 15 Jan 2026
  const w = (y, m, d, km) => ({ startedAt: new Date(y, m, d, 8).getTime(), distanceM: km * 1000, movingMs: km * 360000 });
  const s = monthSeries([w(2026, 0, 2, 5), w(2026, 0, 9, 10), w(2025, 11, 31, 3), w(2024, 0, 1, 99)], now, 3);
  assert.deepEqual(s.map((m) => new Date(m.t).getMonth()), [10, 11, 0]); assert.deepEqual(s.map((m) => m.n), [0, 1, 2]);
  assert.equal(s[2].distanceM, 15000); assert.equal(s[2].longestM, 10000); assert.equal(s[0].distanceM, 0);
});

import { challengeStatus, challengeWeeks, challengeStreak, weeklySummary, nextSundayAt } from '../../web/js/challenge.js';
test('weekly challenge: progress, weeks met, streak that survives a running week, Sunday summary and schedule', () => {
  const now = new Date(2026, 10, 11, 12).getTime(); // Wed 11 Nov 2026 (week starts Sun 8 Nov)
  const w = (m, d, km = 5) => ({ startedAt: new Date(2026, m, d, 8).getTime(), distanceM: km * 1000, movingMs: km * 360000 });
  const rows = [w(10, 9), w(10, 10), w(10, 1), w(10, 2), w(10, 3), w(9, 25), w(9, 26), w(9, 27)]; // this week 2; last week (1-7 Nov) 3; the week before 3
  assert.deepEqual(challengeStatus(rows, now, 3), { target: 3, done: 2, left: 1, complete: false }); assert.equal(challengeStatus(rows, now, 99).target, 0); assert.equal(challengeStatus(rows, now, 2).complete, true);
  assert.deepEqual(challengeWeeks(rows, now, 3, 3).map((x) => [x.n, x.met]), [[3, true], [3, true], [2, false]]);
  assert.equal(challengeStreak(rows, now, 3), 2, 'the running week (2 of 3) does not break the streak'); assert.equal(challengeStreak(rows, now, 0), 0); assert.equal(challengeStreak([], now, 3), 0);
  assert.deepEqual(weeklySummary(rows, now), { n: 2, km: 10, minutes: 60 });
  const sun = nextSundayAt(now); assert.equal(new Date(sun).getDay(), 0); assert.equal(new Date(sun).getHours(), 18); assert.ok(sun > now && sun - now < 7 * 86400000);
  const onSunday = new Date(2026, 10, 15, 19, 0).getTime(); assert.ok(nextSundayAt(onSunday) > onSunday + 6 * 86400000, 'after the hour: next week');
});

import { toGpx, gpxFileName } from '../../web/js/gpx.js';
import { dayPart, todaySummary, leadsWithSummary } from '../../web/js/daypart.js';
import { metricPair, metricValue, METRICS } from '../../web/js/metrics.js';
import { recordFlags } from '../../web/js/records.js';
test('GPX: escapes, skips bad points, empty without a track, safe file name', () => {
  const w = { kind: 'run', startedAt: Date.UTC(2026, 10, 15, 6), points: [[32.0001, 34.8, Date.UTC(2026, 10, 15, 6)], [999, 1, 5], [32.0002, 34.8001, Date.UTC(2026, 10, 15, 6, 0, 5)], ['x', 1]] };
  const g = toGpx(w, 'A <b> & "c"'); assert.match(g, /^<\?xml/); assert.ok(g.includes('A &lt;b&gt; &amp; &quot;c&quot;')); assert.equal((g.match(/<trkpt /g) || []).length, 2); assert.ok(g.includes('<time>2026-11-15T06:00:05.000Z</time>')); assert.ok(g.includes('<type>running</type>'));
  assert.equal(toGpx({ kind: 'walk', points: [[32, 34]] }), ''); assert.equal(toGpx(null), ''); assert.equal(gpxFileName(w), 'stepup-run-2026-11-15.gpx');
});
test('part of the day and today so far', () => {
  const at = (h) => new Date(2026, 10, 15, h, 30).getTime();
  assert.deepEqual([4, 5, 11, 12, 17, 18, 21, 22, 2].map((h) => dayPart(at(h))), ['night', 'morning', 'morning', 'afternoon', 'afternoon', 'evening', 'evening', 'night', 'night']);
  const rows = [{ startedAt: at(7), distanceM: 5000, movingMs: 1800000 }, { startedAt: at(7) - 86400000, distanceM: 9000, movingMs: 3600000 }];
  assert.deepEqual(todaySummary(rows, at(20)), { n: 1, km: 5, minutes: 30 }); assert.equal(leadsWithSummary('morning', { n: 0 }), false); assert.equal(leadsWithSummary('morning', { n: 1 }), true); assert.equal(leadsWithSummary('evening', { n: 0 }), true);
});
test('metrics: a valid pair always comes out, values for an empty and a running workout', () => {
  assert.deepEqual(metricPair('speed', 'speed'), ['speed', 'pace']); assert.deepEqual(metricPair('x', undefined), ['pace', 'time']); assert.ok(METRICS.length >= 7);
  for (const id of METRICS) { const v = metricValue(id, null, { now: Date.now(), bpm: 0 }); assert.equal(typeof v.text, 'string'); assert.ok(v.cap); }
  const w = { kind: 'run', distanceM: 2500, movingMs: 800000, startedAt: 0, pausedMs: 0, pausedAt: 0, endedAt: 0, splits: [{ km: 1, atMs: 330000 }, { km: 2, atMs: 650000 }], recent: [] };
  assert.equal(metricValue('lastkm', w, { now: 900000 }).text, '5:20'); assert.equal(metricValue('cadence', w, { now: 1, bpm: 167.4 }).text, '167');
});
test('record flags: each workout against what came before', () => {
  const w = (day, km, min) => ({ kind: 'run', startedAt: Date.UTC(2026, 10, day), distanceM: km * 1000, movingMs: min * 60000, splits: Array.from({ length: km }, (_, i) => ({ km: i + 1, atMs: (i + 1) * (min * 60000 / km) })) });
  const f = recordFlags([w(3, 5, 30), w(5, 4, 30), w(8, 6, 33), w(10, 3, 20)]);
  assert.equal(f.has(Date.UTC(2026, 10, 3)), false); assert.deepEqual(f.get(Date.UTC(2026, 10, 8)), ['distance', 'pace', 'km']); assert.equal(f.has(Date.UTC(2026, 10, 5)), false, 'shorter and slower'); assert.equal(f.has(Date.UTC(2026, 10, 10)), false, 'shorter and slower than the best');
});

import { brokenRecords } from '../../web/js/records.js';
test('recordFlags (one pass) gives the same answer as brokenRecords applied to each workout in turn; GPX thins long tracks and uses the local date', () => {
  let seed = 7; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const rows = Array.from({ length: 120 }, (_, i) => { const km = 0.5 + rnd() * 10, min = km * (4.5 + rnd() * 3), n = Math.floor(km); return { kind: rnd() < 0.6 ? 'run' : 'walk', startedAt: 1_700_000_000_000 + i * 86400000, distanceM: km * 1000, movingMs: min * 60000, splits: Array.from({ length: n }, (_, j) => ({ km: j + 1, atMs: (j + 1) * (min * 60000 / km) * (0.9 + rnd() * 0.2) })) }; });
  const asc = [...rows].sort((a, b) => a.startedAt - b.startedAt), slow = new Map(); asc.forEach((w, i) => { const r = brokenRecords(asc.slice(0, i), w); if (r.length) slow.set(w.startedAt, r.map((x) => x.id)); });
  assert.deepEqual([...recordFlags(rows)].sort((a, b) => a[0] - b[0]), [...slow].sort((a, b) => a[0] - b[0])); assert.ok(slow.size > 3, 'the data has records');
  const pts = Array.from({ length: 120000 }, (_, i) => [32 + i * 1e-6, 34.8, 1_700_000_000_000 + i * 1000]), g = toGpx({ kind: 'walk', startedAt: 1, points: pts });
  const n = (g.match(/<trkpt /g) || []).length; assert.ok(n <= 50001 && n > 30000, String(n)); assert.ok(g.includes('lat="32.119999"') || g.includes('lat="32.120000"') || g.includes('lat="32.119999'), 'the end of the track is kept');
  const w = { kind: 'run', startedAt: new Date(2026, 10, 15, 0, 30).getTime() }; assert.equal(gpxFileName(w), 'stepup-run-2026-11-15.gpx');
});

import { buildFacts } from '../../web/js/facts.js';
import { ACTIONS, actionItems } from '../../web/js/actions.js';
import { GUIDE, stepKeys } from '../../web/js/guide.js';
import { STR } from '../../web/js/i18n.js';
test('search catalogue: every action and guide step has both languages, actions and facts are found by the words people use', () => {
  for (const [, key] of ACTIONS) { assert.ok(STR.en[key] && STR.he[key], key); }
  for (const g of GUIDE) for (const k of stepKeys(g.id)) assert.ok(STR.en[k] && STR.he[k], k);
  const both = (k) => `${STR.en[k]} ${STR.he[k]}`, t = (k) => STR.en[k] || k, now = new Date(2026, 10, 15, 12).getTime();
  const w = (d, km, min, kind = 'run') => ({ kind, startedAt: new Date(2026, 10, d, 8).getTime(), distanceM: km * 1000, movingMs: min * 60000, splits: [{ km: 1, atMs: min * 60000 / km }] });
  const rows = [w(2, 5, 30), w(9, 12, 66), w(12, 3, 20, 'walk'), w(14, 8, 40)];
  const env = { t, both, fmtKm: (m) => `${(m / 1000).toFixed(2)} km`, fmtDate: () => 'date', fmtPaceUnit: (s) => `${Math.round(s)} s/km`, fmtClock: (ms) => `${Math.round(ms / 60000)} min`, lang: 'en', challengeN: '3' };
  const facts = buildFacts(rows, now, env); assert.ok(facts.length >= 8); assert.ok(facts.every((f) => f.type === 'fact' && f.href.startsWith('#/')));
  const idx = buildIndex([...actionItems(t, both), ...facts]);
  assert.equal(search(idx, 'longest run')[0].href, `#/w/${rows[1].startedAt}`); assert.match(search(idx, 'longest run')[0].title, /12\.00 km/);
  assert.equal(search(idx, 'backup')[0].href, '#/settings/s-backup'); assert.equal(search(idx, 'גיבוי')[0].href, '#/settings/s-backup'); assert.equal(search(idx, 'gpx')[0].href, '#/history');
  assert.ok(search(idx, 'הריצה הארוכה').some((r) => r.id === 'fact:longest-run'), 'Hebrew words find the facts too'); assert.ok(search(idx, 'start run').some((r) => r.id === 'act:start-run'));
  assert.deepEqual(buildFacts([], now, env), []);
});

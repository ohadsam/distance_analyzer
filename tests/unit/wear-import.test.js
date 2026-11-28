import test from 'node:test';
import assert from 'node:assert/strict';

// A stand-in for the Android bridge, set before the modules are loaded (native.js reads it once).
const inbox = new Map(); const done = [];
globalThis.StepUpNative = { wearIds: () => [...inbox.keys()].join(','), wearTake: (id) => inbox.get(String(id)) ?? '', wearDone: (ids) => { done.push(ids); for (const id of ids.split(',')) inbox.delete(id); } };
globalThis.dispatchEvent = () => true; globalThis.CustomEvent ??= class { constructor(t, o) { this.type = t; this.detail = o?.detail; } };
const { importWear } = await import('../../web/js/wearImport.js');
const { listWorkouts } = await import('../../web/js/store.js');

const rec = (start, km, extra = {}) => JSON.stringify({ kind: 'run', startedAt: start, endedAt: start + 1800000, elapsedMs: 1800000, distanceM: km * 1000, movingMs: 1750000, splits: [{ km: 1, atMs: 350000 }], points: [[32, 34.8, start], [32.001, 34.8, start + 60000]], marks: [{ n: 1, lat: 32, lon: 34.8, t: start + 5000, distM: 500, movingMs: 100000, elapsedMs: 105000, paceSec: 330, kcal: 12 }], ...extra });

test('watch workouts: imported once, validated, never replacing a saved one, garbage dropped, the inbox cleared', async () => {
  const t0 = 1.75e12;
  inbox.set('1750000000000', rec(t0, 5)); inbox.set('1750000100000', 'not json'); inbox.set('1750000200000', rec(t0 + 200000, 0.005)); inbox.set('1750000300000', rec(t0 + 300000, 3, { kind: 'swim' }));
  assert.equal(await importWear(), 2, 'the 5 km run and the (kind-corrected) 3 km one; garbage and a 5 m workout are dropped');
  assert.deepEqual(done.at(-1).split(',').sort(), ['1750000000000', '1750000100000', '1750000200000', '1750000300000'], 'every id is handed back, so the inbox empties');
  const rows = await listWorkouts(); const a = rows.find((r) => r.startedAt === t0); assert.equal(a.distanceM, 5000); assert.equal(a.marks.length, 1); assert.equal(a.points.length, 2);
  assert.equal(rows.find((r) => r.startedAt === t0 + 300000).kind, 'walk', 'an unknown kind becomes a walk');
  inbox.set('1750000000000', rec(t0, 9)); assert.equal(await importWear(), 0, 'the same start time again: not imported twice'); assert.equal((await listWorkouts()).find((r) => r.startedAt === t0).distanceM, 5000);
  assert.equal(await importWear(), 0, 'nothing waiting');
});

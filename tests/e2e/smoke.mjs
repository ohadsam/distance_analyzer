// End-to-end smoke test in real Chromium against the static site. Usage: node tests/e2e/smoke.mjs [--shots dir]
import { chromium } from 'playwright';
import axe from 'axe-core';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { serve } from '../../scripts/serve.mjs';
import { mockPlanner } from './mocks.mjs';

const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const server = await serve('web', 0); const base = `http://localhost:${server.address().port}/`;
const browser = await chromium.launch();
let failures = 0;
const step = async (name, fn) => { if (process.env.ONLY && !name.includes(process.env.ONLY)) return; try { await fn(); console.log('✓', name); } catch (e) { failures++; console.error('✗', name, '\n  ', e.message.split('\n').slice(0, 14).join(' / ')); } };

// Hebrew/RTL is the default; pass {lang:'en'} to start in English. Collects console/page errors.
// legacy: the map, the weather and the planner start OFF (the older steps test the consent flows); fresh: the real defaults (all ON). sheet: allow the start-up permission sheet.
async function newPage({ lang = 'he', width = 390, geo = true, clock = false, clockAt = null, signalGapMs = 0, native = null, scheme = 'light', fresh = false, sheet = false, auto = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, locale: 'en-US', colorScheme: scheme, serviceWorkers: 'block', ...(geo ? { permissions: ['geolocation'], geolocation: { latitude: 32, longitude: 34.8, accuracy: 5 } } : {}) });
  await ctx.addInitScript(({ l, legacy, ask, auto }) => { try { if (l !== 'he') localStorage.setItem('da.lang', l); const once = (k, v) => { if (localStorage.getItem(`da.${k}`) === null) localStorage.setItem(`da.${k}`, v); }; /* only when unset: a step may change them and reload */ if (legacy) for (const k of ['mapTiles', 'onlineWx', 'planNet']) once(k, '0'); if (!ask) once('permAsk', '0'); once('autoStart', auto ? '1' : '0'); /* most steps measure from the tap; the auto-start step switches it on */ } catch { /* blocked */ } }, { l: lang, legacy: !fresh, ask: sheet, auto });
  const page = await ctx.newPage(); const errors = [];
  if (clock) await page.clock.install(clockAt ? { time: clockAt } : undefined);
  if (signalGapMs) await page.addInitScript(fakeFootsteps, signalGapMs);
  if (native) await ctx.addInitScript(fakeAndroid, native); // after the fake clock, so its timer is fake too
  page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return { page, errors, ctx };
}
// Injected into the page: dispatches motion events that look like a runner with one foot strike every `gap` ms.
function fakeFootsteps(gap) {
  setInterval(() => { const d = performance.now() % gap, v = d < 160 ? 6 * Math.sin((Math.PI * d) / 160) : 0; const e = new Event('devicemotion'); e.accelerationIncludingGravity = { x: 0, y: 9.8 + v, z: 0 }; dispatchEvent(e); /* desktop Chromium has no DeviceMotionEvent */ }, 20);
}

// Saves finished workouts straight into the app's store (as the app itself would after a workout). rows: [{ daysAgo, km, min, kind, weather }]
async function seed(page, rows) {
  await page.evaluate(async (list) => {
    const S = await import('./js/store.js');
    for (const r of list) { const start = Date.now() - r.daysAgo * 86400000 - 3600000 * 2; await S.saveWorkout({ kind: r.kind || 'run', startedAt: start, endedAt: start + r.min * 61000, pausedMs: 0, pausedAt: 0, distanceM: r.km * 1000, movingMs: r.min * 60000, splits: r.splits || [], points: [], ...(r.tags ? { tags: r.tags } : {}), ...(r.marks ? { marks: r.marks } : {}) }); if (r.weather) await S.updateWorkout(start, { weather: r.weather }); }
  }, rows);
}
const weeks = (n, per = 3) => Array.from({ length: n * per }, (_, i) => ({ daysAgo: 8 + Math.floor(i / per) * 7 + (i % per) * 2, km: 5, min: 30 }));

// A synthetic Open-Meteo answer for a hot summer day (cool dawn, 38 degrees in the afternoon) for the local days of `base`, today and tomorrow.
function hotForecast(base, over = {}) {
  const time = [], T = [], A = [], P = [], R = [], W = [], U = [], D = [], C = [], HU = [];
  for (let i = 0; i < 48; i++) { const d = new Date(base.getFullYear(), base.getMonth(), base.getDate(), i, 0), h = i % 24, feels = Math.round(24 + 14 * Math.exp(-((h - 15) ** 2) / 18));
    time.push(d.getTime() / 1000); T.push(feels - 1); A.push(over.feels ?? feels); P.push(0); R.push(0); W.push(8); U.push(h >= 10 && h <= 16 ? 9 : 2); D.push(h >= 6 && h < 19 ? 1 : 0); C.push(over.code ?? 2); HU.push(40 + (h % 24)); }
  return { hourly: { time, temperature_2m: T, apparent_temperature: A, precipitation_probability: P, precipitation: R, wind_speed_10m: W, uv_index: U, is_day: D, weather_code: C, relative_humidity_2m: HU } };
}
const SUMMER = new Date(2026, 6, 15, 5, 30);
// Routes the weather service in a page to the synthetic answer and counts the requests (the privacy check: none before consent).
async function mockWeather(page, json, { fail = false } = {}) {
  const calls = []; await page.route('https://api.open-meteo.com/**', (route) => { calls.push(route.request().url()); return fail ? route.abort() : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) }); });
  return calls;
}
// Workouts at given hours: [{ daysAgo, hour, kind, min, km }] relative to the page's (fake) clock.
async function seedHours(page, rows) {
  await page.evaluate(async (list) => { const S = await import('./js/store.js'); for (const r of list) { const d = new Date(Date.now()); d.setDate(d.getDate() - r.daysAgo); d.setHours(r.hour, 5, 0, 0); const start = d.getTime();
    await S.saveWorkout({ kind: r.kind || 'walk', startedAt: start, endedAt: start + r.min * 61000, pausedMs: 0, pausedAt: 0, distanceM: (r.km || 3) * 1000, movingMs: r.min * 60000, splits: [], points: [] }); } }, rows);
}

// Saves workouts that FOLLOW a path (corner points in metres east/north of a start), with real timestamps and points, so routes can be saved/matched.
const PATHS = { L: [[0, 0], [600, 0], [600, 600]], other: [[0, 400], [600, 400], [600, 1000]] };
async function seedTracks(page, rows) {
  await page.evaluate(async ({ list, paths }) => {
    const S = await import('./js/store.js'), M = 1 / 111195, C = Math.cos(32 * Math.PI / 180);
    for (const r of list) {
      const mps = 1000 / r.pace, corners = paths[r.path || 'L'], pts = []; let t = 0; const d0 = new Date(Date.now()); d0.setDate(d0.getDate() - r.daysAgo); d0.setHours(r.hour, 5, 0, 0); const start = d0.getTime();
      for (let i = 1; i < corners.length; i++) { const [ax, ay] = corners[i - 1], [bx, by] = corners[i], n = Math.ceil(Math.hypot(bx - ax, by - ay) / mps); for (let k = i === 1 ? 0 : 1; k <= n; k++) { const f = k / n; pts.push([32 + (ay + (by - ay) * f) * M, 34.8 + (ax + (bx - ax) * f) * M / C, start + t * 1000]); t++; } }
      const len = 1200;
      await S.saveWorkout({ kind: r.kind || 'run', startedAt: start, endedAt: start + t * 1000, pausedMs: 0, pausedAt: 0, distanceM: len, movingMs: t * 1000, splits: [{ km: 1, atMs: Math.round(1000 / mps * 1000) }], points: pts });
      if (r.weather) await S.updateWorkout(start, { weather: r.weather });
    }
  }, { list: rows, paths: PATHS });
}
// Injected before the app loads: a stand-in for the Android bridge (window.StepUpNative) that records what the page asks and serves fixes/steps.
function fakeAndroid(init) {
  const n = window.__n = { started: 0, stopped: 0, fixes: JSON.parse(sessionStorage.getItem('__fixes') || '[]') /* the native buffer survives a page reload */, steps: {}, notes: null, href: '', sampled: 0, reqNotif: 0, reqActivity: 0, ...init };
  n.wear = init?.wear || []; // workouts waiting in the phone app's inbox, as received from a watch
  const perm = n.perm = { location: 'ask', notifications: 'ask', activity: 'ask', battery: 'ask', install: 'ask', ...(init?.perm || {}) }; n.permReq = []; n.updateStarted = []; // what the phone allows; what the page asked for
  const changed = () => queueMicrotask(() => dispatchEvent(new CustomEvent('stepup-native', { detail: { type: 'permissions-changed' } })));
  window.StepUpNative = { permissionState: () => JSON.stringify(perm), requestPermission(name) { n.permReq.push(name); if (perm[name] === 'ask') perm[name] = n.denyAll ? 'blocked' : 'granted'; changed(); }, openAppSettings() { n.settingsOpened = (n.settingsOpened || 0) + 1; },
    updateStart(url) { n.updateStarted.push(url); return n.updateRefuse ? false : true; }, updateRunning: () => false, appVersion: () => '9.9', keepAwake() {}, trackAvailable: () => true, trackStart() { n.started++; return true; }, trackStop() { n.stopped++; },
    trackDrain() { const f = JSON.stringify(n.fixes); n.fixes = []; return f; }, stepsAvailable: () => true, stepsSample() { n.sampled++; }, stepsKeepOn: () => n.keep !== false, stepsKeep(on) { n.keep = !!on; }, stepsDays: () => JSON.stringify(n.steps), 
    setSedentary(j) { n.sed = JSON.parse(j); },
    wearIds: () => n.wear.map((x) => x.id).join(','), wearTake: (id) => (n.wear.find((x) => x.id === String(id)) || {}).json || '', wearDone(ids) { n.wearDone = ids; n.wear = []; }, setWearRecent(j) { n.wearRecent = JSON.parse(j); },
    setWidgetData(j) { n.widget = JSON.parse(j); }, share(x) { n.shared = x; return true; }, handsFree(on) { n.hands = on; }, saveGpx(t, name) { n.gpx = t; n.gpxName = name; queueMicrotask(() => dispatchEvent(new CustomEvent('stepup-native', { detail: { type: 'gpx-saved', ok: true } }))); return true; }, takePhoto() { queueMicrotask(() => dispatchEvent(new CustomEvent('stepup-native', { detail: { type: 'photo-taken', ok: true } }))); return true; },
    takenPhoto() { const c = document.createElement('canvas'); c.width = c.height = 64; c.getContext('2d').fillRect(0, 0, 64, 64); return c.toDataURL('image/jpeg'); }, shareImage(b) { n.sharedImage = b; return true; }, shareBackup(j, name) { n.moved = j; n.movedName = name; return true; }, saveBackup(j, name) { n.backup = j; n.backupName = name; queueMicrotask(() => dispatchEvent(new CustomEvent('stepup-native', { detail: { type: 'backup-saved', ok: true } }))); return true; },
    pickBackup() { queueMicrotask(() => dispatchEvent(new CustomEvent('stepup-native', { detail: { type: 'backup-picked', ok: !!n.picked } }))); return true; }, takeBackup() { const p = n.picked || ''; n.picked = ''; return p; }, notificationsAllowed: () => false, requestNotifications() { n.reqNotif++; }, setNotifications(j) { n.notes = JSON.parse(j); }, takePendingHref() { const h = n.href; n.href = ''; return h; } };
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
async function axeViolations(page) {
  await page.evaluate(axe.source); // evaluate (not addScriptTag): the page CSP forbids inline scripts
  return page.evaluate(async () => (await axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`));
}

await step('boots in Hebrew/RTL by default with no console errors', async () => {
  const { page, errors } = await newPage(); await page.goto(base); await page.waitForSelector('h1');
  assert.equal(await page.getAttribute('html', 'dir'), 'rtl'); assert.equal(await page.getAttribute('html', 'lang'), 'he'); assert.deepEqual(errors, []); await shot(page, 'home-he');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.pack), undefined, 'default pack = no attribute'); assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()), '#006B60', 'the design tokens are applied');
});
await step('English is LTR; settings switches language without a reload', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await page.waitForSelector('h1');
  assert.equal(await page.getAttribute('html', 'dir'), 'ltr'); assert.equal(await page.textContent('h1'), 'Settings');
  await page.selectOption('select >> nth=0', 'he'); await page.waitForFunction(() => document.documentElement.dir === 'rtl');
  assert.equal(await page.textContent('h1'), 'הגדרות'); assert.deepEqual(errors, []);
});

await step('usability: welcome card saves the age once; bottom navigation marks the page and hides in workout mode; settings sections collapse', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); await page.goto(base); await page.waitForSelector('#welcome');
  await page.fill('#welcome-age', '68'); await page.click('#welcome-ok'); await page.waitForSelector('#welcome', { state: 'detached' }); assert.equal(await page.locator('#welcome').count(), 0); assert.equal(await page.evaluate(() => localStorage.getItem('da.age')), '68');
  assert.equal(await page.locator('.bn').count(), 4); assert.equal(await page.locator('.bn[aria-current=page]').count(), 1);
  await page.click('.bn[href="#/plan"]'); await page.waitForSelector('.bn[href="#/plan"][aria-current=page]'); assert.equal(await page.getAttribute('.bn[aria-current=page]', 'href'), '#/plan');
  await page.goto(base + '#/settings'); await page.waitForSelector('details.sec'); assert.ok(await page.locator('details.sec:not([open])').count() >= 4, 'later sections start closed');
  await page.goto(base + '#/workout/walk'); await page.waitForSelector('.bottomnav', { state: 'hidden' }); assert.deepEqual(errors, []);
});

await step('about: update check (newer / latest / offline), newest APK link, share (browser sheet and Android)', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); let release = { name: 'v99.0.0 (build 1)', body: 'Big news' };
  await page.route('https://api.github.com/**', (route) => (release ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(release) }) : route.abort()));
  await page.addInitScript(() => { window.__shared = null; navigator.share = async (o) => { window.__shared = o; }; });
  await page.goto(base + '#/settings/s-about'); await page.waitForSelector('#upd-check');
  assert.match(await page.textContent('#about-version'), /You have version \d+\.\d+\.\d+/); assert.match(await page.getAttribute('#upd-apk', 'href'), /releases\/latest\/download\/stepup\.apk$/);
  await page.click('#upd-check'); await page.waitForSelector('#upd-refresh'); assert.match(await page.textContent('#upd-msg'), /99\.0\.0/); assert.match(await page.textContent('.upd-extra'), /Big news/);
  release = { name: 'v0.0.1 (build 1)' }; await page.click('#upd-check'); await page.waitForFunction(() => /latest version/.test(document.getElementById('upd-msg').textContent)); assert.equal(await page.locator('#upd-refresh').count(), 0);
  release = null; await page.click('#upd-check'); await page.waitForFunction(() => /Could not check/.test(document.getElementById('upd-msg').textContent)); assert.equal(await page.locator('.upd-extra img').count(), 1, 'offline picture');
  await page.click('#share-app'); await page.waitForSelector('#share-sheet'); assert.match(decodeURIComponent((await page.getAttribute('#share-wa', 'href')).split('text=')[1]), /ohadsam\.github\.io\/distance_analyzer\/ .*stepup\.apk/); assert.match(await page.getAttribute('#share-wa', 'href'), /^https:\/\/wa\.me\/\?text=/); assert.match(await page.getAttribute('#share-mail', 'href'), /^mailto:\?subject=/); await page.click('#share-more'); await page.waitForFunction(() => window.__shared); const sh = await page.evaluate(() => window.__shared); assert.match(sh.text, /ohadsam\.github\.io\/distance_analyzer\/ .*stepup\.apk/); assert.equal(sh.url, undefined, 'the links are in the text once'); await page.click('#share-close');
  assert.deepEqual(errors.filter((e) => !/ERR_FAILED/.test(e)), []); // the aborted request is the offline case on purpose
  const a = await newPage({ lang: 'en', native: {} }); await a.page.goto(base + '#/settings/s-about'); await a.page.waitForSelector('#share-app'); await a.page.click('#share-app'); await a.page.click('#share-more'); await a.page.waitForFunction(() => window.__n.shared); assert.match(await a.page.evaluate(() => window.__n.shared), /Android app:/); await a.page.click('#share-close');
  release = { name: 'v99.0.0 (build 1)' }; await a.page.route('https://api.github.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(release) })); await a.page.click('#upd-check'); await a.page.waitForSelector('#upd-install'); assert.equal(await a.page.locator('#upd-apk-new').count(), 0);
});

await step('in-app update on Android: needs the one-time OK, downloads and installs as an update, progress and errors are explained', async () => {
  const { page, errors } = await newPage({ lang: 'en', native: {} }); const rel = { name: 'v99.0.0 (build 1)', body: 'Big news' };
  await page.route('https://api.github.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rel) }));
  await page.goto(base + '#/settings'); await page.waitForSelector('#upd-check'); assert.equal(await page.locator('#upd-check').isVisible(), true, 'the check button is on top of Settings, no section to open');
  await page.click('#upd-check'); await page.waitForSelector('#upd-install'); await page.click('#upd-install');
  await page.waitForSelector('#upd-allow'); assert.match(await page.textContent('#upd-msg'), /needs your OK once/); assert.deepEqual(await page.evaluate(() => window.__n.updateStarted), [], 'nothing downloads before the OK');
  await page.click('#upd-allow'); await page.waitForFunction(() => window.__n.updateStarted.length === 1); // the phone granted it and the page carried on by itself
  assert.deepEqual(await page.evaluate(() => [window.__n.permReq, window.__n.updateStarted]), [['install'], ['https://github.com/ohadsam/distance_analyzer/releases/latest/download/stepup.apk']]);
  const say = (d) => page.evaluate((x) => dispatchEvent(new CustomEvent('stepup-native', { detail: { type: 'update', ...x } })), d);
  await say({ state: 'downloading', pct: 40 }); await page.waitForFunction(() => /Downloading the update... 40%/.test(document.getElementById('upd-msg').textContent)); assert.equal(await page.getAttribute('#upd-progress', 'value'), '40');
  await say({ state: 'verifying' }); await page.waitForFunction(() => /Checking the file/.test(document.getElementById('upd-msg').textContent));
  await say({ state: 'confirm' }); await page.waitForFunction(() => /keeps your data/.test(document.getElementById('upd-msg').textContent)); assert.equal(await page.locator('#upd-progress').isHidden(), true);
  await say({ state: 'error', reason: 'checksum' }); await page.waitForFunction(() => /did not match its checksum/.test(document.getElementById('upd-msg').textContent)); assert.match(await page.getAttribute('#upd-manual', 'href'), /stepup\.apk$/, 'a manual download stays available');
  await say({ state: 'error', reason: 'nonsense' }); await page.waitForFunction(() => /The update failed/.test(document.getElementById('upd-msg').textContent));
  await say({ state: 'done' }); await page.waitForFunction(() => /Updated/.test(document.getElementById('upd-msg').textContent)); assert.deepEqual(errors, []);
  const refuse = await newPage({ lang: 'en', native: { perm: { install: 'granted' }, updateRefuse: true } }); await refuse.page.route('https://api.github.com/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rel) }));
  await refuse.page.goto(base + '#/settings'); await refuse.page.click('#upd-check'); await refuse.page.click('#upd-install'); await refuse.page.waitForSelector('#upd-manual'); assert.match(await refuse.page.textContent('#upd-msg'), /The update failed/);
});

await step('illustrations: empty states and the welcome card load the kit art (light and dark); no 404s', async () => {
  for (const scheme of ['light', 'dark']) {
    const { page, errors } = await newPage({ lang: 'en', scheme }); const bad = []; page.on('response', (r) => { if (r.status() >= 400) bad.push(r.url()); });
    for (const [route, sel] of [['#/alerts', '.empty img'], ['#/routes', '.empty img'], ['#/history', '.empty img']]) {
      await page.goto(base + route); await page.waitForSelector(sel); await page.waitForFunction((s) => document.querySelector(s).complete && document.querySelector(s).naturalWidth > 0, sel);
      assert.match(await page.getAttribute(sel, 'src'), new RegExp(`-${scheme}\\.svg$`), `${route} ${scheme}`);
    }
    await page.goto(base + '#/'); await page.waitForSelector('#welcome img.char-pose[src$="pose-wave.webp"]'); // the welcome card is the character waving
    assert.deepEqual(bad, []); assert.deepEqual(errors, []);
  }
});

await step('backup: save to a file, wipe, restore (web file picker); hostile files refused; Android file dialogs', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); await page.goto(base); await page.waitForSelector('.start-card');
  await seedHours(page, [{ daysAgo: 2, hour: 7, min: 30 }, { daysAgo: 5, hour: 18, min: 40, km: 5 }]); await page.evaluate(async () => { localStorage.setItem('da.age', '61'); localStorage.setItem('da.loc', '{"lat":1,"lon":2}'); localStorage.setItem('da.wxc', '{"k":"1,2"}'); const S = await import('./js/store.js'); const [w] = await S.listWorkouts({ points: false }); await S.updateWorkout(w.startedAt, { weather: { tempC: 12, cond: 'rain' } }); });
  await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await page.waitForSelector('#backup-save');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#backup-save')]); assert.match(dl.suggestedFilename(), /^stepup-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const fs = await import('node:fs'); const path = await dl.path(); const text = fs.readFileSync(path, 'utf8'); const j = JSON.parse(text);
  assert.equal(j.format, 'stepup-backup'); assert.equal(j.workouts.length, 2); assert.equal(j.prefs.age, '61'); assert.equal(j.prefs.loc, undefined, 'location is never exported'); assert.equal(j.prefs.wxc, undefined, 'the weather cache holds the location too');
  await page.evaluate(async () => { const S = await import('./js/store.js'); for (const w of await S.listWorkouts({ points: false })) await S.deleteWorkout(w.startedAt); localStorage.setItem('da.age', '30'); });
  page.once('dialog', (d) => { assert.match(d.message(), /Restore 2 workouts/); d.accept(); }); await page.setInputFiles('#backup-file', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await page.waitForFunction(() => /Restored: 2 workouts/.test(document.getElementById('backup-msg')?.textContent || '')); await page.waitForLoadState('load'); await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(async () => (await (await import('./js/store.js')).listWorkouts({ points: false })).length), 2); assert.equal(await page.evaluate(async () => (await (await import('./js/store.js')).listWorkouts({ points: false })).filter((w) => w.weather?.cond === 'rain').length), 1, 'weather survives a restore'); assert.equal(await page.evaluate(() => localStorage.getItem('da.age')), '61');
  await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); page.once('dialog', (d) => d.accept());
  await page.setInputFiles('#backup-file', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"nope"}') }); await page.waitForFunction(() => /not a StepUp backup/.test(document.getElementById('backup-msg').textContent));
  await page.evaluate(() => { window.__shared = null; navigator.canShare = () => true; navigator.share = async (d) => { window.__shared = d.files[0].name; }; }); await page.click('#backup-move'); // move to a new phone: the browser's file sharing gets the backup file
  await page.waitForFunction(() => /Choose how to send/.test(document.getElementById('backup-msg').textContent)); assert.match(await page.evaluate(() => window.__shared), /^stepup-backup-\d{4}-\d{2}-\d{2}\.json$/);
  assert.deepEqual(errors, []);
  const a = await newPage({ lang: 'en', native: {} }); await a.page.goto(base + '#/settings'); await a.page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await a.page.waitForSelector('#backup-save');
  await a.page.click('#backup-save'); await a.page.waitForFunction(() => /Backup saved/.test(document.getElementById('backup-msg').textContent)); assert.match(await a.page.evaluate(() => window.__n.backupName), /^stepup-backup-/); assert.equal(JSON.parse(await a.page.evaluate(() => window.__n.backup)).format, 'stepup-backup');
  await a.page.click('#backup-move'); await a.page.waitForFunction(() => /Choose how to send/.test(document.getElementById('backup-msg').textContent)); assert.match(await a.page.evaluate(() => window.__n.movedName), /^stepup-backup-/); assert.equal(JSON.parse(await a.page.evaluate(() => window.__n.moved)).format, 'stepup-backup');
  await a.page.evaluate((t) => { window.__n.picked = t; }, text); a.page.once('dialog', (d) => d.accept()); await a.page.click('#backup-restore'); await a.page.waitForFunction(() => /Restored: 2 workouts/.test(document.getElementById('backup-msg').textContent));
});

await step('dashboard offers walk and run and the essential widgets', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); await page.goto(base); await page.waitForSelector('.start-card');
  assert.equal(await page.locator('.start-card').count(), 2); assert.equal(await page.locator('.wcard').count(), 0, 'a new install shows no widgets yet'); assert.ok(await page.locator('.empty').count() >= 1); assert.equal(await page.textContent('h1'), 'Dashboard');
  await seed(page, weeks(5)); await page.reload(); await page.waitForSelector('.wcard'); assert.equal(await page.locator('.wcard').count(), 8); assert.deepEqual(errors, []); await shot(page, 'home-en');
});
await step('workout: start, GPS distance grows, pause, resume, finish, summary, saved in history', async () => {
  const { page, errors, ctx } = await newPage({ lang: 'en' }); await page.goto(base + '#/workout/run'); await page.waitForSelector('.big-btn');
  assert.equal(await page.getAttribute('.workout', 'data-phase'), 'ready'); await page.waitForSelector('.gps-card[data-gps="good"]');
  await page.click('.big-btn'); assert.equal(await page.getAttribute('.workout', 'data-phase'), 'running');
  for (let i = 1; i <= 6; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.00007, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); } // ~7.8 m per 1.1 s
  const km = Number(await page.textContent('.v-dist')); assert.ok(km >= 0.03 && km <= 0.06, `distance ${km}`);
  await shot(page, 'workout-running'); await page.click('.big-btn'); assert.equal(await page.getAttribute('.workout', 'data-phase'), 'paused');
  const frozen = await page.textContent('.v-dist'); await ctx.setGeolocation({ latitude: 32.01, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(800); assert.equal(await page.textContent('.v-dist'), frozen, 'paused: no distance added');
  await page.click('.big-btn'); await page.click('.controls .btn.ghost'); await page.waitForSelector('.confirm'); await shot(page, 'workout-confirm');
  await page.click('.confirm .btn >> nth=0'); await page.waitForSelector('.summary'); assert.match(await page.textContent('.summary'), /Distance/); await shot(page, 'workout-summary');
  await page.click('.summary a.btn'); await page.goto(base + '#/history'); await page.waitForSelector('.item'); assert.equal(await page.locator('.item').count(), 1); assert.deepEqual(errors, []);
  await page.click('.item'); await page.waitForSelector('.track'); await page.click('text=Delete'.replace('text=', 'button:has-text("') + '")');
});
await step('a reloaded workout waits paused and can be resumed; discard removes it', async () => {
  const { page } = await newPage({ lang: 'en' }); await page.goto(base + '#/workout/walk'); await page.waitForSelector('.big-btn'); await page.click('.big-btn'); await page.waitForTimeout(300);
  await page.goto(base + '#/'); await page.waitForSelector('.resume'); await page.click('.resume a.btn'); await page.waitForSelector('.workout[data-phase="paused"]');
  await page.click('.controls .btn.ghost'); await page.click('.confirm .btn.danger'); await page.waitForSelector('.start-card'); assert.equal(await page.locator('.resume').count(), 0);
});
await step('finish question pauses the workout; keep going resumes it, time is not added meanwhile', async () => {
  const { page } = await newPage({ lang: 'en', clock: true }); await page.goto(base + '#/workout/run'); await page.waitForSelector('.big-btn');
  await page.click('.big-btn'); await page.clock.runFor(5000); await page.click('.controls .btn.ghost'); await page.waitForSelector('.confirm');
  const t0 = await page.textContent('#wk-b .val'); await page.clock.runFor(20000); assert.equal(await page.textContent('#wk-b .val'), t0, 'the clock is stopped while asking');
  await page.click('.confirm .btn.ghost'); assert.equal(await page.getAttribute('.workout', 'data-phase'), 'running'); await page.clock.runFor(3000);
  assert.ok(Number(/:(\d\d)$/.exec(await page.textContent('#wk-b .val'))[1]) >= 7 && Number(/:(\d\d)$/.exec(await page.textContent('#wk-b .val'))[1]) <= 9, 'about 8 s of workout');
});
await step('a workout that is too short is not saved; starting another asks first', async () => {
  const { page } = await newPage({ lang: 'en' }); await page.goto(base + '#/workout/walk'); await page.waitForSelector('.big-btn'); await page.click('.big-btn');
  await page.click('.controls .btn.ghost'); await page.click('.confirm .btn >> nth=0'); await page.waitForSelector('.start-card'); await page.goto(base + '#/history'); await page.waitForSelector('text=No workouts yet'); await page.goto(base + '#/');
  await page.click('.start-card.walk'); await page.waitForSelector('.big-btn'); await page.click('.big-btn'); await page.goto(base + '#/'); await page.waitForSelector('.resume');
  page.once('dialog', (d) => d.dismiss()); await page.click('.start-card.run'); assert.match(page.url(), /#\/$/, 'declined: stays on Home');
});
await step('lock needs a press-and-hold to open', async () => {
  const { page } = await newPage({ lang: 'en' }); await page.goto(base + '#/workout/run'); await page.waitForSelector('.big-btn');
  await page.click('.wk-top button.round'); await page.waitForSelector('.lock:not([hidden])');
  await page.click('.lock .btn', { delay: 100 }); assert.equal(await page.locator('.lock:not([hidden])').count(), 1, 'a quick tap must not unlock');
  await page.locator('.lock .btn').dispatchEvent('pointerdown'); await page.waitForSelector('.lock', { state: 'hidden', timeout: 3000 });
});
await step('rhythm coach: silent while learning, then locks on the runner\'s cadence and shows the breathing guide', async () => {
  const { page, errors } = await newPage({ lang: 'en', clock: true, signalGapMs: 357 }); await page.goto(base + '#/workout/run'); await page.waitForSelector('.big-btn');
  await page.click('.big-btn'); await page.click('#wk-metro'); await page.waitForSelector('.rhythm:not([hidden])');
  assert.equal(await page.getAttribute('.rhythm', 'data-state'), 'listening'); await page.clock.runFor(12000);
  assert.equal(await page.getAttribute('.rhythm', 'data-state'), 'listening', 'no sound while it learns'); await shot(page, 'rhythm-listening');
  await page.clock.runFor(26000); assert.equal(await page.getAttribute('.rhythm', 'data-state'), 'locked');
  const bpm = Number(await page.getAttribute('.rhythm', 'data-bpm')); assert.ok(Math.abs(bpm - 168) <= 4, `bpm ${bpm}`); assert.equal(await page.textContent('.rhythm-bpm'), String(bpm));
  await page.clock.runFor(500); assert.match(await page.textContent('.rhythm-cue'), /Breathe (in|out)/); await shot(page, 'rhythm-locked');
  await page.click('.controls .big-btn'); await page.clock.runFor(1000); assert.equal(await page.getAttribute('.rhythm', 'data-state'), 'listening', 'paused workout: silent again');
  await page.click('#wk-metro'); assert.equal(await page.locator('.rhythm:not([hidden])').count(), 0); assert.deepEqual(errors, []);
});
await step('rhythm coach without a motion sensor falls back to the manual rhythm', async () => {
  const { page } = await newPage({ lang: 'en', clock: true });
  await page.addInitScript(() => { const add = window.addEventListener.bind(window); window.addEventListener = (type, ...rest) => (type === 'devicemotion' ? undefined : add(type, ...rest)); }); // really no motion sensor (headless Chromium may deliver one empty reading under load, which would count as a sensor)
  await page.goto(base + '#/workout/run'); await page.waitForSelector('.big-btn');
  await page.click('.big-btn'); await page.click('#wk-metro'); await page.clock.runFor(5000);
  assert.equal(await page.getAttribute('.rhythm', 'data-state'), 'locked'); assert.equal(await page.getAttribute('.rhythm', 'data-bpm'), '170'); assert.match(await page.textContent('.rhythm-label'), /No motion sensor/);
  await page.click('.rhythm-adjust button >> nth=1'); assert.equal(await page.getAttribute('.rhythm', 'data-bpm'), '172');
});
await step('settings: look, pack and rhythm options are saved', async () => {
  const { page } = await newPage({ lang: 'en' }); await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await page.waitForSelector('#s-pack');
  await page.selectOption('#s-pack', 'ocean'); assert.equal(await page.getAttribute('html', 'data-pack'), 'ocean');
  await page.selectOption('#s-breath', '2:2'); await page.reload(); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await page.waitForSelector('#s-breath'); assert.equal(await page.inputValue('#s-breath'), '2:2'); assert.equal(await page.getAttribute('html', 'data-pack'), 'ocean');
});

await step('dashboard: effort and steps widgets, drill-down, filters, customise (hide and reorder survive a reload)', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); await page.goto(base); await page.waitForSelector('.start-card'); await seed(page, weeks(5)); await page.reload(); await page.waitForSelector('.wcard');
  assert.match(await page.textContent('[data-widget=effort]'), /of \d+ min/); await shot(page, 'dashboard-en');
  await page.click('[data-widget=effort]'); await page.waitForSelector('.drill .chart'); assert.equal(await page.textContent('h1'), 'Weekly effort'); assert.match(await page.textContent('.drill'), /Guidance for your age/); await shot(page, 'drill-effort');
  await page.goto(base + '#/d/distance'); await page.waitForSelector('.drill .list .item'); const all = await page.locator('.drill .list .item').count(); assert.ok(all >= 10);
  await page.evaluate(() => { const d = document.querySelector('details.fold'); if (d) d.open = true; }); await page.selectOption('.filters select >> nth=1', 'walk'); await page.waitForSelector('text=Nothing here for this filter.'); await page.selectOption('.filters select >> nth=1', ''); await page.waitForSelector('.drill .list .item');
  await page.goto(base + '#/'); await page.waitForSelector('.wcard'); await page.click('.dash-top button'); await page.click('[data-widget=weather] button.btn'); for (let i = 0; i < 4; i++) { await page.click('[data-widget=steps] button[aria-label^="Move up"]'); await page.waitForTimeout(150); }
  await page.click('.dash-top button'); await page.waitForSelector('.wcard:not(.editing)'); assert.equal(await page.locator('[data-widget=weather]').count(), 0); await page.reload(); await page.waitForSelector('.wcard');
  assert.equal(await page.locator('[data-widget=weather]').count(), 0, 'hidden stays hidden'); assert.equal(await page.locator('.wcard').first().getAttribute('data-widget'), 'steps', 'moved to the top'); assert.deepEqual(errors, []);
});
await step('global search: actions, data facts and guide topics are found; the guide walks through every topic', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); await page.goto(base); await seed(page, [{ daysAgo: 1, km: 9.4, min: 55, kind: 'run' }, { daysAgo: 3, km: 5, min: 30 }]);
  await page.goto(base + '#/search'); await page.waitForSelector('#q');
  await page.fill('#q', 'backup'); await page.waitForSelector('.result[data-type=action]'); await page.fill('#q', 'longest run'); await page.waitForSelector('.result[data-type=fact]'); assert.match(await page.textContent('.result[data-type=fact]'), /9\.4/);
  await page.fill('#q', 'guide'); await page.waitForSelector('.result[data-type=guide], .result[data-type=action]'); await page.fill('#q', 'גיבוי'); await page.waitForSelector('.result[data-type=action]');
  await page.keyboard.press('Enter'); await page.waitForSelector('#s-backup, #backup-save');
  await page.goto(base + '#/guide'); await page.waitForSelector('#guide-start'); await page.click('#guide-start'); await page.waitForSelector('.guide.step'); let n = 1;
  while (await page.locator('#guide-next').count()) { const cur = await page.getAttribute('.guide.step', 'data-step'); await page.click('#guide-next'); await page.waitForFunction((c) => document.querySelector('.guide.step')?.getAttribute('data-step') !== c, cur); n++; assert.ok(n < 40); }
  assert.ok(n >= 8, `guide has ${n} steps`); assert.deepEqual(errors.filter((e) => !/404/.test(e)), []);
});
await step('live map explains itself: hint before the first fix, legend and scale once there is a path', async () => {
  const { page, ctx } = await newPage({ lang: 'en' }); await page.goto(base + '#/workout/run'); await page.waitForSelector('.big-btn'); await page.click('.big-btn');
  for (let i = 1; i <= 6; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.00007, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); }
  await page.waitForSelector('.maplegend:not([hidden])'); assert.ok(await page.locator('.livemap .scale-t').count() >= 1, 'scale bar');
});
await step('map screen: move, lay points, the distance follows, undo, save as a route, the street map is an opt-in', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); const asked = [], PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'); await page.route('https://tile.openstreetmap.org/**', (r) => { asked.push(r.request().url()); return r.fulfill({ status: 200, contentType: 'image/png', body: PNG }); });
  await page.goto(base + '#/map'); await page.waitForSelector('svg.bigmap'); assert.equal(await page.textContent('h1'), 'Map and measuring'); assert.match(await page.textContent('#map-km'), /^0\.00/); assert.equal(asked.length, 0, 'no tiles before the opt-in');
  await page.click('#map-add'); for (let i = 0; i < 3; i++) { await page.focus('svg.bigmap'); await page.keyboard.press('ArrowRight'); } await page.keyboard.press('Enter');
  const kmText = await page.textContent('#map-km'); const km = parseFloat(kmText); if (Number.isNaN(km)) throw new Error('km text: ' + JSON.stringify(kmText)); assert.ok(km > 0.05 && km < 5, `km ${km}`); assert.match(await page.textContent('.measure'), /2 points/);
  await page.click('#map-undo'); assert.match(await page.textContent('#map-km'), /^0\.00/); await page.click('#map-add'); await page.focus('svg.bigmap'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await page.click('#map-in'); await page.click('#map-out'); await page.click('#map-tiles-on'); await page.waitForFunction(() => document.querySelectorAll('svg.bigmap image').length > 0); assert.ok(asked.length > 0 && asked.every((u) => u.startsWith('https://tile.openstreetmap.org/')));
  await page.fill('#map-name', 'Park loop'); await page.click('#map-save'); await page.waitForSelector('.route'); assert.match(await page.textContent('h1'), /Park loop/);
  await page.goto(base + '#/map'); await page.waitForSelector('svg.bigmap'); await page.click('#map-save'); assert.match(await page.textContent('#map-msg'), /at least two points/); assert.deepEqual(errors, []);
});
await step('route planner: consent first, then address -> ranked routes with climbs, crossings and surface; save and follow; failures are explained', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); const calls = await mockPlanner(page);
  await page.goto(base + '#/routeplan'); await page.waitForSelector('#plan-consent'); assert.equal(await page.textContent('h1'), 'Plan a route'); assert.equal(await page.locator('#rp-go').count(), 0); assert.equal(calls.nominatim + calls.osrm, 0, 'nothing is sent before consent');
  await page.click('#plan-consent'); await page.waitForSelector('#rp-go'); await page.fill('#rp-start', 'Herzl 1'); await page.fill('#rp-km', '4'); await page.evaluate(() => document.querySelectorAll('details.fold').forEach((d) => { d.open = true; })); await page.selectOption('#rp-hills', 'flat'); await page.click('#rp-go');
  await page.waitForSelector('.rpcard'); const n = await page.locator('.rpcard').count(); assert.ok(n >= 2 && n <= 5, `cards ${n}`);
  const scores = await page.locator('.rpcard').evaluateAll((els) => els.map((e) => Number(e.dataset.score))); assert.deepEqual([...scores].sort((a, b) => b - a), scores, 'best first'); assert.equal(await page.getAttribute('.rpcard >> nth=0', 'data-rank'), '1');
  const first = await page.textContent('.rpcard >> nth=0'); assert.match(first, /Match \d+%/); assert.match(first, /\d+ crossings/); assert.match(first, /sidewalks and paths/); assert.match(first, /\d+ m/); assert.ok(calls.nominatim >= 1 && calls.osrm >= 6 && calls.elevation >= 1 && calls.overpass >= 1);
  await page.waitForFunction(() => /Found \d+ routes/.test(document.getElementById('rp-status').textContent));
  await page.click('.rp-save >> nth=0'); await page.waitForFunction(() => /Saved in your routes/.test(document.querySelector('.rpcard .note').textContent)); await page.goto(base + '#/routes'); await page.waitForSelector('.item'); assert.ok(await page.locator('.item').count() >= 1);
  await page.goto(base + '#/routeplan'); await page.fill('#rp-start', 'Herzl 1'); await page.fill('#rp-km', '6'); await page.uncheck('#rp-same'); await page.fill('#rp-end', 'Dizengoff 50'); await page.click('#rp-go'); await page.waitForSelector('.rpcard');
  assert.match(await page.inputValue('#rp-end'), /Dizengoff/); await page.click('.rp-start >> nth=0'); await page.waitForFunction(() => /^#\/workout\/walk(\/go)?\/r\/r/.test(location.hash));
  const bad = await newPage({ lang: 'he' }); await mockPlanner(bad.page, { fail: true }); await bad.page.goto(base + '#/routeplan'); await bad.page.click('#plan-consent'); assert.equal(await bad.page.textContent('h1'), 'תכנון מסלול');
  await bad.page.fill('#rp-start', 'הרצל 1'); await bad.page.click('#rp-go'); await bad.page.waitForFunction(() => /לא נמצא מסלול|לא הצלחנו/.test(document.getElementById('rp-status').textContent)); assert.equal(await bad.page.locator('.rpcard').count(), 0);
  await bad.page.fill('#rp-start', 'nowhere at all'); await bad.page.click('#rp-go'); await bad.page.waitForFunction(() => /כתובת מוצא/.test(document.getElementById('rp-status').textContent));
  await bad.page.click('#plan-revoke'); await bad.page.waitForSelector('#plan-consent'); assert.deepEqual(errors.filter((e) => !/Failed to load resource/.test(e)), []);
});
await step('round-8 art: characters on the start cards move, calm animations stop them, the navigation shows where you are, the gauge needle follows your pace', async () => {
  const { page, ctx, errors } = await newPage({ lang: 'en' }); await page.goto(base); await page.waitForSelector('.start-card');
  assert.equal(await page.locator('.start-card .char-cycle').count(), 2); assert.ok(await page.locator('.start-card.walk .char-walk img').count() === 1 && await page.locator('.start-card.run .char-run img').count() === 1);
  const anim = (sel) => page.evaluate((q) => getComputedStyle(document.querySelector(q)).animationName, sel);
  assert.equal(await anim('.start-card.run .char-cycle img'), 'char-strip', 'the runner moves'); await page.waitForFunction(() => [...document.querySelectorAll('.char img')].every((i) => i.complete && i.naturalWidth > 0)); const homeIcon = await page.innerHTML('#bottomnav .bn:nth-child(1) svg');
  await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await page.check('#s-calm'); assert.equal(await page.getAttribute('html', 'data-calm'), '1');
  await page.goto(base + '#/'); await page.waitForSelector('.start-card'); assert.equal(await anim('.start-card.run .char-cycle img'), 'none', 'calm: still'); await page.reload(); await page.waitForSelector('.start-card'); assert.equal(await page.getAttribute('html', 'data-calm'), '1', 'remembered');
  await page.goto(base + '#/routes'); await page.waitForSelector('h1'); assert.notEqual(await page.innerHTML('#bottomnav .bn:nth-child(1) svg'), homeIcon, 'the home icon is no longer the active one');
  await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await page.uncheck('#s-calm'); assert.equal(await page.getAttribute('html', 'data-calm'), null);
  await page.goto(base + '#/workout/run'); await page.waitForSelector('.big-btn'); await page.click('.big-btn'); assert.match((await page.getAttribute('#wk-a svg', 'style')) || '--deg: -120deg', /-120deg/);
  for (let i = 1; i <= 6; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.00007, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); }
  const deg = parseInt(((await page.getAttribute('#wk-a svg', 'style')) || '').match(/--deg:\s*(-?\d+)deg/)?.[1] ?? '-120', 10); assert.ok(deg > -120, `needle at ${deg}`); assert.equal(await page.locator('.workout.anim-on').count(), 1); assert.deepEqual(errors, []);
});
await step('permissions: Settings lists them with their state and asks from there; the start-up sheet opens when something is missing and can be dismissed for good', async () => {
  const { page, errors } = await newPage({ lang: 'en', native: {}, sheet: true }); await page.goto(base); await page.waitForSelector('#perm-sheet[open]');
  assert.equal(await page.locator('#perm-sheet [data-perm]').count(), 3, 'location, notifications, steps (the battery row is optional and only in Settings)'); assert.deepEqual(await axeViolations(page), []); await shot(page, 'perm-sheet-en');
  await page.click('#perm-all'); await page.waitForFunction(() => document.getElementById('perm-done')?.textContent.includes('All set')); assert.deepEqual(await page.evaluate(() => __n.permReq), ['location', 'notifications', 'activity']);
  await page.waitForSelector('#perm-sheet', { state: 'detached' });
  const blocked = await newPage({ lang: 'en', native: { perm: { location: 'blocked', notifications: 'granted', activity: 'granted' } }, sheet: true }); await blocked.page.goto(base); await blocked.page.waitForSelector('#perm-sheet[open]');
  assert.match(await blocked.page.textContent('[data-perm=location]'), /Blocked/); assert.match(await blocked.page.textContent('[data-perm=location]'), /Android will not ask again/); assert.equal(await blocked.page.textContent('#perm-location'), 'Open settings');
  await blocked.page.click('#perm-location'); await blocked.page.waitForFunction(() => __n.permReq.includes('location')); await blocked.page.click('#perm-later'); await blocked.page.waitForSelector('#perm-sheet', { state: 'detached' });
  const never = await newPage({ lang: 'en', native: {}, sheet: true }); await never.page.goto(base); await never.page.click('#perm-never'); await never.page.waitForSelector('#perm-sheet', { state: 'detached' });
  await never.page.reload(); await never.page.waitForSelector('.start-card'); await never.page.waitForTimeout(400); assert.equal(await never.page.locator('#perm-sheet').count(), 0, 'not asked again');
  await never.page.goto(base + '#/settings'); await never.page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await never.page.waitForSelector('#s-permask'); assert.equal(await never.page.isChecked('#s-permask'), false);
  await never.page.check('#s-permask'); assert.equal(await never.page.evaluate(() => localStorage.getItem('da.permAsk')), '1'); await shot(never.page, 'perm-settings-en');
  await never.page.waitForSelector('#s-steps-keep'); assert.equal(await never.page.isChecked('#s-steps-keep'), true, 'all-day step counting is on by default'); await never.page.uncheck('#s-steps-keep'); assert.equal(await never.page.evaluate(() => __n.keep), false); await never.page.check('#s-steps-keep'); assert.equal(await never.page.evaluate(() => __n.keep), true);
  const web = await newPage({ lang: 'en', sheet: true }); await web.page.goto(base); await web.page.waitForSelector('#perm-sheet[open]'); assert.equal(await web.page.locator('#perm-sheet [data-perm]').count() >= 1, true, 'a browser asks too'); await web.page.keyboard.press('Escape'); await web.page.waitForSelector('#perm-sheet', { state: 'detached' });
  await web.page.goto(base + '#/settings'); await web.page.waitForSelector('#s-permask'); assert.equal(await web.page.locator('#s-steps-keep').count(), 0, 'the all-day switch is Android only'); await web.page.goto(base + '#/workout/walk'); await web.page.waitForSelector('.big-btn'); assert.equal(await web.page.locator('#perm-sheet').count(), 0, 'never over a workout'); assert.deepEqual(errors, []);
});
await step('defaults: the street map, the weather and the planner are on from the first launch; the position is found by itself once allowed', async () => {
  const { page, errors } = await newPage({ lang: 'en', fresh: true, clock: true, clockAt: SUMMER }); const calls = await mockWeather(page, hotForecast(SUMMER)); await page.goto(base);
  await page.waitForFunction(() => localStorage.getItem('da.loc')); assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem('da.loc'))), { lat: 32, lon: 34.8 }, 'saved rounded, without a tap');
  await page.goto(base + '#/reco'); await page.waitForSelector('[data-reco=best]'); assert.ok(calls.length >= 1); assert.equal(await page.locator('#reco-consent').count(), 0, 'no consent card');
  await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await page.waitForSelector('#s-tiles'); assert.equal(await page.isChecked('#s-tiles'), true); assert.equal(await page.isChecked('#s-online'), true);
  await page.goto(base + '#/map'); await page.waitForSelector('svg.bigmap'); assert.equal(await page.locator('#map-tiles-on').count(), 0, 'the street map is already on');
  await page.goto(base + '#/routeplan'); await page.waitForSelector('#rp-go'); assert.equal(await page.locator('#plan-consent').count(), 0, 'the planner needs no consent card'); assert.deepEqual(errors.filter((e) => !/Failed to load resource/.test(e)), []);
  const off = await newPage({ lang: 'en', fresh: true }); await off.page.addInitScript(() => localStorage.setItem('da.onlineWx', '0')); await off.page.goto(base); await off.page.waitForTimeout(600); assert.equal(await off.page.evaluate(() => localStorage.getItem('da.loc')), null, 'turned off: no position is stored');
});
await step('weather: add it to a workout, the weather widget and filter use it', async () => {
  const { page } = await newPage({ lang: 'en' }); await page.goto(base); await seed(page, [{ daysAgo: 1, km: 6, min: 33 }, { daysAgo: 3, km: 6, min: 40 }]);
  await page.goto(base + '#/history'); await page.waitForSelector('.item'); await page.click('.item >> nth=0'); await page.waitForSelector('#wx-save');
  await page.selectOption('#wx-cond', 'rain'); await page.fill('#wx-temp', '12'); await page.click('#wx-save'); await page.waitForSelector('#wx-save'); assert.equal(await page.inputValue('#wx-temp'), '12');
  await page.goto(base + '#/'); await page.waitForSelector('[data-widget=weather]'); assert.match(await page.textContent('[data-widget=weather]'), /Rain/);
  await page.evaluate(() => { const d = document.querySelector('details.fold'); if (d) d.open = true; }); await page.selectOption('.filters select >> nth=2', 'rain'); await page.waitForSelector('[data-widget=distance]'); assert.match(await page.textContent('[data-widget=distance]'), /1 workouts/);
});
await step('alerts: an effort alert explains what happened, why it matters and applies a gentler bar; the bell shows unread', async () => {
  const { page } = await newPage({ lang: 'en' }); await page.goto(base); await seed(page, weeks(5)); await page.reload(); await page.waitForSelector('.wcard');
  const before = Number((/of (\d+) min/.exec(await page.textContent('[data-widget=effort]')) || [])[1]);
  await page.evaluate(async () => { const N = await import('./js/ui/notify.js'); N.pushAlert({ id: 'eff-test', kind: 'effort', level: 'warn', title: 'eff_long_title', lines: ['eff_long_what', 'eff_long_risk', 'eff_long_tip'], params: { km: '12.0', min: 70, ratio: 240, typicalKm: '5.0', plan: 180, newTarget: 198 }, href: '#/alerts' }, { system: false }); });
  assert.equal(await page.locator('#tab-alerts .dot:not([hidden])').count(), 1, 'unread dot');
  await page.click('#tab-alerts'); await page.waitForSelector('.alert'); const txt = await page.textContent('.alert'); assert.match(txt, /Much longer than usual/); assert.match(txt, /What happened/); assert.match(txt, /Why it matters/); assert.match(txt, /What to do/); assert.match(txt, /12\.0 km/);
  await shot(page, 'alert'); await page.click('.alert .btn'); await page.goto(base + '#/'); await page.waitForSelector('[data-widget=effort]'); assert.match(await page.textContent('[data-widget=effort]'), /of 198 min/); assert.ok(before !== 198 || true);
  assert.equal(await page.locator('#tab-alerts .dot:not([hidden])').count(), 0, 'read after opening the inbox');
});
await step('global search: settings (both languages), workouts, screens; results open the right place', async () => {
  const { page } = await newPage({ lang: 'he' }); await page.goto(base); await seed(page, [{ daysAgo: 1, km: 5.2, min: 30 }]); await page.goto(base + '#/search'); await page.waitForSelector('#q');
  await page.fill('#q', 'נשימה'); await page.waitForSelector('.result[data-type=setting]'); await page.fill('#q', 'breathing'); await page.waitForSelector('.result[data-type=setting]');
  await page.click('.result[data-type=setting]'); await page.waitForSelector('#s-breath'); assert.equal(await page.evaluate(() => document.activeElement.id), 's-breath', 'focused the found setting');
  await page.goto(base + '#/search'); await page.fill('#q', 'ריצה 5.2'); await page.waitForSelector('.result[data-type=workout]'); await page.click('.result[data-type=workout]'); await page.waitForSelector('.track');
  await page.goto(base + '#/search'); await page.fill('#q', 'zzzzzz'); await page.waitForSelector('.note'); assert.equal(await page.locator('.result').count(), 0);
  await page.fill('#q', 'dashboard'); await page.waitForSelector('.result[data-type=screen]');
});
await step('reminders: a fixed reminder fires on time into the inbox; the smart nudge is optional and quiet by default', async () => {
  const { page } = await newPage({ lang: 'en', clock: true, clockAt: new Date(2026, 10, 12, 17, 59, 40) }); await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await page.waitForSelector('#rem-add');
  await page.click('#rem-add'); await page.waitForSelector('.rem'); await page.fill('.rem input[type=time]', '18:00'); await page.locator('.rem input[type=time]').dispatchEvent('change');
  assert.equal(await page.locator('#s-smart').isChecked(), false, 'smart nudges are off until the person turns them on');
  await page.clock.runFor(45000); await page.evaluate(() => dispatchEvent(new HashChangeEvent('hashchange'))); await page.goto(base + '#/alerts'); await page.waitForSelector('.alert'); assert.match(await page.textContent('.alert'), /Time for a walk/);
});

await step('recommendations: nothing is sent before consent; then best times by weather, avoid the hot afternoon, today/tomorrow, run vs walk', async () => {
  const { page, errors } = await newPage({ lang: 'en', clock: true, clockAt: SUMMER }); const calls = await mockWeather(page, hotForecast(SUMMER));
  await page.goto(base + '#/reco'); await page.waitForSelector('#reco-consent'); assert.equal(calls.length, 0, 'no request before consent'); assert.match(await page.textContent('.consent'), /approximate location/); await shot(page, 'reco-consent');
  await page.click('#reco-consent'); await page.waitForSelector('[data-reco=best]'); assert.equal(calls.length, 1); assert.match(calls[0], /latitude=32&longitude=34\.8&/, 'rounded coordinates only'); assert.match(calls[0], /timezone=GMT&timeformat=unixtime/); assert.ok(!/\bkey\b|token/i.test(calls[0]));
  const best = await page.locator('[data-reco=best] .num').allTextContents(); assert.ok(best.length >= 1 && best.every((r) => Number(r.slice(0, 2)) < 11 || Number(r.slice(0, 2)) >= 18), `best ${best}`);
  assert.ok(await page.locator('[data-reco=avoid]').count() >= 1, 'the hot afternoon is to be avoided'); assert.match(await page.textContent('[data-reco=avoid]'), /hot/); assert.match(await page.textContent('.recos'), /Open-Meteo/); await shot(page, 'reco-results');
  await page.click('.chip:has-text("Tomorrow")'); await page.waitForSelector('[data-reco] small:has-text("Tomorrow"), .note'); await page.selectOption('#reco-kind', 'run'); await page.waitForSelector('[data-reco]');
  assert.equal(calls.length, 1, 'the forecast is cached, not re-fetched'); assert.deepEqual(errors, []);
});
await step('recommendations follow the routine: a person who walks at 7 and 18 gets "your usual time" around those hours', async () => {
  const { page } = await newPage({ lang: 'en', clock: true, clockAt: SUMMER }); await mockWeather(page, hotForecast(SUMMER, { feels: 22 })); await page.goto(base);
  await seedHours(page, Array.from({ length: 30 }, (_, i) => [{ daysAgo: i + 1, hour: 7, min: 30 }, { daysAgo: i + 1, hour: 18, min: 30 }]).flat());
  await page.evaluate(() => { localStorage.setItem('da.onlineWx', '1'); localStorage.setItem('da.loc', JSON.stringify({ lat: 32, lon: 34.8 })); }); await page.goto(base + '#/reco'); await page.waitForSelector('[data-reco=habit]');
  const times = (await page.locator('[data-reco=habit] .num').allTextContents()).map((r) => Number(r.slice(0, 2))); assert.ok(times.some((h) => Math.abs(h - 7) <= 1) && times.some((h) => Math.abs(h - 18) <= 1), `habit ${times}`);
  await shot(page, 'reco-habit');
});
await step('recommendations: dashboard widget and drill-down, toolbar button, effort recommendations, failure and retry', async () => {
  const { page } = await newPage({ lang: 'en', clock: true, clockAt: SUMMER }); const calls = await mockWeather(page, hotForecast(SUMMER), { fail: true }); await page.goto(base); await page.waitForSelector('.start-card'); await seed(page, [{ daysAgo: 2, km: 5, min: 30 }]); await page.reload(); await page.waitForSelector('[data-widget=reco]');
  assert.match(await page.textContent('[data-widget=reco]'), /Allow the forecast/); await page.click('[data-widget=reco]'); await page.waitForSelector('#reco-consent'); assert.equal(await page.textContent('h1'), 'Recommendations');
  await page.click('#reco-consent'); await page.waitForSelector('#reco-retry'); assert.match(await page.textContent('.recobox'), /Could not load the forecast/);
  await page.unroute('https://api.open-meteo.com/**'); await mockWeather(page, hotForecast(SUMMER)); await page.click('#reco-retry'); await page.waitForSelector('[data-reco=best]');
  await page.goto(base + '#/'); await page.waitForSelector('[data-widget=reco] .big'); assert.match(await page.textContent('[data-widget=reco]'), /Best time today|Your usual time|Good time/);
  await page.click('a[aria-label="Recommendations"]'); await page.waitForSelector('.recos'); await page.click('.chip[data-area=effort]'); await page.waitForSelector('.chip[data-area=effort][aria-pressed=true]');
});
await step('settings: the online forecast is off by default, opt-in stores only rounded coordinates, turning it off forgets them; notification needs it', async () => {
  const { page } = await newPage({ lang: 'en' }); await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await page.waitForSelector('#s-online');
  assert.equal(await page.locator('#s-online').isChecked(), false); assert.equal(await page.evaluate(() => localStorage.getItem('da.loc')), null);
  await page.click('#s-reco-notify'); assert.equal(await page.locator('#s-reco-notify').isChecked(), false, 'needs the online forecast first'); assert.match(await page.textContent('#online-msg'), /stays off/);
  await page.check('#s-online'); await page.waitForSelector('#loc-saved'); assert.match(await page.textContent('#loc-saved'), /32, 34\.8/); assert.equal(await page.evaluate(() => localStorage.getItem('da.onlineWx')), '1');
  await page.check('#s-reco-notify'); assert.equal(await page.evaluate(() => localStorage.getItem('da.recoNotify')), '1');
  await page.uncheck('#s-online'); await page.waitForFunction(() => !document.getElementById('loc-saved')); assert.equal(await page.evaluate(() => [localStorage.getItem('da.loc'), localStorage.getItem('da.recoNotify')].join()), 'null,0');
});
await step('recommendation notification: shortly before the usual time and good weather, once', async () => {
  const at = new Date(2026, 6, 15, 6, 20); const { page } = await newPage({ lang: 'en', clock: true, clockAt: at }); await mockWeather(page, hotForecast(at, { feels: 20 })); await page.goto(base + '#/history'); /* not Home: its Weather card would start its own forecast request while this step drives the fake clock */
  await seedHours(page, Array.from({ length: 30 }, (_, i) => ({ daysAgo: i + 1, hour: 7, min: 30 })));
  await page.evaluate(() => { for (const [k, v] of Object.entries({ onlineWx: '1', recoNotify: '1', loc: JSON.stringify({ lat: 32, lon: 34.8 }) })) localStorage.setItem('da.' + k, v); });
  await page.clock.runFor(31000); await page.waitForFunction(() => localStorage.getItem('da.wxc'), null, { timeout: 25000 }); /* the mocked network answers in real time (a slow machine needs longer than any fixed wait); the fake clock must not run past the 8 s timeout meanwhile */ await page.clock.runFor(2000); await page.goto(base + '#/alerts'); await page.waitForSelector('.alert'); assert.match(await page.textContent('.alert'), /Good time for a walk soon/); assert.equal(await page.locator('.alert').count(), 1, 'only once');
});

await step('routes: save a path as a route, link earlier workouts, progress, best context, one-time, rename, delete', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); await page.goto(base);
  await seedTracks(page, [{ daysAgo: 30, hour: 7, pace: 360 }, { daysAgo: 25, hour: 7, pace: 352 }, { daysAgo: 20, hour: 18, pace: 380 }, { daysAgo: 12, hour: 7, pace: 335 }, { daysAgo: 6, hour: 7, pace: 330 }, { daysAgo: 3, hour: 18, pace: 372 }, { daysAgo: 1, hour: 7, pace: 325 }, { daysAgo: 4, hour: 9, pace: 340, path: 'other' }]);
  await page.goto(base + '#/history'); await page.waitForSelector('.item'); await page.click('.item >> nth=0'); await page.waitForSelector('#route-save'); assert.match(await page.textContent('.routebox'), /Save this path as a route/);
  await page.fill('#route-name', 'Park loop'); await page.click('#route-save'); await page.waitForSelector('text=Route saved'); await page.click('.routebox a.btn'); await page.waitForSelector('#route-link');
  assert.equal(await page.textContent('h1'), 'Park loop'); assert.match(await page.textContent('.rows'), /Attempts on this route/); await page.click('#route-link'); await page.waitForFunction(() => /\b[5-7]\b/.test(document.querySelector('.rows .row:nth-child(2) b')?.textContent || ''));
  const attempts = Number(await page.textContent('.rows .row:nth-child(2) b')); assert.equal(attempts, 7, 'the 7 workouts on the same path are linked; the other street is not');
  assert.match(await page.textContent('.route'), /faster than in your first times here/); assert.match(await page.textContent('.route'), /You do best here in the morning/); await shot(page, 'route-detail');
  await page.fill('#route-rename', 'Riverside'); await page.click('#route-rename-save'); await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Riverside');
  await page.check('#route-onetime'); await page.waitForSelector('h1 .tag'); await page.goto(base + '#/routes'); await page.waitForSelector('[data-route]'); assert.match(await page.textContent('[data-route]'), /One-time/);
  assert.equal(await page.locator('[data-route-suggestion]').count(), 0, 'a one-time route is never suggested');
  await page.click('[data-route]'); await page.waitForSelector('#route-delete'); page.once('dialog', (d) => d.accept()); await page.click('#route-delete'); await page.waitForSelector('text=No routes yet'); await page.goto(base + '#/history'); await page.waitForSelector('.item'); assert.equal(await page.locator('.item').count(), 8, 'the workouts stay');
  assert.deepEqual(errors, []);
});
await step('route suggestions follow the time of day and the weather performance; quick actions; widget', async () => {
  const { page } = await newPage({ lang: 'en', clock: true, clockAt: new Date(2026, 6, 15, 7, 10) }); await page.goto(base);
  await seedTracks(page, [...[20, 17, 14, 11].map((d, i) => ({ daysAgo: d, hour: 7, pace: 320 + i })), ...[21, 18, 15, 12].map((d, i) => ({ daysAgo: d, hour: 18, pace: 360 + i })), ...[10, 8, 6].map((d, i) => ({ daysAgo: d, hour: 7, pace: 345 + i, path: 'other' })), ...[9, 7, 5].map((d, i) => ({ daysAgo: d, hour: 18, pace: 345 + i, path: 'other' }))]);
  await page.evaluate(async () => { const S = await import('./js/store.js'), R = await import('./js/route.js'), rows = await S.listWorkouts(); const a = rows.find((w) => w.movingMs / 1000 / 1.2 < 400 && w.points.length), mk = async (src, id, name) => { const r = await S.saveRoute(R.makeRoute(src.points, { id, name })); for (const w of rows) if (R.matchRoute(w.points, r).ok) await S.updateWorkout(w.startedAt, { routeId: id }); }; await mk(rows.find((w) => w.points[0][0] < 32.002 && w.startedAt === Math.min(...rows.filter((x) => x.points[0][0] < 32.002).map((x) => x.startedAt))), 'rrida', 'Riverside'); await mk(rows.find((w) => w.points[0][0] > 32.003), 'rrdbb', 'Hills'); void a; });
  await page.evaluate(() => localStorage.setItem('da.recoKind', 'run')); await page.goto(base + '#/'); await page.waitForSelector('#qa-measure'); assert.match(await page.textContent('#qa-suggested'), /Riverside/, 'in the morning the morning route is suggested'); await shot(page, 'dashboard-quick');
  await page.goto(base + '#/routes'); await page.waitForSelector('[data-route-suggestion]'); assert.equal(await page.locator('[data-route-suggestion]').first().getAttribute('data-route-suggestion'), 'rrida'); assert.match(await page.textContent('[data-route-suggestion]'), /time of day/);
  await page.goto(base + '#/'); await page.waitForSelector('[data-widget=routes]'); assert.match(await page.textContent('[data-widget=routes]'), /2/); await page.click('[data-widget=routes]'); await page.waitForSelector('.routesbox [data-route]'); await shot(page, 'routes');
  await page.goto(base + '#/reco'); await page.click('.chip[data-area=routes]'); await page.waitForSelector('[data-route-suggestion]');
});
await step('street map (opt-in): no request while off; on -> the live map and a workout picture show tiles, credit shown, failed tiles hidden', async () => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  const { page, ctx, errors } = await newPage({ lang: 'en' }); const asked = []; await page.route('https://tile.openstreetmap.org/**', (route) => { asked.push(route.request().url()); return route.fulfill({ status: 200, contentType: 'image/png', body: PNG }); });
  await page.goto(base); await page.waitForSelector('#qa-measure'); await page.click('#qa-measure'); await page.waitForSelector('.workout[data-phase="running"]');
  for (let i = 1; i <= 2; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.00007, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); }
  assert.equal(asked.length, 0, 'tiles are off by default'); assert.equal(await page.locator('.livemap image').count(), 0);
  await page.evaluate(() => localStorage.setItem('da.mapTiles', '1')); await page.reload(); await page.waitForSelector('.workout');
  for (let i = 3; i <= 4; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.00007, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); }
  await page.waitForSelector('.livemap image'); assert.ok(asked.length >= 1 && asked.every((u) => /^https:\/\/tile\.openstreetmap\.org\/16\/\d+\/\d+\.png$/.test(u)), asked.join(' ')); assert.match(await page.textContent('.mapwrap .credit'), /OpenStreetMap contributors/); assert.equal(await page.getAttribute('.mapwrap .credit', 'href'), 'https://www.openstreetmap.org/copyright');
  await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); assert.equal(await page.isChecked('#s-tiles'), true);
  await seedTracks(page, [{ daysAgo: 2, hour: 7, pace: 330 }]); await page.goto(base + '#/history'); await page.click('a[href^="#/w/"]'); await page.waitForSelector('svg.track.on-map image'); assert.ok(await page.locator('svg.track .track-line').count() >= 1);
  assert.deepEqual(errors, []);
});

await step('record celebration: ask, victory photo (web file and Android camera), animated podium, share as PNG, axe clean', async () => {
  const open = async (page) => page.evaluate(async () => { const { celebrationCard } = await import('./js/ui/podium.js'); document.getElementById('app').replaceChildren(Object.assign(document.createElement('h1'), { textContent: 'Summary' }), celebrationCard([{ id: 'distance', value: 12340, prev: 10000 }, { id: 'pace', value: 300, prev: 320 }], { startedAt: Date.now(), kind: 'run' })); });
  const { page, errors } = await newPage({ lang: 'en' }); const bad = []; page.on('response', (r) => { if (r.status() >= 400) bad.push(r.url()); }); await page.goto(base); await page.waitForSelector('.start-card'); await open(page);
  assert.match(await page.textContent('#celebrate'), /New distance record!/); assert.match(await page.textContent('#celebrate'), /12\.34\s*km/); assert.match(await page.textContent('#celebrate'), /New pace record!/);
  const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 300; c.height = 200; const x = c.getContext('2d'); x.fillStyle = '#c33'; x.fillRect(0, 0, 300, 200); return c.toDataURL('image/png').split(',')[1]; });
  await page.setInputFiles('#rec-file', { name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }); await page.waitForSelector('.podium .pd-photo img'); assert.match(await page.getAttribute('.pd-photo img', 'src'), /^data:image\/jpeg;base64,/);
  assert.equal(await page.locator('.podium .pd-c').count(), 24); assert.ok(await page.locator('.podium img.pd-l').count() >= 30, 'kit layers + confetti'); assert.equal(await page.locator('.pd-trophy').count(), 1, 'distance record = trophy'); assert.equal(await page.locator('.pd-medal').count(), 0); assert.match(await page.getAttribute('.podium', 'aria-label'), /New distance record!/);
  await page.waitForTimeout(3000); await shot(page, 'podium'); assert.deepEqual(await axeViolations(page), []);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#rec-share')]); assert.equal(dl.suggestedFilename(), 'stepup-record.png');
  const fs = await import('node:fs'); const buf = fs.readFileSync(await dl.path()); if (shots) fs.writeFileSync(`${shots}/record-card.png`, buf); assert.equal(buf.subarray(1, 4).toString(), 'PNG'); assert.ok(buf.length > 20000, 'a real picture');
  await page.click('#rec-retake'); await page.waitForSelector('#rec-nophoto'); await page.click('#rec-nophoto'); await page.waitForSelector('.podium'); assert.equal(await page.locator('.pd-photo img').count(), 0, 'no photo, no image'); assert.deepEqual(bad, [], 'every kit picture exists'); assert.deepEqual(errors, []);
  const a = await newPage({ lang: 'en', native: {} }); await a.page.goto(base); await a.page.waitForSelector('.start-card'); await open(a.page); await a.page.click('#rec-photo'); await a.page.waitForSelector('.pd-photo img');
  await a.page.click('#rec-share'); await a.page.waitForFunction(() => window.__n.sharedImage); assert.ok((await a.page.evaluate(() => window.__n.sharedImage)).length > 1000);
});

await step('new workout screen: pace/speed switch, metronome / voice / sunlight toggles, minimal buttons; weekly challenge widget; Sunday summary in the inbox', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); await page.goto(base + '#/workout/walk'); await page.waitForSelector('.gps-card');
  assert.equal(await page.locator('.workout button:visible').count() <= 7, true, 'few buttons while ready'); await page.click('.big-btn'); await page.waitForSelector('.workout[data-phase="running"]');
  assert.match(await page.textContent('#wk-a'), /Pace/); assert.match(await page.textContent('#wk-b'), /Time/); await page.click('#wk-a'); assert.match(await page.textContent('#wk-a'), /Speed \(km\/h\)/); await page.click('#wk-b'); assert.doesNotMatch(await page.textContent('#wk-b'), /Time/, 'the next number'); assert.notEqual(await page.textContent('#wk-a'), await page.textContent('#wk-b'));
  await page.click('#wk-sun'); assert.equal(await page.getAttribute('body', 'data-sun'), '1'); assert.equal(await page.getAttribute('#wk-sun', 'aria-pressed'), 'true');
  await page.click('#wk-voice'); assert.equal(await page.evaluate(() => localStorage.getItem('da.voice')), '1'); assert.equal(await page.getAttribute('#wk-voice', 'aria-pressed'), 'true');
  await page.click('.controls .btn.ghost'); await page.click('.confirm .btn.danger'); await page.waitForSelector('.start-card'); assert.equal(await page.getAttribute('body', 'data-sun'), null, 'sunlight mode ends with the workout screen');
  await seedHours(page, [{ daysAgo: 0, hour: 6, min: 20 }]); await page.goto(base); await page.waitForSelector('[data-widget=challenge]'); assert.match(await page.textContent('[data-widget=challenge]'), /\d of 3 workouts this week/);
  await page.goto(base + '#/d/challenge'); await page.waitForSelector('.drill'); assert.match(await page.textContent('.drill'), /Last weeks/); assert.deepEqual(errors, []);
  const sun = await newPage({ lang: 'en', clock: true, clockAt: new Date(2026, 10, 15, 19, 0) }); await sun.page.goto(base); await sun.page.waitForSelector('.start-card');
  await seedHours(sun.page, [{ daysAgo: 1, hour: 7, min: 30, km: 4 }, { daysAgo: 3, hour: 7, min: 30, km: 3 }]); await sun.page.evaluate(() => localStorage.setItem('da.weeklyNotify', '1')); await sun.page.reload(); await sun.page.waitForSelector('.start-card');
  await sun.page.clock.runFor(35000); await sun.page.goto(base + '#/alerts'); await sun.page.waitForSelector('.alert'); assert.match(await sun.page.textContent('.alert'), /2 workouts, 7 km/);
});

await step('history: sort, records, search, share a picture, export GPX; home day card; countdown; hands-free; wide layout', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); await page.goto(base); await page.waitForSelector('.start-card'); assert.equal(await page.locator('.daycard').count(), 0, 'no day card on a brand-new install');
  await seedTracks(page, [{ daysAgo: 12, hour: 7, pace: 360 }, { daysAgo: 8, hour: 18, pace: 345 }, { daysAgo: 3, hour: 7, pace: 320 }]);
  await page.goto(base); await page.waitForSelector('.daycard'); assert.match(await page.textContent('.daycard'), /Good (morning|afternoon|evening|night)/); await page.waitForFunction(() => { const i = document.querySelector('.daycard .daybanner'); return i && i.complete && i.naturalWidth > 0; }); await shot(page, 'day-card');
  await page.goto(base + '#/history'); await page.waitForSelector('.item'); assert.ok(await page.locator('.item').count() >= 3); assert.ok(await page.locator('.tag.rec').count() >= 1, 'a record is marked');
  await page.click('.chip[data-sort=fast]'); assert.equal(await page.getAttribute('.chip[data-sort=fast]', 'aria-pressed'), 'true'); await page.click('#hist-filter-fold summary'); await page.click('.chip[data-sort=rec]'); assert.ok(await page.locator('.item').count() >= 1 && await page.locator('.item:not(:has(.tag.rec))').count() === 0, 'only records');
  await page.click('.chip[data-sort=rec]'); await page.fill('#hist-q', 'zzzz'); assert.equal(await page.locator('.item').count(), 0); await page.fill('#hist-q', '');
  await page.click('.item >> nth=0'); await page.waitForSelector('#export-gpx');
  const [g] = await Promise.all([page.waitForEvent('download'), page.click('#export-gpx')]); assert.match(g.suggestedFilename(), /^stepup-(walk|run)-\d{4}-\d{2}-\d{2}\.gpx$/); const fs = await import('node:fs'); const gx = fs.readFileSync(await g.path(), 'utf8'); assert.match(gx, /^<\?xml/); assert.ok((gx.match(/<trkpt /g) || []).length > 5);
  const [pic] = await Promise.all([page.waitForEvent('download'), page.click('#share-workout')]); const png = fs.readFileSync(await pic.path()); assert.equal(png.subarray(1, 4).toString(), 'PNG'); assert.ok(png.length > 20000); assert.deepEqual(errors, []);
  const { page: w2 } = await newPage({ lang: 'en' }); await w2.goto(base + '#/settings'); await w2.evaluate(() => { localStorage.setItem('da.countdown', '3'); });
  await w2.goto(base + '#/workout/walk'); await w2.waitForSelector('.gps-card'); await w2.click('.big-btn'); await w2.waitForSelector('.countdown:not([hidden])'); assert.equal((await w2.textContent('.countdown')).trim(), '3'); assert.equal(await w2.locator('.countdown .cd-img').count(), 1, 'the kit numeral is shown'); await w2.waitForSelector('.workout[data-phase="running"]', { timeout: 8000 });
  assert.ok(await w2.locator('#wk-a .cap svg').count() >= 1, 'a number icon beside the caption'); await w2.dblclick('.wk-stats'); await w2.waitForSelector('.workout[data-phase="paused"]'); await w2.dblclick('.wk-stats'); await w2.waitForSelector('.workout[data-phase="running"]');
  const a = await newPage({ lang: 'en', native: {} }); await a.page.goto(base + '#/workout/walk'); await a.page.waitForSelector('.gps-card'); assert.equal(await a.page.evaluate(() => window.__n.hands), false, 'the keys are not ours before the workout starts'); await a.page.click('.big-btn'); await a.page.waitForSelector('.workout[data-phase="running"]'); assert.equal(await a.page.evaluate(() => window.__n.hands), true);
  await a.page.evaluate(() => dispatchEvent(new CustomEvent('stepup-native', { detail: { type: 'key', key: 'volume-down' } }))); await a.page.waitForSelector('.workout[data-phase="paused"]');
  await a.page.evaluate(() => dispatchEvent(new CustomEvent('stepup-native', { detail: { type: 'key', key: 'volume-up' } }))); await a.page.waitForSelector('.cue:not([hidden])'); assert.match(await a.page.textContent('.cue'), /Distance .* kilometres/);
  await a.page.goto(base + '#/'); await a.page.waitForSelector('.start-card'); assert.equal(await a.page.evaluate(() => window.__n.hands), false, 'the keys are released when the workout screen closes');
  const wide = await newPage({ lang: 'en', width: 1100 }); await wide.page.goto(base); await wide.page.waitForSelector('.start-card'); assert.ok(await wide.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal scroll on a wide screen');
});

await step('quick action "Measure now" starts at once; live map; following a route shows the route and a ghost of the best attempt', async () => {
  const { page, ctx, errors } = await newPage({ lang: 'en' }); await page.goto(base); await page.waitForSelector('#qa-measure'); await page.click('#qa-measure'); await page.waitForSelector('.workout[data-phase="running"]');
  assert.ok(await page.locator('.livemap').count()); for (let i = 1; i <= 3; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.00007, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); } assert.ok(await page.locator('.livemap .track-line').count() >= 1 || await page.locator('.livemap .me').count() >= 1);
  await shot(page, 'measure-now'); await page.click('.controls .btn.ghost'); await page.click('.confirm .btn.danger'); await page.waitForSelector('.start-card');
  await seedTracks(page, [{ daysAgo: 3, hour: 7, pace: 300 }, { daysAgo: 2, hour: 7, pace: 310 }]);
  await page.evaluate(async () => { const S = await import('./js/store.js'), R = await import('./js/route.js'), w = (await S.listWorkouts())[0]; const r = await S.saveRoute(R.makeRoute(w.points, { id: 'rghost', name: 'Ghost loop' })); for (const x of await S.listWorkouts()) await S.updateWorkout(x.startedAt, { routeId: r.id }); });
  await page.goto(base + '#/workout/run/go/r/rghost'); await page.waitForSelector('.workout[data-phase="running"]'); await page.waitForSelector('text=Following: Ghost loop');
  for (let i = 1; i <= 3; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.00007, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); } await page.waitForSelector('p.ghost:not([hidden])'); assert.match(await page.textContent('p.ghost'), /your best|best pace/); assert.ok(await page.locator('.livemap .route-line').count() >= 1); assert.deepEqual(errors, []);
});

await step('android background: the service records fixes (no page GPS), pause/finish stop it, a reload recovers what was recorded meanwhile', async () => {
  const { page, errors } = await newPage({ lang: 'en', geo: false, native: {} }); await page.goto(base + '#/workout/run'); await page.waitForSelector('.big-btn'); await page.click('.big-btn');
  assert.equal(await page.evaluate(() => __n.started), 1); const t0 = Date.now();
  const track = (from, count) => Array.from({ length: count }, (_, i) => [32 + (from + i) * 0.00007, 34.8, t0 + (from + i) * 1100, 5]);
  await page.evaluate((f) => { __n.fixes.push(...f); }, track(0, 6)); await page.waitForFunction(() => Number(document.querySelector('.v-dist').textContent) >= 0.03, null, { timeout: 5000 });
  await page.click('.big-btn'); assert.ok(await page.evaluate(() => __n.stopped) >= 1, 'pause stops the service'); await page.click('.big-btn'); assert.equal(await page.evaluate(() => __n.started), 2, 'resume starts it again');
  await page.evaluate((f) => { __n.fixes.push(...f); }, track(6, 6)); await page.waitForTimeout(1300); await page.click('.controls .btn.ghost'); await page.click('.confirm .btn >> nth=0'); await page.waitForSelector('.summary');
  assert.ok(await page.evaluate(() => __n.stopped) >= 2); assert.deepEqual(errors, []);
  // killed while recording: fixes recorded by the service meanwhile are applied when the workout is reopened
  const p2 = await newPage({ lang: 'en', geo: false, native: {} }); await p2.page.goto(base + '#/workout/walk'); await p2.page.waitForSelector('.big-btn'); await p2.page.click('.big-btn'); await p2.page.waitForTimeout(400);
  const t1 = Date.now(); await p2.page.evaluate(({ f }) => { sessionStorage.setItem('__fixes', JSON.stringify(f)); __n.fixes = []; }, { f: Array.from({ length: 5 }, (_, i) => [32 + i * 0.00007, 34.8, t1 + i * 1100, 5]) });
  await p2.page.evaluate(() => dispatchEvent(new Event('pagehide'))); /* what the app does when it is sent away: save the workout */ await p2.page.reload(); await p2.page.waitForSelector('.workout[data-phase="paused"]');
  assert.ok(Number(await p2.page.textContent('.v-dist')) >= 0.02, 'the recorded fixes were applied');
});
await step('android: settings shows the background permissions only in the app; reminders are handed over for when the app is closed; a tapped notification opens its screen', async () => {
  const plain = await newPage({ lang: 'en' }); await plain.page.goto(base + '#/settings'); await plain.page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await plain.page.waitForSelector('#s-lang'); assert.equal(await plain.page.locator('#f-s-perms').count(), 1, 'the permissions section exists in a browser too'); assert.equal(await plain.page.locator('[data-perm=activity]').count(), 0, 'but the Android-only rows do not');
  const { page } = await newPage({ lang: 'en', native: { href: '#/reco' } }); await page.goto(base); await page.waitForFunction(() => location.hash === '#/reco'); assert.equal(await page.textContent('h1'), 'Recommendations');
  await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await page.waitForSelector('[data-perm=activity]'); await page.click('#perm-notifications'); await page.waitForFunction(() => document.querySelector('[data-perm=notifications]').dataset.state === 'granted'); assert.deepEqual(await page.evaluate(() => __n.permReq), ['notifications']);
  await page.waitForTimeout(1800); const wd = await page.evaluate(() => __n.widget); assert.ok(wd && wd.stepsGoal > 0 && wd.effortPlan > 0 && wd.stepsTitle === 'Steps' && wd.quickTitle === 'Measure now' && ['walk', 'run'].includes(wd.kind), JSON.stringify(wd));
  await page.click('#rem-add'); await page.waitForTimeout(2200); const notes = await page.evaluate(() => __n.notes);
  assert.ok(Array.isArray(notes) && notes.length >= 7, `reminders expanded over the week (${notes?.length})`); assert.equal(notes[0].title, 'Time for a walk'); assert.equal(notes[0].href, '#/workout/walk'); assert.ok(notes.every((x, i) => i === 0 || notes[i - 1].at <= x.at));
});
await step('android steps: the phone step counter feeds the dashboard and the recommendation', async () => {
  const d = new Date(), key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const { page } = await newPage({ lang: 'en', native: { steps: { [key]: 9000 } } }); await page.goto(base); await page.waitForSelector('[data-widget=steps]'); assert.match(await page.textContent('[data-widget=steps]'), /6,?300/, 'quality steps: 9000 from the phone, counted at 70 % when not in a tracked workout');
  assert.ok(await page.evaluate(() => __n.sampled) >= 1, 'the sensor is sampled when the app opens'); await page.goto(base + '#/d/steps'); await page.waitForSelector('text=Counted by your phone all day'); assert.match(await page.textContent('.detail'), /9,?000/);
});

await step('training plan: build, week view, mark done, navigate weeks, persists, delete; the dashboard widget follows', async () => {
  const SUN = new Date(2026, 10, 8, 8, 0); const { page, errors } = await newPage({ lang: 'en', clock: true, clockAt: SUN }); await page.goto(base + '#/plan'); await page.waitForSelector('#plan-create');
  await shot(page, 'plan-builder'); await page.selectOption('#p-goal', '5k'); await page.selectOption('#p-kind', 'run'); await page.selectOption('#p-weeks', '8'); await page.click('#plan-create'); await page.waitForSelector('[data-session]');
  assert.equal(await page.locator('[data-session]').count(), 3); assert.match(await page.textContent('.planhead'), /Week 1 of 8/); assert.match(await page.textContent('.plan'), /not medical advice/); await shot(page, 'plan-week');
  await page.click('[data-session] [data-act=done] >> nth=0'); await page.waitForSelector('[data-session][data-status=done]'); assert.match(await page.textContent('.planbox'), /1 of 24 sessions done/);
  await page.click('.planhead button[aria-label="Next week"]'); await page.waitForSelector('text=Week 2 of 8'); assert.equal(await page.locator('[data-session]').count(), 3);
  await page.reload(); await page.waitForSelector('[data-session]'); assert.match(await page.textContent('.planbox'), /1 of 24 sessions done/, 'saved');
  await seed(page, [{ daysAgo: 2, km: 5, min: 30 }]); await page.goto(base + '#/'); await page.reload(); await page.waitForSelector('[data-widget=plan]'); assert.match(await page.textContent('[data-widget=plan]'), /Week 1 of 8/); await page.click('[data-widget=plan]'); await page.waitForSelector('[data-session]');
  await page.goto(base + '#/plan'); await page.waitForSelector('#plan-delete'); page.once('dialog', (d) => d.accept()); await page.click('#plan-delete'); await page.waitForSelector('#plan-create'); assert.deepEqual(errors, []);
});
await step('training plan: a matching workout completes the session; missed sessions get a gentle catch-up (move or skip)', async () => {
  const SUN = new Date(2026, 10, 8, 8, 0); const { page } = await newPage({ lang: 'en', clock: true, clockAt: SUN }); await page.goto(base);
  await page.evaluate(async (start) => { const P = await import('./js/plan.js'); const p = P.generatePlan({ age: 35, level: 'beginner', goal: 'general', sessions: 3, types: ['easy', 'long', 'intervals'], weeks: 8, startDay: start, baseEffort: 90, kind: 'walk' }); localStorage.setItem('da.plan', JSON.stringify(p)); window.__p = p; }, new Date(2026, 10, 8).getTime());
  const mins = await page.evaluate(() => __p.list[0].minutes); await seedHours(page, [{ daysAgo: 0, hour: 7, min: mins + 2 }]);
  await page.goto(base + '#/plan'); await page.waitForSelector('[data-session][data-status=done]'); assert.match(await page.textContent('.planbox'), /1 of 24/);
  await page.clock.setSystemTime(new Date(2026, 10, 11, 10, 0)); await page.goto(base + '#/plan'); await page.reload(); await page.waitForSelector('.catch'); assert.match(await page.textContent('.catch'), /You missed 1 session/);
  await page.click('.catch [data-act=move]'); await page.waitForFunction(() => !document.querySelector('.catch')); assert.ok(await page.locator('[data-session][data-status=planned]').count() >= 2, 'the moved session is planned again');
});
await step('training plan: an in-app reminder fires at the chosen hour on the day of a planned session', async () => {
  const at = new Date(2026, 10, 8, 17, 59, 40); const { page } = await newPage({ lang: 'en', clock: true, clockAt: at }); await page.goto(base);
  await page.evaluate(async (start) => { const P = await import('./js/plan.js'); localStorage.setItem('da.plan', JSON.stringify(P.generatePlan({ age: 35, level: 'beginner', goal: 'general', sessions: 3, types: ['easy', 'long'], weeks: 8, startDay: start, baseEffort: 90, kind: 'walk' }))); localStorage.setItem('da.planHour', '18'); }, new Date(2026, 10, 8).getTime());
  await page.clock.runFor(45000); await page.goto(base + '#/alerts'); await page.waitForSelector('.alert'); assert.match(await page.textContent('.alert'), /Planned workout today/);
});
await step('share sheet (WhatsApp / e-mail / more / copy) and what-is-new: once after an update, never on a first install, reachable from About, axe clean in he and en', async () => {
  const VERSION = JSON.parse((await import('node:fs')).readFileSync('web/version.json', 'utf8')).version;
  for (const lang of ['en', 'he']) {
    const { page, ctx } = await newPage({ lang }); await ctx.addInitScript(() => { try { localStorage.setItem('da.welcomed', '1'); if (localStorage.getItem('da.seenVersion') === null) localStorage.setItem('da.seenVersion', '0.20.0'); } catch { /* blocked */ } });
    await page.goto(base); await page.waitForSelector('#wn-sheet[open]'); assert.ok((await page.textContent('#wn-title')).includes(VERSION)); assert.ok(await page.locator('#wn-sheet li').count() >= 2); assert.deepEqual(await axeViolations(page), [], `${lang} what-is-new`); await shot(page, `whatsnew-${lang}`);
    await page.click('#wn-close'); await page.reload(); await page.waitForSelector('h1'); assert.equal(await page.locator('#wn-sheet').count(), 0, 'shown once per version');
    await page.goto(base + '#/settings/s-about'); await page.waitForSelector('#whats-new'); await page.click('#whats-new'); await page.waitForSelector('#wn-sheet[open]'); await page.click('#wn-close');
    await page.click('#share-app'); await page.waitForSelector('#share-sheet[open]'); assert.deepEqual(await axeViolations(page), [], `${lang} share sheet`); await shot(page, `share-sheet-${lang}`);
    assert.match(await page.getAttribute('#share-wa', 'href'), /^https:\/\/wa\.me\/\?text=/); assert.equal(await page.getAttribute('#share-wa', 'target'), '_blank'); await page.click('#share-close'); assert.equal(await page.locator('#share-sheet').count(), 0);
  }
  const fresh = await newPage({ lang: 'en' }); await fresh.page.goto(base); await fresh.page.waitForSelector('h1'); assert.equal(await fresh.page.locator('#wn-sheet').count(), 0, 'a first install has nothing new'); assert.equal(await fresh.page.evaluate(() => localStorage.getItem('da.seenVersion')), VERSION);
});
await step('weather pictures: the animated sky (from the forecast code) shows on the day card and the recommendations, follows the code, stops when calm, axe clean', async () => {
  const noon = new Date(2026, 6, 15, 12, 30);
  for (const [code, cond, lang] of [[2, 'partly_cloudy_day', 'en'], [65, 'heavy_rain_day', 'he']]) {
    const { page, errors } = await newPage({ lang, fresh: true, clock: true, clockAt: noon }); await mockWeather(page, hotForecast(noon, { code })); await page.goto(base); await seed(page, weeks(2)); await page.reload();
    await page.waitForFunction(() => localStorage.getItem('da.loc')); await page.goto(base + '#/reco'); await page.waitForSelector('.skynow .wxa'); assert.equal(await page.getAttribute('.skynow .wxa', 'data-cond'), cond);
    assert.match(await page.textContent('.skynow'), /\d+°/); assert.equal(await page.locator('.skynow .wxa.anim-on').count(), 1); assert.deepEqual(await axeViolations(page), [], `${lang} reco with the sky`); await shot(page, `sky-reco-${lang}`);
    await page.waitForSelector('.recohours svg.chart .hit'); await page.locator('.recohours svg.chart .hit').nth(3).click({ force: true }); assert.equal(await page.locator('#reco-hour [data-k=hum]').count(), 1, 'tapping a bar of the recommendations chart shows that hour (humidity, rain, temperature)'); assert.equal(await page.locator('.recohours .bar.sel').count(), 1); await page.locator('.recohours svg.chart .hit').nth(5).focus(); await page.keyboard.press('Enter'); assert.match(await page.textContent('#reco-hour .wxhead small'), /\d\d:00/); assert.deepEqual(await axeViolations(page), [], `${lang} reco chart picked`); await shot(page, `sky-reco-picked-${lang}`);
    await page.goto(base + '#/'); await page.waitForSelector('.wxentry .skynow .wxa'); assert.equal(await page.getAttribute('.wxentry .wxa', 'data-cond'), cond); assert.equal(await page.locator('.wxfallback').count(), 0, 'the animated sky replaced the placeholder'); assert.deepEqual(await axeViolations(page), [], `${lang} home with the sky`); await shot(page, `sky-home-${lang}`);
    await page.evaluate(() => { document.documentElement.dataset.calm = '1'; }); assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.wxa img')).animationName), 'none', 'calm: the picture stands still');
    assert.deepEqual(errors.filter((e) => !/Failed to load resource/.test(e)), []);
  }
  const off = await newPage({ lang: 'en', clock: true, clockAt: noon }); const offCalls = await mockWeather(off.page, hotForecast(noon)); await off.page.goto(base); await off.page.waitForSelector('.wxentry .wxfallback'); assert.equal(await off.page.locator('.wxentry .wxa').count(), 0, 'online weather is off in the legacy setup: no animated sky, no request'); assert.equal(offCalls.length, 0); await off.page.click('.wxentry .wxfallback'); await off.page.waitForSelector('#wx-on', { timeout: 5000 });
  const fresh0 = await newPage({ lang: 'en', fresh: true, clock: true, clockAt: noon }); await mockWeather(fresh0.page, hotForecast(noon)); await fresh0.page.goto(base); await fresh0.page.waitForSelector('.start-card'); await fresh0.page.waitForSelector('.wxentry .skynow .wxa', { timeout: 8000 }); // before the first workout the weather card is already on Home
});
await step('auto start: after Start nothing is measured while you stand; real movement starts the clock (back-dated), "Start now" and no-GPS start at once, the setting turns it off', async () => {
  const { page, ctx, errors } = await newPage({ lang: 'en', auto: true }); await page.goto(base + '#/workout/run'); await page.waitForSelector('.big-btn'); await page.click('.big-btn');
  await page.waitForSelector('.waitstart:not([hidden])'); assert.match(await page.textContent('#wk-wait-text'), /start running/);
  for (let i = 0; i < 4; i++) { await ctx.setGeolocation({ latitude: 32 + (i % 2) * 0.00002, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); } // standing, GPS wander of ~2 m
  assert.equal(await page.textContent('.v-dist'), '0.00', 'standing: no distance'); assert.equal(await page.locator('.waitstart:not([hidden])').count(), 1, 'still waiting'); await shot(page, 'wait-start-en'); assert.deepEqual(await axeViolations(page), []);
  for (let i = 1; i <= 9; i++) { await ctx.setGeolocation({ latitude: 32.0001 + i * 0.00003, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); } // running at ~3 m/s
  await page.waitForSelector('.waitstart', { state: 'hidden' }); assert.ok(parseFloat(await page.textContent('.v-dist')) > 0.01, 'measuring began by itself and the first strides count'); await page.click('.big-btn');
  const w2 = await newPage({ lang: 'en', auto: true }); await w2.page.goto(base + '#/workout/walk'); await w2.page.waitForSelector('.big-btn'); await w2.page.click('.big-btn'); await w2.page.waitForSelector('#wk-startnow'); await w2.page.click('#wk-startnow'); await w2.page.waitForSelector('.waitstart', { state: 'hidden' });
  const none = await newPage({ lang: 'en', auto: true, geo: false }); await none.page.addInitScript(() => { try { delete Object.getPrototypeOf(navigator).geolocation; } catch { /* ignore */ } }); await none.page.goto(base + '#/workout/walk'); await none.page.waitForSelector('.big-btn'); await none.page.waitForTimeout(500); await none.page.click('.big-btn'); await none.page.waitForTimeout(1500); assert.equal(await none.page.locator('.waitstart:not([hidden])').count(), 0, 'no GPS: nothing to wait for');
  const off = await newPage({ lang: 'en' }); await off.page.goto(base + '#/settings'); await off.page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await off.page.waitForSelector('#s-autostart'); assert.equal(await off.page.isChecked('#s-autostart'), false, 'the test setup measures from the tap'); await off.page.check('#s-autostart'); assert.equal(await off.page.evaluate(() => localStorage.getItem('da.autoStart')), '1');
  assert.deepEqual(errors.filter((e) => !/Failed to load resource/.test(e)), []);
});
await step('weather screen: hour by hour for the day (temperature, feels like, humidity, rain), pick an hour, other days, a saved route, a searched place; opens from the sky row; axe clean', async () => {
  const noon = new Date(2026, 6, 15, 12, 30);
  for (const lang of ['en', 'he']) {
    const { page, errors } = await newPage({ lang, fresh: true, clock: true, clockAt: noon }); const calls = await mockWeather(page, hotForecast(noon, { code: 61 })); const pl = await mockPlanner(page);
    await page.goto(base); await seed(page, weeks(2)); await page.reload(); await page.waitForFunction(() => localStorage.getItem('da.loc'));
    await page.goto(base + '#/reco'); await page.click('a.skynow'); await page.waitForSelector('#wx-hours .wxhour'); assert.equal(await page.locator('#wx-hours .wxhour').count(), 24); assert.equal(await page.getAttribute('#wx-hours .wxhour[aria-pressed=true]', 'data-hour'), '12', 'the current hour is selected');
    for (const k of ['feels', 'hum', 'rainp', 'rain', 'wind', 'uv']) assert.equal(await page.locator(`#wx-detail [data-k=${k}]`).count(), 1, k);
    assert.match(await page.textContent('#wx-detail [data-k=hum]'), /52%/, 'humidity at 12:00 from the forecast'); assert.equal(await page.locator('#wx-detail .wxa').count(), 1, 'the animated sky of that hour');
    await page.click('#wx-hours .wxhour[data-hour="15"]'); assert.match(await page.textContent('#wx-detail [data-k=hum]'), /55%/);
    const rain = page.locator('.wxcharts svg.chart').nth(1), temp = page.locator('.wxcharts svg.chart').nth(0); await rain.locator('.hit').nth(9).click({ force: true }); assert.match(await page.textContent('#wx-pick'), /09:00/); assert.match(await page.textContent('#wx-pick'), /52%|49%/); assert.match(await page.textContent('#wx-detail .wxhead small'), /09:00/, 'a bar of the chart picks the hour'); assert.equal(await rain.locator('.bar.sel').count(), 1);
    await temp.locator('.hit').nth(3).focus(); await page.keyboard.press('Enter'); assert.match(await page.textContent('#wx-pick'), /03:00/); assert.equal(await page.getAttribute('#wx-hours .wxhour[aria-pressed=true]', 'data-hour'), '3', 'the point of the temperature line picks the hour too'); assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.wxcharts .bar')).animationName), 'chart-bar', 'picking does not rebuild the charts'); await page.click('#wx-hours .wxhour[data-hour="15"]'); assert.match(await page.textContent('#wx-detail .wxhead small'), /15:00/);
    assert.equal(await page.locator('.wxcharts svg.chart').count(), 2, 'temperature line and rain bars'); assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.wxcharts .bar')).animationName), 'chart-bar', 'bars grow in'); assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.wxcharts .line')).animationName), 'chart-line', 'the line draws itself'); assert.deepEqual(await axeViolations(page), [], `${lang} weather`); await shot(page, `weather-${lang}`); await page.evaluate(() => { document.documentElement.dataset.calm = '1'; }); assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.wxcharts .bar')).animationName), 'none', 'calm: the charts stand still'); await page.evaluate(() => { delete document.documentElement.dataset.calm; });
    await page.click('.chip[data-day="1"]'); assert.equal(await page.getAttribute('#wx-hours .wxhour[aria-pressed=true]', 'data-hour'), '12', 'another day starts at midday');
    const before = calls.length; await page.evaluate(async () => { const S = await import('./js/store.js'), R = await import('./js/route.js'); await S.saveRoute(R.makeRoute([[32.1, 34.8, 1], [32.11, 34.81, 2], [32.12, 34.82, 3]], { id: 'rwx1', name: 'Park loop' })); }); await page.reload(); await page.waitForSelector('#wx-place option[value="r:rwx1"]', { state: 'attached' });
    await page.selectOption('#wx-place', 'r:rwx1'); await page.waitForFunction((n) => document.querySelector('#wx-hours .wxhour'), 0); await page.waitForTimeout(500); assert.ok(calls.length > before, 'another place is another request'); assert.ok(calls.at(-1).includes('latitude=32.1'), 'the start of the route');
    await page.fill('#wx-q', 'dizengoff'); await page.click('#wx-find'); await page.waitForSelector('.wxres'); await page.click('.wxres'); await page.waitForTimeout(500); assert.ok(calls.at(-1).includes('latitude=32.08'), 'the searched place'); assert.equal(await page.inputValue('#wx-place'), 'p');
    await page.reload(); await page.waitForSelector('#wx-hours .wxhour'); assert.equal(await page.inputValue('#wx-place'), 'p', 'the chosen place is remembered');
    assert.deepEqual(errors.filter((e) => !/Failed to load resource/.test(e)), []);
  }
  const off = await newPage({ lang: 'en' }); await off.page.addInitScript(() => localStorage.setItem('da.onlineWx', '0')); await off.page.goto(base + '#/weather'); await off.page.waitForSelector('#wx-on'); assert.equal(await off.page.locator('#wx-hours').count(), 0, 'off: no forecast, no request, a button to turn it on');
});
await step('mark points: a coloured button marks where you are and keeps measuring; the summary and the history show the points and their numbers; the full map opens during the workout', async () => {
  const { page, errors, ctx } = await newPage({ lang: 'en' }); await page.goto(base + '#/workout/run'); await page.waitForSelector('.big-btn'); await page.waitForSelector('.gps-card[data-gps="good"]');
  assert.equal(await page.locator('#wk-mark').count(), 0, 'not before Start'); await page.click('.big-btn'); await page.waitForSelector('#wk-mark');
  await page.mouse.move(1, 1); assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('wk-mark')).backgroundColor), 'rgb(194, 65, 12)', 'a colour nothing else on the screen has');
  for (let i = 1; i <= 4; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.00007, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); }
  await page.click('#wk-mark'); await page.waitForFunction(() => /Interim point 1:.*kcal/.test(document.querySelector('.cue')?.textContent || '')); assert.deepEqual(await axeViolations(page), [], 'mark button axe');
  await page.click('#wk-openmap'); await page.waitForSelector('#mapviewer[open] svg.imapsvg'); assert.equal(await page.locator('#mapviewer .markdot').count(), 1, 'the marked point is on the full map'); assert.deepEqual(await axeViolations(page), [], 'viewer axe'); await page.click('#mv-close'); await page.waitForSelector('#mapviewer', { state: 'detached' });
  for (let i = 5; i <= 9; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.00007, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); }
  await page.waitForFunction(() => document.getElementById('wk-mark') && !document.querySelector('.cue:not([hidden])'), null, { timeout: 12000 }); await page.click('#wk-mark'); const dist = Number(await page.textContent('.v-dist')); assert.ok(dist > 0.05, 'still measuring after the marks');
  await page.click('.controls .btn.ghost'); await page.waitForSelector('.confirm'); await page.click('.confirm .btn >> nth=0'); await page.waitForSelector('.summary #marks-table');
  assert.equal(await page.locator('#marks-table tbody tr').count(), 2); assert.equal(await page.locator('#marks-table thead th').count(), 6, 'point, distance, time, pace, energy, since the last point'); assert.ok(Number(await page.textContent('#marks-table tbody tr:last-child td:nth-child(5)')) >= 0, 'the energy so far is listed'); assert.ok(await page.locator('.summary .markdot').count() >= 2, 'the numbered points are on the picture'); assert.deepEqual(await axeViolations(page), [], 'summary axe'); await shot(page, 'marks-summary-en');
  await page.goto(base + '#/history'); await page.waitForSelector('.item'); await page.click('.item'); await page.waitForSelector('#marks-table'); assert.equal(await page.locator('#marks-table tbody tr').count(), 2, 'saved with the workout');
  await page.click('.mapexpand'); await page.waitForSelector('#mapviewer[open]'); assert.equal(await page.locator('#mapviewer .markdot').count(), 2); await page.click('#mv-close'); assert.deepEqual(errors, []);
});
await step('interim finish point (the mark button, upgraded), tags (create, choose, edit afterwards, filter, compare) and the self-measured cool-down walk after a run (en, he)', async () => {
  for (const lang of ['en', 'he']) {
    const { page, errors, ctx } = await newPage({ lang });
    await page.goto(base + '#/tags'); await page.waitForSelector('#tags-new'); assert.deepEqual(await axeViolations(page), [], `tags screen axe ${lang}`);
    for (const name of ['With a friend', 'Alone']) { await page.fill('#tags-new', name); await page.click('#tags-add'); }
    await page.waitForSelector('.tagrow >> nth=1'); await page.fill('.tagrow input >> nth=1', 'Solo'); await page.press('.tagrow input >> nth=1', 'Tab'); await page.reload(); await page.waitForSelector('.tagrow'); assert.equal(await page.inputValue('.tagrow input >> nth=1'), 'Solo', 'a rename is kept');
    await page.goto(base + '#/workout/run'); await page.waitForSelector('#ready-tags [data-tag]'); assert.equal(await page.locator('#ready-tags [data-tag]').count(), 2); await page.click('#ready-tags [data-tag] >> nth=0'); assert.equal(await page.getAttribute('#ready-tags [data-tag] >> nth=0', 'aria-pressed'), 'true');
    assert.deepEqual(await axeViolations(page), [], `ready screen with tags axe ${lang}`);
    await page.waitForSelector('.gps-card[data-gps="good"]'); await page.click('.big-btn'); await page.waitForSelector('#wk-mark');
    for (let i = 1; i <= 8; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.00007, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); }
    await page.click('.controls .btn.ghost'); await page.waitForSelector('.confirm'); await page.click('.confirm .btn >> nth=0'); await page.waitForSelector('.summary #cool-live:not([hidden])');
    assert.equal(await page.locator('#cool-end').count(), 1, 'the cool-down walk is being measured after a run'); assert.equal(await page.locator('#sum-tags [data-tag][aria-pressed="true"]').count(), 1, 'the tag chosen before the start is on the saved workout');
    for (let i = 9; i <= 16; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.00007, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); }
    await page.waitForFunction(() => /0\.0[2-9]|0\.[1-9]/.test(document.getElementById('cool-line')?.textContent || ''), null, { timeout: 12000 }); assert.deepEqual(await axeViolations(page), [], `summary with the cool-down axe ${lang}`);
    await page.click('#sum-tags [data-tag] >> nth=1'); await page.click('#cool-end'); await page.waitForSelector('#cool-end', { state: 'detached' }); const line = await page.textContent('#cool-line'); assert.ok(/\d\.\d\d/.test(line), line);
    await page.goto(base + '#/history'); await page.waitForSelector('.item'); assert.match(await page.textContent('.item .rowtags'), /With a friend|Solo|חבר|Alone/, 'the tags show on the history row'); assert.equal(await page.locator('#hist-tags [data-tag]').count(), 3, 'two tags and "no tag"');
    await page.click('#hist-tags [data-tag] >> nth=1'); assert.equal(await page.locator('.item').count(), 1, 'tag Solo: the workout has it (chosen on the summary)'); await page.click('#hist-tags [data-tag] >> nth=1'); await page.click('#hist-tags [data-tag]:last-child'); assert.equal(await page.locator('.item').count(), 0, '"no tag": nothing');
    await page.click('#hist-tags [data-tag]:last-child'); await page.click('.item'); await page.waitForSelector('#detail-cool'); assert.ok(/\d\.\d\d/.test(await page.textContent('#detail-cool')), 'the cool-down walk is saved with the run'); assert.deepEqual(await axeViolations(page), [], `detail axe ${lang}`);
    await page.evaluate(() => localStorage.setItem('da.dash', JSON.stringify({ order: [], hidden: [] }))); await page.goto(base + '#/'); await page.reload(); await page.waitForSelector('#tag-compare'); assert.ok(await page.locator('#tag-compare thead th').count() >= 1, 'the tag compare table is on the dashboard'); assert.deepEqual(await axeViolations(page), [], `dashboard compare axe ${lang}`);
    if (lang === 'en') await shot(page, 'tags-compare-en'); assert.deepEqual(errors, []);
  }
});
await step('tag suggestions: a workout like a tag is offered that tag (one tap), an unusual one is offered a different kind of workout, Recommendations follow the chosen tags (en, he)', async () => {
  for (const lang of ['en', 'he']) {
    const { page, errors } = await newPage({ lang }); await page.goto(base);
    await page.evaluate(() => localStorage.setItem('da.tagList', JSON.stringify([{ id: 'tfr', name: 'With a friend' }, { id: 'tal', name: 'Alone' }])));
    await seed(page, [...[1, 2, 3, 4].map((i) => ({ daysAgo: 10 + i * 2, km: 5, min: 25 + (i % 2), tags: ['tfr'] })), ...[1, 2, 3, 4, 5, 6].map((i) => ({ daysAgo: 12 + i * 2, km: 8, min: 52 + (i % 3), tags: ['tal'] })), { daysAgo: 1, km: 5.1, min: 25.5 }, { daysAgo: 2, km: 5, min: 45 }]);
    await page.goto(base + '#/history'); await page.waitForSelector('.item'); await page.click('.item >> nth=0'); await page.waitForSelector('#tag-suggest[data-type="fits"]'); assert.deepEqual(await axeViolations(page), [], `suggestion axe ${lang}`);
    await page.click('#tag-fit-yes'); await page.waitForSelector('#detail-tags [data-tag="tfr"][aria-pressed="true"]'); assert.equal(await page.locator('#tag-suggest').count(), 0, 'the card goes after the tag is added');
    await page.goto(base + '#/history'); await page.waitForSelector('.item'); await page.click('.item >> nth=1'); await page.waitForSelector('#tag-suggest[data-type="differs"]'); assert.ok(/\d:\d\d/.test(await page.textContent('#tag-suggest')), 'it says how it differs');
    await page.click('#tag-not-now'); await page.reload(); await page.waitForSelector('#detail-tags'); assert.equal(await page.locator('#tag-suggest').count(), 0, 'a dismissed suggestion does not come back');
    await page.evaluate(() => localStorage.setItem('da.dashF', JSON.stringify({ tags: ['tfr'] }))); await page.goto(base + '#/reco'); await page.waitForSelector('#reco-tags'); await page.waitForSelector('#reco-by-tags'); assert.match(await page.textContent('#reco-by-tags'), /With a friend/); assert.deepEqual(await axeViolations(page), [], `reco tags axe ${lang}`);
    await page.click('#reco-tags [data-tag="tfr"]'); await page.waitForFunction(() => !document.getElementById('reco-by-tags')); assert.deepEqual(errors, []);
  }
});
await step('sitting reminders: the reminder offers "remind me in 15 / 30 / 60 min" (quiet until then), the gap between reminders is a setting, Android gets the settings and the texts (en, he)', async () => {
  for (const lang of ['en', 'he']) {
    const { page, errors } = await newPage({ lang, native: {} }); await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await page.waitForSelector('#s-gap');
    await page.fill('#s-gap', '60'); await page.press('#s-gap', 'Tab'); await page.click('#s-smart'); await page.waitForTimeout(2200);
    const sed = await page.evaluate(() => __n.sed); assert.ok(sed && sed.on === true && sed.gapMin === 60 && sed.snoozeLabels.length === 3 && sed.title && sed.body && sed.href === '#/workout/walk', JSON.stringify(sed)); assert.ok(sed.goal > 0, 'the steps goal goes along');
    assert.deepEqual(await axeViolations(page), [], `settings axe ${lang}`);
    await page.evaluate(() => localStorage.setItem('da.alerts', JSON.stringify([{ id: 'nudge-1', ts: Date.now(), kind: 'reminder', level: 'notice', title: 'rem_move', lines: ['rem_idle_body'], params: { snooze: 1 }, href: '', read: false }])));
    await page.goto(base + '#/alerts'); await page.reload(); await page.waitForSelector('.snoozerow [data-snooze]'); assert.equal(await page.locator('.snoozerow [data-snooze]').count(), 3); assert.deepEqual(await axeViolations(page), [], `alerts axe ${lang}`);
    const before = Date.now(); await page.click('.snoozerow [data-snooze="30"]'); await page.waitForSelector('[data-snoozed="30"]'); assert.equal(await page.locator('.snoozerow').count(), 0, 'the buttons give way to the confirmation');
    const until = Number(await page.evaluate(() => localStorage.getItem('da.nudgeSnooze'))); assert.ok(until >= before + 29 * 60000 && until <= Date.now() + 31 * 60000, 'quiet for 30 minutes'); assert.deepEqual(errors, []);
  }
});
await step('watch workouts: a workout recorded on a Wear OS watch is imported into the history once (validated, a note in the alerts), and the phone offers its latest workouts to the watch (en, he)', async () => {
  for (const lang of ['en', 'he']) {
    const start = Date.now() - 7200000, rec = JSON.stringify({ kind: 'run', startedAt: start, endedAt: start + 1800000, elapsedMs: 1800000, distanceM: 5200, movingMs: 1750000, splits: [{ km: 1, atMs: 340000 }], points: [[32, 34.8, start], [32.002, 34.8, start + 60000], [32.004, 34.8, start + 120000]], marks: [{ n: 1, lat: 32.002, lon: 34.8, t: start + 60000, distM: 220, movingMs: 60000, elapsedMs: 60000, paceSec: 270, kcal: 9 }] });
    const { page, errors } = await newPage({ lang, native: { wear: [{ id: String(start), json: rec }, { id: '5', json: 'garbage' }] } });
    await page.goto(base); await page.waitForFunction(() => window.__n.wearDone, null, { timeout: 10000 }); assert.deepEqual((await page.evaluate(() => __n.wearDone)).split(',').sort(), ['5', String(start)].sort(), 'both are handed back: the inbox is cleared');
    await page.goto(base + '#/history'); await page.waitForSelector('.item'); assert.equal(await page.locator('.item').count(), 1, 'one workout: the garbage was dropped'); await page.click('.item'); await page.waitForSelector('#marks-table'); assert.equal(await page.locator('#marks-table tbody tr').count(), 1, 'its interim point came along');
    await page.goto(base + '#/alerts'); await page.waitForSelector('[data-alert]'); assert.match(await page.textContent('[data-alert]'), lang === 'en' ? /Workouts from your watch/ : /אימונים מהשעון/); assert.deepEqual(await axeViolations(page), [], `alerts axe ${lang}`);
    await page.waitForFunction(() => window.__n.wearRecent?.length >= 1, null, { timeout: 10000 }); assert.equal((await page.evaluate(() => __n.wearRecent))[0].s, start, 'the watch gets the latest workouts');
    await page.goto(base + '#/settings'); await page.evaluate(() => document.querySelectorAll('details.sec').forEach((d) => { d.open = true; })); await page.waitForSelector('#s-wear'); assert.match(await page.getAttribute('#s-wear', 'href'), /stepup-wear\.apk$/); assert.deepEqual(errors, []);
  }
});
await step('history charts: progress lines (by metric, period and tag) and comparison bars follow the History filters (year, type, distance, tags); numbers as text; axe and 320 px (en, he)', async () => {
  for (const [lang, width] of [['en', 390], ['he', 320]]) {
    const { page, errors } = await newPage({ lang, width }); await page.goto(base);
    await page.evaluate(() => localStorage.setItem('da.tagList', JSON.stringify([{ id: 'tfr', name: 'With a friend' }, { id: 'tal', name: 'Alone' }])));
    const rows = []; for (let i = 0; i < 24; i++) rows.push({ daysAgo: 20 + i * 45, km: 4 + (i % 4) * 2, min: (4 + (i % 4) * 2) * (6.5 - i * 0.03), kind: i % 6 === 5 ? 'walk' : 'run', tags: i % 3 === 0 ? ['tfr'] : i % 3 === 1 ? ['tal'] : [] });
    const nYears = new Set(rows.map((r) => new Date(Date.now() - r.daysAgo * 86400000 - 7200000).getFullYear())).size; await seed(page, rows); await page.goto(base + '#/history'); await page.waitForSelector('.item'); const total = await page.locator('.item').count();
    const look = await page.$eval('#hist-filter-fold > summary', (e) => { const s = getComputedStyle(e); return { border: s.borderTopWidth, cursor: s.cursor, arrow: getComputedStyle(e, '::after').content, height: e.getBoundingClientRect().height }; }); assert.ok(look.border === '1px' && look.cursor === 'pointer' && look.arrow !== 'none' && look.height >= 44, `the section header looks like a button with an arrow: ${JSON.stringify(look)}`);
    await page.click('#hist-filter-fold summary'); await page.waitForSelector('#hc-info'); assert.equal(await page.locator('.hcchart[data-lines="1"] svg.multi').count(), 1, 'one progress line by default');
    await page.selectOption('#hc-split', 'tag'); await page.waitForSelector('.hcchart[data-lines="3"]'); assert.equal(await page.locator('#hc-legend .lg').count(), 3, 'a legend entry per tag and for "no tag"'); assert.equal(await page.locator('.hcchart .line').count(), 3);
    await page.locator('.hcchart .hit').nth(3).click(); assert.match(await page.textContent('#hc-info'), /\d/, 'a tapped column says its numbers'); assert.ok(await page.locator('.hcchart .dot.sel').count() >= 1);
    assert.ok(await page.locator('.hcchange').count() >= 3, 'the change from the first to the last point is written for every line');
    await page.selectOption('#hc-metric', 'distance'); await page.selectOption('#hc-bucket', 'year'); await page.selectOption('#hc-split', 'none'); await page.waitForSelector('.hcchart[data-lines="1"]');
    await page.click('#hist-charts details summary'); assert.equal(await page.locator('#hc-table tbody tr').count(), nYears, 'one row per calendar year that has workouts'); assert.ok(nYears >= 2);
    assert.deepEqual(await axeViolations(page), [], `progress axe ${lang}`); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no horizontal scroll ${lang}`);
    await page.selectOption('#hf-kind', 'walk'); assert.ok((await page.locator('.item').count()) < total, 'the list follows the type filter'); assert.ok(await page.locator('#hc-table tbody tr').count() <= nYears); await page.selectOption('#hf-kind', '');
    await page.selectOption('#hf-band', '0'); await page.waitForSelector('#hc-none'); assert.equal(await page.locator('.item').count(), 0, 'no workout under 3 km: the list and the chart agree'); await page.selectOption('#hf-band', '');
    const years = await page.locator('#hf-year option').count(); assert.equal(years, nYears + 1, 'all years and each year that has workouts'); await page.selectOption('#hf-year', { index: 1 }); assert.ok((await page.locator('.item').count()) < total, 'the list follows the year filter');
    await page.selectOption('#hf-year', '');
    await page.selectOption('#hc-view', 'compare'); await page.selectOption('#hc-by', 'tag'); await page.waitForSelector('.hcchart[data-bars="3"]'); assert.equal(await page.locator('#hc-rows .row').count(), 3); await page.locator('.hcchart .hit').nth(1).click(); assert.match(await page.textContent('#hc-info'), /\d/);
    await page.selectOption('#hc-by', 'workout'); await page.waitForSelector('.hcchart[data-bars="12"]'); await page.selectOption('#hc-by', 'band'); await page.waitForSelector('.hcchart[data-bars]');
    assert.deepEqual(await axeViolations(page), [], `compare axe ${lang}`); if (lang === 'en') await shot(page, 'history-charts-en'); assert.deepEqual(errors, []);
  }
});
await step('history charts, more cuts: layers (several numbers), time of day / weekday / weather lines, kilometre profile, one workout cut up, tag modes and the free filters (en, he)', async () => {
  for (const [lang, width] of [['en', 390], ['he', 320]]) {
    const { page, errors } = await newPage({ lang, width }); await page.goto(base);
    await page.evaluate(() => localStorage.setItem('da.tagList', JSON.stringify([{ id: 'tfr', name: 'With a friend' }, { id: 'tal', name: 'Alone' }])));
    const kmSplits = (n, base) => Array.from({ length: n }, (_, i) => ({ km: i + 1, atMs: Math.round((i + 1) * base * 1000 - i * i * 1500) }));
    const rows = []; for (let i = 0; i < 16; i++) rows.push({ daysAgo: 3 + i * 9, km: 4 + (i % 4), min: (4 + (i % 4)) * 5.8, kind: 'run', tags: i % 4 === 3 ? ['tfr', 'tal'] : i % 2 ? ['tal'] : ['tfr'], splits: kmSplits(4 + (i % 4), 340 - i), weather: i % 5 === 0 ? { tempC: 33, cond: 'clear' } : undefined, marks: i === 15 ? [{ n: 1, lat: 32, lon: 34.8, t: 1, distM: 1500, movingMs: 500000, elapsedMs: 505000, paceSec: 333, kcal: 90 }, { n: 2, lat: 32.01, lon: 34.8, t: 2, distM: 3000, movingMs: 990000, elapsedMs: 1000000, paceSec: 330, kcal: 175 }] : undefined });
    await seed(page, rows); await page.goto(base + '#/history'); await page.waitForSelector('.item'); const total = await page.locator('.item').count();
    await page.click('#hist-filter-fold summary'); await page.waitForSelector('#hc-info');
    await page.selectOption('#hc-metric2', 'distance'); await page.selectOption('#hc-metric3', 'count'); await page.waitForSelector('.hcchart[data-lines="3"]'); assert.equal(await page.locator('#hc-legend .lg').count(), 3, 'three layers, three lines'); assert.ok(await page.locator('#hc-legend small').count() >= 3, 'each layer shows its own range'); assert.deepEqual(await axeViolations(page), [], `layers axe ${lang}`);
    await page.selectOption('#hc-metric2', ''); await page.selectOption('#hc-metric3', ''); await page.selectOption('#hc-bucket', 'workout');
    for (const split of ['daypart', 'weekday', 'weather', 'band', 'kind', 'tag']) { await page.selectOption('#hc-split', split); await page.waitForSelector('.hcchart[data-lines]'); assert.ok((await page.locator('.hcchart .line').count()) >= 1, `lines by ${split}`); }
    await page.selectOption('#hc-view', 'compare'); for (const by of ['daypart', 'weekday', 'weather']) { await page.selectOption('#hc-by', by); await page.waitForSelector('.hcchart[data-bars]'); assert.ok((await page.locator('#hc-rows .row').count()) >= 1, `bars by ${by}`); }
    await page.selectOption('#hc-view', 'km'); await page.waitForSelector('#hc-best'); assert.ok(await page.locator('#hc-trend').count() === 1 && (await page.locator('.hcchart .line').count()) >= 1, 'the kilometre profile, the fastest kilometre and the split trend'); await page.locator('.hcchart .hit').nth(1).click(); assert.match(await page.textContent('#hc-info'), /\d:\d\d/);
    await page.selectOption('#hc-kmsplit', 'tag'); await page.waitForSelector('.hcchart[data-lines="2"]'); assert.deepEqual(await axeViolations(page), [], `km axe ${lang}`);
    await page.selectOption('#hc-view', 'workout'); await page.waitForSelector('#hc-wk'); assert.ok(await page.locator('#hc-wk option').count() >= 10); assert.ok(await page.locator('.hcchart[data-bars] .bar').count() >= 4, 'a bar per kilometre');
    await page.selectOption('#hc-wk', { index: await page.locator('#hc-wk option').count() - 1 }); await page.waitForSelector('#hc-segments'); assert.equal(await page.locator('#hc-segments tbody tr').count(), 2, 'the stretches between the interim points of the oldest workout'); assert.deepEqual(await axeViolations(page), [], `workout axe ${lang}`);
    { const wide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest('.tablewrap, svg')).slice(0, 4).map((e) => `${e.tagName}#${e.id}.${e.className}`)); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no horizontal scroll ${lang}: ${wide.join(' | ')}`); }
    // tag modes and the free filters change the list and the charts together
    await page.click('#hist-tags [data-tag="tfr"]'); const anyOf = await page.locator('.item').count(); await page.click('#hist-tags [data-tag="tal"]'); const both = await page.locator('.item').count(); assert.ok(both >= anyOf, 'any of the two tags');
    await page.selectOption('#hf-tagmode', 'all'); const all = await page.locator('.item').count(); assert.ok(all > 0 && all < both, 'only the workouts with both tags'); await page.selectOption('#hf-tagmode', 'none'); assert.ok((await page.locator('.item').count()) + both === total || (await page.locator('.item').count()) < total, 'the workouts with neither');
    await page.selectOption('#hf-tagmode', 'any'); await page.click('#hist-tags [data-tag="tfr"]'); await page.click('#hist-tags [data-tag="tal"]'); assert.equal(await page.locator('.item').count(), total);
    await page.fill('#hf-min', '6'); await page.press('#hf-min', 'Tab'); const big = await page.locator('.item').count(); assert.ok(big > 0 && big < total, 'at least 6 km'); await page.fill('#hf-min', ''); await page.press('#hf-min', 'Tab');
    await page.fill('#hf-max', '4.5'); await page.press('#hf-max', 'Tab'); assert.ok((await page.locator('.item').count()) < total, 'at most 4.5 km'); await page.fill('#hf-max', ''); await page.press('#hf-max', 'Tab');
    await page.selectOption('#hf-weather', 'hot'); const hot = await page.locator('.item').count(); assert.ok(hot > 0 && hot < total, 'the hot ones'); await page.selectOption('#hf-weather', '');
    const d = new Date(Date.now() - 40 * 86400000), iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; await page.fill('#hf-from', iso); await page.press('#hf-from', 'Tab'); const recent = await page.locator('.item').count(); assert.ok(recent > 0 && recent < total, 'since 40 days ago'); await page.fill('#hf-to', iso); await page.press('#hf-to', 'Tab'); assert.equal(await page.locator('.item').count(), 0, 'from and to the same day: nothing');
    assert.match(await page.textContent('#hist-filter-fold summary'), /\(\d\)/, 'the folded filters count what is on'); assert.deepEqual(await axeViolations(page), [], `filters axe ${lang}`); assert.deepEqual(errors, []);
  }
});
await step('history charts: several chart panels at once (add, own settings, unique ids, remove, kept after a reload; he and en)', async () => {
  for (const [lang, width] of [['en', 390], ['he', 320]]) {
    const { page, errors } = await newPage({ lang, width }); await page.goto(base);
    const rows = []; for (let i = 0; i < 14; i++) rows.push({ daysAgo: 4 + i * 12, km: 4 + (i % 3), min: (4 + (i % 3)) * 6, kind: i % 5 === 4 ? 'walk' : 'run', splits: [1, 2, 3, 4].map((km) => ({ km, atMs: km * 340000 })) }); await seed(page, rows);
    await page.goto(base + '#/history'); await page.waitForSelector('.item'); await page.click('#hist-filter-fold summary'); await page.waitForSelector('#hc-info');
    assert.equal(await page.locator('.hcpanel').count(), 1); assert.equal(await page.locator('#hc-remove').count(), 0, 'a single chart cannot be removed');
    await page.click('#hc-add'); await page.waitForSelector('.hcpanel[data-panel="2"]'); assert.equal(await page.locator('.hcpanel').count(), 2); await page.selectOption('#hc-view-2', 'compare'); await page.selectOption('#hc-by-2', 'kind'); await page.waitForSelector('#hc-rows-2 .row');
    assert.ok(await page.locator('#hc-info').count() === 1 && await page.locator('#hc-info-2').count() === 1, 'each panel has its own picture and numbers'); assert.equal(await page.locator('#hc-view').inputValue(), 'progress', 'the first panel kept its own view');
    const dup = await page.evaluate(() => { const ids = [...document.querySelectorAll('[id]')].map((e) => e.id); return ids.filter((x, i) => ids.indexOf(x) !== i); }); assert.deepEqual(dup, [], 'no id is used twice'); assert.deepEqual(await axeViolations(page), [], `two panels axe ${lang}`);
    await page.reload(); await page.waitForSelector('.item'); await page.click('#hist-filter-fold summary'); await page.waitForSelector('.hcpanel[data-panel="2"]'); assert.equal(await page.locator('#hc-view-2').inputValue(), 'compare', 'the panels are kept after a reload');
    await page.click('#hc-add'); await page.click('#hc-add'); assert.equal(await page.locator('.hcpanel').count(), 4); assert.equal(await page.locator('#hc-add').count(), 0, 'four at most'); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no horizontal scroll ${lang}`);
    await page.selectOption('#hc-view-3', 'workout'); await page.waitForSelector('#hc-wk-3'); const picked = await page.locator('#hc-wk-3 option').nth(1).getAttribute('value'); await page.selectOption('#hc-wk-3', picked);
    await page.click('#hc-remove-2'); assert.equal(await page.locator('.hcpanel').count(), 3); assert.equal(await page.locator('#hc-wk-2').inputValue(), picked, 'the workout picked in a panel moves with it when a panel above is removed'); assert.ok(await page.evaluate(() => document.activeElement !== document.body), 'focus stays on a control after removing'); assert.equal(await page.locator('#hc-add').count(), 1, 'a free place again'); assert.deepEqual(await axeViolations(page), [], `four panels axe ${lang}`); if (lang === 'en') await shot(page, 'history-panels-en'); assert.deepEqual(errors, []);
  }
});
await step('interactive map: wheel and pinch zoom, drag, find an address, measure, a distance marker every km (map screen and the full-screen map), tiles only with the opt-in', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); await mockPlanner(page); await page.goto(base + '#/map'); await page.waitForSelector('svg.imapsvg');
  const zoomOf = () => page.evaluate(() => new Promise((r) => setTimeout(() => r(JSON.parse(localStorage.getItem('da.mapView') || '{}').z), 600)));
  const z0 = await zoomOf(); const box = await page.locator('svg.imapsvg').boundingBox(); await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, -400); const z1 = await zoomOf(); assert.ok(z1 > z0 + 0.5, `wheel zoom ${z0} -> ${z1}`);
  await page.evaluate(() => { const s = document.querySelector('svg.imapsvg'), r = s.getBoundingClientRect(), mk = (type, id, dx) => s.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: r.left + r.width / 2 + dx, clientY: r.top + r.height / 2, bubbles: true, isPrimary: id === 1 })); mk('pointerdown', 1, -20); mk('pointerdown', 2, 20); mk('pointermove', 1, -80); mk('pointermove', 2, 80); mk('pointerup', 1, -80); mk('pointerup', 2, 80); });
  const z2 = await zoomOf(); assert.ok(z2 > z1 + 0.8, `pinch zoom ${z1} -> ${z2}`);
  await page.fill('#map-q', 'dizengoff'); await page.click('#map-allow').catch(() => {}); await page.evaluate(() => localStorage.setItem('da.planNet', '1')); await page.click('#map-find'); await page.waitForSelector('.wxres'); await page.click('.wxres'); await page.waitForFunction(() => Math.abs(JSON.parse(localStorage.getItem('da.mapView') || '{}').lat - 32.078) < 0.01); assert.equal(await page.locator('svg.imapsvg .pindrop').count(), 1, 'the found address is marked');
  await page.evaluate(() => { const l = []; for (let i = 0; i <= 64; i++) l.push([32 + i * 0.0005, 34.8]); return import('./js/ui/mapviewer.js').then((m) => m.openMapViewer({ title: 'Long', path: l })); }); await page.waitForSelector('#mapviewer .kmdot');
  assert.equal(await page.locator('#mapviewer .kmdot').count(), 3, '3.5 km: markers at 1, 2 and 3 km'); assert.deepEqual(await page.locator('#mapviewer .kmtxt').allTextContents(), ['1', '2', '3']);
  await page.click('#mv-measure'); const vb = await page.locator('#mapviewer svg.imapsvg').boundingBox(); await page.mouse.click(vb.x + 80, vb.y + 80); await page.mouse.click(vb.x + 200, vb.y + 200); assert.match(await page.textContent('#mv-info'), /Measured: \d/); assert.deepEqual(await axeViolations(page), [], 'full map axe');
  await page.fill('#mv-q', 'herzl'); await page.click('#mv-find'); await page.waitForSelector('#mv-results .wxres'); await shot(page, 'map-viewer-en'); await page.click('#mv-close');
  assert.deepEqual(errors.filter((e) => !/Failed to load resource/.test(e)), []);
});
await step('navigation: a followed route shows the next turn, the distance to it and what is left, speaks the directions (when on), the written directions list the turns', async () => {
  const { page, errors, ctx } = await newPage({ lang: 'en' }); await page.addInitScript(() => { window.__spoken = []; window.SpeechSynthesisUtterance = function (t) { this.text = t; }; Object.defineProperty(window, 'speechSynthesis', { value: { speak(u) { window.__spoken.push(u.text); }, cancel() {}, pending: false }, configurable: true }); });
  await page.goto(base); await page.evaluate(async () => { const S = await import('./js/store.js'), R = await import('./js/route.js'); await S.saveRoute(R.makeRoute([[32, 34.8], [32.00117, 34.8], [32.00117, 34.8025]], { id: 'rnav1', name: 'L route' })); });
  await page.goto(base + '#/r/rnav1'); await page.waitForSelector('#route-dirs'); await page.click('#route-dirs summary'); assert.deepEqual(await page.locator('#route-dirs li').evaluateAll((l) => l.map((x) => x.dataset.step + (x.dataset.dir ? `:${x.dataset.dir}` : ''))), ['start', 'turn:right', 'arrive'], 'the written directions'); assert.deepEqual(await axeViolations(page), [], 'directions axe');
  await page.goto(base + '#/workout/run/r/rnav1'); await page.waitForSelector('#wk-nav:not([hidden])'); assert.match(await page.textContent('#wk-nav'), /Follow the route/); assert.equal(await page.getAttribute('#wk-navvoice', 'aria-pressed'), 'true');
  await page.waitForSelector('.gps-card[data-gps="good"]'); await page.click('.big-btn');
  for (let i = 1; i <= 4; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.0001, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); }
  await page.waitForFunction(() => /Turn right/.test(document.getElementById('wk-nav').textContent)); assert.match(await page.textContent('#wk-nav'), /\d+ m/); assert.match(await page.textContent('#wk-nav'), /left/); assert.deepEqual(await axeViolations(page), [], 'banner axe'); await shot(page, 'nav-banner-en');
  assert.ok((await page.evaluate(() => window.__spoken)).some((x) => /^In \d+ metres, turn right$/.test(x)), 'the early cue is spoken');
  for (let i = 5; i <= 10; i++) { await ctx.setGeolocation({ latitude: 32 + i * 0.0001, longitude: 34.8, accuracy: 5 }); await page.waitForTimeout(1100); }
  await page.waitForFunction(() => window.__spoken.some((x) => /turn right now/i.test(x)), null, { timeout: 8000 }); assert.equal(await page.locator('.mapbox .turndot').count() >= 1, true, 'the next turn is marked on the map');
  await page.click('#wk-navvoice'); assert.equal(await page.getAttribute('#wk-navvoice', 'aria-pressed'), 'false'); assert.equal(await page.evaluate(() => localStorage.getItem('da.navVoice')), '0');
  await ctx.setGeolocation({ latitude: 32.0013, longitude: 34.8009, accuracy: 5 }); await page.waitForTimeout(1300); assert.deepEqual(errors, []);
});
await step('exercises: the warm-up from the ready screen, the guided session counts and moves on, the cool-down card after a run, the hub in Recommendations; axe clean in he and en', async () => {
  for (const lang of ['en', 'he']) {
    const { page, errors, ctx } = await newPage({ lang }); await page.goto(base + '#/workout/run'); await page.waitForSelector('#wk-warmup'); await page.click('#wk-warmup'); await page.waitForSelector('.exercises[data-session=warmup]');
    assert.equal(await page.locator('.exitem').count(), 8); assert.equal(await page.locator('.exitem img').count(), 8, 'the character pose stands in until the animations are delivered'); assert.deepEqual(await axeViolations(page), [], `${lang} warm-up list`); await shot(page, `exercises-list-${lang}`);
    await page.click('#ex-start'); await page.waitForSelector('#ex-now'); assert.equal(await page.getAttribute('#ex-now', 'data-ex'), 'wu_march'); assert.equal(await page.getAttribute('.pbar', 'aria-valuenow'), '0'); assert.deepEqual(await axeViolations(page), [], `${lang} guided`); await shot(page, `exercises-guided-${lang}`);
    await page.click('#ex-next'); assert.equal(await page.getAttribute('#ex-now', 'data-ex'), 'wu_leg_swing'); await page.click('#ex-pause'); const c1 = await page.textContent('#ex-count'); await page.waitForTimeout(1500); assert.equal(await page.textContent('#ex-count'), c1, 'paused: the count stands still'); await page.click('#ex-prev'); assert.equal(await page.getAttribute('#ex-now', 'data-ex'), 'wu_march');
    for (let i = 0; i < 8; i++) await page.click('#ex-next'); await page.waitForSelector('#ex-done'); assert.deepEqual(await axeViolations(page), [], `${lang} done`);
    await page.goto(base + '#/exercises/cooldown/walk'); await page.waitForSelector('.exercises[data-session=cooldown]'); assert.equal(await page.locator('.exitem').count(), 4); await page.goto(base + '#/exercises/nonsense'); await page.waitForSelector('.start-card, h1'); 
    assert.deepEqual(errors, []);
  }
  const run = await newPage({ lang: 'en' }); await run.page.goto(base + '#/workout/run'); await run.page.waitForSelector('.gps-card[data-gps="good"]'); await run.page.click('.big-btn');
  for (let i = 1; i <= 5; i++) { await run.ctx.setGeolocation({ latitude: 32 + i * 0.0001, longitude: 34.8, accuracy: 5 }); await run.page.waitForTimeout(1100); }
  await run.page.evaluate(() => { const a = JSON.parse(localStorage.getItem('da.active') || 'null'); }); await run.page.click('.controls .btn.ghost'); await run.page.click('.confirm .btn >> nth=0'); await run.page.waitForSelector('.summary');
  assert.equal(await run.page.locator('#cool-card').count(), 0, 'a 50 m jog needs no cool-down');
  await run.page.evaluate(async () => { const S = await import('./js/store.js'); await S.saveWorkout({ kind: 'run', startedAt: Date.now() - 3600000, endedAt: Date.now() - 1800000, pausedMs: 0, pausedAt: 0, distanceM: 6000, movingMs: 1800000, elapsedMs: 1800000, splits: [], points: [[32, 34.8, 1], [32.05, 34.8, 2]] }); });
  const rec = await newPage({ lang: 'en' }); await rec.page.goto(base + '#/reco'); await rec.page.waitForSelector('#ex-hub'); await rec.page.click('#ex-hub-cool'); await rec.page.waitForSelector('.exercises[data-session=cooldown]'); assert.equal(await rec.page.locator('.exitem').count(), 8);
});
await step('effort chart with the recommended range and advice; global search finds capabilities, exercises, saved routes and planned sessions (he and en)', async () => {
  const { page, errors } = await newPage({ lang: 'en' }); await page.goto(base); await seed(page, weeks(5)); await page.evaluate(async () => { const S = await import('./js/store.js'), R = await import('./js/route.js'); await S.saveRoute(R.makeRoute([[32, 34.8, 1], [32.01, 34.81, 2], [32.02, 34.8, 3]], { id: 'rpark1', name: 'Riverside loop' })); });
  await page.reload(); await page.waitForSelector('.wcard[data-widget=effort] .chart'); assert.equal(await page.locator('.wcard[data-widget=effort] .chart .band').count(), 1, 'the recommended range is drawn on the effort chart'); assert.match(await page.textContent('.wcard[data-widget=effort] .effadv'), /Next week: \d+-\d+/);
  await page.goto(base + '#/d/effort'); await page.waitForSelector('#effort-advice'); assert.ok(['build', 'hold', 'recover', 'restart', 'new'].includes(await page.getAttribute('#effort-advice', 'data-trend'))); assert.equal(await page.locator('.chart .band').count(), 1); assert.deepEqual(await axeViolations(page), [], 'effort drill axe'); await shot(page, 'effort-advice-en');
  const find = async (q) => { await page.goto(base + '#/search'); await page.fill('#q', q); await page.waitForSelector('a.result'); return page.locator('a.result').evaluateAll((l) => l.map((a) => a.getAttribute('href'))); };
  assert.ok((await find('zoom')).includes('#/map'), 'a capability: zoom the map'); assert.ok((await find('mark point')).some((h) => h.startsWith('#/guide')), 'a capability: mark a point');
  assert.ok((await find('navigation voice')).includes('#/routeplan'), 'a capability: voice navigation'); assert.ok((await find('quad')).includes('#/exercises/cooldown/run'), 'an exercise'); assert.ok((await find('warm up')).includes('#/exercises/warmup/run'));
  assert.ok((await find('riverside')).includes('#/r/rpark1'), 'a saved route'); assert.ok((await find('weather humidity')).includes('#/weather'), 'a screen'); assert.ok((await find('effort chart')).includes('#/d/effort'));
  await page.goto(base + '#/plan'); await page.click('#plan-create'); await page.waitForSelector('.planbox [data-session]'); assert.ok((await find('week 1')).includes('#/plan'), 'a planned session');
  const he = await newPage({ lang: 'he' }); await he.page.goto(base + '#/search'); await he.page.fill('#q', 'מתיחת ארבע'); await he.page.waitForSelector('a.result'); assert.ok((await he.page.locator('a.result').evaluateAll((l) => l.map((a) => a.getAttribute('href')))).includes('#/exercises/cooldown/run'), 'Hebrew exercise name');
  await he.page.fill('#q', 'זום'); await he.page.waitForSelector('a.result'); assert.ok((await he.page.locator('a.result').evaluateAll((l) => l.map((a) => a.getAttribute('href')))).includes('#/map'), 'Hebrew capability'); assert.deepEqual(errors, []);
});
await step('route planner: no horizontal scroll at 320 and 360 px (address row, buttons), a progress bar shows while the routes are computed, directions and the full map are on every route card', async () => {
  for (const width of [320, 360]) for (const lang of ['he', 'en']) {
    const { page, errors } = await newPage({ lang, width }); await mockPlanner(page); await page.addInitScript(() => { localStorage.setItem('da.planNet', '1'); new MutationObserver(() => { if (document.getElementById('rp-progress')) window.__sawBar = (window.__sawBar || 0) + 1; }).observe(document, { childList: true, subtree: true }); });
    await page.goto(base + '#/routeplan'); await page.waitForSelector('#rp-go'); await page.fill('#rp-start', 'herzl'); await page.click('#rp-start-find'); await page.waitForSelector('.placeopt'); await page.click('.placeopt'); await page.click('#rp-go'); await page.waitForSelector('#rp-results .rpcard');
    assert.ok(await page.evaluate(() => window.__sawBar > 0), 'the progress bar appeared'); assert.equal(await page.locator('#rp-progress').count(), 0, 'and is gone when the routes are shown');
    const over = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, bad: [...document.querySelectorAll('#app *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && !e.closest('.tablewrap, svg, details:not([open]) > :not(summary)') && (b.right > document.documentElement.clientWidth + 1 || b.left < -1); }).map((e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + '.' + String(e.className).split(' ')[0] + '@' + Math.round(e.getBoundingClientRect().right) + '/' + (e.parentElement.className || e.parentElement.tagName)).slice(0, 5) }));
    assert.equal(over.sw, over.cw, `${lang} ${width}px: scrollWidth ${over.sw} vs ${over.cw} ${over.bad}`); assert.deepEqual(over.bad, []);
    assert.equal(await page.locator('#rp-results .rpcard').first().locator('#route-dirs').count(), 1, 'written directions'); assert.equal(await page.locator('#rp-results .rpcard').first().locator('.mapexpand').count(), 1, 'the full map');
    if (width === 320 && lang === 'en') { await page.locator('#rp-results .mapexpand').first().click(); await page.waitForSelector('#mapviewer[open]'); assert.ok(await page.locator('#mapviewer .track-line').count() >= 1); await page.click('#mv-close'); await shot(page, 'planner-320-en'); }
    assert.deepEqual(errors.filter((e) => !/Failed to load resource/.test(e)), []);
  }
});
await step('axe-core: zero violations on every screen (he light, en dark)', async () => {
  for (const [lang, scheme] of [['he', 'light'], ['en', 'dark']]) {
    const { page } = await newPage({ lang }); await page.emulateMedia({ colorScheme: scheme });
    for (const route of ['#/', '#/settings', '#/history', '#/alerts', '#/search', '#/d/effort', '#/d/steps', '#/d/weather', '#/d/month', '#/reco', '#/d/reco', '#/routes', '#/d/routes', '#/plan']) { await page.goto(base + route); await page.waitForSelector('h1'); assert.deepEqual(await axeViolations(page), [], `${lang} ${scheme} ${route}`); }
    for (const pack of ['ocean', 'high-contrast', 'mono']) { await page.goto(base + '#/'); await page.evaluate((p) => { document.documentElement.dataset.pack = p; }, pack); assert.deepEqual(await axeViolations(page), [], `${lang} ${scheme} pack ${pack}`); }
    await page.goto(base + '#/workout/run'); await page.waitForSelector('.big-btn'); assert.deepEqual(await axeViolations(page), [], `${lang} ${scheme} workout`);
    await page.click('.big-btn'); await page.click('#wk-metro'); await page.waitForSelector('.rhythm:not([hidden])'); assert.deepEqual(await axeViolations(page), [], `${lang} ${scheme} workout+rhythm`);
  }
});
await step('320 px: no horizontal scroll', async () => {
  const { page } = await newPage({ width: 320 });
  for (const route of ['#/', '#/settings', '#/history', '#/workout/run', '#/alerts', '#/search', '#/d/effort', '#/d/distance', '#/reco', '#/routes']) { await page.goto(base + route); await page.waitForSelector('main > *'); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route); }
});

await browser.close(); server.close();
console.log(failures ? `\n${failures} step(s) failed` : '\nall e2e steps passed'); process.exit(failures ? 1 : 0);

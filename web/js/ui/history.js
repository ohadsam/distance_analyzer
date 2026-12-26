import { h, setChildren } from '../util.js';
import { workoutShareBox } from './workoutShare.js';
import { trackPicture } from './maptiles.js';
import { marksTable } from './marks.js';
import { emptyState } from '../art.js';
import { t, getLang } from '../i18n.js';
import { icon } from '../icons.js';
import { listWorkouts, deleteWorkout, updateWorkout } from '../store.js';
import { workoutRow } from './home.js';
import { fmtKm, fmtClock, fmtPaceUnit, fmtDate, workoutText } from '../format.js';
import { recordFlags } from '../records.js';
import { paceSec } from '../stats.js';
import { avgPaceSec, kcal } from '../workout.js';
import { hasAnyTag } from '../tags.js';
import { tagFilter, tagPicker, tagSuggestCard, loadTags } from './tags.js';
import { historyCharts } from './histcharts.js';
import { yearsOf, inYear, inBand, inRange, tagMatch, BANDS, TAG_MODES } from '../trends.js';
import { WEATHER_BUCKETS } from '../stats.js';
import { bucketLabel } from '../format.js';
import { NONE } from '../tags.js';

import { summaryBox } from './routes.js';
import { getNum } from '../store.js';

export function renderHistory() {
  const list = h('div', { class: 'list' }), state = { q: '', sort: 'new', only: false, tags: [], year: '', kind: '', band: '', from: '', to: '', minKm: '', maxKm: '', weather: '', tagMode: 'any' }, tagBar = h('div', { id: 'hist-tags' }), charts = historyCharts(), filterBar = h('div', { class: 'filters', id: 'hist-filters', role: 'group', 'aria-label': t('filtersTitle') }), filterSum = h('summary', null, t('hcFiltersCharts')), filterFold = h('details', { class: 'fold', id: 'hist-filter-fold' }, filterSum, filterBar, charts.el); let rows = [], flags = new Map();
  const sorters = { new: (a, b) => b.startedAt - a.startedAt, long: (a, b) => b.distanceM - a.distanceM, fast: (a, b) => (paceSec(a) || 9e9) - (paceSec(b) || 9e9) };
  const draw = () => {
    const q = state.q.trim().toLowerCase(), passed = rows.filter((r) => (!q || workoutText(r).toLowerCase().includes(q)) && (!state.only || flags.has(r.startedAt)) && tagMatch(r, state.tags, state.tagMode) && inYear(r, state.year) && (!state.kind || r.kind === state.kind) && inBand(r, state.band) && inRange(r, state));
    filterSum.textContent = `${t('hcFiltersCharts')}${(() => { const n = [state.year, state.kind, state.band, state.only, state.from, state.to, state.minKm, state.maxKm, state.weather, state.tags.length && state.tagMode !== 'any'].filter(Boolean).length; return n ? ` (${n})` : ''; })()}`; // the folded filters say how many are on
    charts.update(passed, { tagIds: state.tags.filter((x) => x !== NONE) }); // the charts draw what the filters let through (and split by the tags that were chosen)
    const shown = passed.filter((r) => state.sort !== 'fast' || (paceSec(r) > 0 && r.distanceM >= 1000)).sort(sorters[state.sort]);
    setChildren(list, shown.length ? shown.map((r) => workoutRow(r, flags.get(r.startedAt) || [])) : rows.length ? h('p', { class: 'note' }, t('drillNone')) : emptyState('no-workouts', t('noWorkouts')));
    setChildren(tagBar, tagFilter(state.tags, (ids) => { state.tags = ids; draw(); })); chips();
  };
  const chipEls = [['new', 'histNewest'], ['long', 'histLongest'], ['fast', 'histFastest']].map(([k, key]) => h('button', { type: 'button', class: 'chip', 'data-sort': k, onclick: () => { state.sort = k; draw(); } }, t(key)));
  const recChip = h('button', { type: 'button', class: 'chip', 'data-sort': 'rec', onclick: () => { state.only = !state.only; draw(); } }, t('histRecords')); // a filter, so it lives with the other filters
  const bar = h('div', { class: 'chips', role: 'group', 'aria-label': t('history') }, chipEls);
  const chips = () => { for (const c of [...chipEls, recChip]) c.setAttribute('aria-pressed', String(c.dataset.sort === 'rec' ? state.only : state.sort === c.dataset.sort)); }; // toggled in place: the focused chip stays
  const SR = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
  const input = h('input', { type: 'search', id: 'hist-q', maxLength: 40, 'aria-label': t('filterText'), placeholder: t('filterText'), oninput: (e) => { state.q = e.target.value; draw(); } });
  const mic = SR ? h('button', { type: 'button', class: 'btn ghost', id: 'hist-voice', onclick: () => { try { const r = new SR(); r.lang = getLang() === 'he' ? 'he-IL' : 'en-US'; r.onresult = (e) => { input.value = e.results[0][0].transcript.slice(0, 40); state.q = input.value; draw(); }; r.start(); } catch { /* not allowed */ } } }, t('histVoice')) : null;
  const el = h('section', null, h('h1', null, t('history')), h('div', { class: 'hist-tools' }, input, mic), bar, filterFold, tagBar, list);
  const fsel = (id, key, label, options) => h('label', { class: 'fsel' }, h('span', { class: 'cap' }, label), h('select', { id, onchange: (e) => { state[key] = e.target.value; draw(); } }, options.map(([v, l]) => h('option', { value: v, selected: String(state[key]) === String(v) }, l))));
  const finp = (id, key, label, attrs) => h('label', { class: 'fsel' }, h('span', { class: 'cap' }, label), h('input', { id, value: state[key], ...attrs, onchange: (e) => { state[key] = e.target.value; draw(); } }));
  const bandText = (i) => t(`band${i}`);
  const drawFilters = () => setChildren(filterBar, fsel('hf-year', 'year', t('hcYear'), [['', t('hcAllYears')], ...yearsOf(rows).map((y) => [String(y), String(y)])]), fsel('hf-kind', 'kind', t('kind'), [['', t('kindAll')], ['walk', t('walk')], ['run', t('run')]]), fsel('hf-band', 'band', t('hcBandLabel'), [['', t('hcAllBands')], ...BANDS.map((_, i) => [String(i), bandText(i)])]),
    finp('hf-from', 'from', t('hfFrom'), { type: 'date' }), finp('hf-to', 'to', t('hfTo'), { type: 'date' }), finp('hf-min', 'minKm', t('hfMinKm'), { type: 'number', min: 0, step: 0.5, inputMode: 'decimal' }), finp('hf-max', 'maxKm', t('hfMaxKm'), { type: 'number', min: 0, step: 0.5, inputMode: 'decimal' }),
    fsel('hf-weather', 'weather', t('weatherFilter'), [['', t('weatherAll')], ...WEATHER_BUCKETS.map((b) => [b, bucketLabel(b)])]),
    loadTags().length ? fsel('hf-tagmode', 'tagMode', t('hfTagMode'), TAG_MODES.map((m) => [m, t(`tm_${m}`)])) : null, recChip);
  listWorkouts({ points: false }).then((all) => { if (el.alive === false) return; rows = all; flags = recordFlags(all); drawFilters(); draw(); });
  chips(); el.cleanup = () => { el.alive = false; charts.destroy(); };
  return el;
}

export function renderDetail(id) {
  const box = h('section', null);
  box.cleanup = () => { box.alive = false; };
  listWorkouts().then((rows) => {
    if (box.alive === false) return; // the person already went elsewhere
    const r = rows.find((x) => x.startedAt === Number(id));
    if (!r) { location.hash = '#/history'; return; }
    const w = { ...r, kind: r.kind }, row = (k, v) => h('div', { class: 'row' }, h('span', null, k), h('b', null, v));
    setChildren(box, h('h1', null, `${t(r.kind)} · ${fmtDate(r.startedAt, getLang())}`), trackPicture(r.points, 300, 180, { marks: r.marks || [], title: t(r.kind) }), marksTable(r.marks),
      h('div', { class: 'rows' }, row(t('distance'), fmtKm(r.distanceM)), row(t('time'), fmtClock(r.elapsedMs || r.movingMs)), row(t('movingTime'), fmtClock(r.movingMs)), row(t('avgPace'), fmtPaceUnit(avgPaceSec(w))), row(t('kcal'), `${kcal(w, getNum('weight', 70, 30, 250))} ${t('kcalUnit')}`)),
      r.cooldown ? h('div', { class: 'rows', id: 'detail-cool' }, row(t('coolTaken'), t('coolLine', { km: (r.cooldown.distM / 1000).toFixed(2), min: Math.max(1, Math.round(r.cooldown.elapsedMs / 60000)), kcal: r.cooldown.kcal }))) : null,
      (() => { const host = h('div', null), draw = (ids) => setChildren(host, tagPicker(ids, async (x) => { await updateWorkout(r.startedAt, { tags: x }); }, { id: 'detail-tags' })); draw(r.tags || []); return h('div', { class: 'card' }, h('h2', null, t('tagsOf')), tagSuggestCard(r, rows.filter((x) => x.startedAt !== r.startedAt), (ids) => { r.tags = ids; draw(ids); }, 'detail-tags-new'), host); })(),
      workoutShareBox(r), r.points.length >= 5 ? summaryBox(r) : null,
      weatherForm(r),
      r.splits.length ? h('h2', null, t('splits')) : null,
      h('div', { class: 'rows' }, r.splits.map((s, i) => row(t('splitKm', { n: s.km }), fmtClock(s.atMs - (i ? r.splits[i - 1].atMs : 0))))),
      h('button', { type: 'button', class: 'btn danger', onclick: async () => { if (confirm(t('confirmDelete'))) { await deleteWorkout(r.startedAt); location.hash = '#/history'; } } }, icon('trash', 20), t('deleteIt')));
  });
  return box;
}

/** Manual weather for a workout (automatic weather needs the internet and comes later). It feeds the weather widget and the filters. */
function weatherForm(r) {
  const cond = h('select', { id: 'wx-cond', 'aria-label': t('wxCond') }, [['clear', 'wxClear'], ['cloudy', 'wxCloudy'], ['rain', 'wxRain'], ['windy', 'wxWindy']].map(([v, k]) => h('option', { value: v, selected: (r.weather?.cond || 'clear') === v }, t(k))));
  const temp = h('input', { id: 'wx-temp', type: 'number', inputMode: 'numeric', min: -60, max: 60, step: 1, 'aria-label': t('wxTemp'), value: r.weather ? Math.round(r.weather.tempC) : '' });
  const msg = h('p', { class: 'note', role: 'status' });
  return h('div', { class: 'wxform' }, h('h2', null, t('wxTitle')), h('div', { class: 'wxrow' }, cond, temp, h('button', { type: 'button', class: 'btn', id: 'wx-save', onclick: async () => {
    if (temp.value === '') { msg.textContent = t('wxNeedTemp'); temp.focus(); return; }
    await updateWorkout(r.startedAt, { weather: { tempC: Number(temp.value), cond: cond.value } }); msg.textContent = t('wxSaved'); } }, t('wxSave'))), msg);
}

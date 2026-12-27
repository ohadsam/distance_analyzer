// The charts of "All workouts". Four views of the workouts the History filters let through: PROGRESS (lines over time: up to three numbers as layers, per workout / week / month / year, one line
// per tag, walk / run, time of day, weekday, weather or distance range), COMPARISON (bars per group), KILOMETRES (the average pace of km 1, 2, 3... over the workouts) and ONE WORKOUT cut up
// (every kilometre and the stretches between its interim finish points). The numbers are also given as text and tables (the pictures are decoration). Read-only: it never writes workouts.
import { h, setChildren } from '../util.js';
import { t, getLang } from '../i18n.js';
import { getJson, setJson, getNum } from '../store.js';
import { multiLine, barChart, legendSwatch } from '../charts.js';
import { METRICS, BUCKETS, SPLITS, BY, MAX_LAYERS, progressLayers, groups, change, kmProfile, kmPaces, splitTrend, breakdown } from '../trends.js';
import { loadTags } from './tags.js';
import { weatherBucket } from '../stats.js';
import { NONE } from '../tags.js';
import { fmtPace, fmtPaceUnit, fmtClock, fmtKm, bucketLabel } from '../format.js';

const VIEWS = ['progress', 'compare', 'km', 'workout'];
const MAX_PANELS = 4;
const norm = (o) => {
  o = o && typeof o === 'object' ? o : {}; const pick = (v, list, d) => (list.includes(v) ? v : d), opt = (v) => (METRICS.includes(v) ? v : '');
  return { view: pick(o.view, VIEWS, 'progress'), metric: pick(o.metric, METRICS, 'pace'), metric2: opt(o.metric2), metric3: opt(o.metric3), bucket: pick(o.bucket, BUCKETS, 'month'), split: pick(o.split, SPLITS, 'none'), by: pick(o.by, BY, 'tag'), kmSplit: pick(o.kmSplit, SPLITS, 'none') };
};
/** The chart panels the person keeps (one or more, each with its own view and choices); an older single setting becomes the first panel. */
const loadAll = () => { const a = getJson('histCharts', null); return Array.isArray(a) && a.length ? a.slice(0, MAX_PANELS).map(norm) : [norm(getJson('histChart', {}))]; };
const saveAll = (list) => setJson('histCharts', list);
const loc = () => (getLang() === 'he' ? 'he-IL' : 'en-GB');
/** The date text of a period: a year, a month and year, or a day. */
export function dateLabel(ts, bucket) {
  const d = new Date(ts);
  if (bucket === 'year') return String(d.getFullYear());
  if (bucket === 'month') return d.toLocaleDateString(loc(), { month: 'short', year: '2-digit' });
  return d.toLocaleDateString(loc(), { day: 'numeric', month: 'numeric', year: '2-digit' });
}
/** A value with its unit, for the text. */
export function fmtMetric(metric, v) {
  if (metric === 'pace') return fmtPaceUnit(v);
  if (metric === 'speed') return `${v.toFixed(1)} ${t('hcKmh')}`;
  if (metric === 'distance' || metric === 'avgDistance') return `${v.toFixed(1)} ${t('km')}`;
  if (metric === 'time') return fmtClock(v * 60000);
  if (metric === 'kcal') return `${Math.round(v)} ${t('kcalUnit')}`;
  return String(Math.round(v));
}
const axisText = (metric, v) => (metric === 'pace' ? fmtPace(v) : metric === 'speed' || metric === 'distance' || metric === 'avgDistance' ? v.toFixed(1) : String(Math.round(v)));
const signed = (metric, d) => `${d < 0 ? '−' : '+'}${metric === 'pace' ? fmtPace(Math.abs(d)) : axisText(metric, Math.abs(d))}`;
const tableOf = (id, label, head, body) => h('div', { class: 'tablewrap', tabindex: '0', role: 'region', 'aria-label': label }, h('table', { class: 'marktable', id }, h('thead', null, h('tr', null, head.map((x) => h('th', { scope: 'col' }, x)))), h('tbody', null, body.map((r) => h('tr', null, r.map((c, i) => (i === 0 ? h('th', { scope: 'row' }, c) : h('td', null, c))))))));

export function historyCharts() {
  let rows = [], tagsChosen = [], dirty = true; const wks = {}; // the workout picked in each panel's last view (kept in memory only)
  const body = h('div', { class: 'hcbody' });
  const el = h('section', { class: 'hcharts', id: 'hist-charts', 'aria-label': t('hcTitle') }, body);
  const visible = () => !el.closest('details:not([open])');
  const onToggle = (e) => { if (e.target.contains?.(el) && dirty && visible()) render(); };
  addEventListener('toggle', onToggle, true); // drawn when the folded section opens

  const sel = (i, id, key, label, options, S) => h('label', { class: 'fsel' }, h('span', { class: 'cap' }, label), h('select', { id, onchange: (e) => { const all = loadAll(); all[i] = { ...all[i], [key]: e.target.value }; saveAll(all); render(); } }, options.map(([v, l]) => h('option', { value: v, selected: S[key] === v }, l))));
  const tagName = (id) => (id === NONE ? t('tagsUntagged') : loadTags().find((x) => x.id === id)?.name || id);
  const nameOf = (key) => {
    if (key === 'all') return t('hcAll'); if (key === 'walk' || key === 'run') return t(key); if (key === NONE) return t('tagsUntagged');
    if (['morning', 'afternoon', 'evening', 'night'].includes(key)) return t(`dp_${key}`); if (['cold', 'cool', 'mild', 'hot', 'rain'].includes(key)) return bucketLabel(key);
    if (/^d[0-6]$/.test(key)) return new Date(2023, 0, 1 + Number(key[1])).toLocaleDateString(loc(), { weekday: 'long' }); if (/^b[0-3]$/.test(key)) return t(`band${key[1]}`);
    return tagName(key);
  };

  function render() {
    const focusId = document.activeElement?.id; // a changed select is rebuilt: keep the keyboard where it was
    renderNow(); if (focusId?.startsWith('hc-')) document.getElementById(focusId)?.focus();
  }
  function renderNow() {
    dirty = false; const weightKg = getNum('weight', 70, 30, 250), present = loadTags().map((x) => x.id).filter((id) => rows.some((w) => w.tags?.includes(id)));
    const tagIds = tagsChosen.length ? tagsChosen.filter((id) => id !== NONE) : present, all = loadAll();
    setChildren(body, all.map((S, i) => panel(S, i, all, tagIds, weightKg)), h('div', { class: 'hcadd' }, all.length < MAX_PANELS ? h('button', { type: 'button', class: 'btn ghost', id: 'hc-add', onclick: () => { saveAll([...all, { ...all[all.length - 1], view: all[all.length - 1].view === 'progress' ? 'compare' : 'progress' }]); render(); } }, t('hcAdd')) : h('p', { class: 'note' }, t('hcMaxPanels', { n: MAX_PANELS }))));
  }

  /** One chart panel: its own controls and its own picture. The first panel keeps the plain ids, the others get -2, -3... */
  function panel(S, i, all, tagIds, weightKg) {
    const ix = (b) => (i ? `${b}-${i + 1}` : b);
    const mOpts = METRICS.map((m) => [m, t(`m_${m}`)]), layerOpts = [['', t('hcNoLayer')], ...mOpts], splitOpts = (list) => list.map((x) => [x, t(`sp_${x}`)]), c = (id, key, label, options) => sel(i, ix(id), key, label, options, S);
    const ctl = [c('hc-view', 'view', t('hcView'), VIEWS.map((v) => [v, t(`hv_${v}`)]))];
    if (S.view === 'progress') ctl.push(c('hc-metric', 'metric', t('hcMetric'), mOpts), c('hc-metric2', 'metric2', t('hcLayer2'), layerOpts), c('hc-metric3', 'metric3', t('hcLayer3'), layerOpts), c('hc-bucket', 'bucket', t('hcGroup'), BUCKETS.map((b) => [b, t(`b_${b}`)])), c('hc-split', 'split', t('hcSplit'), splitOpts(SPLITS)));
    else if (S.view === 'compare') ctl.push(c('hc-metric', 'metric', t('hcMetric'), mOpts), c('hc-by', 'by', t('hcBy'), BY.map((b) => [b, t(`cb_${b}`)])));
    else if (S.view === 'km') ctl.push(c('hc-kmsplit', 'kmSplit', t('hcSplit'), splitOpts(SPLITS)));
    const out = h('div', { class: 'hcout' });
    if (S.view === 'progress') drawProgress(out, S, tagIds, weightKg, ix); else if (S.view === 'compare') drawCompare(out, S, tagIds, weightKg, ix); else if (S.view === 'km') drawKm(out, S, tagIds, ix); else drawWorkout(out, i, ix);
    return h('section', { class: 'hcpanel', 'data-panel': String(i + 1), 'aria-label': t('hcPanelN', { n: i + 1 }) },
      all.length > 1 ? h('div', { class: 'hcphead' }, h('b', null, t('hcPanelN', { n: i + 1 })), h('button', { type: 'button', class: 'btn ghost', id: ix('hc-remove'), onclick: () => { const rest = loadAll(); rest.splice(i, 1); saveAll(rest); for (let k = i; k < MAX_PANELS; k++) { if (wks[k + 1] === undefined) delete wks[k]; else wks[k] = wks[k + 1]; } render(); (document.getElementById('hc-add') || document.querySelector('.hcpanel select'))?.focus(); } }, t('hcRemove'))) : null,
      h('div', { class: 'filters hcctl', role: 'group', 'aria-label': `${t('hcTitle')} ${i + 1}` }, ctl), out);
  }

  /** A note when the weather cut leaves workouts out because they have no weather recorded. */
  const noWeather = (on, ix) => { const n = on ? rows.filter((w) => weatherBucket(w.weather) === 'none').length : 0; return n ? h('p', { class: 'note', id: ix('hc-noweather') }, t('hcNoWeather', { n })) : null; };

  function drawProgress(out, S, tagIds, weightKg, ix) {
    const metrics = [S.metric, S.metric2, S.metric3].filter(Boolean), layered = new Set(metrics).size > 1;
    const series = progressLayers(rows, { metrics, bucket: S.bucket, split: S.split, tagIds, weightKg });
    if (!series.length) { setChildren(out, h('p', { class: 'note', id: ix('hc-none') }, t('hcNone'))); return; }
    const label = (s) => (layered ? `${t(`m_${s.metric}`)}${S.split === 'none' ? '' : ` · ${nameOf(s.key)}`}` : nameOf(s.key));
    const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.t)))].sort((a, b) => a - b), look = new Map(series.map((s) => [s, new Map(s.points.map((p) => [p.t, p]))])), at = (s, x) => look.get(s).get(x);
    const colText = (x) => `${dateLabel(x, S.bucket)}: ${series.map((s) => { const p = at(s, x); return p ? `${series.length > 1 ? `${label(s)} ` : ''}${fmtMetric(s.metric, p.value)}${S.bucket === 'workout' ? '' : ` (${p.n})`}` : null; }).filter(Boolean).join(' · ')}`;
    const info = h('p', { class: 'note pickinfo', id: ix('hc-info'), role: 'status' }, t('hcTapHint')), mid = xs.length > 2 ? [xs[Math.floor(xs.length / 2)]] : [];
    const svg = multiLine(series.map((s) => ({ points: s.points.map((p) => ({ x: p.t, y: p.value })), invert: s.metric === 'pace' })), { layers: layered, invert: !layered && metrics[0] === 'pace', fmtY: (v) => axisText(metrics[0], v),
      xLabels: [xs[0], ...mid, xs[xs.length - 1]].filter((x, i, a) => a.indexOf(x) === i).map((x) => ({ x, text: dateLabel(x, S.bucket) })), onPick: (i) => { info.textContent = colText(xs[i]); }, labels: xs.length <= 60 ? xs.map(colText) : undefined, title: t('hcProgress') });
    const range = (s) => { const v = s.points.map((p) => p.value); return `${fmtMetric(s.metric, Math.min(...v))} – ${fmtMetric(s.metric, Math.max(...v))}`; };
    const legend = series.length > 1 ? h('div', { class: 'hclegend', id: ix('hc-legend') }, series.map((s, i) => h('span', { class: 'lg' }, legendSwatch(i), label(s), layered ? h('small', { class: 'note' }, ` (${range(s)})`) : null))) : null;
    const changes = series.map((s) => { const c = change(s.points); return c ? h('p', { class: 'hcchange', 'data-series': s.key }, series.length > 1 ? h('b', null, `${label(s)}: `) : null, t('hcChange', { from: fmtMetric(s.metric, c.from), to: fmtMetric(s.metric, c.to), delta: signed(s.metric, c.delta) }), s.metric === 'pace' && c.delta !== 0 ? ` ${t(c.delta < 0 ? 'hcFaster' : 'hcSlower')}` : '') : null; });
    const cols = xs.slice(-60), table = h('details', { class: 'fold' }, h('summary', null, t('hcNumbers')), tableOf(ix('hc-table'), t('hcNumbers'), [t('hcDate'), ...series.map(label)], cols.map((x) => [dateLabel(x, S.bucket), ...series.map((s) => { const p = at(s, x); return p ? fmtMetric(s.metric, p.value) : '–'; })])));
    setChildren(out, h('div', { class: 'hcchart', 'data-lines': String(series.length) }, svg), series.limited ? h('p', { class: 'note', id: ix('hc-limited') }, t('hcLimited', { n: series.length })) : null, noWeather(S.split === 'weather', ix), layered ? h('p', { class: 'note' }, t('hcLayerHint')) : metrics[0] === 'pace' ? h('p', { class: 'note' }, t('hcPaceHint')) : null, legend, info, changes, table);
  }

  function drawCompare(out, S, tagIds, weightKg, ix) {
    const g = groups(rows, S.by, { metric: S.metric, tagIds, weightKg });
    if (!g.length) { setChildren(out, h('p', { class: 'note', id: ix('hc-none') }, t('hcNone'))); return; }
    const full = (x) => (S.by === 'workout' ? dateLabel(x.t, 'workout') : S.by === 'year' ? dateLabel(x.t, 'year') : S.by === 'month' ? dateLabel(x.t, 'month') : S.by === 'band' ? t(`band${x.key}`) : nameOf(x.key));
    const short = (x) => (S.by === 'workout' ? new Date(x.t).toLocaleDateString(loc(), { day: 'numeric', month: 'numeric' }) : S.by === 'year' ? dateLabel(x.t, 'year') : S.by === 'month' ? new Date(x.t).toLocaleDateString(loc(), { month: 'short' }) : S.by === 'band' ? t(`bandShort${x.key}`) : nameOf(x.key).slice(0, 7));
    const line = (x) => `${full(x)}: ${fmtMetric(S.metric, x.value)}${S.by === 'workout' ? '' : ` (${t('hcN', { n: x.n })})`}`;
    const info = h('p', { class: 'note pickinfo', id: ix('hc-info'), role: 'status' }, t('hcTapHint'));
    const bars = g.map((x) => ({ v: S.metric === 'pace' ? 3600 / x.value : x.value, label: short(x) })); // a taller bar is always "more" or "faster": a pace is drawn as the speed it means
    const svg = barChart(bars, { w: 320, h: 130, onPick: (i) => { info.textContent = line(g[i]); }, labels: g.map(line), title: t('hcCompare') });
    setChildren(out, h('div', { class: 'hcchart', 'data-bars': String(g.length) }, svg), noWeather(S.by === 'weather', ix), info, h('div', { class: 'rows', id: ix('hc-rows') }, g.map((x) => h('div', { class: 'row' }, h('span', null, full(x)), h('b', null, `${fmtMetric(S.metric, x.value)}${S.by === 'workout' ? '' : ` · ${t('hcN', { n: x.n })}`}`)))));
  }

  function drawKm(out, S, tagIds, ix) {
    const series = kmProfile(rows, S.kmSplit, tagIds);
    if (!series.length) { setChildren(out, h('p', { class: 'note', id: ix('hc-none') }, t('hcNoKm'))); return; }
    const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))].sort((a, b) => a - b), look = new Map(series.map((s) => [s, new Map(s.points.map((p) => [p.x, p]))])), at = (s, x) => look.get(s).get(x);
    const colText = (x) => `${t('hcKmN', { n: x })}: ${series.map((s) => { const p = at(s, x); return p ? `${series.length > 1 ? `${nameOf(s.key)} ` : ''}${fmtPaceUnit(p.value)} (${t('hcN', { n: p.n })})` : null; }).filter(Boolean).join(' · ')}`;
    const info = h('p', { class: 'note pickinfo', id: ix('hc-info'), role: 'status' }, t('hcTapHint')), step = Math.max(1, Math.ceil(xs.length / 6));
    const svg = multiLine(series.map((s) => ({ points: s.points.map((p) => ({ x: p.x, y: p.value })), invert: true })), { invert: true, fmtY: fmtPace, xLabels: xs.filter((x, i) => i % step === 0).map((x) => ({ x, text: String(x) })), onPick: (i) => { info.textContent = colText(xs[i]); }, labels: xs.length <= 60 ? xs.map(colText) : undefined, title: t('hv_km') });
    let best = null; for (const w of rows) for (const k of kmPaces(w)) if (!best || k.sec < best.sec) best = { ...k, w };
    const tr = splitTrend(rows), legend = series.length > 1 ? h('div', { class: 'hclegend', id: ix('hc-legend') }, series.map((s, i) => h('span', { class: 'lg' }, legendSwatch(i), nameOf(s.key)))) : null;
    setChildren(out, h('div', { class: 'hcchart', 'data-lines': String(series.length) }, svg), noWeather(S.kmSplit === 'weather', ix), h('p', { class: 'note' }, t('hcPaceHint')), legend, info,
      best ? h('p', { class: 'hcchange', id: ix('hc-best') }, t('hcBestKm', { pace: fmtPaceUnit(best.sec), km: best.km, date: dateLabel(best.w.startedAt, 'workout') })) : null,
      tr.n ? h('p', { class: 'hcchange', id: ix('hc-trend') }, t('hcSplitTrend', { neg: tr.negative, n: tr.n, d: `${tr.avgDelta < 0 ? '−' : '+'}${fmtPace(Math.abs(tr.avgDelta))}` })) : null,
      h('details', { class: 'fold' }, h('summary', null, t('hcNumbers')), tableOf(ix('hc-table'), t('hcNumbers'), [t('hcKm'), ...series.map((s) => nameOf(s.key))], xs.map((x) => [String(x), ...series.map((s) => { const p = at(s, x); return p ? `${fmtPaceUnit(p.value)} · ${p.n}` : '–'; })]))));
  }

  function drawWorkout(out, pi, ix) {
    const list = [...rows].filter((w) => w.splits?.length || w.marks?.length).sort((a, b) => b.startedAt - a.startedAt).slice(0, 30);
    if (!list.length) { setChildren(out, h('p', { class: 'note', id: ix('hc-none') }, t('hcNoKm'))); return; }
    if (!list.some((w) => w.startedAt === wks[pi])) wks[pi] = list[0].startedAt;
    const w = list.find((x) => x.startedAt === wks[pi]), bd = breakdown(w);
    const pick = h('label', { class: 'fsel' }, h('span', { class: 'cap' }, t('hcPickWorkout')), h('select', { id: ix('hc-wk'), onchange: (e) => { wks[pi] = Number(e.target.value); render(); } }, list.map((x) => h('option', { value: x.startedAt, selected: x.startedAt === wks[pi] }, `${dateLabel(x.startedAt, 'workout')} · ${fmtKm(x.distanceM)}`))));
    const info = h('p', { class: 'note pickinfo', id: ix('hc-info'), role: 'status' }, bd.km.length ? t('hcTapHint') : '');
    const line = (k) => `${t('hcKmN', { n: k.km })}: ${fmtPaceUnit(k.sec)}`;
    const chart = bd.km.length ? barChart(bd.km.map((k) => ({ v: 3600 / k.sec, label: String(k.km) })), { w: 320, h: 130, onPick: (i) => { info.textContent = line(bd.km[i]); }, labels: bd.km.map(line), title: t('hv_workout') }) : null;
    const segs = bd.segments.length ? h('details', { class: 'fold', open: true }, h('summary', null, t('marksTitle')), tableOf(ix('hc-segments'), t('marksTitle'), [t('marksPoint'), t('distance'), t('pace'), t('marksKcal')], bd.segments.map((s) => [String(s.n), fmtKm(s.segM), s.segPaceSec > 0 ? fmtPaceUnit(s.segPaceSec) : '–', s.segKcal ? String(s.segKcal) : '–']))) : null;
    setChildren(out, h('div', { class: 'hcctl-wk' }, pick), chart ? h('div', { class: 'hcchart', 'data-bars': String(bd.km.length) }, chart) : null, chart ? h('p', { class: 'note' }, t('hcPaceHint')) : null, info,
      bd.km.length ? h('div', { class: 'rows', id: ix('hc-rows') }, bd.km.map((k) => h('div', { class: 'row' }, h('span', null, t('hcKmN', { n: k.km })), h('b', null, fmtPaceUnit(k.sec))))) : null, segs);
  }

  /** The workouts the History filters let through, and the tags the person chose (call on every change; drawn when the section is open). */
  function update(list, { tagIds = [] } = {}) { rows = list; tagsChosen = tagIds; dirty = true; if (el.isConnected && visible()) render(); }
  return { el, update, destroy: () => removeEventListener('toggle', onToggle, true) };
}

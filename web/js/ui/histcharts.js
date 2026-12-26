// The charts of "All workouts": progress (lines over time, by distance / pace / time / ... per workout, week, month or year, optionally one line per tag or per walk / run)
// and comparison (bars per tag, type, year, month, distance range or the latest workouts). They draw exactly the workouts the History filters let through; the numbers are
// also given as text and a table (the pictures are decoration). What it must not touch: storage of workouts (read-only) and the maths (trends.js).
import { h, setChildren } from '../util.js';
import { t, getLang } from '../i18n.js';
import { getJson, setJson, getNum } from '../store.js';
import { multiLine, barChart, legendSwatch } from '../charts.js';
import { METRICS, BUCKETS, SPLITS, BY, progress, groups, change } from '../trends.js';
import { loadTags } from './tags.js';
import { NONE } from '../tags.js';
import { fmtPace, fmtPaceUnit, fmtClock } from '../format.js';

const load = () => {
  const o = getJson('histChart', {}), pick = (v, list, d) => (list.includes(v) ? v : d);
  return { view: o.view === 'compare' ? 'compare' : 'progress', metric: pick(o.metric, METRICS, 'pace'), bucket: pick(o.bucket, BUCKETS, 'month'), split: pick(o.split, SPLITS, 'none'), by: pick(o.by, BY, 'tag') };
};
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
const axisText = (metric, v) => (metric === 'pace' ? fmtPace(v) : metric === 'speed' || metric === 'distance' || metric === 'avgDistance' ? v.toFixed(1) : metric === 'time' ? `${Math.round(v)}` : String(Math.round(v)));
const signed = (metric, d) => (metric === 'pace' ? `${d < 0 ? '−' : '+'}${fmtPace(Math.abs(d))}` : `${d < 0 ? '−' : '+'}${axisText(metric, Math.abs(d))}`);

export function historyCharts() {
  let rows = [], dirty = true;
  const body = h('div', { class: 'hcbody' });
  const el = h('section', { class: 'hcharts', id: 'hist-charts', 'aria-label': t('hcTitle') }, body);
  const visible = () => !!el.closest('details:not([open])') === false;
  const onToggle = (e) => { if (e.target.contains?.(el) && dirty && visible()) render(); };
  addEventListener('toggle', onToggle, true); // drawn when the folded section opens

  function sel(id, key, label, options, S, ctl) {
    return h('label', { class: 'fsel' }, h('span', { class: 'cap' }, label), h('select', { id, onchange: (e) => { setJson('histChart', { ...load(), [key]: e.target.value }); render(); } }, options.map(([v, l]) => h('option', { value: v, selected: S[key] === v }, l))));
  }
  const nameOf = (key) => (key === 'all' ? t('hcAll') : key === 'walk' || key === 'run' ? t(key) : key === NONE ? t('tagsUntagged') : loadTags().find((x) => x.id === key)?.name || key);

  function render() {
    dirty = false; const S = load(), weightKg = getNum('weight', 70, 30, 250), all = loadTags().map((x) => x.id), tagIds = all.filter((id) => rows.some((w) => w.tags?.includes(id)));
    const metricOpts = METRICS.map((m) => [m, t(`m_${m}`)]);
    const controls = h('div', { class: 'filters hcctl', role: 'group', 'aria-label': t('hcTitle') },
      sel('hc-view', 'view', t('hcView'), [['progress', t('hcProgress')], ['compare', t('hcCompare')]], S), sel('hc-metric', 'metric', t('hcMetric'), metricOpts, S),
      S.view === 'progress' ? [sel('hc-bucket', 'bucket', t('hcGroup'), BUCKETS.map((b) => [b, t(`b_${b}`)]), S), sel('hc-split', 'split', t('hcSplit'), SPLITS.map((s) => [s, t(`sp_${s}`)]), S)]
        : sel('hc-by', 'by', t('hcBy'), BY.map((b) => [b, t(`cb_${b}`)]), S));
    const out = h('div', { class: 'hcout' });
    setChildren(body, controls, out);
    if (S.view === 'progress') drawProgress(out, S, tagIds, weightKg); else drawCompare(out, S, tagIds, weightKg);
  }

  function drawProgress(out, S, tagIds, weightKg) {
    const series = progress(rows, { metric: S.metric, bucket: S.bucket, split: S.split, tagIds, weightKg });
    if (!series.length || series.every((s) => s.points.length < 1)) { setChildren(out, h('p', { class: 'note', id: 'hc-none' }, t('hcNone'))); return; }
    const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.t)))].sort((a, b) => a - b), at = (s, x) => s.points.find((p) => p.t === x);
    const colText = (x) => `${dateLabel(x, S.bucket)}: ${series.map((s) => { const p = at(s, x); return p ? `${series.length > 1 ? `${nameOf(s.key)} ` : ''}${fmtMetric(S.metric, p.value)}${S.bucket === 'workout' ? '' : ` (${p.n})`}` : null; }).filter(Boolean).join(' · ')}`;
    const info = h('p', { class: 'note pickinfo', id: 'hc-info', role: 'status' }, t('hcTapHint'));
    const mid = xs.length > 2 ? [xs[Math.floor(xs.length / 2)]] : [];
    const svg = multiLine(series.map((s) => ({ points: s.points.map((p) => ({ x: p.t, y: p.value })) })), { invert: S.metric === 'pace', fmtY: (v) => axisText(S.metric, v), xLabels: [xs[0], ...mid, xs[xs.length - 1]].filter((x, i, a) => a.indexOf(x) === i).map((x) => ({ x, text: dateLabel(x, S.bucket) })), onPick: (i) => { info.textContent = colText(xs[i]); }, labels: xs.map(colText), title: t('hcProgress') });
    const legend = series.length > 1 ? h('div', { class: 'hclegend', id: 'hc-legend' }, series.map((s, i) => h('span', { class: 'lg' }, legendSwatch(i), nameOf(s.key)))) : null;
    const changes = series.map((s) => { const c = change(s.points); return c ? h('p', { class: 'hcchange', 'data-series': s.key }, series.length > 1 ? h('b', null, `${nameOf(s.key)}: `) : null, t('hcChange', { from: fmtMetric(S.metric, c.from), to: fmtMetric(S.metric, c.to), delta: signed(S.metric, c.delta) }), S.metric === 'pace' && c.delta !== 0 ? ` ${t(c.delta < 0 ? 'hcFaster' : 'hcSlower')}` : '') : null; });
    const cols = xs.slice(-60), table = h('details', { class: 'fold' }, h('summary', null, t('hcNumbers')), h('div', { class: 'tablewrap', tabindex: '0', role: 'region', 'aria-label': t('hcNumbers') }, h('table', { class: 'marktable', id: 'hc-table' },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('hcDate')), series.map((s) => h('th', { scope: 'col' }, nameOf(s.key))))),
      h('tbody', null, cols.map((x) => h('tr', null, h('th', { scope: 'row' }, dateLabel(x, S.bucket)), series.map((s) => { const p = at(s, x); return h('td', null, p ? fmtMetric(S.metric, p.value) : '–'); })))))));
    setChildren(out, h('div', { class: 'hcchart', 'data-lines': String(series.length) }, svg), S.metric === 'pace' ? h('p', { class: 'note' }, t('hcPaceHint')) : null, legend, info, changes, table);
  }

  function drawCompare(out, S, tagIds, weightKg) {
    const g = groups(rows, S.by, { metric: S.metric, tagIds, weightKg });
    if (!g.length) { setChildren(out, h('p', { class: 'note', id: 'hc-none' }, t('hcNone'))); return; }
    const full = (x) => (S.by === 'workout' ? dateLabel(x.t, 'workout') : S.by === 'year' ? dateLabel(x.t, 'year') : S.by === 'month' ? dateLabel(x.t, 'month') : S.by === 'band' ? t(`band${x.key}`) : nameOf(x.key));
    const short = (x) => (S.by === 'workout' ? new Date(x.t).toLocaleDateString(loc(), { day: 'numeric', month: 'numeric' }) : S.by === 'year' ? dateLabel(x.t, 'year') : S.by === 'month' ? new Date(x.t).toLocaleDateString(loc(), { month: 'short' }) : S.by === 'band' ? t(`bandShort${x.key}`) : nameOf(x.key).slice(0, 7));
    const line = (x) => `${full(x)}: ${fmtMetric(S.metric, x.value)}${S.by === 'workout' ? '' : ` (${t('hcN', { n: x.n })})`}`;
    const info = h('p', { class: 'note pickinfo', id: 'hc-info', role: 'status' }, t('hcTapHint'));
    // a taller bar is always "more" or "faster": a pace is drawn as the speed it means
    const bars = g.map((x) => ({ v: S.metric === 'pace' ? 3600 / x.value : x.value, label: short(x) }));
    const svg = barChart(bars, { w: 320, h: 130, onPick: (i) => { info.textContent = line(g[i]); }, labels: g.map(line), title: t('hcCompare') });
    setChildren(out, h('div', { class: 'hcchart', 'data-bars': String(g.length) }, svg), info, h('div', { class: 'rows', id: 'hc-rows' }, g.map((x) => h('div', { class: 'row' }, h('span', null, full(x)), h('b', null, `${fmtMetric(S.metric, x.value)}${S.by === 'workout' ? '' : ` · ${t('hcN', { n: x.n })}`}`)))));
  }

  /** The workouts the History filters let through (call on every change; drawn when the section is open). */
  function update(list) { rows = list; dirty = true; if (el.isConnected && visible()) render(); }
  return { el, update, destroy: () => removeEventListener('toggle', onToggle, true) };
}

// Workout tags in the UI: the person's tag list (kept in prefs), a picker of chips (also creates a tag), a filter row, the compare table and the manage screen (#/tags).
// What it must not touch: the workouts themselves (the caller saves the chosen ids with the workout) and the stats maths (tags.js).
import { h, setChildren } from '../util.js';
import { t } from '../i18n.js';
import { getJson, setJson, listWorkouts, getNum, updateWorkout } from '../store.js';
import { sanitizeTags, addTag, renameTag, removeTag, tagStats, suggestTag, NONE, NAME_MAX } from '../tags.js';
import { fmtKm, fmtPaceUnit, fmtPace } from '../format.js';

export const loadTags = () => sanitizeTags(getJson('tagList', []));
export const saveTags = (list) => setJson('tagList', list);
export const tagNames = (ids) => { const all = loadTags(); return (ids || []).map((id) => all.find((x) => x.id === id)?.name).filter(Boolean); };
const toggle = (ids, id) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);

/** Chips to choose the tags of a workout (and "new tag" to add one on the spot). onChange(ids) gets every change. */
export function tagPicker(initial, onChange, { manage = true, id = 'tag-picker' } = {}) {
  let sel = [...initial]; const box = h('div', { class: 'tagpick', id }), msg = h('p', { class: 'note', role: 'status' });
  const input = h('input', { type: 'text', maxLength: NAME_MAX, placeholder: t('tagsNew'), 'aria-label': t('tagsNew'), id: `${id}-new`, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } } });
  function add() {
    const r = addTag(loadTags(), input.value); if (!r) { msg.textContent = t('tagsFull'); return; }
    saveTags(r.list); if (!sel.includes(r.tag.id)) sel = [...sel, r.tag.id]; input.value = ''; msg.textContent = ''; onChange(sel); draw();
  }
  function draw() {
    const all = loadTags(); sel = sel.filter((x) => all.some((y) => y.id === x));
    setChildren(box, h('div', { class: 'chips', role: 'group', 'aria-label': t('tagsOf') }, all.map((x) => h('button', { type: 'button', class: 'chip', 'data-tag': x.id, 'aria-pressed': String(sel.includes(x.id)), onclick: () => { sel = toggle(sel, x.id); onChange(sel); draw(); } }, x.name))),
      all.length ? null : h('p', { class: 'note' }, t('tagsNone')),
      h('div', { class: 'tagadd' }, input, h('button', { type: 'button', class: 'btn ghost', id: `${id}-add`, onclick: add }, t('tagsAdd'))), msg,
      manage ? h('a', { class: 'note', href: '#/tags' }, t('tagsManage')) : null);
  }
  draw(); return box;
}

/** A row of chips to filter by tags (any of the chosen; "No tag" for the untagged). Used by History and the dashboard; the caller keeps the chosen ids. */
export function tagFilter(selected, onChange) {
  const all = loadTags(); if (!all.length) return null;
  const chips = [...all, { id: NONE, name: t('tagsUntagged') }].map((x) => h('button', { type: 'button', class: 'chip', 'data-tag': x.id, 'aria-pressed': String(selected.includes(x.id)), onclick: () => onChange(toggle(selected.filter((y) => all.some((z) => z.id === y) || y === NONE), x.id)) }, x.name));
  return h('div', { class: 'chips tagfilter', role: 'group', 'aria-label': t('tagsFilter') }, chips);
}

/** The compare table: one column per tag (the chosen ones, or every tag that has workouts). */
export function tagCompare(rows, chosen) {
  const all = loadTags(), ids = (chosen.length ? chosen : [...all.map((x) => x.id), NONE]);
  const stats = tagStats(rows, ids, getNum('weight', 70, 30, 250)).filter((s) => s.n > 0 || chosen.length);
  if (!stats.length) return h('p', { class: 'note' }, t('tagsNoData'));
  const name = (id) => (id === NONE ? t('tagsUntagged') : all.find((x) => x.id === id)?.name || id), pace = (s) => (s > 0 ? fmtPaceUnit(s) : '–');
  const lines = [['tcN', (s) => String(s.n)], ['tcKm', (s) => fmtKm(s.distanceM)], ['tcPace', (s) => pace(s.avgPaceSec)], ['tcBest', (s) => pace(s.bestPaceSec)], ['tcAvg', (s) => s.avgKm.toFixed(1)], ['tcKcal', (s) => `${s.kcal} ${t('kcalUnit')}`]];
  return h('div', { class: 'tablewrap', tabindex: '0', role: 'region', 'aria-label': t('tagsCompare') }, h('table', { class: 'marktable tagcmp', id: 'tag-compare' }, h('caption', { class: 'sr-only' }, t('tagsCompare')),
    h('thead', null, h('tr', null, h('td'), stats.map((s) => h('th', { scope: 'col' }, name(s.id))))),
    h('tbody', null, lines.map(([k, f]) => h('tr', null, h('th', { scope: 'row' }, t(k)), stats.map((s) => h('td', null, f(s))))))));
}

/** The manage screen: add, rename and delete tags, and how many workouts use each. */
export function renderTags() {
  const box = h('section', { class: 'tagsscreen' }), list = h('div', { class: 'list' }), msg = h('p', { class: 'note', role: 'status' }); let counts = {};
  const newInput = h('input', { type: 'text', id: 'tags-new', maxLength: NAME_MAX, placeholder: t('tagsNew'), 'aria-label': t('tagsNew'), onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } } });
  function add() { const r = addTag(loadTags(), newInput.value); if (!r) { msg.textContent = t('tagsFull'); return; } saveTags(r.list); newInput.value = ''; msg.textContent = ''; draw(); }
  function draw() {
    const all = loadTags();
    setChildren(list, all.length ? all.map((x) => h('div', { class: 'card tagrow', 'data-tag': x.id },
      h('input', { type: 'text', maxLength: NAME_MAX, value: x.name, 'aria-label': t('tagsName'), onchange: (e) => { const r = renameTag(loadTags(), x.id, e.target.value); if (r) { saveTags(r); msg.textContent = ''; } else { e.target.value = x.name; msg.textContent = t('tagsTaken'); } } }),
      h('small', { class: 'note' }, t('tagsUsed', { n: counts[x.id] || 0 })),
      h('button', { type: 'button', class: 'btn ghost danger', onclick: () => { if (confirm(t('tagsDeleteAsk', { name: x.name }))) { saveTags(removeTag(loadTags(), x.id)); draw(); } } }, t('tagsDelete')))) : h('p', { class: 'note' }, t('tagsNone')));
  }
  setChildren(box, h('h1', null, t('tagsTitle')), h('p', { class: 'note' }, t('tagsHint')), h('div', { class: 'tagadd' }, newInput, h('button', { type: 'button', class: 'btn', id: 'tags-add', onclick: add }, t('tagsAdd'))), msg, list);
  draw(); listWorkouts({ points: false }).then((rows) => { if (box.alive === false) return; counts = {}; for (const r of rows) for (const id of r.tags || []) counts[id] = (counts[id] || 0) + 1; draw(); });
  box.cleanup = () => { box.alive = false; }; return box;
}

/** The tags the person looks at now (the dashboard's tag filter, shared with Recommendations): [] = everything. */
export const activeTags = () => { const f = getJson('dashF', {}); return Array.isArray(f.tags) ? f.tags.filter((x) => typeof x === 'string' && /^(t[a-z0-9]{2,10}|_none)$/.test(x)).slice(0, 30) : []; };
export const setActiveTags = (ids) => setJson('dashF', { ...getJson('dashF', {}), tags: ids });

const SKIP_MAX = 200;
/**
 * A card for a saved workout: "this looks like your <tag> workouts - tag it?" or "this was different from your usual - a different kind of workout?".
 * `rec` is the saved record, `past` the other workouts; `onTagged(ids)` gets the new tag ids after "Tag it". Null when there is nothing to suggest (or it was dismissed).
 */
export function tagSuggestCard(rec, past, onTagged, focusId) {
  const skipped = getJson('tagSkip', []); if (!Array.isArray(skipped) || skipped.includes(rec.startedAt)) return null;
  const tags = loadTags(), s = suggestTag(rec, past, tags); if (!s) return null;
  const kind = t(rec.kind === 'run' ? 'tagKindRun' : 'tagKindWalk'), card = h('div', { class: 'card tagsuggest', id: 'tag-suggest', role: 'status', 'data-type': s.type });
  const dismiss = () => { setJson('tagSkip', [...skipped, rec.startedAt].slice(-SKIP_MAX)); card.remove(); };
  if (s.type === 'fits') {
    const ids = [...(rec.tags || []), s.tag.id];
    setChildren(card, h('p', null, t('tagFits', { kind, name: s.tag.name })), h('div', { class: 'controls' },
      h('button', { type: 'button', class: 'btn', id: 'tag-fit-yes', onclick: async () => { const r = await updateWorkout(rec.startedAt, { tags: ids }); card.remove(); onTagged(r?.tags || ids); } }, t('tagFitsYes', { name: s.tag.name })),
      h('button', { type: 'button', class: 'btn ghost', id: 'tag-not-now', onclick: dismiss }, t('tagNotNow'))));
  } else {
    const why = [s.byPace ? t(s.faster ? 'tagWhyFaster' : 'tagWhySlower', { pace: fmtPace(s.pace), usual: fmtPace(s.usualPace) }) : '', s.byDist ? t(s.longer ? 'tagWhyLonger' : 'tagWhyShorter') : ''].filter(Boolean).join(', ');
    setChildren(card, h('p', null, t('tagDiffers', { kind, why })), h('div', { class: 'controls' },
      h('button', { type: 'button', class: 'btn', id: 'tag-diff-yes', onclick: () => { card.remove(); document.getElementById(focusId)?.focus(); } }, t('tagChoose')),
      h('button', { type: 'button', class: 'btn ghost', id: 'tag-not-now', onclick: dismiss }, t('tagNotNow'))));
  }
  return card;
}

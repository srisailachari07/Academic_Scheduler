import { api } from '../api.js';
import { esc, delegate, toast, busy, confirmBox, uid, fresh } from '../ui.js';
import { S, DAY_KEYS, DAY_NAMES } from '../state.js';

let selectedId = null;
let draft = null;

const clone = o => JSON.parse(JSON.stringify(o));
const toMin = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
const fromMin = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function render(host) {
  const el = fresh(host);
  const list = S.data.institutions;
  if (S.focusTiming) { selectedId = S.focusTiming; S.focusTiming = null; draft = null; }
  if (!selectedId || !list.some(i => i.id === selectedId)) { selectedId = list[0] ? list[0].id : null; draft = null; }
  if (!draft || draft.id !== selectedId) draft = selectedId ? clone(list.find(i => i.id === selectedId)) : null;

  el.innerHTML = `
  <div class="page-head"><div><h1>Class Timings</h1><p>Reusable day patterns: periods, breaks and working days. Each semester picks one (e.g. “8-period day”, “Saturday half day”).</p></div>
    <button class="btn primary" data-action="new">+ Add timing</button></div>
  <div style="display:grid;grid-template-columns:240px minmax(0,1fr);gap:16px;align-items:start">
    <div class="card tight"><ul class="list-compact">${list.map(i => `<li><a href="#" data-action="pick" data-id="${i.id}" style="font-weight:${i.id === selectedId ? 700 : 500};text-decoration:none">${esc(i.name)}</a>
      <div class="small muted">${i.slots.filter(x => x.kind === 'class').length} periods · ${i.days.filter(d => d.mode === 'working').map(d => d.key).join(', ')}</div>
      <div class="small" style="color:var(--primary-2)">${usedBy(i.id) || '<span class="muted">not used yet</span>'}</div></li>`).join('')}</ul></div>
    <div id="editor"></div>
  </div>`;
  renderEditor(el.querySelector('#editor'));

  delegate(el, 'click', {
    pick: (e, a) => { selectedId = a.dataset.id; draft = null; render(host); },
    new: () => {
      const base = clone(list[0] || {});
      draft = { ...base, id: uid('col'), name: 'New timing' };
      selectedId = draft.id;
      S.data.institutions.push(clone(draft));
      render(host);
      toast('Edit the timing and press Save.');
    },
    addClass: () => addSlot('class', el),
    addBreak: () => addSlot('break', el),
    up: (e, b) => { move(+b.dataset.i, -1); renderEditor(el.querySelector('#editor')); },
    down: (e, b) => { move(+b.dataset.i, 1); renderEditor(el.querySelector('#editor')); },
    rm: (e, b) => { draft.slots.splice(+b.dataset.i, 1); renderEditor(el.querySelector('#editor')); },
    save: (e, b) => busy(b, async () => {
      const r = await api.put(`/api/institutions/${draft.id}`, draft);
      const i = S.data.institutions.findIndex(x => x.id === draft.id);
      if (i >= 0) S.data.institutions[i] = r.institution; else S.data.institutions.push(r.institution);
      draft = clone(r.institution);
      toast('Timing saved', 'success');
      render(host);
    }),
    del: async (e, b) => {
      if (!await confirmBox('Delete this timing?', `"${esc(draft.name)}" will be removed.`, { okText: 'Delete', danger: true })) return;
      busy(b, async () => {
        const saved = !!(await api.get('/api/bootstrap')).institutions.find(x => x.id === draft.id);
        if (saved) await api.del(`/api/institutions/${draft.id}`);
        S.data.institutions = S.data.institutions.filter(x => x.id !== draft.id);
        selectedId = null; draft = null;
        render(host);
      });
    },
  });
  el.addEventListener('input', e => onField(e, el));
  el.addEventListener('change', e => onField(e, el, true));
}

function usedBy(id) {
  return S.data.semesters.filter(s => s.institutionId === id).map(s => esc(s.universityName ? `${s.universityName} · ${s.name}` : s.name)).join('<br>');
}

function onField(e, el, isChange) {
  const t = e.target;
  if (!draft || !t.dataset.f) return;
  const f = t.dataset.f;
  if (f === 'name') draft.name = t.value;
  else if (f.startsWith('slot.')) {
    const s = draft.slots[+t.dataset.i];
    const key = f.slice(5);
    s[key] = t.type === 'checkbox' ? t.checked : t.value;
    if (key === 'kind' && isChange) { if (s.kind === 'break' && s.rest === undefined) s.rest = false; renderEditor(el.querySelector('#editor')); return; }
  } else if (f.startsWith('day.')) {
    const d = draft.days.find(x => x.key === t.dataset.k);
    const key = f.slice(4);
    if (key === 'classLimit') { const n = parseInt(t.value, 10); if (n > 0) d.classLimit = n; else delete d.classLimit; } else d[key] = t.value;
  }
  if (isChange || f.startsWith('slot.')) {
    const tl = el.querySelector('#timeline');
    if (tl) tl.innerHTML = timeline();
  }
}

function addSlot(kind, el) {
  const last = draft.slots[draft.slots.length - 1];
  const start = last && toMin(last.end) != null ? toMin(last.end) : 9 * 60;
  const dur = kind === 'class' ? 50 : 10;
  const n = draft.slots.filter(s => s.kind === kind).length + 1;
  let id = kind === 'class' ? `P${n}` : `B${n}`;
  while (draft.slots.some(s => s.id === id)) id += 'x';
  draft.slots.push({ id, kind, label: kind === 'class' ? id : 'Break', start: fromMin(start), end: fromMin(start + dur), ...(kind === 'break' ? { rest: false } : {}) });
  renderEditor(el.querySelector('#editor'));
}

function move(i, d) {
  const j = i + d;
  if (j < 0 || j >= draft.slots.length) return;
  [draft.slots[i], draft.slots[j]] = [draft.slots[j], draft.slots[i]];
}

function timeline() {
  const mins = draft.slots.map(s => [toMin(s.start), toMin(s.end)]).filter(([a, b]) => a != null && b != null && b > a);
  if (!mins.length) return '';
  const total = mins.reduce((a, [x, y]) => a + (y - x), 0);
  return draft.slots.filter(s => toMin(s.start) != null && toMin(s.end) > toMin(s.start)).map(s => `<div class="${s.kind === 'break' ? 'b' : ''}" style="flex:${toMin(s.end) - toMin(s.start)}" title="${esc(s.label)} ${esc(s.start)}–${esc(s.end)}">${esc(s.label)}</div>`).join('') + `<span hidden>${total}</span>`;
}

function renderEditor(box) {
  if (!draft) { box.innerHTML = '<div class="card empty">Add a timing to begin.</div>'; return; }
  const nClass = draft.slots.filter(s => s.kind === 'class').length;
  box.innerHTML = `<div class="card">
    <div class="row between"><label class="f grow">Timing name<input data-f="name" value="${esc(draft.name)}"></label></div>
    <h2 style="margin-top:18px">Periods and breaks <span class="muted small">(${nClass} teaching periods a day)</span></h2>
    <div class="timeline" id="timeline">${timeline()}</div>
    <div style="margin-top:10px">
      <div class="slot-row small muted" style="border:0"><span>Type</span><span>Name</span><span>Start</span><span>End</span><span>For breaks</span><span></span></div>
      ${draft.slots.map((s, i) => `<div class="slot-row ${s.kind === 'break' ? 'brk' : ''}">
        <select data-f="slot.kind" data-i="${i}"><option value="class" ${s.kind === 'class' ? 'selected' : ''}>Period</option><option value="break" ${s.kind === 'break' ? 'selected' : ''}>Break</option></select>
        <input data-f="slot.label" data-i="${i}" value="${esc(s.label)}" placeholder="${s.kind === 'class' ? 'P1' : 'Lunch'}">
        <input type="time" data-f="slot.start" data-i="${i}" value="${esc(s.start)}">
        <input type="time" data-f="slot.end" data-i="${i}" value="${esc(s.end)}">
        <span>${s.kind === 'break' ? `<label class="row small" title="If ticked, this break resets the 'back-to-back periods' count for instructors (e.g. lunch)."><input type="checkbox" data-f="slot.rest" data-i="${i}" ${s.rest ? 'checked' : ''}> counts as rest</label>` : ''}</span>
        <span class="row" style="gap:2px"><button class="btn ghost sm" data-action="up" data-i="${i}" title="Move up">↑</button><button class="btn ghost sm" data-action="down" data-i="${i}" title="Move down">↓</button><button class="btn ghost sm" data-action="rm" data-i="${i}" title="Remove">✕</button></span>
      </div>`).join('')}
    </div>
    <div class="row" style="margin-top:10px"><button class="btn sm" data-action="addClass">+ Period</button><button class="btn sm" data-action="addBreak">+ Break</button></div>
    <p class="small muted">Practice blocks longer than one period never cross a break. Short breaks that are not "rest" still count as back-to-back teaching.</p>

    <h2 style="margin-top:18px">Days</h2>
    <div class="day-grid">${DAY_KEYS.map(k => {
      const d = draft.days.find(x => x.key === k) || { key: k, mode: 'off' };
      return `<div class="day-card"><b>${DAY_NAMES[k]}</b>
        <select data-f="day.mode" data-k="${k}">
          <option value="working" ${d.mode === 'working' ? 'selected' : ''}>Working day</option>
          <option value="makeup" ${d.mode === 'makeup' ? 'selected' : ''}>Make-up day only</option>
          <option value="off" ${d.mode === 'off' ? 'selected' : ''}>Off</option>
        </select>
        <label class="small muted" style="display:block;margin-top:6px">Periods (half day)<input type="number" min="0" max="${nClass}" data-f="day.classLimit" data-k="${k}" value="${d.classLimit || ''}" placeholder="all"></label></div>`;
    }).join('')}</div>
    <p class="small muted">"Make-up day only" days (e.g. Saturday) are offered when a holiday leaves sessions unscheduled.</p>
    ${S.data.semesters.some(s => s.institutionId === draft.id && Object.keys(s.weeks || {}).length) ? '<div class="alert warn" style="margin-top:14px">Weeks already generated keep the timing they were made with. Regenerate them after changing this timing.</div>' : ''}
    <div class="row between" style="margin-top:16px"><button class="btn danger" data-action="del">Delete</button><button class="btn primary" data-action="save">Save timing</button></div>
  </div>`;
}

import { api } from '../api.js';
import { esc, delegate, toast, busy, confirmBox, uid, fresh, fmtDate, modal } from '../ui.js';
import { S, sem, putSemester, mondayOf, classPeriods, CAL_TYPES } from '../state.js';

let draft = null;
const clone = o => JSON.parse(JSON.stringify(o));

export function weeksBetween(start, end) {
  if (!start || !end || end < start) return null;
  return Math.floor((Date.parse(end) - Date.parse(mondayOf(start))) / (7 * 864e5)) + 1;
}

export function render(host, ctx) {
  const el = fresh(host);
  const active = sem();
  if (!draft || (active && draft.id !== active.id && !draft._new)) draft = active ? clone(active) : null;
  if (draft && !draft.calendar) draft.calendar = [];

  el.innerHTML = `
  <div class="page-head"><div><h1>Semesters & Sections</h1><p>University, dates, sections and the academic calendar (holidays, internal exams, events, hackathons).</p></div>
    <button class="btn primary" data-action="new">+ New semester</button></div>
  ${draft ? editor(draft) : '<div class="card empty">No semester yet. Click “New semester”.</div>'}`;

  const rerender = () => render(host, ctx);
  delegate(el, 'click', {
    new: () => {
      draft = { _new: true, id: uid('sem'), name: '', universityName: '', institutionId: S.data.institutions[0]?.id, startDate: '', endDate: '', weeksCount: 16, sections: [{ id: uid('sec'), name: 'Section-1' }], subjects: [], fixedEvents: [], calendar: [], rules: {}, weeks: {} };
      rerender();
    },
    addSec: () => {
      const inp = el.querySelector('[data-f=newsec]');
      const name = inp.value.trim() || `Section-${draft.sections.length + 1}`;
      if (draft.sections.some(s => s.name.toLowerCase() === name.toLowerCase())) return toast('That section already exists.', 'error');
      draft.sections.push({ id: uid('sec'), name });
      rerender();
    },
    rmSec: async (e, b) => {
      const sec = draft.sections[+b.dataset.i];
      const weeks = Object.keys(draft.weeks || {}).length;
      if (weeks && !await confirmBox('Remove section?', `${esc(sec.name)} has timetables in ${weeks} week(s). Regenerate those weeks after this.`, { okText: 'Remove', danger: true })) return;
      draft.sections.splice(+b.dataset.i, 1);
      rerender();
    },
    addCal: () => calendarModal(draft, null, rerender),
    newTiming: (e, b) => busy(b, async () => {
      const base = S.data.institutions.find(i => i.id === draft.institutionId) || S.data.institutions[0];
      const copy = JSON.parse(JSON.stringify(base));
      copy.id = uid('col');
      copy.name = `${(draft.universityName || '').trim() || 'New university'} timing`;
      const r = await api.put(`/api/institutions/${copy.id}`, copy);
      S.data.institutions.push(r.institution);
      draft.institutionId = r.institution.id;
      rerender();
      toast(`Created “${r.institution.name}” (a copy of ${base.name}). Save the semester, then edit its periods.`, 'success');
    }),
    editTiming: async () => {
      if (draft._new || JSON.stringify({ ...draft, weeks: 0, weekState: 0 }) !== JSON.stringify({ ...sem(), weeks: 0, weekState: 0 })) {
        if (!await confirmBox('Leave without saving?', 'You have unsaved changes on this semester. Save first if you want to keep them.', { okText: 'Leave anyway' })) return;
      }
      S.focusTiming = draft.institutionId;
      draft = null;
      ctx.go('timings');
    },
    editCal: (e, b) => calendarModal(draft, +b.dataset.i, rerender),
    save: (e, b) => busy(b, async () => {
      if (!draft.name.trim()) throw new Error('Give the semester a name, e.g. Y1-S2-2026.');
      const body = clone(draft);
      delete body._new; delete body.weeks; delete body.weekState;
      const r = await api.put(`/api/semesters/${draft.id}`, body);
      putSemester(r.semester);
      if (draft._new || !S.data.settings.activeSemesterId) {
        const s2 = await api.put('/api/settings', { activeSemesterId: r.semester.id });
        S.data.settings = s2.settings;
      }
      draft = clone(sem());
      toast('Semester saved', 'success');
      ctx.refreshShell();
    }),
    del: async (e, b) => {
      if (!await confirmBox('Delete semester?', `“${esc(draft.name)}” and all its weekly timetables will be deleted. This cannot be undone.`, { okText: 'Delete semester', danger: true })) return;
      busy(b, async () => {
        if (!draft._new) await api.del(`/api/semesters/${draft.id}`);
        S.data.semesters = S.data.semesters.filter(x => x.id !== draft.id);
        if (S.data.settings.activeSemesterId === draft.id) S.data.settings.activeSemesterId = S.data.semesters[0]?.id || null;
        draft = null;
        ctx.refreshShell();
      });
    },
    cancel: () => { draft = null; rerender(); },
  });
  el.addEventListener('input', e => {
    const t = e.target, f = t.dataset.f;
    if (!draft || !f) return;
    if (['name', 'universityName', 'institutionId'].includes(f)) draft[f] = t.value;
    if (f === 'secname') draft.sections[+t.dataset.i].name = t.value;
    if (f === 'weeksCount') draft.weeksCount = parseInt(t.value, 10) || 1;
  });
  el.addEventListener('change', e => {
    const sid = e.target.dataset.sectiming;
    if (!sid || !draft) return;
    draft.sectionTimings = { ...(draft.sectionTimings || {}) };
    if (e.target.value) draft.sectionTimings[sid] = e.target.value; else delete draft.sectionTimings[sid];
  });
  el.addEventListener('change', e => {
    const f = e.target.dataset.f;
    if (f === 'startDate' || f === 'endDate') {
      draft[f] = e.target.value;
      const w = weeksBetween(draft.startDate, draft.endDate);
      if (w) draft.weeksCount = w;
      rerender();
    }
  });
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.dataset.f === 'newsec') { e.preventDefault(); el.querySelector('[data-action=addSec]').click(); }
  });
}

function calLabel(s, e) {
  const t = CAL_TYPES[e.type] || CAL_TYPES.other;
  const secs = e.sectionIds.length ? e.sectionIds.map(id => (s.sections.find(x => x.id === id) || {}).name).filter(Boolean).join(', ') : 'All sections';
  const pers = e.periodIds.length ? e.periodIds.join(', ') : 'Whole day';
  const dates = e.to && e.to !== e.from ? `${fmtDate(e.from)} – ${fmtDate(e.to)}` : fmtDate(e.from);
  return { t, secs, pers, dates };
}

function editor(s) {
  const autoWeeks = weeksBetween(s.startDate, s.endDate);
  const wd = s.startDate ? new Date(s.startDate + 'T00:00:00') : null;
  return `<div class="card">
    ${s._new ? '<div class="alert info" style="margin-bottom:14px">New semester — fill in the details and press Save.</div>' : ''}
    <div class="grid2">
      <label class="f">Semester name<input data-f="name" value="${esc(s.name)}" placeholder="e.g. Y1-S2-2026"></label>
      <label class="f">University / college name<input data-f="universityName" value="${esc(s.universityName || '')}" placeholder="Type the university name"></label>
      <label class="f">Class timing (periods, breaks, working days)<select data-f="institutionId">${S.data.institutions.map(i => `<option value="${i.id}" ${i.id === s.institutionId ? 'selected' : ''}>${esc(i.name)} — ${i.slots.filter(x => x.kind === 'class').length} periods, ${esc((i.slots.find(x => x.kind === 'class') || {}).start || '')}–${esc(([...i.slots].reverse().find(x => x.kind === 'class') || {}).end || '')}</option>`).join('')}</select></label>
      <div class="row" style="align-self:end;gap:8px">
        <button class="btn sm" data-action="newTiming">+ New timing for this university</button>
        <button class="btn sm ghost" data-action="editTiming">Edit selected timing ›</button>
      </div>
      <label class="f">Start date<input type="date" data-f="startDate" value="${esc(s.startDate)}">${wd && wd.getDay() !== 1 ? '<span class="small muted">Week 1 starts on the Monday of this week.</span>' : ''}</label>
      <label class="f">End date<input type="date" data-f="endDate" value="${esc(s.endDate)}"></label>
    </div>
    <div class="row" style="margin-top:10px">
      ${autoWeeks ? `<span class="chip info" style="font-size:13px">${autoWeeks} weeks</span><span class="small muted">calculated from the start and end dates</span>`
        : `<label class="f">Number of weeks<input type="number" class="num" min="1" max="60" data-f="weeksCount" value="${s.weeksCount}"></label><span class="small muted">Add an end date and this is calculated for you.</span>`}
    </div>

    <h2 style="margin-top:22px">Sections</h2>
    <div class="row">${s.sections.map((sec, i) => `<span class="row" style="gap:4px;border:1px solid var(--line);border-radius:8px;padding:4px 6px">
      <input data-f="secname" data-i="${i}" value="${esc(sec.name)}" style="width:130px;border:0;padding:3px">
      <button class="btn ghost sm" data-action="rmSec" data-i="${i}" title="Remove">✕</button></span>`).join('')}
      <span class="row" style="gap:4px"><input data-f="newsec" placeholder="New section name" style="width:160px"><button class="btn sm" data-action="addSec">+ Add</button></span></div>

    <h3 style="margin-top:16px">Timing for each section <span class="muted small">(only if some sections have different break or lunch times)</span></h3>
    <table class="t" style="max-width:640px">${s.sections.map(sec => {
      const cur = (s.sectionTimings || {})[sec.id] || '';
      return `<tr><td style="width:140px">${esc(sec.name)}</td><td><select data-sectiming="${sec.id}">
        <option value="">Same as semester${S.data.institutions.find(i => i.id === s.institutionId) ? ' (' + esc(S.data.institutions.find(i => i.id === s.institutionId).name) + ')' : ''}</option>
        ${S.data.institutions.filter(i => i.id !== s.institutionId).map(i => `<option value="${i.id}" ${i.id === cur ? 'selected' : ''}>${esc(i.name)}</option>`).join('')}
      </select></td></tr>`;
    }).join('')}</table>
    <p class="small muted">Example: Sections 1–3 have the short break after P1 and lunch 12:40–1:40, Sections 4–6 after P2 and lunch 1:30–2:30. Make two timings in <a href="#/timings">Class Timings</a> (use the same period names, e.g. P1–P7) and pick one per section here. Instructors are checked by real clock time, so nobody is booked in two sections at overlapping times.</p>

    <div class="row between" style="margin-top:22px"><h2 style="margin:0">Academic calendar</h2><button class="btn sm primary" data-action="addCal">+ Add holiday / exam / event</button></div>
    <p class="small muted">Days or periods with no regular classes. Whole-day holidays are ticked for you when you generate a week; exams, events and hackathons block exactly the periods and sections you choose. Sessions that no longer fit move to the next week.</p>
    <table class="t"><thead><tr><th style="width:150px">Date</th><th>What</th><th>Sections</th><th>Periods</th></tr></thead><tbody>
      ${s.calendar.map((e, i) => { const l = calLabel(s, e); return `<tr class="click" data-action="editCal" data-i="${i}">
        <td>${esc(l.dates)}</td><td><span class="chip" style="background:${l.t.color};color:#111">${esc(l.t.label)}</span> ${esc(e.name)}</td><td>${esc(l.secs)}</td><td>${esc(l.pers)}</td></tr>`; }).join('') || '<tr><td colspan="4" class="muted">Nothing added yet.</td></tr>'}
    </tbody></table>

    <div class="row between" style="margin-top:22px">
      <button class="btn danger" data-action="del">Delete semester</button>
      <span class="row">${s._new ? '<button class="btn" data-action="cancel">Cancel</button>' : ''}<button class="btn primary" data-action="save">Save semester</button></span>
    </div>
  </div>`;
}

function calendarModal(s, idx, done) {
  const isNew = idx === null;
  const e = isNew ? { id: uid('cal'), type: 'holiday', name: '', from: '', to: '', sectionIds: [], periodIds: [] } : clone(s.calendar[idx]);
  const inst = S.data.institutions.find(i => i.id === s.institutionId) || S.data.institutions[0];
  const periods = classPeriods(inst);
  const m = modal({
    title: isNew ? 'Add to academic calendar' : 'Edit calendar entry',
    body: `<div class="stack">
      <div><div class="small muted" style="margin-bottom:6px">Type</div><div class="row">${Object.entries(CAL_TYPES).map(([k, t]) => `<label class="row small" style="border:1px solid var(--line);border-radius:8px;padding:6px 10px;background:${t.color}"><input type="radio" name="ctype" value="${k}" ${e.type === k ? 'checked' : ''}> ${t.label}</label>`).join('')}</div></div>
      <label class="f">Name<input id="cname" value="${esc(e.name)}" placeholder="e.g. Diwali, Internal exam 1, Annual day, Smart India Hackathon"></label>
      <div class="row"><label class="f">From<input type="date" id="cfrom" value="${esc(e.from)}"></label><label class="f">To (for several days)<input type="date" id="cto" value="${esc(e.to && e.to !== e.from ? e.to : '')}"></label></div>
      <div><div class="small muted" style="margin-bottom:6px">Sections</div>
        <label class="row small"><input type="checkbox" id="allsec" ${!e.sectionIds.length ? 'checked' : ''}> All sections</label>
        <div class="row" style="margin-top:6px">${s.sections.map(x => `<label class="row small"><input type="checkbox" data-sec="${x.id}" ${e.sectionIds.includes(x.id) ? 'checked' : ''}> ${esc(x.name)}</label>`).join('')}</div></div>
      <div><div class="small muted" style="margin-bottom:6px">Periods</div>
        <label class="row small"><input type="checkbox" id="allper" ${!e.periodIds.length ? 'checked' : ''}> Whole day</label>
        <div class="row" style="margin-top:6px">${periods.map(p => `<label class="row small" title="${esc(p.start)}–${esc(p.end)}"><input type="checkbox" data-per="${p.id}" ${e.periodIds.includes(p.id) ? 'checked' : ''}> ${esc(p.label)}</label>`).join('')}</div></div>
    </div>`,
    foot: `${isNew ? '' : '<button class="btn danger" data-action="del" style="margin-right:auto">Remove</button>'}<button class="btn" data-action="__close">Cancel</button><button class="btn primary" data-action="ok">${isNew ? 'Add' : 'Update'}</button>`,
    actions: {
      ok: () => {
        const v = {
          ...e,
          type: (m.el.querySelector('[name=ctype]:checked') || {}).value || 'other',
          name: m.el.querySelector('#cname').value.trim(),
          from: m.el.querySelector('#cfrom').value,
          to: m.el.querySelector('#cto').value || m.el.querySelector('#cfrom').value,
          sectionIds: m.el.querySelector('#allsec').checked ? [] : [...m.el.querySelectorAll('[data-sec]')].filter(c => c.checked).map(c => c.dataset.sec),
          periodIds: m.el.querySelector('#allper').checked ? [] : [...m.el.querySelectorAll('[data-per]')].filter(c => c.checked).map(c => c.dataset.per),
        };
        if (!v.from) return toast('Pick a date.', 'error');
        if (v.to < v.from) return toast('“To” is before “From”.', 'error');
        if (!m.el.querySelector('#allsec').checked && !v.sectionIds.length) return toast('Pick sections, or tick “All sections”.', 'error');
        if (!m.el.querySelector('#allper').checked && !v.periodIds.length) return toast('Pick periods, or tick “Whole day”.', 'error');
        if (isNew) s.calendar.push(v); else s.calendar[idx] = v;
        s.calendar.sort((a, b) => a.from.localeCompare(b.from));
        m.close(); done();
        toast('Added — press “Save semester” to keep it.');
      },
      del: () => { s.calendar.splice(idx, 1); m.close(); done(); toast('Removed — press “Save semester” to keep it.'); },
    },
  });
  m.el.addEventListener('change', ev => {
    const t = ev.target;
    if (t.id === 'allsec' && t.checked) m.el.querySelectorAll('[data-sec]').forEach(c => { c.checked = false; });
    if (t.dataset.sec && t.checked) m.el.querySelector('#allsec').checked = false;
    if (t.id === 'allper' && t.checked) m.el.querySelectorAll('[data-per]').forEach(c => { c.checked = false; });
    if (t.dataset.per && t.checked) m.el.querySelector('#allper').checked = false;
  });
}

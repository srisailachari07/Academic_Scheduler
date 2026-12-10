import { api } from '../api.js';
import { esc, delegate, toast, busy, confirmBox, uid, fresh, modal, fmtDate } from '../ui.js';
import { S, sem, addDays } from '../state.js';
import { openImport } from './importer.js';

export function loadByInstructor(s) {
  const load = {};
  if (!s) return load;
  const add = (id, n, subj, kind) => {
    if (!id || !n) return;
    load[id] = load[id] || { periods: 0, lec: 0, prac: 0, subjects: new Set() };
    load[id].periods += n; load[id][kind] += n; load[id].subjects.add(subj);
  };
  for (const sub of s.subjects) {
    for (const sec of s.sections) {
      const ov = (sub.overrides || {})[sec.id] || {};
      add(ov.lectureInstructorId || sub.lectureInstructorId, sub.lecturesPerWeek, sub.code, 'lec');
      add(ov.practiceInstructorId || sub.practiceInstructorId || ov.lectureInstructorId || sub.lectureInstructorId, sub.practicePerWeek, sub.code, 'prac');
    }
  }
  return load;
}

export function render(host, ctx) {
  const el = fresh(host);
  const s = sem();
  const load = loadByInstructor(s);
  const today = new Date().toISOString().slice(0, 10);
  const list = [...S.data.instructors].sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === 'mentor' ? 1 : -1));
  el.innerHTML = `
  <div class="page-head"><div><h1>Instructors & Mentors</h1><p>Contact details (each person gets their weekly schedule by email) and leave days.</p></div>
    <div class="row"><button class="btn" data-action="import">Import from Excel</button><button class="btn primary" data-action="add">+ Add person</button></div></div>
  <div class="card" style="padding:0">
    <table class="t"><thead><tr><th>Name</th><th>Role</th><th>Email</th><th>Phone</th><th>Weekly load${s ? ` (${esc(s.name)})` : ''}</th><th>Upcoming leave</th></tr></thead><tbody>
    ${list.map(t => {
      const l = load[t.id];
      const up = (t.leaves || []).filter(d => d >= today);
      return `<tr class="click" data-action="edit" data-id="${t.id}">
        <td><b>${esc(t.name)}</b></td>
        <td><span class="chip ${t.role === 'mentor' ? 'warn' : 'info'}">${t.role === 'mentor' ? 'Mentor' : 'Instructor'}</span></td>
        <td>${esc(t.email) || '<span class="chip warn">missing</span>'}</td><td>${esc(t.phone) || '<span class="muted">—</span>'}</td>
        <td>${l ? `${l.periods} periods <span class="muted small">(${l.lec} lecture, ${l.prac} practice · ${esc([...l.subjects].join(', '))})</span>` : '<span class="muted">not assigned</span>'}</td>
        <td>${up.length ? up.slice(0, 3).map(d => `<span class="chip warn">${esc(fmtDate(d))}</span>`).join(' ') + (up.length > 3 ? ` +${up.length - 3}` : '') : '<span class="muted">—</span>'}</td></tr>`;
    }).join('') || '<tr><td colspan="6" class="empty">No instructors yet.</td></tr>'}
    </tbody></table>
  </div>
  <p class="small muted">Mentors are people who take practice sessions only. Choose who teaches what on the Subjects page.</p>`;

  delegate(el, 'click', {
    add: () => editModal({ id: uid('ins'), name: '', role: 'instructor', email: '', phone: '', unavailable: [], leaves: [], _new: true }, () => render(host, ctx)),
    edit: (e, tr) => editModal(JSON.parse(JSON.stringify(S.data.instructors.find(t => t.id === tr.dataset.id))), () => render(host, ctx)),
    import: () => openImport(() => render(host, ctx)),
  });
}

function editModal(t, done) {
  t.leaves = t.leaves || [];
  const leaves = () => t.leaves.length
    ? t.leaves.map((d, i) => `<span class="chip warn">${esc(fmtDate(d))} <a href="#" data-action="rmLeave" data-i="${i}" style="color:inherit;text-decoration:none">✕</a></span>`).join(' ')
    : '<span class="muted small">No leave days.</span>';

  const m = modal({
    title: t._new ? 'Add instructor or mentor' : t.name,
    body: `<div class="stack" id="form">
        <label class="f">Name<input name="name" value="${esc(t.name)}" placeholder="FULL NAME"></label>
        <div><div class="small muted" style="margin-bottom:6px">Role</div>
          <div class="seg"><button type="button" class="${t.role !== 'mentor' ? 'on' : ''}" data-action="role" data-v="instructor">Instructor</button><button type="button" class="${t.role === 'mentor' ? 'on' : ''}" data-action="role" data-v="mentor">Mentor (practice only)</button></div></div>
        <div class="grid2" style="gap:12px">
          <label class="f">Email (weekly schedule is sent here)<input name="email" type="email" value="${esc(t.email)}"></label>
          <label class="f">Phone / WhatsApp<input name="phone" value="${esc(t.phone)}" placeholder="9876543210"></label>
        </div>
        <div><h3 style="margin:6px 0">Leave days</h3>
          <div class="row" style="margin-bottom:8px"><label class="f">From<input type="date" id="lfrom"></label><label class="f">To (optional)<input type="date" id="lto"></label><button class="btn sm" data-action="addLeave" style="align-self:flex-end">+ Add leave</button></div>
          <div id="leaves" class="row">${leaves()}</div>
          <p class="small muted">Nothing is scheduled for this person on these days. If a week is already generated, use <b>Timetable → Re-plan a day</b> to update it.</p></div>
      </div>`,
    foot: `${t._new ? '' : '<button class="btn danger" data-action="del" style="margin-right:auto">Delete</button>'}<button class="btn" data-action="__close">Cancel</button><button class="btn primary" data-action="save">Save</button>`,
    actions: {
      role: (e, b) => { t.role = b.dataset.v; m.el.querySelectorAll('[data-action=role]').forEach(x => x.classList.toggle('on', x === b)); },
      addLeave: () => {
        const from = m.el.querySelector('#lfrom').value;
        const to = m.el.querySelector('#lto').value || from;
        if (!from) return toast('Pick a date.', 'error');
        if (to < from) return toast('“To” is before “From”.', 'error');
        let n = 0;
        for (let d = from; d <= to && n < 60; d = addDays(d, 1), n++) if (!t.leaves.includes(d)) t.leaves.push(d);
        t.leaves.sort();
        m.el.querySelector('#leaves').innerHTML = leaves();
      },
      rmLeave: (e, a) => { t.leaves.splice(+a.dataset.i, 1); m.el.querySelector('#leaves').innerHTML = leaves(); },
      save: (e, b) => busy(b, async () => {
        const body = { ...t, name: m.el.querySelector('[name=name]').value, email: m.el.querySelector('[name=email]').value, phone: m.el.querySelector('[name=phone]').value };
        const r = await api.put(`/api/instructors/${t.id}`, body);
        const i = S.data.instructors.findIndex(x => x.id === t.id);
        if (i >= 0) S.data.instructors[i] = r.instructor; else S.data.instructors.push(r.instructor);
        toast('Saved', 'success');
        m.close(); done();
      }),
      del: async (e, b) => {
        if (!await confirmBox('Delete?', `${esc(t.name)} will be removed from all subjects and fixed slots. Regenerate affected weeks afterwards.`, { okText: 'Delete', danger: true })) return;
        busy(b, async () => {
          await api.del(`/api/instructors/${t.id}`);
          S.data.instructors = S.data.instructors.filter(x => x.id !== t.id);
          for (const sm of S.data.semesters) for (const sub of sm.subjects) {
            if (sub.lectureInstructorId === t.id) sub.lectureInstructorId = null;
            if (sub.practiceInstructorId === t.id) sub.practiceInstructorId = null;
            for (const o of Object.values(sub.overrides || {})) {
              if (o.lectureInstructorId === t.id) o.lectureInstructorId = null;
              if (o.practiceInstructorId === t.id) o.practiceInstructorId = null;
            }
          }
          m.close(); done();
        });
      },
    },
  });
}

import { esc, delegate, toast, busy, confirmBox, uid, fresh, modal, textOn, PALETTE } from '../ui.js';
import { S, sem, saveSemester, institutionOf, classPeriods, instructorName } from '../state.js';
import { openImport } from './importer.js';
import { loadByInstructor } from './instructors.js';

export function freePeriodsBySection(s) {
  const inst = institutionOf(s);
  const all = classPeriods(inst);
  const out = {};
  for (const sec of s.sections) {
    let n = 0;
    for (const d of inst.days.filter(x => x.mode === 'working')) {
      const ps = d.classLimit ? all.slice(0, d.classLimit) : all;
      for (const p of ps) {
        const fixed = s.fixedEvents.some(e => e.day === d.key && e.periodId === p.id && (!e.sectionIds.length || e.sectionIds.includes(sec.id)));
        if (!fixed) n++;
      }
    }
    out[sec.id] = n;
  }
  return out;
}

/** Every allowed lecture/practice order: starts with a lecture, each practice right after a lecture. C(L, P) orders. */
export function allowedOrders(L, P) {
  if (!P) return [Array(L).fill('L')];
  if (!L) return [Array(P).fill('P')];
  if (P > L) return null; // more practice than lectures: some practices must follow each other
  const out = [];
  const pick = (start, left, chosen) => {
    if (out.length > 200) return;
    if (!left) {
      const seq = [];
      for (let i = 0; i < L; i++) { seq.push('L'); if (chosen.includes(i)) seq.push('P'); }
      out.push(seq);
      return;
    }
    for (let i = start; i <= L - left; i++) pick(i + 1, left - 1, [...chosen, i]);
  };
  pick(0, P, []);
  return out;
}
const binom = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return Math.round(r); };
export function orderCount(L, P) { if (!P || !L) return 1; return P > L ? 0 : binom(L, P); }

const lecOf = (x, sid) => ((x.overrides || {})[sid] || {}).lectureInstructorId || x.lectureInstructorId || null;
const pracOf = (x, sid) => ((x.overrides || {})[sid] || {}).practiceInstructorId || x.practiceInstructorId || lecOf(x, sid);

function inferMode(x) {
  if (x.assignMode) return x.assignMode;
  const ov = Object.keys(x.overrides || {}).length;
  if (!ov && (!x.practiceInstructorId || x.practiceInstructorId === x.lectureInstructorId)) return 'single';
  return 'mentor';
}

/** Short "who teaches" text for the table. */
function whoText(s, x) {
  const mode = inferMode(x);
  const nm = id => (id ? instructorName(id) : 'University faculty');
  if (mode === 'single') return nm(x.lectureInstructorId);
  const group = getter => {
    const by = new Map();
    s.sections.forEach((sec, i) => { const id = getter(x, sec.id); if (!by.has(id)) by.set(id, []); by.get(id).push(i + 1); });
    return [...by.entries()].map(([id, idx]) => `${nm(id)} (${idx.length === s.sections.length ? 'all' : 'S' + idx.join(',')})`).join(', ');
  };
  if (mode === 'split') return group(lecOf);
  return `Lecture: ${group(lecOf)}${x.practicePerWeek ? ` · Practice: ${group(pracOf)}` : ''}`;
}

export function render(host, ctx) {
  const el = fresh(host);
  const s = sem();
  if (!s) { el.innerHTML = '<div class="card empty">Create a semester first (Semesters & Sections).</div>'; return; }
  const need = s.subjects.reduce((a, x) => a + (x.lecturesPerWeek | 0) + (x.practicePerWeek | 0), 0);
  const free = freePeriodsBySection(s);
  const load = loadByInstructor(s);
  const rMax = { ...S.data.engine.defaultRules.maxClassesPerDay, ...((s.rules || {}).maxClassesPerDay || {}) };
  const maxDay = rMax.on ? rMax.value : 99;
  const workDays = institutionOf(s).days.filter(d => d.mode === 'working').length;
  const weeklyCap = maxDay * workDays;

  el.innerHTML = `
  <div class="page-head"><div><h1>Subjects</h1><p>Each subject holds its lectures and its practice, so practice always comes after a lecture.</p></div>
    <div class="row"><button class="btn" data-action="import">Import from Excel</button><button class="btn primary" data-action="add">+ Add subject</button></div></div>

  <div class="card" style="padding:0">
    <table class="t"><thead><tr><th></th><th>Code</th><th>Subject</th><th>Per section / week</th><th>Allowed orders</th><th>Who teaches</th></tr></thead><tbody>
    ${s.subjects.map(x => `<tr class="click" data-action="edit" data-id="${x.id}">
      <td style="width:28px"><span class="swatch" style="background:${esc(x.color)};width:18px;height:18px"></span></td><td><b>${esc(x.code)}</b></td><td>${esc(x.name)}</td>
      <td>${x.lecturesPerWeek} L${x.practicePerWeek ? ` + ${x.practicePerWeek} P${x.practiceLen > 1 ? ` <span class="muted small">(${x.practiceLen}-period blocks)</span>` : ''}` : ''}</td>
      <td class="small">${x.practicePerWeek && x.lecturesPerWeek ? (x.practicePerWeek > x.lecturesPerWeek ? '<span class="chip warn">more P than L</span>' : `${orderCount(x.lecturesPerWeek, Math.ceil(x.practicePerWeek / (x.practiceLen || 1)))} ${orderCount(x.lecturesPerWeek, Math.ceil(x.practicePerWeek / (x.practiceLen || 1))) === 1 ? '(' + allowedOrders(x.lecturesPerWeek, Math.ceil(x.practicePerWeek / (x.practiceLen || 1)))[0].join(' ') + ')' : ''}`) : '—'}</td>
      <td class="small">${esc(whoText(s, x))}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No subjects yet. Add them here or import from Excel.</td></tr>'}
    </tbody></table>
  </div>

  <div class="grid2" style="margin-top:16px">
    <div class="card"><h2>Does it fit? (per section, normal week)</h2>
      <table class="t"><tr><th>Section</th><th>Needs</th><th>Free periods</th><th></th></tr>
      ${s.sections.map(sec => `<tr><td>${esc(sec.name)}</td><td>${need}</td><td>${free[sec.id]}</td><td>${need <= free[sec.id] ? `<span class="chip ok">fits · ${free[sec.id] - need} spare</span>` : `<span class="chip bad">${need - free[sec.id]} too many</span>`}</td></tr>`).join('')}</table>
      <p class="small muted">Free periods = teaching periods on working days minus fixed slots.</p></div>
    <div class="card"><h2>Load per person (periods / week)</h2>
      <table class="t">${Object.entries(load).sort((a, b) => b[1].periods - a[1].periods).map(([id, l]) => {
        const pct = l.periods / weeklyCap;
        const chip = pct >= 1 ? `<span class="chip bad" title="Must teach the daily maximum every single day. Any holiday or carried session can never be caught up.">at the limit</span>` : pct >= 0.9 ? '<span class="chip warn">tight</span>' : '';
        return `<tr><td>${esc(instructorName(id))}</td><td>${l.periods}</td><td class="small muted">${l.lec} L · ${l.prac} P</td><td>${chip}</td></tr>`;
      }).join('') || '<tr><td class="muted">No one assigned yet.</td></tr>'}</table>
      <p class="small muted">Weekly maximum = ${maxDay} periods a day (Rules) × ${workDays} working days = <b>${weeklyCap}</b>. Anyone “at the limit” has no room to catch up after a holiday — sessions will keep moving to the next week. Share their subject with another instructor or a mentor.</p></div>
  </div>`;

  delegate(el, 'click', {
    add: () => editModal(s, { id: uid('sub'), code: '', name: '', color: PALETTE[s.subjects.length % PALETTE.length], lecturesPerWeek: 3, practicePerWeek: 0, practiceLen: 1, lectureInstructorId: null, practiceInstructorId: null, overrides: {}, assignMode: 'single', _new: true }, () => render(host, ctx)),
    edit: (e, tr) => editModal(s, JSON.parse(JSON.stringify(s.subjects.find(x => x.id === tr.dataset.id))), () => render(host, ctx)),
    import: () => openImport(() => render(host, ctx)),
  });
}

function options(sel, { mentorsFirst = false, empty = 'University faculty (not tracked)' } = {}) {
  const people = [...S.data.instructors].sort((a, b) => a.name.localeCompare(b.name));
  const inst = people.filter(t => t.role !== 'mentor'), men = people.filter(t => t.role === 'mentor');
  const opt = t => `<option value="${t.id}" ${t.id === sel ? 'selected' : ''}>${esc(t.name)}</option>`;
  const groups = mentorsFirst
    ? `${men.length ? `<optgroup label="Mentors">${men.map(opt).join('')}</optgroup>` : ''}<optgroup label="Instructors">${inst.map(opt).join('')}</optgroup>`
    : `<optgroup label="Instructors">${inst.map(opt).join('')}</optgroup>${men.length ? `<optgroup label="Mentors">${men.map(opt).join('')}</optgroup>` : ''}`;
  return `<option value="">${esc(empty)}</option>${groups}`;
}

function editModal(s, x, done) {
  const st = {
    color: x.color || PALETTE[0],
    L: x.lecturesPerWeek | 0, P: x.practicePerWeek | 0, len: x.practiceLen || 1,
    mode: inferMode(x),
    single: x.lectureInstructorId || '',
    lec: Object.fromEntries(s.sections.map(sec => [sec.id, lecOf(x, sec.id) || ''])),
    prac: Object.fromEntries(s.sections.map(sec => [sec.id, pracOf(x, sec.id) || ''])),
  };
  const colors = [...new Set([...PALETTE, '#e9ecef', '#ced4da', '#f783ac', '#63e6be', '#4dabf7', '#ffd43b', '#ff8787', '#a9e34b'])];
  if (!colors.includes(st.color)) colors.unshift(st.color);

  const stepper = (key, label, max) => `<div class="stepper"><span class="small muted">${label}</span><div class="row" style="gap:4px"><button type="button" class="btn sm" data-action="dec" data-k="${key}">−</button><b id="v_${key}" style="min-width:26px;text-align:center;font-size:18px">${st[key]}</b><button type="button" class="btn sm" data-action="inc" data-k="${key}" data-max="${max}">+</button></div></div>`;

  const summary = () => {
    const sessions = st.P ? Math.ceil(st.P / st.len) : 0;
    return `Each section: <b>${st.L} lecture${st.L === 1 ? '' : 's'}</b>${st.P ? ` + <b>${st.P} practice period${st.P === 1 ? '' : 's'}</b>${st.len > 1 ? ` (${sessions} session${sessions === 1 ? '' : 's'} of ${st.len} periods)` : ''}` : ''} = <b>${st.L + st.P} periods a week</b>${st.P && st.L ? ' · each practice right after a lecture' : ''}${st.P && !st.L ? ' · practice only (no lecture)' : ''}`;
  };

  const ordersHtml = () => {
    const sessions = st.P ? Math.ceil(st.P / st.len) : 0;
    if (!st.L || !sessions) return '';
    const list = allowedOrders(st.L, sessions);
    if (!list) return `<div class="alert warn">${sessions} practice sessions but only ${st.L} lectures — some practices will have to follow each other. Consider more lectures or longer practice blocks.</div>`;
    const tag = k => `<span class="ord ${k === 'L' ? 'l' : 'p'}">${k}</span>`;
    const shown = list.slice(0, 12);
    return `<div class="small muted" style="margin-bottom:6px"><b>${orderCount(st.L, sessions)}</b> allowed order${orderCount(st.L, sessions) === 1 ? '' : 's'} in a week — every practice comes right after a lecture. The generator picks whichever fits the timetable best:</div>
      <div class="orders">${shown.map(seq => `<span class="ordrow">${seq.map(tag).join('')}</span>`).join('')}${list.length > shown.length ? `<span class="small muted">+${orderCount(st.L, sessions) - shown.length} more</span>` : ''}</div>`;
  };

  const whoBody = () => {
    if (st.mode === 'single') return `<label class="f">Instructor for every section (lectures${st.P ? ' and practice' : ''})<select data-k="single">${options(st.single)}</select></label>`;
    const setAll = (col, mentors) => `<select data-setall="${col}"><option value="">Set all sections to…</option>${options('', { mentorsFirst: mentors, empty: 'University faculty (not tracked)' }).replace('<option value="">University faculty (not tracked)</option>', '')}</select>`;
    if (st.mode === 'split') {
      return `<table class="t"><tr><th>Section</th><th>Instructor (lectures${st.P ? ' + practice' : ''}) &nbsp; ${setAll('lec', false)}</th></tr>
        ${s.sections.map(sec => `<tr><td>${esc(sec.name)}</td><td><select data-sec="${sec.id}" data-col="lec">${options(st.lec[sec.id])}</select></td></tr>`).join('')}</table>`;
    }
    return `<table class="t"><tr><th>Section</th><th>Lecture by &nbsp; ${setAll('lec', false)}</th><th>Practice by (mentor) &nbsp; ${setAll('prac', true)}</th></tr>
      ${s.sections.map(sec => `<tr><td>${esc(sec.name)}</td><td><select data-sec="${sec.id}" data-col="lec">${options(st.lec[sec.id])}</select></td>
        <td><select data-sec="${sec.id}" data-col="prac" ${st.P ? '' : 'disabled'}>${options(st.prac[sec.id], { mentorsFirst: true, empty: 'Same as lecture' })}</select></td></tr>`).join('')}</table>
      ${st.P ? '' : '<p class="small muted">This subject has no practice periods, so mentors are not needed.</p>'}`;
  };

  const perPerson = () => {
    const tot = {};
    const add = (id, n) => { if (id && n) tot[id] = (tot[id] || 0) + n; };
    for (const sec of s.sections) {
      if (st.mode === 'single') { add(st.single, st.L + st.P); continue; }
      add(st.lec[sec.id], st.L);
      add(st.mode === 'split' ? st.lec[sec.id] : (st.prac[sec.id] || st.lec[sec.id]), st.P);
    }
    const parts = Object.entries(tot).map(([id, n]) => `${esc(instructorName(id))}: <b>${n}</b>`);
    return parts.length ? `This subject gives — ${parts.join(' · ')} periods a week` : 'No one assigned yet (university faculty).';
  };

  const m = modal({
    title: x._new ? 'Add subject' : `${x.code} — ${x.name}`,
    wide: true,
    body: `
      <div class="form-sec"><h3>1. Subject</h3>
        <div class="grid2" style="gap:12px"><label class="f">Code<input id="code" value="${esc(x.code)}" placeholder="BTNX221"></label><label class="f">Name<input id="name" value="${esc(x.name)}" placeholder="Data Structures"></label></div>
        <div style="margin-top:12px"><div class="small muted" style="margin-bottom:6px">Colour on the timetable</div>
          <div class="swatches" id="sw">${colors.map(c => `<button type="button" class="sw ${c === st.color ? 'on' : ''}" data-action="color" data-c="${c}" style="background:${c};color:${textOn(c)}" title="${c}">${c === st.color ? '✓' : ''}</button>`).join('')}</div></div>
      </div>
      <div class="form-sec"><h3>2. Periods per week (for each section)</h3>
        <div class="row" style="gap:28px">${stepper('L', 'Lectures', 20)}${stepper('P', 'Practice periods', 20)}
          <div class="stepper"><span class="small muted">One practice session lasts</span><div class="seg" id="lenseg">${[1, 2, 3].map(n => `<button type="button" class="${st.len === n ? 'on' : ''}" data-action="len" data-n="${n}">${n} period${n > 1 ? 's' : ''}</button>`).join('')}</div></div></div>
        <div class="alert info" style="margin-top:12px" id="sum">${summary()}</div>
        <div id="orders" style="margin-top:10px">${ordersHtml()}</div>
      </div>
      <div class="form-sec"><h3>3. Who teaches</h3>
        <div class="mode-cards">
          <label class="mode-card ${st.mode === 'single' ? 'on' : ''}"><input type="radio" name="mode" value="single" ${st.mode === 'single' ? 'checked' : ''}><b>One instructor</b><span>Takes every lecture and practice in all sections</span></label>
          <label class="mode-card ${st.mode === 'split' ? 'on' : ''}"><input type="radio" name="mode" value="split" ${st.mode === 'split' ? 'checked' : ''}><b>Split by sections</b><span>2 or more instructors, each takes lectures and practice of their sections</span></label>
          <label class="mode-card ${st.mode === 'mentor' ? 'on' : ''}"><input type="radio" name="mode" value="mentor" ${st.mode === 'mentor' ? 'checked' : ''}><b>Lecture + mentors</b><span>Instructor takes lectures, mentors take practice</span></label>
        </div>
        <div id="who" style="margin-top:12px">${whoBody()}</div>
        <p class="small muted" id="pp" style="margin-bottom:0">${perPerson()}</p>
      </div>`,
    foot: `${x._new ? '' : '<button class="btn danger" data-action="del" style="margin-right:auto">Delete</button>'}<button class="btn" data-action="__close">Cancel</button><button class="btn primary" data-action="save">Save subject</button>`,
    actions: {
      color: (e, b) => { st.color = b.dataset.c; m.el.querySelectorAll('.sw').forEach(x2 => { const on = x2.dataset.c === st.color; x2.classList.toggle('on', on); x2.textContent = on ? '✓' : ''; }); },
      inc: (e, b) => { const k = b.dataset.k; st[k] = Math.min(+b.dataset.max, st[k] + 1); refresh(); },
      dec: (e, b) => { const k = b.dataset.k; st[k] = Math.max(0, st[k] - 1); refresh(); },
      len: (e, b) => { st.len = +b.dataset.n; m.el.querySelectorAll('#lenseg button').forEach(x2 => x2.classList.toggle('on', x2 === b)); refresh(); },
      save: (e, b) => busy(b, async () => {
        const code = m.el.querySelector('#code').value.trim(), name = m.el.querySelector('#name').value.trim();
        if (!code || !name) throw new Error('Code and name are required.');
        if (st.L + st.P === 0) throw new Error('Add at least one lecture or practice period.');
        const subj = { id: x.id, code, name, color: st.color, lecturesPerWeek: st.L, practicePerWeek: st.P, practiceLen: st.len, assignMode: st.mode, overrides: {}, lectureInstructorId: null, practiceInstructorId: null };
        if (st.mode === 'single') subj.lectureInstructorId = st.single || null;
        else {
          const first = s.sections[0] ? s.sections[0].id : null;
          for (const sec of s.sections) {
            const li = st.lec[sec.id] || null;
            const pi = st.mode === 'split' ? li : (st.prac[sec.id] || li);
            if (li || pi) subj.overrides[sec.id] = { lectureInstructorId: li, practiceInstructorId: pi };
          }
          if (first) { subj.lectureInstructorId = st.lec[first] || null; subj.practiceInstructorId = st.mode === 'mentor' ? (st.prac[first] || null) : null; }
          if (st.mode === 'mentor' && st.P && s.sections.some(sec => !st.prac[sec.id])) toast('Some sections have no mentor — their lecture instructor will take practice.');
        }
        const next = JSON.parse(JSON.stringify(s));
        const i = next.subjects.findIndex(y => y.id === subj.id);
        if (i >= 0) next.subjects[i] = subj; else next.subjects.push(subj);
        await saveSemester(next);
        toast('Subject saved', 'success');
        m.close(); done();
      }),
      del: async (e, b) => {
        if (!await confirmBox('Delete subject?', `${esc(x.code)} will be removed from this semester. Regenerate weeks afterwards.`, { okText: 'Delete', danger: true })) return;
        busy(b, async () => {
          const next = JSON.parse(JSON.stringify(s));
          next.subjects = next.subjects.filter(y => y.id !== x.id);
          await saveSemester(next);
          m.close(); done();
        });
      },
    },
  });

  function refresh() {
    m.el.querySelector('#v_L').textContent = st.L;
    m.el.querySelector('#v_P').textContent = st.P;
    m.el.querySelector('#sum').innerHTML = summary();
    m.el.querySelector('#orders').innerHTML = ordersHtml();
    m.el.querySelector('#who').innerHTML = whoBody();
    m.el.querySelector('#pp').innerHTML = perPerson();
  }
  m.el.addEventListener('change', e => {
    const t = e.target;
    if (t.name === 'mode') {
      st.mode = t.value;
      m.el.querySelectorAll('.mode-card').forEach(c => c.classList.toggle('on', c.querySelector('input').checked));
      // carry the single instructor over as a starting point
      if (st.mode !== 'single' && st.single) for (const sec of s.sections) if (!st.lec[sec.id]) st.lec[sec.id] = st.single;
      refresh();
    } else if (t.dataset.k === 'single') { st.single = t.value; m.el.querySelector('#pp').innerHTML = perPerson(); }
    else if (t.dataset.sec) { st[t.dataset.col][t.dataset.sec] = t.value; m.el.querySelector('#pp').innerHTML = perPerson(); }
    else if (t.dataset.setall) { if (!t.value) return; for (const sec of s.sections) st[t.dataset.setall][sec.id] = t.value; refresh(); }
  });
}

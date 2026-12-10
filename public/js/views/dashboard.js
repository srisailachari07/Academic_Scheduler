import { esc, delegate, fmtDate, fresh } from '../ui.js';
import { S, sem, institutionOf, weekDates, weekState, currentWeekNo, weeklyPeriodsPerSection, classPeriods, calendarInWeek, CAL_TYPES, instructorName, todayStr, addDays } from '../state.js';
import { icon } from '../icons.js';
import { loadByInstructor } from './instructors.js';

export function render(host, { go }) {
  const el = fresh(host);
  const s = sem();
  const d = S.data;
  if (!s) {
    el.innerHTML = `<div class="page-head"><div><h1>Welcome to UniSched 👋</h1><p>Set things up in order, top to bottom in the left menu.</p></div></div>
      <div class="grid3">
        ${[['clock', 'c1', 'Class Timings', 'Periods, breaks and working days.', 'timings'], ['layers', 'c2', 'Semesters & Sections', 'University, dates, sections, academic calendar.', 'semesters'], ['users', 'c3', 'Instructors & Mentors', 'Who teaches, with email for schedules.', 'instructors'], ['book', 'c4', 'Subjects', 'Lectures, practice and who teaches them.', 'subjects'], ['sliders', 'c5', 'Rules & Fixed Slots', 'Quiz, sports, library and your rules.', 'rules'], ['calendar', 'c1', 'Timetable', 'Generate each week (holidays are asked first).', 'timetable']]
          .map(([ic, c, t, txt, to]) => `<div class="card kpi" style="cursor:pointer" data-action="go" data-to="${to}"><div class="ic ${c}">${icon(ic)}</div><div><b style="font-size:15px">${t}</b><span>${txt}</span></div></div>`).join('')}
      </div>
      <p style="margin-top:18px"><button class="btn primary" data-action="go" data-to="semesters">${icon('plus')} Create your first semester</button></p>`;
    delegate(el, 'click', { go: (e, b) => go(b.dataset.to) });
    return;
  }

  const inst = institutionOf(s);
  const cur = currentWeekNo(s);
  const next = s.weeks[cur] ? Math.min(s.weeksCount, cur + 1) : cur;
  const nd = weekDates(s, next);
  const perSec = weeklyPeriodsPerSection(s);
  const working = inst.days.filter(x => x.mode === 'working');
  const slotsPerWeek = working.reduce((a, day) => a + (day.classLimit || classPeriods(inst).length), 0);
  const generated = Object.keys(s.weeks).map(Number).sort((a, b) => a - b);
  const published = generated.filter(n => s.weeks[n].status !== 'draft').length;
  const lastN = generated[generated.length - 1];
  const last = lastN ? s.weeks[lastN] : null;
  const lastSt = last ? last.stats || {} : null;

  // instructor load chart
  const load = loadByInstructor(s);
  const rMax = { ...d.engine.defaultRules.maxClassesPerDay, ...((s.rules || {}).maxClassesPerDay || {}) };
  const cap = (rMax.on ? rMax.value : 8) * working.length;
  const loads = Object.entries(load).sort((a, b) => b[1].periods - a[1].periods).slice(0, 8);
  const maxBar = Math.max(cap, ...loads.map(([, l]) => l.periods), 1);

  // donut for the latest week
  const placed = lastSt ? lastSt.placed || 0 : 0, total = lastSt ? lastSt.totalSessions || 0 : 0, carried = total - placed;
  const pct = total ? Math.round((placed / total) * 100) : 0;
  const donutBg = `conic-gradient(#6366f1 0 ${pct}%, ${carried ? '#f59e0b' : 'var(--cell)'} ${pct}% 100%)`;

  // coming up: calendar entries in the next 45 days
  const today = todayStr(), until = addDays(today, 45);
  const upcoming = (s.calendar || []).filter(e => (e.to || e.from) >= today && e.from <= until).slice(0, 6);

  const checks = [
    { ok: !!s.startDate, text: 'Semester dates set', to: 'semesters' },
    { ok: s.sections.length > 0, text: `${s.sections.length} section(s) added`, to: 'semesters' },
    { ok: d.instructors.length > 0, text: `${d.instructors.length} instructor(s) & mentor(s)`, to: 'instructors' },
    { ok: s.subjects.length > 0, text: `${s.subjects.length} subject(s) with weekly periods`, to: 'subjects' },
    { ok: perSec <= slotsPerWeek, text: `${perSec} periods per section fit in ${slotsPerWeek}`, to: 'subjects' },
    { ok: !!d.services.email, text: d.services.email ? `Email ready (${d.services.email})` : 'Email not set up yet', to: 'settings' },
  ];
  const done = checks.filter(c => c.ok).length;
  const overloaded = loads.filter(([, l]) => l.periods >= cap);

  el.innerHTML = `
  <div class="page-head"><div><h1>${esc(s.name)}</h1><p>${esc(s.universityName || 'University not set')} · ${esc(inst.name)} · ${s.startDate ? esc(fmtDate(s.startDate)) + (s.endDate ? ' – ' + esc(fmtDate(s.endDate)) : '') : 'no start date yet'} · ${s.weeksCount} weeks</p></div>
    <div class="row"><button class="btn" data-action="go" data-to="publish">${icon('send')} Publish</button><button class="btn primary" data-action="plan" data-week="${next}">${icon('bolt')} Plan Week ${next}${nd ? ` · ${esc(fmtDate(nd.start))}` : ''}</button></div></div>

  <div class="grid4">
    <div class="card kpi"><div class="ic c1">${icon('layers')}</div><div><b>${s.sections.length}</b><span>Sections</span></div></div>
    <div class="card kpi"><div class="ic c2">${icon('book')}</div><div><b>${s.subjects.length}</b><span>Subjects · ${perSec} periods/section</span></div></div>
    <div class="card kpi"><div class="ic c3">${icon('users')}</div><div><b>${d.instructors.length}</b><span>Instructors & mentors</span></div></div>
    <div class="card kpi"><div class="ic c4">${icon('calendar')}</div><div><b>${generated.length}<span style="font-size:15px;color:var(--muted)"> / ${s.weeksCount}</span></b><span>Weeks planned · ${published} published</span></div></div>
  </div>

  ${overloaded.length ? `<div class="alert warn" style="margin-top:16px">${icon('alert')} <b>${esc(overloaded.map(([id]) => instructorName(id)).join(', '))}</b> ${overloaded.length > 1 ? 'are' : 'is'} at the weekly limit (${cap} periods). Sessions moved by holidays can never be caught up — share their subjects with another instructor or a mentor.</div>` : ''}

  <div class="grid2" style="margin-top:16px;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr)">
    <div class="card">
      <div class="card-head"><h2>${icon('chart')} Instructor load (periods / week)</h2><span class="small muted">line = weekly limit (${cap})</span></div>
      <div class="bars">${loads.map(([id, l]) => {
        const w = (l.periods / maxBar) * 100;
        const cls = l.periods >= cap ? 'bad' : l.periods >= cap * 0.9 ? 'warn' : '';
        return `<div class="bar-row"><span class="nm" title="${esc(instructorName(id))}">${esc(instructorName(id))}</span><div class="bar"><i class="${cls}" style="width:${w}%"></i><em style="left:${(cap / maxBar) * 100}%"></em></div><b style="text-align:right">${l.periods}</b></div>`;
      }).join('') || '<div class="empty">No one assigned yet.</div>'}</div>
    </div>
    <div class="card">
      <div class="card-head"><h2>${icon('calendar')} ${last ? `Week ${lastN}` : 'Latest week'}</h2>${last ? `<span class="chip ${weekState(s, lastN).cls}">${esc(weekState(s, lastN).label)}</span>` : ''}</div>
      ${last ? `<div class="row" style="gap:22px;align-items:center">
        <div class="donut" style="background:${donutBg}"><div><b>${pct}%</b><span>scheduled</span></div></div>
        <div class="stack" style="flex:1">
          <div><span class="legend-dot" style="background:#6366f1"></span><b>${placed}</b> <span class="muted">sessions scheduled</span></div>
          <div><span class="legend-dot" style="background:#f59e0b"></span><b>${carried}</b> <span class="muted">moved to next week</span></div>
          <div><span class="legend-dot" style="background:var(--bad)"></span><b>${(lastSt.absoluteIssues || 0) + (lastSt.strictIssues || 0)}</b> <span class="muted">rule problems</span></div>
          <button class="btn sm" data-action="plan" data-week="${lastN}">Open week ${icon('arrow')}</button>
        </div></div>` : `<div class="empty">No week generated yet.<br><br><button class="btn primary sm" data-action="plan" data-week="${next}">Generate Week ${next}</button></div>`}
    </div>
  </div>

  <div class="grid3" style="margin-top:16px">
    <div class="card">
      <div class="card-head"><h2>${icon('check')} Setup</h2><span class="small muted">${done}/${checks.length}</span></div>
      <div class="progress" style="margin-bottom:10px"><i style="width:${(done / checks.length) * 100}%"></i></div>
      <ul class="steps">${checks.map(c => `<li><span class="tick ${c.ok ? 'done' : 'todo'}">${c.ok ? '✓' : '!'}</span><span class="grow">${esc(c.text)}</span>${c.ok ? '' : `<button class="btn sm" data-action="go" data-to="${c.to}">Fix</button>`}</li>`).join('')}</ul>
    </div>
    <div class="card">
      <div class="card-head"><h2>${icon('calendar')} Coming up</h2><button class="btn sm ghost" data-action="go" data-to="semesters">Calendar</button></div>
      ${upcoming.length ? `<ul class="timeline-list">${upcoming.map(e => { const dt = new Date(e.from + 'T00:00:00'); return `<li><div class="datebox"><b>${dt.getDate()}</b><span>${dt.toLocaleDateString(undefined, { month: 'short' })}</span></div>
        <div><b>${esc(e.name || CAL_TYPES[e.type].label)}</b><div class="small muted"><span class="legend-dot" style="background:${CAL_TYPES[e.type].color}"></span>${esc(CAL_TYPES[e.type].label)}${e.to && e.to !== e.from ? ` · until ${esc(fmtDate(e.to))}` : ''}${e.periodIds.length ? ' · ' + esc(e.periodIds.join(', ')) : ''}</div></div></li>`; }).join('')}</ul>`
        : '<div class="empty" style="padding:24px">Nothing in the next 45 days.<br><span class="small">Add holidays, exams and events in Semesters & Sections.</span></div>'}
    </div>
    <div class="card">
      <div class="card-head"><h2>${icon('database')} System</h2></div>
      <ul class="steps">
        <li><span class="tick done">✓</span><span class="grow">SQLite database<div class="small muted">${esc(d.services.db.file)} · ${(d.services.db.size / 1024).toFixed(0)} KB · ${d.services.db.backupCount} daily backup(s)</div></span></li>
        <li><span class="tick ${d.services.email ? 'done' : 'todo'}">${d.services.email ? '✓' : '!'}</span><span class="grow">Email${d.services.email ? ` via ${esc(d.services.email)}` : ' not set up'}</span></li>
        <li><span class="tick ${d.services.whatsapp ? 'done' : 'todo'}">${d.services.whatsapp ? '✓' : '–'}</span><span class="grow">WhatsApp${d.services.whatsapp ? '' : ' (optional) not set up'}</span></li>
      </ul>
    </div>
  </div>

  <div class="card" style="margin-top:16px">
    <div class="card-head"><h2>${icon('calendar')} Weeks</h2><span class="small muted">Click a week to open it. Each week asks about holidays before it is generated.</span></div>
    <div class="weeks">${Array.from({ length: s.weeksCount }, (_, i) => i + 1).map(n => {
      const wd = weekDates(s, n);
      const st = weekState(s, n);
      return `<button class="wk ${n === cur ? 'now' : ''}" data-action="plan" data-week="${n}"><b>Week ${n}${n === cur ? ' · now' : ''}</b><span>${wd ? esc(fmtDate(wd.start)) + ' – ' + esc(fmtDate(wd.end)) : '—'}</span>
        ${calendarInWeek(s, n).map(e => `<span style="display:block;font-size:11px"><span class="legend-dot" style="background:${CAL_TYPES[e.type].color}"></span>${esc(e.name || CAL_TYPES[e.type].label)}</span>`).join('')}
        <span class="chip ${st.cls}">${esc(st.label)}</span></button>`;
    }).join('')}</div>
  </div>`;

  delegate(el, 'click', {
    go: (e, b) => go(b.dataset.to),
    plan: (e, b) => { S.weekNo = +b.dataset.week; go('timetable'); },
  });
}

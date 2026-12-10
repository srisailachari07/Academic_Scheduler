import { api } from '../api.js';
import { esc, delegate, toast, busy, confirmBox, fresh, modal, textOn, fmtDate } from '../ui.js';
import { S, sem, institutionOf, weekDates, weekState, currentWeekNo, subjectOf, sectionName, instructorName, DAY_KEYS, DAY_NAMES, calendarHolidaysForWeek, calendarInWeek, CAL_TYPES } from '../state.js';

let sel = null;          // { type: 'p' | 'c', idx }
let undoStack = [];
let undoWeek = null;

const clone = o => JSON.parse(JSON.stringify(o));

export function render(host, ctx) {
  const el = fresh(host);
  const s = sem();
  if (!s) { el.innerHTML = '<div class="card empty">Create a semester first.</div>'; return; }
  if (!s.startDate) { el.innerHTML = `<div class="card empty">Set the semester start date first.<br><br><button class="btn primary" data-action="go">Open Semesters & Sections</button></div>`; delegate(el, 'click', { go: () => ctx.go('semesters') }); return; }
  if (!S.weekNo) S.weekNo = currentWeekNo(s);
  const n = S.weekNo;
  if (undoWeek !== `${s.id}#${n}`) { undoStack = []; undoWeek = `${s.id}#${n}`; sel = null; }
  const week = s.weeks[n];
  const wd = weekDates(s, n);
  const st = weekState(s, n);
  if (!S.ttSection || !s.sections.some(x => x.id === S.ttSection)) S.ttSection = s.sections[0] ? s.sections[0].id : null;

  el.innerHTML = `
  <div class="page-head">
    <div><h1>Timetable</h1><p>${esc(s.name)} · plan one week at a time.</p></div>
    <div class="row">
      <button class="btn" data-action="prev" ${n <= 1 ? 'disabled' : ''}>‹</button>
      <select id="weeksel">${Array.from({ length: s.weeksCount }, (_, i) => i + 1).map(k => { const d = weekDates(s, k); return `<option value="${k}" ${k === n ? 'selected' : ''}>Week ${k} · ${esc(fmtDate(d.start))} – ${esc(fmtDate(d.end))}${s.weeks[k] ? ' ✓' : ''}</option>`; }).join('')}</select>
      <button class="btn" data-action="next" ${n >= s.weeksCount ? 'disabled' : ''}>›</button>
      <span class="chip ${st.cls}">${esc(st.label)}</span>
    </div>
  </div>
  <div id="body"></div>
  <div id="print-area"></div>`;

  const body = el.querySelector('#body');
  if (!week) body.innerHTML = emptyWeek(s, n, wd);
  else body.innerHTML = weekView(s, n, week);

  el.querySelector('#weeksel').addEventListener('change', e => { S.weekNo = +e.target.value; render(host, ctx); });
  el.addEventListener('change', e => {
    if (e.target.id === 'instrsel') { S.ttInstructor = e.target.value; render(host, ctx); }
  });

  const rerender = () => render(host, ctx);
  delegate(el, 'click', {
    prev: () => { S.weekNo = Math.max(1, n - 1); rerender(); },
    next: () => { S.weekNo = Math.min(s.weeksCount, n + 1); rerender(); },
    generate: () => holidayModal(s, n, rerender),
    view: (e, b) => { S.ttView = b.dataset.v; sel = null; rerender(); },
    sec: (e, b) => { S.ttSection = b.dataset.id; sel = null; rerender(); },
    export: (e, b) => busy(b, () => api.download(`/api/semesters/${s.id}/weeks/${n}/export.xlsx`, `Timetable_Week_${n}.xlsx`)),
    print: () => printAll(el, s, week),
    delWeek: async () => {
      if (!await confirmBox(`Delete Week ${n}?`, 'The generated timetable for this week will be removed. You can generate it again.', { okText: 'Delete week', danger: true })) return;
      try { await api.del(`/api/semesters/${s.id}/weeks/${n}`); delete s.weeks[n]; rerender(); } catch (err) { toast(err.message, 'error'); }
    },
    goNext: () => { S.weekNo = n + 1; rerender(); },
    dayPick: (e, b) => { S.ttDay = b.dataset.d; rerender(); },
    replan: (e, b) => replanModal(s, n, week, b.dataset.d || null, rerender),
    emailDay: (e, b) => emailDay(s, n, week, b.dataset.d, b),
    goPublish: () => ctx.go('publish'),
    cell: (e, td) => onCell(s, n, week, td, rerender),
    sess: (e, d) => onSession(s, n, week, d, rerender),
    carry: (e, d) => { const i = +d.dataset.i; sel = sel && sel.type === 'c' && sel.idx === i ? null : { type: 'c', idx: i }; if (S.ttView !== 'section') S.ttView = 'section'; const u = week.unplaced[i]; if (u) S.ttSection = u.sectionId; rerender(); },
    pin: () => { if (!sel || sel.type !== 'p') return; const next = editable(week); next.placements[sel.idx].pinned = !next.placements[sel.idx].pinned; saveEdit(s, n, week, next, rerender, next.placements[sel.idx].pinned ? 'Pinned — it keeps this place when you regenerate.' : 'Unpinned'); },
    toCarry: () => {
      if (!sel || sel.type !== 'p') return;
      const next = editable(week);
      const [p] = next.placements.splice(sel.idx, 1);
      next.unplaced.push({ sectionId: p.sectionId, subjectId: p.subjectId, kind: p.kind, len: p.len, instructorId: p.instructorId, makeup: p.makeup, reasons: ['Moved to carry-over by hand'] });
      sel = null;
      saveEdit(s, n, week, next, rerender, 'Moved to carry-over (it will go to next week).');
    },
    cancelSel: () => { sel = null; rerender(); },
    undo: () => {
      const prev = undoStack.pop();
      if (!prev) return;
      sel = null;
      saveEdit(s, n, week, prev, rerender, 'Undone', true);
    },
  });
}

function emptyWeek(s, n, wd) {
  const inst = institutionOf(s);
  const hol = calendarInWeek(s, n).map(e => ({ date: e.from + (e.to && e.to !== e.from ? ' – ' + e.to : ''), name: `${CAL_TYPES[e.type].label}${e.name ? ': ' + e.name : ''}` }));
  const prev = s.weeks[n - 1];
  return `<div class="card" style="text-align:center;padding:40px 20px">
    <h2>Week ${n} is not planned yet</h2>
    <p class="muted">${esc(fmtDate(wd.start))} – ${esc(fmtDate(wd.end))} · ${esc(inst.name)}</p>
    ${hol.length ? `<div class="alert warn" style="max-width:520px;margin:12px auto;text-align:left"><b>In the academic calendar this week:</b><ul>${hol.map(h => `<li>${esc(h.date)} — ${esc(h.name)}</li>`).join('')}</ul></div>` : ''}
    ${prev && prev.unplaced.length ? `<div class="alert info" style="max-width:520px;margin:12px auto;text-align:left">${prev.unplaced.length} session(s) carried over from Week ${n - 1} will be added to this week.</div>` : ''}
    ${n > 1 && !prev ? `<p class="small muted">Week ${n - 1} is not planned, so nothing will be carried over from it.</p>` : ''}
    <button class="btn primary" data-action="generate">Check holidays & generate Week ${n}</button>
  </div>`;
}

/* ───────── grid building ───────── */

/* sections can have their own timing (staggered breaks / lunch) */
const daysOfW = (week, secId) => (week.sectionDays && week.sectionDays[secId]) || week.days;
const slotsOfW = (week, secId) => (week.sectionSlots && week.sectionSlots[secId]) || week.slots;
const staggered = week => Object.keys(week.sectionSlots || {}).length > 0;
const toMin = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : 0; };

function rowsFor(week, secId) {
  const days = daysOfW(week, secId);
  const keys = new Set([...days.map(d => d.key), ...(week.holidays || [])]);
  return DAY_KEYS.filter(k => keys.has(k)).map(k => ({ key: k, day: days.find(d => d.key === k) || null, holiday: (week.holidays || []).includes(k) }));
}

/** clock time of a placement: [startMin, endMin] in its own section's timing */
function timeOf(week, p) {
  const day = daysOfW(week, p.sectionId).find(d => d.key === p.day);
  if (!day) return null;
  const i = day.periods.findIndex(x => x.id === p.periodId);
  if (i < 0) return null;
  const last = day.periods[i + (p.len || 1) - 1] || day.periods[i];
  return [toMin(day.periods[i].start), toMin(last.end), day.periods[i].start, last.end];
}

function clashKeys(week) {
  const bad = new Set();
  const byWho = new Map();
  week.placements.forEach((p, i) => {
    if (!p.instructorId) return;
    const t = timeOf(week, p);
    if (!t) return;
    const key = p.instructorId + '|' + p.day;
    if (!byWho.has(key)) byWho.set(key, []);
    for (const [j, a, b] of byWho.get(key)) if (t[0] < b && a < t[1]) { bad.add(i); bad.add(j); }
    byWho.get(key).push([i, t[0], t[1]]);
  });
  return bad;
}

function calBlockAt(week, date, periodId, secId) {
  return (week.calendarBlocks || []).find(b => b.date === date && (!b.periodIds.length || b.periodIds.includes(periodId)) && (!b.sectionIds.length || b.sectionIds.includes(secId)));
}

/** One day, every section: rows = sections, columns = periods. */
function dayGrid(s, n, week, dayKey) {
  if (!week.days.some(d => d.key === dayKey)) return '<div class="empty">No classes on this day.</div>';
  // sections sharing a timing go in one table; staggered groups get their own header row
  const groups = new Map();
  for (const sec of s.sections) {
    const k = JSON.stringify(slotsOfW(week, sec.id).map(x => x.id + x.start));
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(sec);
  }
  return [...groups.values()].map(secs => dayGridGroup(s, n, week, dayKey, secs)).join('');
}

function dayGridGroup(s, n, week, dayKey, secs) {
  const day = daysOfW(week, secs[0].id).find(d => d.key === dayKey);
  if (!day) return '';
  const slots = slotsOfW(week, secs[0].id);
  const flagged = clashKeys(week);
  const head = `<tr><th class="dayh"></th>${slots.map(sl => sl.kind === 'break' ? `<th class="brk" title="${esc(sl.label)} ${esc(sl.start)}–${esc(sl.end)}"></th>` : `<th>${esc(sl.label)}<br><span class="muted">${esc(sl.start)}–${esc(sl.end)}</span></th>`).join('')}</tr>`;
  const pids = day.periods.map(p => p.id);
  const body = secs.map(sec => {
    let skip = 0;
    return `<tr><td class="dayc">${esc(sec.name)}</td>${slots.map(sl => {
      if (skip > 0) { skip--; return ''; }
      if (sl.kind === 'break') return '<td class="brk"></td>';
      if (!pids.includes(sl.id)) return '<td class="na"></td>';
      const idx = week.placements.findIndex(p => p.sectionId === sec.id && p.day === dayKey && p.periodId === sl.id);
      if (idx >= 0) { const p = week.placements[idx]; skip = (p.len || 1) - 1; return `<td ${p.len > 1 ? `colspan="${p.len}"` : ''}>${sessionHtml(s, p, idx, { flagged: flagged.has(idx), editable: false })}</td>`; }
      const cb = calBlockAt(week, day.date, sl.id, sec.id);
      if (cb) return `<td><div class="sess fixed" style="background:${esc(cb.color)};color:#111"><span class="s1">${esc(cb.label)}</span></div></td>`;
      const ev = (week.fixedEvents || []).find(e => e.day === dayKey && e.periodId === sl.id && (!e.sectionIds.length || e.sectionIds.includes(sec.id)));
      if (ev) return `<td><div class="sess fixed" style="background:${esc(ev.color)};color:${textOn(ev.color)}"><span class="s1">${esc(ev.label)}</span></div></td>`;
      return '<td></td>';
    }).join('')}</tr>`;
  }).join('');
  return `<div class="tt-wrap" style="margin-bottom:10px"><table class="tt">${head}${body}</table></div>`;
}

function dateFor(s, n, key) { const wd = weekDates(s, n); return wd ? wd.byDay[key] : ''; }

function sessionHtml(s, p, idx, { flagged, showSection, showInstr = true, editable }) {
  const sub = subjectOf(s, p.subjectId);
  const bg = sub.color || '#c7d2fe';
  const selected = sel && sel.type === 'p' && sel.idx === idx;
  return `<div class="sess ${flagged ? 'flag' : ''} ${selected ? 'sel' : ''}" style="background:${esc(bg)};color:${textOn(bg)}" ${editable ? `data-action="sess" data-i="${idx}"` : ''}
    title="${esc(sub.code)} ${esc(sub.name)} — ${p.kind === 'practice' ? 'Practice' : 'Lecture'} — ${esc(instructorName(p.instructorId))}${showSection ? ' — ' + esc(sectionName(s, p.sectionId)) : ''}${p.makeup ? ' — make-up session' : ''}">
    <span class="s1">${esc(sub.name)}</span>
    <span class="s2">${showSection ? esc(sectionName(s, p.sectionId)) + ' · ' : ''}${showInstr ? esc(instructorName(p.instructorId)) : esc(sub.code)}</span>
    <span class="tags">${p.pinned ? '<span class="tag" title="Pinned">📌</span>' : ''}${p.makeup ? '<span class="tag" title="Carried over from an earlier week">M</span>' : ''}<span class="tag">${p.kind === 'practice' ? 'P' : 'L'}</span></span></div>`;
}

function sectionGrid(s, n, week, secId, { editable }) {
  const slots = slotsOfW(week, secId);
  const flagged = clashKeys(week);
  const rows = rowsFor(week, secId);
  const head = `<tr><th class="dayh"></th>${slots.map(sl => sl.kind === 'break' ? `<th class="brk" title="${esc(sl.label)} ${esc(sl.start)}–${esc(sl.end)}"></th>` : `<th>${esc(sl.label)}<br><span class="muted">${esc(sl.start)}–${esc(sl.end)}</span></th>`).join('')}</tr>`;
  const body = rows.map(r => {
    const dayCell = `<td class="dayc">${DAY_NAMES[r.key]}<span>${esc(fmtDate(r.day ? r.day.date : dateFor(s, n, r.key)))}${r.day && r.day.makeup ? ' · make-up' : ''}</span></td>`;
    if (!r.day) return `<tr class="holiday">${dayCell}<td class="cellh" colspan="${slots.length}">Holiday${week.holidayNote ? ' — ' + esc(week.holidayNote) : ''}</td></tr>`;
    const pids = r.day.periods.map(p => p.id);
    let skip = 0;
    const cells = slots.map(sl => {
      if (skip > 0) { skip--; return ''; }
      if (sl.kind === 'break') return '<td class="brk"></td>';
      if (!pids.includes(sl.id)) return '<td class="na"></td>';
      const idx = week.placements.findIndex(p => p.sectionId === secId && p.day === r.key && p.periodId === sl.id);
      if (idx >= 0) {
        const p = week.placements[idx];
        const len = p.len || 1;
        skip = len - 1;
        return `<td ${len > 1 ? `colspan="${len}"` : ''}>${sessionHtml(s, p, idx, { flagged: flagged.has(idx), editable, showInstr: true })}</td>`;
      }
      const cb = calBlockAt(week, r.day.date, sl.id, secId);
      if (cb) return `<td><div class="sess fixed" style="background:${esc(cb.color)};color:#111"><span class="s1">${esc(cb.label)}</span><span class="s2">${esc((CAL_TYPES[cb.type] || CAL_TYPES.other).label)}</span></div></td>`;
      const ev = (week.fixedEvents || []).find(e => e.day === r.key && e.periodId === sl.id && (!e.sectionIds.length || e.sectionIds.includes(secId)));
      if (ev) return `<td><div class="sess fixed" style="background:${esc(ev.color)};color:${textOn(ev.color)}"><span class="s1">${esc(ev.label)}</span><span class="s2">${ev.rotation ? `rotating · group ${ev.rotation.groupNo}/${ev.rotation.groups}` : 'fixed'}</span></div></td>`;
      return `<td class="free" ${editable ? `data-action="cell" data-day="${r.key}" data-p="${sl.id}"` : ''}></td>`;
    }).join('');
    return `<tr>${dayCell}${cells}</tr>`;
  }).join('');
  return `<div class="tt-wrap"><table class="tt ${editable ? 'editable' : ''}">${head}${body}</table></div>`;
}

function instructorList(s, n, week, tid) {
  const t = S.data.instructors.find(x => x.id === tid);
  return rowsFor(week).map(r => {
    const head = `<h3 style="margin:12px 0 6px">${DAY_NAMES[r.key]} <span class="muted small">${esc(fmtDate(r.day ? r.day.date : dateFor(s, n, r.key)))}</span></h3>`;
    if (!r.day) return head + '<div class="small" style="color:var(--warn)">Holiday</div>';
    if (t && t.leaves.includes(r.day.date)) return head + '<div class="small" style="color:var(--bad)">On leave</div>';
    const flagged = clashKeys(week);
    const items = week.placements.map((p, i) => ({ p, i, t: timeOf(week, p) })).filter(x => x.p.instructorId === tid && x.p.day === r.key && x.t).sort((a, b) => a.t[0] - b.t[0]);
    return head + (items.map(({ p, i, t: tm }) => { const sub = subjectOf(s, p.subjectId); return `<div class="sess-line" style="border-left-color:${esc(sub.color)};${flagged.has(i) ? 'outline:2px solid var(--bad)' : ''}"><b>${esc(tm[2])}–${esc(tm[3])}</b><span><b>${esc(sub.name)}</b><br><span class="small">${esc(sectionName(s, p.sectionId))}${p.makeup ? ' · make-up' : ''}</span></span><span class="chip ${p.kind === 'practice' ? 'warn' : 'info'}">${p.kind === 'practice' ? 'Practice' : 'Lecture'}</span></div>`; }).join('') || '<div class="small muted">No classes</div>');
  }).join('');
}

function instructorGrid(s, n, week, tid) {
  if (staggered(week)) return instructorList(s, n, week, tid);
  const slots = week.slots;
  const flagged = clashKeys(week);
  const rows = rowsFor(week);
  const head = `<tr><th class="dayh"></th>${slots.map(sl => sl.kind === 'break' ? '<th class="brk"></th>' : `<th>${esc(sl.label)}<br><span class="muted">${esc(sl.start)}</span></th>`).join('')}</tr>`;
  const t = S.data.instructors.find(x => x.id === tid);
  const body = rows.map(r => {
    const dayCell = `<td class="dayc">${DAY_NAMES[r.key]}<span>${esc(fmtDate(r.day ? r.day.date : dateFor(s, n, r.key)))}</span></td>`;
    if (!r.day) return `<tr class="holiday">${dayCell}<td class="cellh" colspan="${slots.length}">Holiday</td></tr>`;
    const leave = t && t.leaves.includes(r.day.date);
    return `<tr>${dayCell}${slots.map(sl => {
      if (sl.kind === 'break') return '<td class="brk"></td>';
      const pi = r.day.periods.findIndex(p => p.id === sl.id);
      if (pi < 0) return '<td class="na"></td>';
      const hits = [];
      week.placements.forEach((p, i) => {
        if (p.instructorId !== tid || p.day !== r.key) return;
        const st = r.day.periods.findIndex(x => x.id === p.periodId);
        if (pi >= st && pi < st + (p.len || 1)) hits.push(i);
      });
      const off = t && (leave || t.unavailable.some(u => u.day === r.key && (u.periodId === '*' || u.periodId === sl.id)));
      if (!hits.length) return `<td style="${off ? 'background:var(--bad-soft)' : ''}" title="${off ? 'Not available' : ''}"></td>`;
      return `<td>${sessionHtml(s, week.placements[hits[0]], hits[0], { flagged: hits.length > 1 || flagged.has(hits[0]), showSection: true, showInstr: false, editable: false })}</td>`;
    }).join('')}</tr>`;
  }).join('');
  return `<div class="tt-wrap"><table class="tt">${head}${body}</table></div>`;
}

function weekView(s, n, week) {
  const outdated = s.weekState && s.weekState[n] && s.weekState[n].outdated;
  const st = week.stats || {};
  const view = S.ttView;
  const selP = sel && sel.type === 'p' ? week.placements[sel.idx] : null;
  const selC = sel && sel.type === 'c' ? week.unplaced[sel.idx] : null;
  const teaching = S.data.instructors.filter(t => week.placements.some(p => p.instructorId === t.id)).sort((a, b) => a.name.localeCompare(b.name));
  if (!S.ttInstructor || !teaching.some(t => t.id === S.ttInstructor)) S.ttInstructor = teaching[0] ? teaching[0].id : null;
  const levels = { absolute: 'bad', strict: 'bad', flexible: 'warn' };

  let main = '';
  if (view === 'instructor') {
    main = `<div class="row" style="margin-bottom:10px"><label class="small muted" for="instrsel">Instructor</label><select id="instrsel">${teaching.map(t => `<option value="${t.id}" ${t.id === S.ttInstructor ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
      <span class="small muted">${S.ttInstructor ? week.placements.filter(p => p.instructorId === S.ttInstructor).reduce((a, p) => a + (p.len || 1), 0) + ' periods this week' : ''}</span></div>
      ${S.ttInstructor ? instructorGrid(s, n, week, S.ttInstructor) : '<div class="empty">No instructors in this week.</div>'}`;
  } else if (view === 'day') {
    if (!S.ttDay || !week.days.some(d => d.key === S.ttDay)) S.ttDay = week.days[0] ? week.days[0].key : null;
    main = `<div class="row" style="margin-bottom:10px"><div class="seg">${week.days.map(d => `<button class="${S.ttDay === d.key ? 'on' : ''}" data-action="dayPick" data-d="${d.key}">${d.key} ${esc(fmtDate(d.date))}</button>`).join('')}</div>
        <span class="grow"></span><button class="btn sm" data-action="replan" data-d="${S.ttDay}">Re-plan this day</button><button class="btn sm" data-action="emailDay" data-d="${S.ttDay}">Email this day</button></div>
      ${S.ttDay ? dayGrid(s, n, week, S.ttDay) : ''}`;
  } else if (view === 'all') {
    main = s.sections.map(sec => `<h3 style="margin-top:14px">${esc(sec.name)}</h3>${sectionGrid(s, n, week, sec.id, { editable: false })}`).join('');
  } else {
    main = `<div class="tabs">${s.sections.map(x => `<button class="${S.ttSection === x.id ? 'on' : ''}" data-action="sec" data-id="${x.id}">${esc(x.name)}</button>`).join('')}</div>
      ${S.ttSection ? sectionGrid(s, n, week, S.ttSection, { editable: true }) : ''}`;
  }

  const editbar = selP || selC ? `<div class="editbar">
      <span>${selP ? `<b>${esc(subjectOf(s, selP.subjectId).name)}</b> (${selP.kind}) selected — click an empty period to move it, or another session of the same length to swap.`
        : `<b>${esc(subjectOf(s, selC.subjectId).name)}</b> (${selC.kind}, ${esc(sectionName(s, selC.sectionId))}) — click an empty period in ${esc(sectionName(s, selC.sectionId))} to place it.`}</span>
      <span class="grow"></span>
      ${selP ? `<button class="btn sm" data-action="pin">${selP.pinned ? 'Unpin' : '📌 Pin here'}</button><button class="btn sm" data-action="toCarry">Send to next week</button>` : ''}
      <button class="btn sm" data-action="cancelSel">Cancel</button></div>` : '';

  return `
  ${outdated ? `<div class="alert warn" style="margin-bottom:12px">Week ${n - 1} changed after this week was generated, so its carry-over may be missing here. <b>Regenerate this week</b> to include it.</div>` : ''}
  ${week.status === 'changed' ? '<div class="alert warn" style="margin-bottom:12px">This week was edited after it was published. Publish again so instructors get the new version.</div>' : ''}
  ${week.holidays && week.holidays.length ? `<div class="alert info" style="margin-bottom:12px">Holiday this week: <b>${week.holidays.map(d => DAY_NAMES[d]).join(', ')}</b>${week.holidayNote ? ' — ' + esc(week.holidayNote) : ''}${week.makeupDays && week.makeupDays.length ? ` · make-up day: <b>${week.makeupDays.map(d => DAY_NAMES[d]).join(', ')}</b>` : ''}</div>` : ''}
  <div class="tt-layout">
    <div>
      <div class="card">
        <div class="row between" style="margin-bottom:12px">
          <div class="seg"><button class="${view === 'section' ? 'on' : ''}" data-action="view" data-v="section">By section</button><button class="${view === 'day' ? 'on' : ''}" data-action="view" data-v="day">By day</button><button class="${view === 'instructor' ? 'on' : ''}" data-action="view" data-v="instructor">By instructor</button><button class="${view === 'all' ? 'on' : ''}" data-action="view" data-v="all">All sections</button></div>
          <div class="row">${undoStack.length ? '<button class="btn sm" data-action="undo">↶ Undo</button>' : ''}<button class="btn sm" data-action="replan">Re-plan a day</button><button class="btn sm" data-action="generate">↻ Regenerate week</button><button class="btn sm" data-action="export">Excel</button><button class="btn sm" data-action="print">Print</button><button class="btn sm danger" data-action="delWeek">Delete</button></div>
        </div>
        ${editbar}
        ${main}
        <div class="legend" style="margin-top:10px"><span><b>L</b> lecture</span><span><b>P</b> practice</span><span><b>M</b> make-up (carried over)</span><span>📌 pinned</span><span style="color:var(--bad)">red border = clash</span>${view === 'section' ? '<span>Click a session to move, swap, pin or send it to next week.</span>' : ''}</div>
      </div>
    </div>
    <div class="side-panel">
      <div class="card">
        <h3>Week ${n} summary</h3>
        <div class="grid2" style="grid-template-columns:1fr 1fr;gap:8px">
          <div class="stat"><b>${st.placed ?? 0}/${st.totalSessions ?? 0}</b><span>sessions scheduled</span></div>
          <div class="stat"><b style="color:${week.unplaced.length ? 'var(--warn)' : 'var(--ok)'}">${week.unplaced.length}</b><span>to next week</span></div>
        </div>
        ${week.carryIn && week.carryIn.length ? `<p class="small muted" style="margin:8px 0 0">Includes ${week.carryIn.length} make-up session(s) from Week ${n - 1}.</p>` : ''}
        ${!week.unplaced.length && !(st.absoluteIssues || st.strictIssues) ? '<div class="alert ok" style="margin-top:10px">All sessions are scheduled and every strict rule is met.</div>' : ''}
        <div class="row" style="margin-top:10px"><button class="btn sm primary" data-action="goPublish">Publish & export</button>${n < s.weeksCount ? `<button class="btn sm" data-action="goNext">Next week ›</button>` : ''}</div>
      </div>
      ${week.unplaced.length ? `<div class="card"><h3>Carried over to Week ${n + 1} (${week.unplaced.length})</h3>
        <p class="small muted" style="margin-top:0">These could not fit this week. They are added to the next week automatically — or click one to place it by hand.</p>
        ${carryList(s, week)}
        ${week.days.length < 6 ? '<p class="small muted">Tip: regenerate and tick a make-up day (e.g. Saturday) to fit them this week.</p>' : ''}</div>` : ''}
      ${week.issues.length ? `<div class="card"><h3>Rule notes (${week.issues.length})</h3><ul class="list-compact">${week.issues.slice(0, 30).map(i => `<li><span class="chip ${levels[i.level] || ''}">${esc(i.level)}</span> ${esc(i.text)}</li>`).join('')}</ul></div>` : ''}
      ${week.warnings && week.warnings.length ? `<div class="card"><h3>Before generating</h3><ul class="list-compact">${week.warnings.map(w => `<li class="small">${esc(w.text)}</li>`).join('')}</ul></div>` : ''}
      <p class="small muted">Generated ${esc(new Date(week.generatedAt).toLocaleString())}${week.editedAt ? ` · edited ${esc(new Date(week.editedAt).toLocaleString())}` : ''}</p>
    </div>
  </div>`;
}

function carryList(s, week) {
  const groups = new Map();
  week.unplaced.forEach((u, i) => { const k = u.sectionId; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
  return [...groups.entries()].map(([sid, idxs]) => `<div class="carry-group">${esc(sectionName(s, sid))}</div>` + idxs.map(i => {
    const u = week.unplaced[i];
    const sub = subjectOf(s, u.subjectId);
    return `<div class="carry-item ${sel && sel.type === 'c' && sel.idx === i ? 'sel' : ''}" data-action="carry" data-i="${i}" title="${esc((u.reasons || []).join('; '))}">
      <span class="swatch" style="background:${esc(sub.color)}"></span>
      <span class="grow"><b>${esc(sub.name)}</b> · ${u.kind}${u.len > 1 ? ` (${u.len}p)` : ''}<br><span class="why">${esc((u.reasons || [])[0] || '')}</span></span></div>`;
  }).join('')).join('');
}

/* ───────── editing ───────── */

function editable(week) { return { placements: clone(week.placements), unplaced: clone(week.unplaced) }; }

function rangeFree(week, next, secId, dayKey, periodId, len, ignoreIdx) {
  const day = daysOfW(week, secId).find(d => d.key === dayKey);
  if (!day) return 'That day is not available.';
  const start = day.periods.findIndex(p => p.id === periodId);
  if (start < 0 || start + len > day.periods.length) return 'Not enough periods left in the day.';
  for (let k = 0; k < len; k++) {
    const per = day.periods[start + k];
    if (k > 0 && per.breakBefore) return `A ${len}-period practice cannot cross a break.`;
    if ((week.fixedEvents || []).some(e => e.day === dayKey && e.periodId === per.id && (!e.sectionIds.length || e.sectionIds.includes(secId)))) return 'That period has a fixed slot.';
    if (calBlockAt(week, day.date, per.id, secId)) return 'That period is blocked by the academic calendar.';
    const busyIdx = next.placements.findIndex((p, i) => {
      if (i === ignoreIdx || p.sectionId !== secId || p.day !== dayKey) return false;
      const ps = day.periods.findIndex(x => x.id === p.periodId);
      const k2 = start + k;
      return k2 >= ps && k2 < ps + (p.len || 1);
    });
    if (busyIdx >= 0) return 'That period is not free.';
  }
  return null;
}

function onSession(s, n, week, d, rerender) {
  const i = +d.dataset.i;
  if (!sel) { sel = { type: 'p', idx: i }; rerender(); return; }
  if (sel.type === 'p' && sel.idx === i) { sel = null; rerender(); return; }
  if (sel.type === 'c') { toast('Pick an empty period to place the carried-over session.', 'error'); return; }
  const next = editable(week);
  const a = next.placements[sel.idx], b = next.placements[i];
  if (a.sectionId !== b.sectionId) { sel = { type: 'p', idx: i }; rerender(); return; }
  if ((a.len || 1) !== (b.len || 1)) { toast('Only sessions of the same length can be swapped. Move one to an empty period first.', 'error'); return; }
  [a.day, a.date, a.periodId, b.day, b.date, b.periodId] = [b.day, b.date, b.periodId, a.day, a.date, a.periodId];
  a.pinned = false; b.pinned = false;
  sel = null;
  saveEdit(s, n, week, next, rerender, 'Swapped');
}

function onCell(s, n, week, td, rerender) {
  if (!sel) return;
  const { day, p } = td.dataset;
  const next = editable(week);
  const date = (week.days.find(x => x.key === day) || {}).date;
  if (sel.type === 'p') {
    const a = next.placements[sel.idx];
    const err = rangeFree(week, next, a.sectionId, day, p, a.len || 1, sel.idx);
    if (err) return toast(err, 'error');
    Object.assign(a, { day, date, periodId: p, pinned: false });
    sel = null;
    return saveEdit(s, n, week, next, rerender, 'Moved');
  }
  const u = next.unplaced[sel.idx];
  if (u.sectionId !== S.ttSection) return toast(`This session belongs to ${sectionName(s, u.sectionId)}.`, 'error');
  const err = rangeFree(week, next, u.sectionId, day, p, u.len || 1, -1);
  if (err) return toast(err, 'error');
  next.unplaced.splice(sel.idx, 1);
  next.placements.push({ sectionId: u.sectionId, subjectId: u.subjectId, kind: u.kind, len: u.len || 1, instructorId: u.instructorId, makeup: u.makeup, day, date, periodId: p, pinned: false });
  sel = null;
  saveEdit(s, n, week, next, rerender, 'Placed');
}

async function saveEdit(s, n, week, next, rerender, msg, isUndo = false) {
  try {
    const before = editable(week);
    const prevCounts = { a: week.stats.absoluteIssues || 0, s: week.stats.strictIssues || 0 };
    const r = await api.put(`/api/semesters/${s.id}/weeks/${n}`, next);
    if (!isUndo) { undoStack.push(before); if (undoStack.length > 30) undoStack.shift(); }
    s.weeks[n] = r.week;
    const c = r.week.stats;
    if ((c.absoluteIssues || 0) > prevCounts.a || (c.strictIssues || 0) > prevCounts.s) {
      const first = r.week.issues.find(i => i.level === 'absolute' || i.level === 'strict');
      toast(`${msg}, but it breaks a rule: ${first ? first.text : 'see Rule notes'}. Use Undo to go back.`, 'error');
    } else toast(msg, 'success');
  } catch (e) { toast(e.message, 'error'); }
  rerender();
}

/* ───────── holiday check + generate ───────── */

function holidayModal(s, n, done) {
  const inst = institutionOf(s);
  const wd = weekDates(s, n);
  const existing = s.weeks[n];
  const workDays = inst.days.filter(d => d.mode === 'working');
  const mkDays = inst.days.filter(d => d.mode === 'makeup');
  const calMap = calendarHolidaysForWeek(s, n);
  const calHol = d => calMap[d];
  const otherCal = calendarInWeek(s, n).filter(e => !(e.type === 'holiday' && !e.sectionIds.length && !e.periodIds.length));
  const checked = d => (existing ? (existing.holidays || []).includes(d) : !!calHol(d));
  const prev = s.weeks[n - 1];
  const pinned = existing ? existing.placements.filter(p => p.pinned).length : 0;

  const m = modal({
    title: `Week ${n}: any holidays?`,
    wide: true,
    body: `<p style="margin-top:0">${esc(fmtDate(wd.start))} – ${esc(fmtDate(wd.end))}. Tick every day the college is closed. Sessions that no longer fit are carried over to Week ${n + 1}.</p>
      <div class="stack" id="days">${workDays.map(d => `<label class="holiday-day ${checked(d.key) ? 'on' : ''}"><input type="checkbox" data-hol="${d.key}" ${checked(d.key) ? 'checked' : ''}><b>${DAY_NAMES[d.key]}</b><span class="muted">${esc(fmtDate(wd.byDay[d.key]))}${calHol(d.key) ? ` · <span style="color:var(--warn)">${esc(calHol(d.key).name || 'Holiday')} (from calendar)</span>` : ''}</span></label>`).join('')}</div>
      ${otherCal.length ? `<div class="alert info" style="margin-top:12px"><b>Also this week (from the academic calendar):</b><ul>${otherCal.map(e => `<li>${esc(CAL_TYPES[e.type].label)}${e.name ? ' — ' + esc(e.name) : ''}: ${esc(fmtDate(e.from))}${e.to && e.to !== e.from ? ' – ' + esc(fmtDate(e.to)) : ''}, ${e.sectionIds.length ? esc(e.sectionIds.map(id => sectionName(s, id)).join(', ')) : 'all sections'}, ${e.periodIds.length ? esc(e.periodIds.join(', ')) : 'whole day'}</li>`).join('')}</ul>These periods are kept free automatically.</div>` : ''}
      <label class="f" style="margin-top:12px">Holiday note (shown to instructors)<input id="hnote" value="${esc(existing ? existing.holidayNote || '' : workDays.map(d => calHol(d.key)).filter(Boolean).map(h => h.name).filter(Boolean).join(', '))}" placeholder="e.g. Diwali"></label>
      ${mkDays.length ? `<h3 style="margin-top:16px">Make-up day</h3><div class="row">${mkDays.map(d => `<label class="row"><input type="checkbox" data-mk="${d.key}" ${existing && (existing.makeupDays || []).includes(d.key) ? 'checked' : ''}> ${DAY_NAMES[d.key]} ${esc(fmtDate(wd.byDay[d.key]))}${d.classLimit ? ` <span class="muted small">(${d.classLimit} periods)</span>` : ''}</label>`).join('')}</div>` : ''}
      ${prev && prev.unplaced.length ? `<div class="alert info" style="margin-top:12px">${prev.unplaced.length} session(s) carried over from Week ${n - 1} will be added.</div>` : ''}
      ${n > 1 && !prev ? `<div class="alert warn" style="margin-top:12px">Week ${n - 1} is not planned yet, so nothing is carried over from it.</div>` : ''}
      ${pinned ? `<label class="row" style="margin-top:12px"><input type="checkbox" id="keepPinned" checked> Keep the ${pinned} pinned session(s) where they are</label>` : ''}
      ${existing && existing.status !== 'draft' ? '<div class="alert warn" style="margin-top:12px">This week is already published. Regenerating replaces it — publish again afterwards.</div>' : ''}
      <div id="cap" style="margin-top:12px"></div>`,
    foot: `<button class="btn" data-action="__close">Cancel</button><button class="btn primary" data-action="go">${existing ? 'Regenerate' : 'Generate'} Week ${n}</button>`,
    actions: {
      go: (e, b) => busy(b, async () => {
        b.lastChild && (b.lastChild.textContent = ' Generating… (a few seconds)');
        const r = await api.post(`/api/semesters/${s.id}/weeks/${n}/generate`, { ...values(), confirmRepublish: true });
        s.weeks[n] = r.week;
        s.weekState = s.weekState || {};
        s.weekState[n] = r.weekState;
        if (s.weeks[n + 1]) s.weekState[n + 1] = { outdated: true };
        const st = r.week.stats;
        toast(st.carriedOver ? `Week ${n} ready: ${st.placed}/${st.totalSessions} scheduled, ${st.carriedOver} carried to Week ${n + 1}.` : `Week ${n} ready: all ${st.totalSessions} sessions scheduled.`, st.carriedOver ? '' : 'success');
        sel = null; undoStack = [];
        m.close(); done();
      }),
    },
  });
  const values = () => ({
    holidays: [...m.el.querySelectorAll('[data-hol]')].filter(c => c.checked).map(c => c.dataset.hol),
    makeupDays: [...m.el.querySelectorAll('[data-mk]')].filter(c => c.checked).map(c => c.dataset.mk),
    holidayNote: m.el.querySelector('#hnote').value,
    keepPinned: m.el.querySelector('#keepPinned') ? m.el.querySelector('#keepPinned').checked : true,
  });
  let timer = null;
  const check = async () => {
    const box = m.el.querySelector('#cap');
    if (!box) return;
    box.innerHTML = '<span class="spinner dark"></span> <span class="small muted">Checking capacity…</span>';
    try {
      const r = await api.post(`/api/semesters/${s.id}/weeks/${n}/capacity`, values());
      if (!r.days.length) box.innerHTML = '<div class="alert bad">No teaching days left. Untick a holiday or add a make-up day.</div>';
      else if (!r.warnings.length) box.innerHTML = `<div class="alert ok">${r.sessions} sessions on ${r.days.length} day(s) — there is room for all of them.</div>`;
      else box.innerHTML = `<div class="alert warn"><b>Not everything can fit:</b><ul>${r.warnings.map(w => `<li>${esc(w.text)}</li>`).join('')}</ul>${mkDays.length ? 'Tick a make-up day to fit more, or generate anyway — the rest will be carried over.' : 'Generate anyway — the rest will be carried over to next week.'}</div>`;
    } catch (err) { box.innerHTML = `<div class="alert bad">${esc(err.message)}</div>`; }
  };
  m.el.addEventListener('change', e => {
    if (e.target.dataset.hol) e.target.closest('.holiday-day').classList.toggle('on', e.target.checked);
    clearTimeout(timer); timer = setTimeout(check, 200);
  });
  check();
}

/* ───────── print ───────── */

function printAll(el, s, week) {
  const area = el.querySelector('#print-area');
  area.innerHTML = s.sections.map(sec => `<div class="print-page"><h2>${esc(s.name)} — ${esc(sec.name)} — Week ${week.weekNo}</h2>
    <p class="small">${esc(fmtDate(week.days[0]?.date))} – ${esc(fmtDate(week.days[week.days.length - 1]?.date))}${week.holidays.length ? ' · Holiday: ' + esc(week.holidays.map(d => DAY_NAMES[d]).join(', ')) : ''}</p>
    ${sectionGrid(s, week.weekNo, week, sec.id, { editable: false })}</div>`).join('');
  setTimeout(() => window.print(), 50);
}


/* ───────── day re-planner ───────── */

function replanModal(s, n, week, dayKey, done) {
  const days = week.days;
  let day = dayKey && days.some(d => d.key === dayKey) ? dayKey : (days.find(d => d.date >= new Date().toISOString().slice(0, 10)) || days[0]).key;
  const inst = institutionOf(s);
  const periods = (inst.slots || []).filter(x => x.kind === 'class');
  const teachingOn = k => S.data.instructors.filter(t => week.placements.some(p => p.instructorId === t.id && p.day === k)).sort((a, b) => a.name.localeCompare(b.name));
  const peopleHtml = () => {
    const date = days.find(d => d.key === day).date;
    const list = teachingOn(day);
    return list.length ? list.map(t => `<label class="row small" style="border:1px solid var(--line);border-radius:8px;padding:5px 9px"><input type="checkbox" data-leave="${t.id}" ${t.leaves.includes(date) ? 'checked' : ''}> ${esc(t.name)}${t.role === 'mentor' ? ' <span class="muted">(mentor)</span>' : ''}</label>`).join('') : '<span class="muted small">No one teaches this day.</span>';
  };
  const m = modal({
    title: `Re-plan a day — Week ${n}`,
    wide: true,
    body: `<p style="margin-top:0">Rearranges one day without rebuilding the week. Earlier days stay exactly as they are; later days change only if they must. Anything that still cannot fit moves to Week ${n + 1}.</p>
      <div class="small muted" style="margin-bottom:6px">Day</div>
      <div class="seg" id="dseg">${days.map(d => `<button type="button" class="${d.key === day ? 'on' : ''}" data-action="pick" data-d="${d.key}">${DAY_NAMES[d.key]} ${esc(fmtDate(d.date))}</button>`).join('')}</div>
      <h3 style="margin-top:16px">Who is on leave that day?</h3>
      <div class="row" id="people">${peopleHtml()}</div>
      <h3 style="margin-top:16px">Anything else happening?</h3>
      <div class="stack">
        <label class="row"><input type="checkbox" id="hol"> The whole day is a holiday for everyone</label>
        <div class="row"><label class="row"><input type="checkbox" id="evon"> Block some periods for</label>
          <select id="evtype">${Object.entries(CAL_TYPES).map(([k, t]) => `<option value="${k}" ${k === 'event' ? 'selected' : ''}>${t.label}</option>`).join('')}</select>
          <input id="evname" placeholder="name, e.g. Guest lecture" style="width:200px"></div>
        <div class="row small" id="evdetail" style="opacity:.5">
          <span class="muted">Periods:</span>${periods.map(p => `<label class="row"><input type="checkbox" data-per="${p.id}"> ${esc(p.label)}</label>`).join('')}
          <span class="muted" style="margin-left:10px">Sections:</span><label class="row"><input type="checkbox" id="evall" checked> All</label>${s.sections.map(x => `<label class="row"><input type="checkbox" data-sec="${x.id}"> ${esc(x.name)}</label>`).join('')}
        </div>
        <label class="f">Note for instructors (optional)<input id="note" placeholder="e.g. Annual day rehearsal"></label>
      </div>`,
    foot: '<button class="btn" data-action="__close">Cancel</button><button class="btn primary" data-action="go">Re-plan this day</button>',
    actions: {
      pick: (e, b) => { day = b.dataset.d; m.el.querySelectorAll('#dseg button').forEach(x => x.classList.toggle('on', x === b)); m.el.querySelector('#people').innerHTML = peopleHtml(); },
      go: (e, b) => busy(b, async () => {
        const leaveInstructorIds = [...m.el.querySelectorAll('[data-leave]')].filter(c => c.checked).map(c => c.dataset.leave);
        const body = { day, leaveInstructorIds, holiday: m.el.querySelector('#hol').checked, holidayNote: m.el.querySelector('#note').value };
        if (m.el.querySelector('#evon').checked) {
          const periodIds = [...m.el.querySelectorAll('[data-per]')].filter(c => c.checked).map(c => c.dataset.per);
          const sectionIds = m.el.querySelector('#evall').checked ? [] : [...m.el.querySelectorAll('[data-sec]')].filter(c => c.checked).map(c => c.dataset.sec);
          if (!periodIds.length) throw new Error('Pick the periods to block.');
          body.event = { type: m.el.querySelector('#evtype').value, name: m.el.querySelector('#evname').value || m.el.querySelector('#note').value, periodIds, sectionIds };
        }
        const r = await api.post(`/api/semesters/${s.id}/weeks/${n}/replan-day`, body);
        s.weeks[n] = r.week;
        S.data.instructors = r.instructors;
        s.calendar = r.calendar;
        if (s.weeks[n + 1]) { s.weekState = s.weekState || {}; s.weekState[n + 1] = { outdated: true }; }
        const st = r.week.stats;
        toast(st.carriedOver ? `${DAY_NAMES[day]} re-planned. ${st.carriedOver} session(s) move to Week ${n + 1}.` : `${DAY_NAMES[day]} re-planned — everything still fits this week.`, 'success');
        S.ttView = 'day'; S.ttDay = r.week.days.some(d => d.key === day) ? day : null;
        m.close(); done();
      }),
    },
  });
  m.el.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'evon') m.el.querySelector('#evdetail').style.opacity = t.checked ? 1 : 0.5;
    if (t.id === 'evall' && t.checked) m.el.querySelectorAll('[data-sec]').forEach(c => { c.checked = false; });
    if (t.dataset.sec && t.checked) m.el.querySelector('#evall').checked = false;
    if (t.id === 'hol' && t.checked) m.el.querySelector('#evon').checked = false;
  });
}

async function emailDay(s, n, week, dayKey, btn) {
  if (!dayKey) return;
  const count = S.data.instructors.filter(t => week.placements.some(p => p.instructorId === t.id && p.day === dayKey)).length;
  if (!await confirmBox(`Email ${DAY_NAMES[dayKey]}'s schedule?`, `${count} instructor(s) teaching that day will get their schedule for the day.`, { okText: 'Send emails' })) return;
  busy(btn, async () => {
    const r = await api.post(`/api/semesters/${s.id}/weeks/${n}/notify-day`, { day: dayKey });
    const bad = r.results.filter(x => !x.ok);
    toast(bad.length ? `Sent ${r.results.length - bad.length}, failed ${bad.length}: ${bad.map(x => x.name + ' (' + x.error + ')').join(', ')}` : `Sent to ${r.results.length} instructor(s).`, bad.length ? 'error' : 'success');
  });
}

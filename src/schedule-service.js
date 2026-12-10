'use strict';
const path = require('path');
const { Worker } = require('worker_threads');
const engine = require('./engine');

const TIME_LIMIT = Number(process.env.ENGINE_TIME_MS || 6000);

function findInstitution(db, sem) {
  return db.institutions.find(i => i.id === sem.institutionId) || db.institutions[0];
}

/** Rotating fixed slots (e.g. sports for 2 sections per week): pick this week's sections. */
function resolveFixedEvents(sem, weekNo) {
  const out = [];
  for (const ev of sem.fixedEvents || []) {
    if (!ev.rotate || !(ev.rotate.size > 0)) { out.push(ev); continue; }
    const order = ev.sectionIds && ev.sectionIds.length ? ev.sectionIds : sem.sections.map(s => s.id);
    const size = Math.max(1, ev.rotate.size | 0);
    const groups = [];
    for (let i = 0; i < order.length; i += size) groups.push(order.slice(i, i + size));
    const group = groups.length ? groups[(weekNo - 1) % groups.length] : [];
    if (group.length) out.push({ ...ev, sectionIds: group, rotation: { groupNo: ((weekNo - 1) % groups.length) + 1, groups: groups.length } });
  }
  return out;
}

/** Sections with their own timing (staggered breaks/lunch): { sectionId: days with that timing's periods } */
function sectionDaysFor(db, sem, days) {
  const out = {};
  for (const sec of sem.sections || []) {
    const tid = (sem.sectionTimings || {})[sec.id];
    if (!tid || tid === sem.institutionId) continue;
    const prof = db.institutions.find(i => i.id === tid);
    if (!prof) continue;
    out[sec.id] = days.map(d => ({ ...d, periods: engine.periodsForDay(prof, d.key) }));
  }
  return out;
}
function sectionSlotsFor(db, sem) {
  const out = {};
  for (const sec of sem.sections || []) {
    const tid = (sem.sectionTimings || {})[sec.id];
    if (!tid || tid === sem.institutionId) continue;
    const prof = db.institutions.find(i => i.id === tid);
    if (prof) out[sec.id] = JSON.parse(JSON.stringify(prof.slots));
  }
  return out;
}
const daysOf = (week, sectionId) => (week.sectionDays && week.sectionDays[sectionId]) || week.days;
const slotsOf = (week, sectionId) => (week.sectionSlots && week.sectionSlots[sectionId]) || week.slots;

function semesterForEngine(sem, fixedEvents) {
  return {
    id: sem.id, name: sem.name, startDate: sem.startDate,
    sections: sem.sections, subjects: sem.subjects,
    fixedEvents: fixedEvents || sem.fixedEvents || [], rules: sem.rules || {},
  };
}

function runSolver(ctx, opts) {
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, 'solver-worker.js'), { workerData: { ctx, opts } });
    const timer = setTimeout(() => { w.terminate(); reject(new Error('The scheduler took too long. Try again or reduce the data.')); }, opts.timeLimitMs * 3 + 15000);
    w.once('message', m => { clearTimeout(timer); w.terminate(); m.ok ? resolve(m.result) : reject(new Error(m.error)); });
    w.once('error', e => { clearTimeout(timer); reject(e); });
  });
}

const CAL_COLORS = { holiday: '#fde68a', exam: '#fecaca', event: '#bbf7d0', hackathon: '#ddd6fe', other: '#e2e8f0' };
const CAL_LABELS = { holiday: 'Holiday', exam: 'Internal exam', event: 'Event', hackathon: 'Hackathon', other: 'Other' };

/** Is this calendar entry a full holiday for everyone (handled by removing the day)? */
const isFullHoliday = e => e.type === 'holiday' && !(e.sectionIds || []).length && !(e.periodIds || []).length;

/** Calendar entries that block part of a week (exams, events, hackathons, partial holidays) -> per-date blocks. */
function calendarBlocksForDays(sem, days) {
  const dates = new Set(days.map(d => d.date));
  const out = [];
  for (const e of sem.calendar || []) {
    if (isFullHoliday(e)) continue;
    const to = e.to || e.from;
    for (let d = e.from; d && d <= to; d = engine.addDays(d, 1)) {
      if (!dates.has(d)) continue;
      out.push({ id: e.id, date: d, sectionIds: e.sectionIds || [], periodIds: e.periodIds || [], label: e.name || CAL_LABELS[e.type] || 'Event', type: e.type, color: CAL_COLORS[e.type] || CAL_COLORS.other });
    }
  }
  return out;
}

const strip = u => ({ sectionId: u.sectionId, subjectId: u.subjectId, kind: u.kind, len: u.len || 1 });
const stamp = w => (w ? (w.editedAt || w.generatedAt || '') : '');

/** Instructors with the times they already teach in OTHER semesters on these dates (by clock time). */
function instructorsWithBusy(db, sem, days) {
  const dates = new Set(days.map(d => d.date));
  const busy = {};
  for (const other of db.semesters) {
    if (other.id === sem.id) continue;
    for (const w of Object.values(other.weeks || {})) {
      for (const p of w.placements || []) {
        if (!p.instructorId || !dates.has(p.date)) continue;
        const day = (daysOf(w, p.sectionId) || []).find(d => d.key === p.day);
        if (!day) continue;
        const i = day.periods.findIndex(x => x.id === p.periodId);
        if (i < 0) continue;
        const first = day.periods[i], last = day.periods[i + (p.len || 1) - 1] || first;
        const st = engine.toMin(first.start), en = engine.toMin(last.end);
        if (st == null || en == null) continue;
        (busy[p.instructorId] = busy[p.instructorId] || []).push({ date: p.date, start: st, end: en, semester: other.name, kind: p.kind, periods: p.len || 1 });
      }
    }
  }
  return db.instructors.map(t => (busy[t.id] ? { ...t, busy: busy[t.id] } : t));
}

function weekContext(db, sem, weekNo, { holidays = [], makeupDays = [] } = {}) {
  const profile = findInstitution(db, sem);
  if (!profile) throw new Error('This semester has no college timing. Add one under Colleges & Timings.');
  if (!sem.startDate) throw new Error('Set the semester start date first (Semesters & Sections).');
  const days = engine.buildWeekDays(sem, profile, weekNo, holidays, makeupDays);
  const prev = sem.weeks[weekNo - 1];
  const carryIn = prev ? (prev.unplaced || []).map(strip) : [];
  return { profile, days, carryIn, prev };
}

function capacity(db, sem, weekNo, opts) {
  const { profile, days, carryIn } = weekContext(db, sem, weekNo, opts);
  const units = engine.weeklyDemand(sem, carryIn);
  const out = engine.capacityCheck({ semester: semesterForEngine(sem, resolveFixedEvents(sem, weekNo)), profile, instructors: instructorsWithBusy(db, sem, days), days, units, calendarBlocks: calendarBlocksForDays(sem, days), sectionDays: sectionDaysFor(db, sem, days) });
  return { ...out, carryIn: carryIn.length };
}

async function generateWeek(db, sem, weekNo, { holidays = [], holidayNote = '', makeupDays = [], keepPinned = true } = {}) {
  const { profile, days, carryIn, prev } = weekContext(db, sem, weekNo, { holidays, makeupDays });
  if (!days.length) throw new Error('No teaching days left in this week (all days are holidays). Mark the week as a holiday week instead.');
  const units = engine.weeklyDemand(sem, carryIn);
  const existing = sem.weeks[weekNo];
  if (keepPinned && existing) {
    const used = new Set();
    for (const p of (existing.placements || []).filter(x => x.pinned)) {
      const idx = units.findIndex((u, i) => !used.has(i) && u.sectionId === p.sectionId && u.subjectId === p.subjectId && u.kind === p.kind && u.len === p.len);
      if (idx >= 0) { used.add(idx); units[idx].start = { day: p.day, periodId: p.periodId }; units[idx].pinned = true; units[idx].userPinned = true; }
    }
  }
  const fixedEvents = resolveFixedEvents(sem, weekNo);
  const semE = semesterForEngine(sem, fixedEvents);
  const calendarBlocks = calendarBlocksForDays(sem, days);
  const sectionDays = sectionDaysFor(db, sem, days);
  const ctx = { semester: semE, profile, instructors: instructorsWithBusy(db, sem, days), days, units, rules: sem.rules, calendarBlocks, sectionDays };
  const cap = engine.capacityCheck(ctx);
  const result = await runSolver(ctx, { timeLimitMs: TIME_LIMIT });
  return {
    weekNo,
    startDate: engine.weekStart(sem, weekNo),
    holidays, holidayNote, makeupDays,
    slots: JSON.parse(JSON.stringify(profile.slots)),
    days,
    sectionDays,
    sectionSlots: sectionSlotsFor(db, sem),
    fixedEvents: JSON.parse(JSON.stringify(fixedEvents)),
    calendarBlocks,
    placements: result.placements,
    unplaced: result.unplaced,
    carryIn,
    prevStamp: stamp(prev),
    stats: result.stats,
    issues: result.issues,
    preferences: result.preferences.slice(0, 50),
    warnings: cap.warnings,
    status: 'draft',
    generatedAt: new Date().toISOString(),
    editedAt: null,
    publish: null,
  };
}

/** Re-check a hand-edited week and refresh its issues. */
function revalidateWeek(db, sem, week) {
  const profile = findInstitution(db, sem);
  const ctx = { semester: semesterForEngine(sem, week.fixedEvents), profile, instructors: instructorsWithBusy(db, sem, week.days), days: week.days, rules: sem.rules, calendarBlocks: week.calendarBlocks || [], sectionDays: week.sectionDays || {} };
  const ev = engine.evaluatePlacements(ctx, week.placements, week.unplaced);
  week.issues = ev.issues;
  week.preferences = ev.preferences.slice(0, 50);
  week.stats = {
    ...(week.stats || {}),
    totalSessions: week.placements.length + week.unplaced.length,
    placed: week.placements.length,
    carriedOver: week.unplaced.length,
    absoluteIssues: ev.counts.absolute,
    strictIssues: ev.counts.strict,
    flexibleIssues: ev.counts.flexible,
  };
  return week;
}

/**
 * Re-plan ONE day of an existing week (instructor on leave, surprise event, holiday...).
 * Days before it are locked; days after it keep their sessions, but their free periods can take
 * sessions that no longer fit. Anything that still cannot fit is carried over to next week.
 */
async function replanDay(db, sem, weekNo, dayKey, { holiday = false, holidayNote = '' } = {}) {
  const week = sem.weeks[weekNo];
  if (!week) throw new Error('Generate this week first.');
  const profile = findInstitution(db, sem);
  const target = week.days.find(d => d.key === dayKey);
  if (!target) throw new Error('That day is not a teaching day in this week.');
  const days = holiday ? week.days.filter(d => d.key !== dayKey) : week.days;
  const holidays = holiday ? [...new Set([...(week.holidays || []), dayKey])] : (week.holidays || []);
  const lockedDays = days.filter(d => d.date < target.date).map(d => d.key);
  const units = [];
  const past = new Set(lockedDays);
  for (const p of week.placements) {
    const base = { sectionId: p.sectionId, subjectId: p.subjectId, kind: p.kind, len: p.len, instructorId: p.instructorId, makeup: p.makeup, userPinned: !!p.pinned };
    if (past.has(p.day)) units.push({ ...base, start: { day: p.day, periodId: p.periodId }, pinned: true });          // already taught: fixed
    else if (p.day === dayKey || !days.some(d => d.key === p.day)) units.push({ ...base, start: null });                // the day being re-planned
    else if (p.pinned) units.push({ ...base, start: { day: p.day, periodId: p.periodId }, pinned: true });            // pinned by you: fixed
    else units.push({ ...base, start: { day: p.day, periodId: p.periodId }, prefer: { day: p.day, periodId: p.periodId } }); // later days: move only if needed
  }
  for (const u of week.unplaced || []) units.push({ ...strip(u), instructorId: u.instructorId, makeup: !!u.makeup, userPinned: false });
  const calendarBlocks = calendarBlocksForDays(sem, days);
  const sectionDays = {};
  for (const [sid, sd] of Object.entries(week.sectionDays || {})) sectionDays[sid] = sd.filter(d => days.some(x => x.key === d.key));
  const ctx = { semester: semesterForEngine(sem, week.fixedEvents), profile, instructors: instructorsWithBusy(db, sem, days), days, units, rules: sem.rules, calendarBlocks, lockedDays, sectionDays };
  const result = await runSolver(ctx, { timeLimitMs: TIME_LIMIT });
  return {
    ...week,
    days, holidays, sectionDays,
    holidayNote: holiday && holidayNote ? [week.holidayNote, holidayNote].filter(Boolean).join('; ') : week.holidayNote,
    calendarBlocks,
    placements: result.placements,
    unplaced: result.unplaced,
    stats: { ...result.stats },
    issues: result.issues,
    preferences: result.preferences.slice(0, 50),
    editedAt: new Date().toISOString(),
    status: week.status === 'draft' ? 'draft' : 'changed',
    lastReplan: { day: dayKey, at: new Date().toISOString() },
  };
}

function weekStatus(sem, weekNo) {
  const w = sem.weeks[weekNo];
  if (!w) return null;
  const prev = sem.weeks[weekNo - 1];
  return { outdated: !!prev && stamp(prev) !== (w.prevStamp || '') };
}

/* ── instructor views ── */

function sessionsForInstructor(sem, week, instructorId) {
  const subj = id => sem.subjects.find(s => s.id === id) || { name: id, code: '' };
  const sec = id => (sem.sections.find(s => s.id === id) || { name: id }).name;
  const out = [];
  for (const p of week.placements) {
    if (p.instructorId !== instructorId) continue;
    const day = daysOf(week, p.sectionId).find(d => d.key === p.day);
    if (!day) continue;
    const pi = day.periods.findIndex(x => x.id === p.periodId);
    const first = day.periods[pi], last = day.periods[pi + (p.len || 1) - 1] || first;
    const s = subj(p.subjectId);
    out.push({ day: p.day, date: day.date, periodId: p.periodId, order: pi, start: first.start, end: last.end, subject: s.name, code: s.code, kind: p.kind, section: sec(p.sectionId), len: p.len || 1, makeup: !!p.makeup });
  }
  out.sort((a, b) => engine.DAY_KEYS.indexOf(a.day) - engine.DAY_KEYS.indexOf(b.day) || a.order - b.order);
  return out;
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function workloadMessage(sem, week, instructor, { day } = {}) {
  let rows = sessionsForInstructor(sem, week, instructor.id);
  let title = `Week ${week.weekNo} (${week.days[0]?.date || week.startDate} to ${week.days[week.days.length - 1]?.date || ''})`;
  if (day) {
    rows = rows.filter(r => r.day === day);
    const d = week.days.find(x => x.key === day);
    title = `${engine.DAY_NAMES[day]} ${d ? d.date : ''}`;
  }
  const kindLabel = k => (k === 'practice' ? 'Practice' : 'Lecture');
  const lecP = rows.filter(r => r.kind === 'lecture').reduce((a, r) => a + r.len, 0);
  const pracP = rows.filter(r => r.kind === 'practice').reduce((a, r) => a + r.len, 0);
  const summary = `${lecP + pracP} periods ${day ? 'on this day' : 'this week'} (${lecP} lecture, ${pracP} practice)`;
  const text = [`Dear ${instructor.name},`, '', `Your teaching schedule for ${sem.name}, ${title}:`, '',
    summary, '',
    ...rows.map(r => `${engine.DAY_NAMES[r.day]} ${r.date} | ${r.start}-${r.end} | ${r.subject} (${r.section}) | ${kindLabel(r.kind)}${r.makeup ? ' | make-up' : ''}`),
    '', week.holidays && week.holidays.length ? `Holidays this week: ${week.holidays.map(d => engine.DAY_NAMES[d]).join(', ')}${week.holidayNote ? ' — ' + week.holidayNote : ''}` : '',
    'Academic Office'].join('\n');
  const html = `<div style="font-family:Arial,sans-serif;color:#1f2937;max-width:640px">
  <h2 style="color:#00236f;margin:0 0 8px">Your teaching schedule</h2>
  <p>Dear <b>${esc(instructor.name)}</b>,</p>
  <p>Here is your schedule for <b>${esc(sem.name)}</b>, ${esc(title)}.</p>
  <p style="background:#eef2ff;padding:8px 12px;border-radius:6px"><b>${esc(summary)}</b></p>
  ${week.holidays && week.holidays.length ? `<p style="background:#fff7ed;padding:8px 12px;border-radius:6px">Holiday: ${esc(week.holidays.map(d => engine.DAY_NAMES[d]).join(', '))}${week.holidayNote ? ' — ' + esc(week.holidayNote) : ''}</p>` : ''}
  <table style="border-collapse:collapse;width:100%;font-size:14px">
    <tr style="background:#eef2ff"><th align="left" style="padding:6px">Day</th><th align="left" style="padding:6px">Time</th><th align="left" style="padding:6px">Subject</th><th align="left" style="padding:6px">Section</th><th align="left" style="padding:6px">Type</th></tr>
    ${rows.map(r => `<tr style="border-top:1px solid #e5e7eb"><td style="padding:6px">${esc(engine.DAY_NAMES[r.day])}<br><span style="color:#6b7280">${esc(r.date)}</span></td><td style="padding:6px">${esc(r.start)}–${esc(r.end)}</td><td style="padding:6px">${esc(r.subject)}${r.makeup ? ' <i>(make-up)</i>' : ''}</td><td style="padding:6px">${esc(r.section)}</td><td style="padding:6px">${kindLabel(r.kind)}</td></tr>`).join('')}
  </table>
  <p>Academic Office</p></div>`;
  const wa = [`Dear ${instructor.name}, your teaching schedule for ${sem.name}, ${title}:`, summary,
    ...rows.map(r => `${r.day} ${r.start}-${r.end} ${r.code || r.subject} ${r.section} (${kindLabel(r.kind)})`)].join('\n').slice(0, 1500);
  return { subject: `Your teaching schedule — ${title}`, text, html, wa, count: rows.length, periods: lecP + pracP };
}

module.exports = { daysOf, slotsOf, resolveFixedEvents, generateWeek, revalidateWeek, replanDay, capacity, weekStatus, sessionsForInstructor, workloadMessage, findInstitution, calendarBlocksForDays, isFullHoliday, CAL_LABELS, CAL_COLORS };

'use strict';
const engine = require('./engine');
const { newId } = require('./ids');

class BadRequest extends Error { constructor(msg) { super(msg); this.status = 400; } }

const str = (v, max = 200) => (v == null ? '' : String(v).trim().slice(0, max));
const int = (v, min, max, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const time = v => (/^\d{1,2}:\d{2}$/.test(str(v)) ? str(v).padStart(5, '0') : '');
const date = v => (/^\d{4}-\d{2}-\d{2}$/.test(str(v)) ? str(v) : '');
const color = v => (/^#[0-9a-fA-F]{6}$/.test(str(v)) ? str(v) : '');
const id = (v, prefix) => (/^[A-Za-z0-9_-]{1,40}$/.test(str(v)) ? str(v) : newId(prefix));
const arr = v => (Array.isArray(v) ? v : []);

function institution(b) {
  const name = str(b.name, 100);
  if (!name) throw new BadRequest('College name is required.');
  const seen = new Set();
  const slots = arr(b.slots).map(s => {
    const kind = s.kind === 'break' ? 'break' : 'class';
    let sid = str(s.id, 20).replace(/[^A-Za-z0-9_-]/g, '') || newId(kind === 'class' ? 'P' : 'B');
    while (seen.has(sid)) sid += '_';
    seen.add(sid);
    const o = { id: sid, kind, label: str(s.label, 40) || sid, start: time(s.start), end: time(s.end) };
    if (kind === 'break') o.rest = !!s.rest;
    return o;
  });
  if (!slots.some(s => s.kind === 'class')) throw new BadRequest('Add at least one class period.');
  let prev = null;
  for (const s of slots) {
    const a = engine.toMin(s.start), e = engine.toMin(s.end);
    if (a == null || e == null) throw new BadRequest(`Set start and end time for "${s.label}".`);
    if (e <= a) throw new BadRequest(`"${s.label}" ends before it starts.`);
    if (prev != null && a < prev) throw new BadRequest(`"${s.label}" starts before the previous slot ends. Keep slots in time order.`);
    prev = e;
  }
  const days = engine.DAY_KEYS.map(k => {
    const d = arr(b.days).find(x => x && x.key === k) || {};
    const mode = ['working', 'makeup', 'off'].includes(d.mode) ? d.mode : 'off';
    const o = { key: k, mode };
    const lim = int(d.classLimit, 0, 30, 0);
    if (lim) o.classLimit = lim;
    return o;
  });
  if (!days.some(d => d.mode === 'working')) throw new BadRequest('Select at least one working day.');
  return { id: id(b.id, 'col'), name, slots, days };
}

function instructor(b) {
  const name = str(b.name, 80).toUpperCase();
  if (!name) throw new BadRequest('Instructor name is required.');
  return {
    id: id(b.id, 'ins'), name,
    role: b.role === 'mentor' ? 'mentor' : 'instructor',
    email: str(b.email, 120), phone: str(b.phone, 30),
    unavailable: arr(b.unavailable).map(u => ({ day: engine.DAY_KEYS.includes(u.day) ? u.day : null, periodId: str(u.periodId, 20) || '*' })).filter(u => u.day),
    leaves: [...new Set(arr(b.leaves).map(date).filter(Boolean))].sort(),
  };
}

function semester(b, db) {
  const name = str(b.name, 100);
  if (!name) throw new BadRequest('Semester name is required.');
  const instIds = new Set(db.instructors.map(t => t.id));
  const ins = v => (instIds.has(v) ? v : null);
  const names = new Set();
  const sections = arr(b.sections).map(s => ({ id: id(s.id, 'sec'), name: str(s.name, 40) })).filter(s => s.name && !names.has(s.name.toLowerCase()) && names.add(s.name.toLowerCase()));
  const secIds = new Set(sections.map(s => s.id));
  const codes = new Set();
  const subjects = arr(b.subjects).map(s => {
    const code = str(s.code, 30), nm = str(s.name, 120);
    if (!code || !nm) throw new BadRequest('Every subject needs a code and a name.');
    if (codes.has(code.toLowerCase())) throw new BadRequest(`Subject code ${code} is used twice.`);
    codes.add(code.toLowerCase());
    const overrides = {};
    for (const [sid, o] of Object.entries(s.overrides || {})) {
      if (!secIds.has(sid) || !o) continue;
      const li = ins(o.lectureInstructorId), pi = ins(o.practiceInstructorId);
      if (li || pi) overrides[sid] = { lectureInstructorId: li, practiceInstructorId: pi };
    }
    return {
      id: id(s.id, 'sub'), code, name: nm, color: color(s.color) || '#c7d2fe',
      lecturesPerWeek: int(s.lecturesPerWeek, 0, 30, 0),
      practicePerWeek: int(s.practicePerWeek, 0, 30, 0),
      practiceLen: int(s.practiceLen, 1, 4, 1),
      assignMode: ['single', 'split', 'mentor'].includes(s.assignMode) ? s.assignMode : 'single',
      lectureInstructorId: ins(s.lectureInstructorId),
      practiceInstructorId: ins(s.practiceInstructorId),
      overrides,
    };
  });
  const fixedEvents = arr(b.fixedEvents).map(e => ({
    id: id(e.id, 'fix'), label: str(e.label, 60) || 'Fixed', color: color(e.color) || '#e2e8f0',
    day: engine.DAY_KEYS.includes(e.day) ? e.day : 'Mon', periodId: str(e.periodId, 20),
    sectionIds: arr(e.sectionIds).filter(x => secIds.has(x)), instructorId: ins(e.instructorId),
    ...(e.rotate && int(e.rotate.size, 0, 60, 0) > 0 ? { rotate: { size: int(e.rotate.size, 1, 60, 1) } } : {}),
  })).filter(e => e.periodId);
  const periodIds = new Set(((db.institutions.find(i => i.id === b.institutionId) || db.institutions[0] || {}).slots || []).filter(x => x.kind === 'class').map(x => x.id));
  const CAL_TYPES = ['holiday', 'exam', 'event', 'hackathon', 'other'];
  const calendar = arr(b.calendar).map(e => {
    const from = date(e.from), to = date(e.to) || from;
    if (!from) return null;
    return {
      id: id(e.id, 'cal'), type: CAL_TYPES.includes(e.type) ? e.type : 'other', name: str(e.name, 80),
      from, to: to < from ? from : to,
      sectionIds: arr(e.sectionIds).filter(x => secIds.has(x)),
      periodIds: arr(e.periodIds).map(x => str(x, 20)).filter(x => periodIds.has(x)),
    };
  }).filter(Boolean).sort((a, b2) => a.from.localeCompare(b2.from));
  const rules = {};
  for (const [k, def] of Object.entries(engine.DEFAULT_RULES)) {
    const r = (b.rules || {})[k] || {};
    rules[k] = {
      on: r.on === undefined ? def.on : !!r.on,
      mode: ['strict', 'flexible', 'preferred'].includes(r.mode) ? r.mode : def.mode,
    };
    if ('value' in def) rules[k].value = int(r.value, 1, 12, def.value);
  }
  const institutionId = db.institutions.some(i => i.id === b.institutionId) ? b.institutionId : (db.institutions[0] || {}).id;
  const startDate = date(b.startDate), endDate = date(b.endDate);
  if (startDate && endDate && endDate < startDate) throw new BadRequest('The end date is before the start date.');
  let weeksCount = int(b.weeksCount, 1, 60, 16);
  if (startDate && endDate) weeksCount = Math.min(60, Math.max(1, Math.floor((Date.parse(endDate) - Date.parse(engine.mondayOf(startDate))) / (7 * 864e5)) + 1));
  return {
    id: id(b.id, 'sem'), name, universityName: str(b.universityName, 120), institutionId,
    sectionTimings: Object.fromEntries(Object.entries(b.sectionTimings || {}).filter(([sid, tid]) => secIds.has(sid) && tid !== institutionId && db.institutions.some(i => i.id === tid))),
    startDate, endDate, weeksCount,
    sections, subjects, fixedEvents, calendar, rules,
  };
}

module.exports = { institution, instructor, semester, BadRequest, str, date };

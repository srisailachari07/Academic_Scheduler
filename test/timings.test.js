'use strict';
// Different universities = different period counts, lengths, breaks and working days.
// Each timing pattern must schedule correctly, and an instructor shared by two universities
// must never overlap in real clock time, even when the two timetables' periods don't line up.
const assert = require('assert');
const svc = require('../src/schedule-service');
const engine = require('../src/engine');

const days = (sat, satLimit) => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map(k => ({ key: k, mode: 'working' }))
  .concat([{ key: 'Sat', mode: sat, ...(satLimit ? { classLimit: satLimit } : {}) }, { key: 'Sun', mode: 'off' }]);
const cls = (id, start, end) => ({ id, kind: 'class', label: id, start, end });
const brk = (id, start, end, rest) => ({ id, kind: 'break', label: id, start, end, rest });

const TIMINGS = [
  { id: 'u6', name: 'University A: 6 x 60 min, Sat half day', days: days('working', 3), slots: [cls('H1', '09:30', '10:30'), cls('H2', '10:30', '11:30'), brk('T', '11:30', '11:45', false), cls('H3', '11:45', '12:45'), brk('L', '12:45', '13:30', true), cls('H4', '13:30', '14:30'), cls('H5', '14:30', '15:30'), cls('H6', '15:30', '16:30')] },
  { id: 'u9', name: 'University B: 9 x 45 min, two short breaks', days: days('off'), slots: [cls('1', '08:30', '09:15'), cls('2', '09:15', '10:00'), cls('3', '10:00', '10:45'), brk('b1', '10:45', '11:00', false), cls('4', '11:00', '11:45'), cls('5', '11:45', '12:30'), brk('lunch', '12:30', '13:15', true), cls('6', '13:15', '14:00'), cls('7', '14:00', '14:45'), brk('b2', '14:45', '14:55', false), cls('8', '14:55', '15:40'), cls('9', '15:40', '16:25')] },
  { id: 'u5', name: 'University C: 5 long periods, 55/60/90 min mixed', days: days('makeup', 3), slots: [cls('A', '09:00', '10:00'), cls('B', '10:00', '11:00'), brk('t', '11:00', '11:20', false), cls('C', '11:20', '12:50'), brk('l', '12:50', '13:40', true), cls('D', '13:40', '14:35'), cls('E', '14:35', '15:30')] },
  { id: 'u7', name: 'University D: 7 periods, Mon-Sat full', days: days('working'), slots: [cls('p1', '09:10', '10:00'), cls('p2', '10:00', '10:50'), cls('p3', '10:50', '11:40'), brk('tea', '11:40', '11:55', false), cls('p4', '11:55', '12:45'), brk('lunch', '12:45', '13:35', true), cls('p5', '13:35', '14:25'), cls('p6', '14:25', '15:15'), cls('p7', '15:15', '16:05')] },
];

const T = (id) => ({ id, name: id, role: 'instructor', email: '', phone: '', unavailable: [], leaves: [] });
const subj = (id, L, P, li, len = 1, pi = null) => ({ id, code: id, name: id, color: '#a5d8ff', lecturesPerWeek: L, practicePerWeek: P, practiceLen: len, lectureInstructorId: li, practiceInstructorId: pi, overrides: {}, assignMode: 'single' });

function semesterFor(t, i, shared) {
  const capacity = t.days.filter(d => d.mode === 'working').reduce((a, d) => a + (d.classLimit || t.slots.filter(s => s.kind === 'class').length), 0);
  // fill ~80% of the week with a mix of 2L+2P, 2L+1P, 3L+1P, 3L+0P subjects
  const subjects = [];
  const mix = [[2, 2], [2, 1], [3, 1], [3, 0], [2, 2], [3, 1], [2, 1], [4, 0]];
  let used = 0, k = 0;
  while (used + mix[k % mix.length][0] + mix[k % mix.length][1] <= capacity * 0.8) {
    const [L, P] = mix[k % mix.length];
    // realistic sharing: one instructor teaches a subject at University A and another at University C
    const teacher = (t.id === 'u6' && k === 0) || (t.id === 'u5' && k === 1) ? shared : `${t.id}_t${k}`;
    subjects.push(subj(`${t.id}_S${k}`, L, P, teacher, P === 2 && k % 2 ? 2 : 1));
    used += L + P; k++;
  }
  return {
    id: 'sem_' + t.id, name: t.name, universityName: t.name.split(':')[0], institutionId: t.id, startDate: '2027-01-04', weeksCount: 16,
    sections: Array.from({ length: 3 }, (_, n) => ({ id: `${t.id}_sec${n}`, name: `Sec ${n + 1}` })),
    subjects, fixedEvents: [], calendar: [], rules: {}, weeks: {},
  };
}

(async () => {
  const db = { institutions: TIMINGS, instructors: [T('SHARED')], semesters: [] };
  TIMINGS.forEach((t, i) => {
    const s = semesterFor(t, i, 'SHARED');
    for (const sub of s.subjects) for (const id of [sub.lectureInstructorId]) if (id && !db.instructors.some(x => x.id === id)) db.instructors.push(T(id));
    db.semesters.push(s);
  });
  // generate all four universities for the same week, one after another (each sees the others' bookings)
  for (const s of db.semesters) {
    s.weeks[1] = await svc.generateWeek(db, s, 1, {});
    const st = s.weeks[1].stats;
    const periods = engine.classPeriods(db.institutions.find(i => i.id === s.institutionId));
    console.log(`${s.name.padEnd(48)} ${periods.length} periods/day, days ${s.weeks[1].days.map(d => d.key + (d.periods.length !== periods.length ? '(' + d.periods.length + ')' : '')).join(' ')} → ${st.placed}/${st.totalSessions} placed, carried ${st.carriedOver}, strict ${st.strictIssues}`);
    assert.strictEqual(st.absoluteIssues, 0, s.name + ': clash');
    assert.strictEqual(st.strictIssues, 0, s.name + ': strict rule broken');
    // A session may only be left over when the pre-check already said it cannot fit
    // (e.g. the shared instructor is booked at the other university at overlapping times).
    const preWarned = (s.weeks[1].warnings || []).some(w => w.type === 'instructor');
    if (st.carriedOver) console.log(`   (pre-check warned: ${s.weeks[1].warnings.map(w => w.text).join(' / ')})`);
    assert.ok(st.carriedOver === 0 || preWarned, s.name + ': not everything placed and no warning was given');
  }
  // the shared instructor: no overlap in clock time across universities
  const toMin = engine.toMin;
  const slots = [];
  for (const s of db.semesters) for (const p of s.weeks[1].placements) {
    if (p.instructorId !== 'SHARED') continue;
    const day = s.weeks[1].days.find(d => d.key === p.day);
    const i = day.periods.findIndex(x => x.id === p.periodId);
    slots.push({ date: p.date, a: toMin(day.periods[i].start), b: toMin(day.periods[i + p.len - 1].end), where: s.name.split(':')[0] });
  }
  let overlaps = 0;
  for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) {
    const x = slots[i], y = slots[j];
    if (x.date === y.date && x.a < y.b && y.a < x.b) overlaps++;
  }
  const perDay = {};
  for (const x of slots) perDay[x.date] = (perDay[x.date] || 0) + 1;
  const maxDay = Math.max(...Object.values(perDay));
  console.log(`Shared instructor teaches ${slots.length} sessions across ${new Set(slots.map(s => s.where)).size} universities — clock-time overlaps: ${overlaps}, busiest day: ${maxDay} periods (limit 6, counted across universities)`);
  assert.strictEqual(overlaps, 0, 'shared instructor double-booked across universities');
  assert.ok(maxDay <= 6, 'daily limit must count all universities');
  console.log('\nTiming tests passed.');
})().catch(e => { console.error(e); process.exit(1); });

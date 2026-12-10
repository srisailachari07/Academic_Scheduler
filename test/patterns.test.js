'use strict';
// 6 sections, mixed lecture/practice patterns and the three ways of assigning instructors:
//   single  – one instructor takes every lecture and practice of the subject in all sections
//   split   – two instructors share the sections, each taking lecture + practice of their sections
//   mentor  – one instructor takes all lectures, mentors take the practice sessions
// Plus: an internal exam block, a leave day, and re-planning a single day.
const assert = require('assert');
const engine = require('../src/engine');
const svc = require('../src/schedule-service');
const base = require('./fixtures/niat.json');

const db = JSON.parse(JSON.stringify(base));
const prof = db.institutions[0];
const T = (id, name, role = 'instructor') => ({ id, name, role, email: '', phone: '', unavailable: [], leaves: [] });
db.instructors = [
  T('A', 'ANITHA'), T('B', 'BHARATH'), T('C', 'CHITRA'), T('D', 'DEEPAK'), T('E', 'ESWAR'), T('F', 'FARHAN'),
  T('M1', 'MENTOR ONE', 'mentor'), T('M2', 'MENTOR TWO', 'mentor'), T('M3', 'MENTOR THREE', 'mentor'),
];
const secs = Array.from({ length: 6 }, (_, i) => ({ id: 's' + (i + 1), name: 'Section-' + (i + 1) }));
const split = (a, b) => Object.fromEntries(secs.map((s, i) => [s.id, i < 3 ? { lectureInstructorId: a, practiceInstructorId: a } : { lectureInstructorId: b, practiceInstructorId: b }]));
const mentors = Object.fromEntries(secs.map((s, i) => [s.id, { lectureInstructorId: 'E', practiceInstructorId: ['M1', 'M2', 'M3'][i % 3] }]));
const subj = (id, L, P, extra) => ({ id, code: id, name: id, color: '#a5d8ff', lecturesPerWeek: L, practicePerWeek: P, practiceLen: 1, lectureInstructorId: null, practiceInstructorId: null, overrides: {}, assignMode: 'single', ...extra });

const sem = {
  id: 'six', name: '6-section test', institutionId: prof.id, startDate: '2026-12-14', weeksCount: 16,
  sections: secs, fixedEvents: [], rules: {}, weeks: {}, calendar: [],
  subjects: [
    subj('S1_2L2P', 2, 2, { lectureInstructorId: 'A' }),                                      // single
    subj('S2_2L1P', 2, 1, { assignMode: 'split', lectureInstructorId: 'B', overrides: split('B', 'C') }), // split
    subj('S3_3L1P', 3, 1, { assignMode: 'mentor', lectureInstructorId: 'E', overrides: mentors }),        // mentor
    subj('S4_3L2P', 3, 2, { assignMode: 'split', lectureInstructorId: 'D', overrides: split('D', 'F') }),
    subj('S5_4L0P', 4, 0, {}),                                                                 // university faculty
    subj('S6_2L2P', 2, 2, { assignMode: 'mentor', lectureInstructorId: 'A', overrides: Object.fromEntries(secs.map((s, i) => [s.id, { lectureInstructorId: i < 3 ? 'A' : 'C', practiceInstructorId: i % 2 ? 'M2' : 'M3' }])) }),
  ],
};
db.semesters = [sem];

function check(week, label) {
  const st = week.stats;
  // independent checks
  const byInstr = new Map();
  let lectureFirstBroken = 0;
  for (const p of week.placements) {
    const day = week.days.find(d => d.key === p.day);
    const pi = day.periods.findIndex(x => x.id === p.periodId);
    if (p.instructorId) for (let k = 0; k < p.len; k++) {
      const key = `${p.instructorId}|${p.day}|${pi + k}`;
      assert(!byInstr.has(key), `${label}: instructor double-booked ${key}`);
      byInstr.set(key, 1);
    }
  }
  const order = p => week.days.findIndex(d => d.key === p.day) * 100 + week.days.find(d => d.key === p.day).periods.findIndex(x => x.id === p.periodId);
  for (const s of sem.sections) for (const sub of sem.subjects) {
    const mine = week.placements.filter(p => p.sectionId === s.id && p.subjectId === sub.id).sort((a, b) => order(a) - order(b));
    let prev = '';
    for (const p of mine) {
      if (p.kind === 'practice' && prev !== 'lecture' && sub.practicePerWeek <= sub.lecturesPerWeek && sub.lecturesPerWeek) lectureFirstBroken++;
      prev = p.kind;
    }
    // right instructor for each kind
    for (const p of mine) assert.strictEqual(p.instructorId, engine.instructorFor(sub, s.id, p.kind), `${label}: wrong instructor for ${sub.code} ${p.kind} ${s.name}`);
  }
  console.log(`${label}: ${st.placed}/${st.totalSessions} placed, carried ${st.carriedOver}, strict ${st.strictIssues}, practice-not-after-lecture ${lectureFirstBroken}, ${st.ms}ms`);
  assert.strictEqual(lectureFirstBroken, 0, `${label}: practice before lecture`);
  assert.strictEqual(st.absoluteIssues, 0);
  return st;
}

(async () => {
  // normal week
  let w = await svc.generateWeek(db, sem, 1, {});
  let st = check(w, 'Week 1 (6 sections, all patterns)');
  assert.strictEqual(st.carriedOver, 0, 'normal week must place everything');
  assert.strictEqual(st.strictIssues, 0);
  // mentors only ever take practice
  assert(w.placements.filter(p => p.instructorId && p.instructorId.startsWith('M')).every(p => p.kind === 'practice'), 'mentor given a lecture');

  // internal exam: Wednesday P1–P4 for all sections, hackathon Friday afternoon for sections 1–3
  sem.calendar = [
    { id: 'ex', type: 'exam', name: 'Internal exam 1', from: '2026-12-23', to: '2026-12-23', sectionIds: [], periodIds: ['P1', 'P2', 'P3', 'P4'] },
    { id: 'hk', type: 'hackathon', name: 'Hackathon', from: '2026-12-25', to: '2026-12-25', sectionIds: ['s1', 's2', 's3'], periodIds: ['P5', 'P6', 'P7', 'P8'] },
  ];
  sem.weeks[1] = w;
  const w2 = await svc.generateWeek(db, sem, 2, {});
  check(w2, 'Week 2 (exam Wed morning + hackathon Fri pm)');
  const onExam = w2.placements.filter(p => p.date === '2026-12-23' && ['P1', 'P2', 'P3', 'P4'].includes(p.periodId));
  assert.strictEqual(onExam.length, 0, 'class placed during the internal exam');
  const onHack = w2.placements.filter(p => p.date === '2026-12-25' && ['s1', 's2', 's3'].includes(p.sectionId) && ['P5', 'P6', 'P7', 'P8'].includes(p.periodId));
  assert.strictEqual(onHack.length, 0, 'class placed during the hackathon');

  // day re-plan: ANITHA on leave Tuesday of week 1
  sem.weeks = { 1: w };
  const tue = w.days.find(d => d.key === 'Tue').date;
  db.instructors.find(t => t.id === 'A').leaves = [tue];
  const before = JSON.stringify(w.placements.filter(p => p.day === 'Mon'));
  const r = await svc.replanDay(db, sem, 1, 'Tue', {});
  check(r, 'Week 1 re-planned (ANITHA on leave Tuesday)');
  assert.strictEqual(r.placements.filter(p => p.instructorId === 'A' && p.day === 'Tue').length, 0, 'ANITHA still teaching on her leave day');
  assert.strictEqual(JSON.stringify(r.placements.filter(p => p.day === 'Mon')), before, 'Monday (already taught) must not change');
  console.log('\nAll pattern tests passed.');
})().catch(e => { console.error(e); process.exit(1); });

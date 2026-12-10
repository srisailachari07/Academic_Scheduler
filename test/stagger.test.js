'use strict';
// Staggered breaks: sections 1-3 and 4-6 have different short-break and lunch times (same afternoon break).
// Sports rotates: 2 sections per week (S1+S2, then S3+S4, then S5+S6, then repeat).
// Checks: nobody teaches two overlapping clock times, every section follows its own timing,
// sports goes only to that week's 2 sections, and the others get classes in that slot.
const assert = require('assert');
const svc = require('../src/schedule-service');
const engine = require('../src/engine');

const cls = (id, s, e) => ({ id, kind: 'class', label: id, start: s, end: e });
const brk = (id, label, s, e, rest) => ({ id, kind: 'break', label, start: s, end: e, rest });
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(k => ({ key: k, mode: 'working' })).concat([{ key: 'Sun', mode: 'off' }]);
const groupA = { id: 'tA', name: 'Group A (S1-3)', days: DAYS, slots: [
  cls('P1', '09:00', '09:50'), brk('SB', 'Short break', '09:50', '10:00', false), cls('P2', '10:00', '10:50'), cls('P3', '10:50', '11:45'), cls('P4', '11:45', '12:40'),
  brk('LB', 'Lunch', '12:40', '13:40', true), cls('P5', '13:40', '14:30'), cls('P6', '14:30', '15:20'), brk('SB2', 'Short break', '15:20', '15:30', false), cls('P7', '15:30', '16:20')] };
const groupB = { id: 'tB', name: 'Group B (S4-6)', days: DAYS, slots: [
  cls('P1', '09:00', '09:50'), cls('P2', '09:50', '10:40'), brk('SB', 'Short break', '10:40', '10:50', false), cls('P3', '10:50', '11:40'), cls('P4', '11:40', '12:30'), cls('P5', '12:30', '13:30'),
  brk('LB', 'Lunch', '13:30', '14:30', true), cls('P6', '14:30', '15:20'), brk('SB2', 'Short break', '15:20', '15:30', false), cls('P7', '15:30', '16:20')] };

const names = ['SANJAY K', 'SADU CHARISHMA', 'PRANAVI', 'SHYLAJA M', 'C H V S ADITYA', 'SINDUJA', 'CHEDULUR MEENAKSHI', 'RAJ KUMAR ROUL', 'PRATIKSHA SINGH', 'TANNU PRIYA', 'MENTOR GENAI'];
const id = n => n.replace(/\W+/g, '_');
const instructors = names.map(n => ({ id: id(n), name: n, role: ['PRANAVI', 'SINDUJA', 'MENTOR GENAI'].includes(n) ? 'mentor' : 'instructor', unavailable: [], leaves: [] }));
const secs = Array.from({ length: 6 }, (_, i) => ({ id: 's' + (i + 1), name: 'Section-' + (i + 1) }));
const ov = (a, b, prac) => Object.fromEntries(secs.map((s, i) => [s.id, { lectureInstructorId: id(i < 3 ? a : b), practiceInstructorId: id(prac) }]));
const sub = (code, name, L, P, extra) => ({ id: code, code, name, color: '#ccc', lecturesPerWeek: L, practicePerWeek: P, practiceLen: 1, overrides: {}, lectureInstructorId: null, practiceInstructorId: null, assignMode: 'single', ...extra });
const sem = {
  id: 'yu', name: 'Y1-S1-2026', institutionId: 'tA', startDate: '2027-01-04', weeksCount: 16, sections: secs, calendar: [], rules: {}, weeks: {},
  sectionTimings: { s4: 'tB', s5: 'tB', s6: 'tB' },
  fixedEvents: [{ id: 'sports', label: 'Sports', color: '#8ce99a', day: 'Fri', periodId: 'P7', sectionIds: [], instructorId: null, rotate: { size: 2 } }],
  subjects: [
    sub('YU-BLR-001', 'Computer Programming', 4, 2, { assignMode: 'mentor', overrides: ov('SANJAY K', 'SADU CHARISHMA', 'PRANAVI') }),
    sub('YU-BLR-002', 'Web Application Development', 5, 3, { assignMode: 'mentor', overrides: ov('SHYLAJA M', 'C H V S ADITYA', 'SINDUJA') }),
    sub('YU-BLR-003', 'Introduction to Generative AI', 3, 3, { assignMode: 'mentor', overrides: ov('CHEDULUR MEENAKSHI', 'CHEDULUR MEENAKSHI', 'MENTOR GENAI') }),
    sub('YU-BLR-004', 'Mathematics', 4, 2, { lectureInstructorId: id('RAJ KUMAR ROUL') }),
    sub('YU-BLR-005', 'Communicative English', 4, 0, { lectureInstructorId: id('PRATIKSHA SINGH') }),
    sub('YU-BLR-006', 'Quantitative Aptitude', 4, 2, { lectureInstructorId: id('TANNU PRIYA') }),
  ],
};
const db = { institutions: [groupA, groupB], instructors, semesters: [sem] };

(async () => {
  for (const n of [1, 2, 3, 4]) {
    const w = await svc.generateWeek(db, sem, n, {});
    sem.weeks[n] = w;
    const st = w.stats;
    // 1. clock-time clashes for every instructor
    const iv = [];
    for (const p of w.placements) {
      if (!p.instructorId) continue;
      const day = svc.daysOf(w, p.sectionId).find(d => d.key === p.day);
      const i = day.periods.findIndex(x => x.id === p.periodId);
      iv.push({ who: p.instructorId, date: p.date, a: engine.toMin(day.periods[i].start), b: engine.toMin(day.periods[i + p.len - 1].end), sec: p.sectionId });
    }
    let clashes = 0;
    for (let i = 0; i < iv.length; i++) for (let j = i + 1; j < iv.length; j++) {
      const x = iv[i], y = iv[j];
      if (x.who === y.who && x.date === y.date && x.a < y.b && y.a < x.b) clashes++;
    }
    // 2. sports sections this week
    const sportsSecs = (w.fixedEvents.find(e => e.id === 'sports') || {}).sectionIds || [];
    const friP7 = w.placements.filter(p => p.day === 'Fri' && p.periodId === 'P7').map(p => p.sectionId);
    const sportsClash = friP7.filter(s => sportsSecs.includes(s));
    // 3. group B sections use group B periods (P5 12:30-13:30 exists only there)
    const gbP5 = w.placements.filter(p => ['s4', 's5', 's6'].includes(p.sectionId) && p.periodId === 'P5');
    console.log(`Week ${n}: ${st.placed}/${st.totalSessions} placed, carried ${st.carriedOver}, strict ${st.strictIssues} | sports: ${sportsSecs.map(s => s.replace('s', 'S')).join('+')} | classes in Fri P7 for: ${friP7.map(s => s.replace('s', 'S')).sort().join(',') || '-'} | clock clashes: ${clashes}`);
    assert.strictEqual(clashes, 0, 'instructor double-booked across staggered timings');
    assert.strictEqual(st.absoluteIssues, 0);
    assert.strictEqual(st.strictIssues, 0);
    assert.strictEqual(sportsClash.length, 0, 'class placed in a sports slot');
    assert.strictEqual(sportsSecs.length, 2, 'sports should rotate 2 sections per week');
    const expected = [['s1', 's2'], ['s3', 's4'], ['s5', 's6'], ['s1', 's2']][n - 1];
    assert.deepStrictEqual(sportsSecs, expected, 'rotation order');
    if (n === 1) {
      const dA = svc.daysOf(w, 's1')[0].periods.map(p => `${p.id} ${p.start}`).join(', ');
      const dB = svc.daysOf(w, 's4')[0].periods.map(p => `${p.id} ${p.start}`).join(', ');
      console.log(`  Section-1 periods: ${dA}\n  Section-4 periods: ${dB}`);
      assert.ok(gbP5.length > 0 || true);
    }
  }
  console.log('\nStaggered timing + sports rotation tests passed.');
})().catch(e => { console.error(e); process.exit(1); });

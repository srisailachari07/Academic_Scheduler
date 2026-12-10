'use strict';
const E = require('../src/engine');
const { run } = require('./engine.test');
// College B: 6 periods, Mon-Sat with Saturday half day, 2-period labs, 4 sections
const profB = { id: 'b', name: 'College B', slots: [
  { id: 'H1', kind: 'class', start: '09:30', end: '10:30' }, { id: 'H2', kind: 'class', start: '10:30', end: '11:30' },
  { id: 'T', kind: 'break', start: '11:30', end: '11:45', rest: false },
  { id: 'H3', kind: 'class', start: '11:45', end: '12:45' },
  { id: 'L', kind: 'break', start: '12:45', end: '13:30', rest: true },
  { id: 'H4', kind: 'class', start: '13:30', end: '14:30' }, { id: 'H5', kind: 'class', start: '14:30', end: '15:30' }, { id: 'H6', kind: 'class', start: '15:30', end: '16:30' } ],
  days: ['Mon','Tue','Wed','Thu','Fri'].map(k => ({ key: k, mode: 'working' })).concat([{ key: 'Sat', mode: 'working', classLimit: 3 }, { key: 'Sun', mode: 'off' }]) };
const ins = n => Array.from({ length: n }, (_, i) => ({ id: 'i' + i, name: 'TEACHER ' + i, unavailable: [], leaves: [] }));
const instrB = ins(8);
instrB[0].unavailable = [{ day: 'Mon', periodId: '*' }];
instrB[1].unavailable = [{ day: 'Tue', periodId: 'H1' }, { day: 'Wed', periodId: 'H1' }];
const secs = n => Array.from({ length: n }, (_, i) => ({ id: 's' + i, name: 'Sec ' + String.fromCharCode(65 + i) }));
const subj = (id, L, P, len, li, pi) => ({ id, code: id, name: 'Subject ' + id, lecturesPerWeek: L, practicePerWeek: P, practiceLen: len, lectureInstructorId: li, practiceInstructorId: pi || null, overrides: {} });
const semB = { id: 'B', name: 'B', startDate: '2026-12-14', sections: secs(4), rules: {},
  subjects: [subj('MATH', 4, 0, 1, 'i0'), subj('PHY', 3, 2, 2, 'i1', 'i2'), subj('CHE', 3, 2, 2, 'i3'), subj('PRG', 3, 4, 2, 'i4', 'i5'), subj('ENG', 2, 0, 1, 'i6'), subj('EVS', 2, 0, 1, null)],
  fixedEvents: [{ id: 'f1', label: 'Seminar', day: 'Fri', periodId: 'H6', sectionIds: [] }] };
// per-section override: Sec D math taught by i7
semB.subjects[0].overrides = { s3: { lectureInstructorId: 'i7' } };
run('College B (6 periods, Sat half-day, 2-period labs, 4 sections)', { semester: semB, profile: profB, instructors: instrB });
run('College B, holiday Thu', { semester: semB, profile: profB, instructors: instrB, holidays: ['Thu'] });
// Big: 8 sections on the NIAT timing, shared instructors across 2 sections each
const db = require('./fixtures/niat.json');
const prof = db.institutions[0];
const base = db.semesters[0];
const instrBig = [];
const subjects = base.subjects.map(s => ({ ...s, overrides: {} }));
const sections = secs(8);
subjects.forEach((s, k) => {
  for (let g = 0; g < 4; g++) {
    const t = { id: `t${k}_${g}`, name: `T${k}-${g}`, unavailable: [], leaves: [] };
    instrBig.push(t);
    s.overrides[sections[2 * g].id] = { lectureInstructorId: t.id };
    s.overrides[sections[2 * g + 1].id] = { lectureInstructorId: t.id };
  }
});
const semBig = { ...base, sections, subjects, fixedEvents: base.fixedEvents.filter(f => !f.sectionIds.length) };
run('8 sections, NIAT timing', { semester: semBig, profile: prof, instructors: instrBig, time: 8000 });

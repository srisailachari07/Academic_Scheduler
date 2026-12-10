'use strict';
/**
 * Convert the old UniSched v1 files (state.json + instructors.json) to the v2 data file.
 *
 *   node scripts/migrate-v1.js <old state.json> <old instructors.json> [out=data/db.json]
 *
 * • Lab / practice subjects are merged into their theory subject (same instructor, nearest code).
 * • Fixed placements become fixed slots.
 * • Old plain-text passwords are NOT copied. Set new ones from Instructors → Reset password.
 */
const fs = require('fs');
const path = require('path');
const { newId } = require('../src/ids');

const [, , statePath, instrPath, outPath = path.join(__dirname, '..', 'data', 'db.json')] = process.argv;
if (!statePath) { console.error('usage: node scripts/migrate-v1.js state.json instructors.json [out]'); process.exit(1); }

const old = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const oldInstr = instrPath && fs.existsSync(instrPath) ? JSON.parse(fs.readFileSync(instrPath, 'utf8')) : {};

const institution = {
  id: newId('col'),
  name: 'Standard 8-period day',
  slots: [
    { id: 'P1', kind: 'class', label: 'P1', start: '09:00', end: '09:50' },
    { id: 'P2', kind: 'class', label: 'P2', start: '09:50', end: '10:40' },
    { id: 'SB1', kind: 'break', label: 'Short break', start: '10:40', end: '10:50', rest: false },
    { id: 'P3', kind: 'class', label: 'P3', start: '10:50', end: '11:40' },
    { id: 'P4', kind: 'class', label: 'P4', start: '11:40', end: '12:30' },
    { id: 'LB', kind: 'break', label: 'Lunch', start: '12:30', end: '13:10', rest: true },
    { id: 'P5', kind: 'class', label: 'P5', start: '13:10', end: '14:00' },
    { id: 'P6', kind: 'class', label: 'P6', start: '14:00', end: '14:50' },
    { id: 'SB2', kind: 'break', label: 'Short break', start: '14:50', end: '15:00', rest: false },
    { id: 'P7', kind: 'class', label: 'P7', start: '15:00', end: '15:50' },
    { id: 'P8', kind: 'class', label: 'P8', start: '15:50', end: '16:40' },
  ],
  days: [
    { key: 'Mon', mode: 'working' }, { key: 'Tue', mode: 'working' }, { key: 'Wed', mode: 'working' },
    { key: 'Thu', mode: 'working' }, { key: 'Fri', mode: 'working' },
    { key: 'Sat', mode: 'makeup', classLimit: 4 }, { key: 'Sun', mode: 'off' },
  ],
};

const instructors = [];
const byName = new Map();
function instrId(name) {
  if (!name || name === 'UNIVERSITY FACULTY') return null;
  const key = name.trim().toUpperCase();
  if (byName.has(key)) return byName.get(key);
  const o = oldInstr[name] || oldInstr[key] || {};
  const t = { id: newId('ins'), name: key, role: 'instructor', email: o.email || '', phone: o.whatsapp || '', unavailable: [], leaves: [] };
  instructors.push(t);
  byName.set(key, t.id);
  return t.id;
}
Object.keys(oldInstr).forEach(instrId);

const semesters = (old.semesters || []).map(os => {
  const sections = (os.sections || []).map(name => ({ id: newId('sec'), name }));
  const secByName = new Map(sections.map(s => [s.name, s.id]));
  const oldSubs = os.subjects || [];
  const lectures = oldSubs.filter(s => (s.lecPerWeek || 0) > 0 || s.type === 'lecture');
  const pracs = oldSubs.filter(s => !lectures.includes(s));
  const num = c => { const m = String(c).match(/(\d+)\s*$/); return m ? +m[1] : null; };
  const subjects = lectures.map(s => ({
    id: newId('sub'), code: s.code, name: s.name, color: s.color || '#c7d2fe',
    lecturesPerWeek: s.lecPerWeek || 0, practicePerWeek: s.labPerWeek || 0, practiceLen: 1,
    lectureInstructorId: instrId(s.instructor), practiceInstructorId: null, overrides: {},
    _oldInstr: (s.instructor || '').toUpperCase(),
  }));
  const unmatched = [];
  for (const p of pracs) {
    const pInstr = (p.instructor || '').toUpperCase();
    const same = subjects.filter(s => s._oldInstr === pInstr && !s.practicePerWeek);
    let match = same.find(s => num(s.code) != null && num(p.code) === num(s.code) + 1);
    if (!match) {
      const base = p.name.toLowerCase().replace(/laboratory|lab|practice|practical/g, '').trim();
      match = same.find(s => base && s.name.toLowerCase().includes(base.split(' ')[0]));
    }
    if (!match && same.length === 1) match = same[0];
    if (match) {
      match.practicePerWeek = (p.labPerWeek || 0);
      match.practiceCode = p.code;
      match.practiceName = p.name;
    } else unmatched.push(p);
  }
  for (const p of unmatched) {
    subjects.push({ id: newId('sub'), code: p.code, name: p.name, color: p.color || '#c7d2fe', lecturesPerWeek: 0,
      practicePerWeek: p.labPerWeek || 0, practiceLen: 1, lectureInstructorId: instrId(p.instructor), practiceInstructorId: null, overrides: {} });
  }
  subjects.forEach(s => delete s._oldInstr);

  const fixedDefs = new Map((os.fixedSlots || []).map(f => [f.code, f]));
  const groups = new Map();
  for (const fp of os.fixedPlacements || []) {
    const def = fixedDefs.get(fp.code) || { name: fp.code };
    const key = `${fp.code}|${fp.day}|${fp.periodId}`;
    if (!groups.has(key)) groups.set(key, { id: newId('fix'), label: def.name || fp.code, color: def.color || '#e2e8f0', day: fp.day, periodId: fp.periodId, sectionIds: [], instructorId: null });
    const sid = secByName.get(fp.section);
    if (sid) groups.get(key).sectionIds.push(sid);
  }
  const fixedEvents = [...groups.values()].map(g => (g.sectionIds.length === sections.length ? { ...g, sectionIds: [] } : g));

  return {
    id: newId('sem'), name: os.label || os.id, universityName: '', institutionId: institution.id,
    startDate: os.startDate || '2026-12-14', endDate: os.endDate || '', weeksCount: 16,
    sections, subjects, fixedEvents, calendar: [], rules: {}, weeks: {},
  };
});

const db = {
  version: 2,
  institutions: [institution],
  instructors,
  users: [],
  semesters,
  settings: { activeSemesterId: semesters[0] ? semesters[0].id : null },
  resetTokens: [],
};
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(db, null, 2));
console.log(`Migrated: ${semesters.length} semester(s), ${instructors.length} instructors → ${outPath}`);
semesters.forEach(s => s.subjects.forEach(x => console.log(`  ${x.code}${x.practiceCode ? ' + ' + x.practiceCode : ''}  L${x.lecturesPerWeek} P${x.practicePerWeek}`)));

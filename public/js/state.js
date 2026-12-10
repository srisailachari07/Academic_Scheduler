// Shared client state + lookups.
import { api } from './api.js';

export const S = {
  data: null,      // /api/bootstrap
  weekNo: null,    // selected week on Timetable / Publish
  ttView: 'section',
  ttSection: null,
  ttInstructor: null,
};

export const DAY_KEYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const DAY_NAMES = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };

export async function reload() {
  S.data = await api.get('/api/bootstrap');
  return S.data;
}

export function sem() {
  const d = S.data;
  if (!d) return null;
  return d.semesters.find(s => s.id === d.settings.activeSemesterId) || d.semesters[0] || null;
}

export function institutionOf(s) {
  const d = S.data;
  return (s && d.institutions.find(i => i.id === s.institutionId)) || d.institutions[0];
}

export const instructor = id => S.data.instructors.find(t => t.id === id);
export const instructorName = id => (id ? (instructor(id) || { name: 'Unknown' }).name : 'University faculty');
export const subjectOf = (s, id) => (s.subjects.find(x => x.id === id) || { id, name: 'Removed subject', code: '?', color: '#e5e7eb' });
export const sectionName = (s, id) => (s.sections.find(x => x.id === id) || { name: '?' }).name;

export function classPeriods(inst) {
  return (inst.slots || []).filter(x => x.kind === 'class');
}

export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function mondayOf(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export function weekStart(s, n) { return s.startDate ? addDays(mondayOf(s.startDate), 7 * (n - 1)) : null; }
export function weekDates(s, n) {
  const st = weekStart(s, n);
  if (!st) return null;
  return { start: st, end: addDays(st, 6), byDay: Object.fromEntries(DAY_KEYS.map((k, i) => [k, addDays(st, i)])) };
}

export function todayStr() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/** Week number that contains today (or the next upcoming week). */
export function currentWeekNo(s) {
  if (!s || !s.startDate) return 1;
  const st = new Date(mondayOf(s.startDate) + 'T00:00:00Z');
  const now = new Date(todayStr() + 'T00:00:00Z');
  const n = Math.floor((now - st) / (7 * 864e5)) + 1;
  return Math.max(1, Math.min(s.weeksCount || 16, n));
}

export function weekState(s, n) {
  const w = s.weeks[n];
  if (!w) return { label: 'Not planned', cls: '' };
  const outdated = s.weekState && s.weekState[n] && s.weekState[n].outdated;
  if (w.stats && w.stats.absoluteIssues) return { label: 'Clashes', cls: 'bad' };
  if (outdated) return { label: 'Needs update', cls: 'warn' };
  if (w.status === 'published') return { label: 'Published', cls: 'ok' };
  if (w.status === 'changed') return { label: 'Changed', cls: 'warn' };
  if (w.unplaced && w.unplaced.length) return { label: `Draft · ${w.unplaced.length} carried`, cls: 'warn' };
  return { label: 'Draft', cls: 'info' };
}

export function weeklyPeriodsPerSection(s) {
  return s.subjects.reduce((a, x) => a + (x.lecturesPerWeek | 0) + (x.practicePerWeek | 0), 0);
}

/** Replace one semester in local state with the server copy. */
export function putSemester(saved) {
  const list = S.data.semesters;
  const i = list.findIndex(x => x.id === saved.id);
  const keepState = i >= 0 ? list[i].weekState : {};
  const merged = { ...saved, weekState: saved.weekState || keepState || {} };
  if (i >= 0) list[i] = merged; else list.push(merged);
  if (!S.data.settings.activeSemesterId) S.data.settings.activeSemesterId = saved.id;
}

/** Save the active semester's config (not weeks). */
export async function saveSemester(s) {
  const body = { ...s };
  delete body.weeks; delete body.weekState;
  const r = await api.put(`/api/semesters/${s.id}`, body);
  putSemester({ ...r.semester, weekState: s.weekState });
  return sem();
}

export const CAL_TYPES = {
  holiday: { label: 'Holiday', color: '#fde68a' },
  exam: { label: 'Internal exam', color: '#fecaca' },
  event: { label: 'Event', color: '#bbf7d0' },
  hackathon: { label: 'Hackathon', color: '#ddd6fe' },
  other: { label: 'Other', color: '#e2e8f0' },
};

/** Whole-day, all-section holidays from the calendar that fall in a given week: { Mon: entry, ... } */
export function calendarHolidaysForWeek(s, n) {
  const wd = weekDates(s, n);
  const out = {};
  if (!wd) return out;
  for (const e of s.calendar || []) {
    if (e.type !== 'holiday' || e.sectionIds.length || e.periodIds.length) continue;
    for (const [k, date] of Object.entries(wd.byDay)) if (date >= e.from && date <= (e.to || e.from)) out[k] = e;
  }
  return out;
}

/** Calendar entries (any type) overlapping a week. */
export function calendarInWeek(s, n) {
  const wd = weekDates(s, n);
  if (!wd) return [];
  return (s.calendar || []).filter(e => e.from <= wd.end && (e.to || e.from) >= wd.start);
}

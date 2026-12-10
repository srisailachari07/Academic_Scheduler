'use strict';
/**
 * UniSched scheduling engine (v5)
 * ───────────────────────────────
 * Works one WEEK at a time:
 *   • the college's own timing (any number of periods, breaks, half days, make-up days)
 *   • holidays remove days from the week
 *   • sessions that cannot fit are carried over to the next week (never silently dropped)
 *
 * Every required session is a "unit" (one lecture, or one practice block of 1+ periods).
 * The solver always keeps every unit either placed or in a visible "carry-over" bin and
 * minimises a cost made of:
 *   ABSOLUTE   – instructor double-booking, instructor unavailable, section double-booking
 *   UNPLACED   – a session left for next week
 *   STRICT     – rules marked strict (never broken: the session is carried over instead)
 *   FLEXIBLE   – rules that may be broken only when that is the only way to place a session
 *   PREFERRED  – quality preferences (balanced days, no gaps, first period filled)
 *
 * Search: greedy construction → simulated annealing with range-swap moves → restarts.
 */

const DAY_KEYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_NAMES = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };

const W = {
  ABS: 1_000_000,
  STRICT: 20_000,
  UNPLACED: 5_000,
  FLEXIBLE: 400,
  MOVED: 8, // re-planning a day: keep other sessions where they were if possible
};

const DEFAULT_RULES = {
  noPracticeFirstPeriod: { on: true, mode: 'strict' },
  lectureBeforePractice: { on: true, mode: 'strict' },
  maxLecturesPerDay:     { on: true, mode: 'strict', value: 4 },
  maxPracticePerDay:     { on: true, mode: 'strict', value: 3 },
  maxClassesPerDay:      { on: true, mode: 'strict', value: 6 },
  maxConsecutive:        { on: true, mode: 'strict', value: 2 },
  maxSameSubjectPerDay:  { on: true, mode: 'flexible', value: 1 },
  fillFirstPeriod:       { on: true, mode: 'preferred' },
  balanceDays:           { on: true, mode: 'preferred' },
  avoidGaps:             { on: true, mode: 'preferred' },
};

const RULE_LABELS = {
  noPracticeFirstPeriod: 'No practice in the first period of the day',
  lectureBeforePractice: 'Lecture → practice order: every practice comes right after a lecture (2L+2P = L P L P)',
  maxLecturesPerDay: 'Max lectures per instructor per day',
  maxPracticePerDay: 'Max practice periods per instructor per day',
  maxClassesPerDay: 'Max total periods per instructor per day',
  maxConsecutive: 'Max back-to-back periods for an instructor',
  maxSameSubjectPerDay: 'Max sessions of the same subject per section per day',
  fillFirstPeriod: 'Keep the first period filled',
  balanceDays: 'Spread the load evenly across days',
  avoidGaps: 'Avoid free periods in the middle of a section\'s day',
};

const PREF_WEIGHT = { fillFirstPeriod: 6, balanceDays: 3, avoidGaps: 1, maxSameSubjectPerDay: 25 };

function mergeRules(r) {
  const out = {};
  for (const k of Object.keys(DEFAULT_RULES)) out[k] = { ...DEFAULT_RULES[k], ...((r && r[k]) || {}) };
  return out;
}

function ruleWeight(rule, key) {
  if (!rule || !rule.on) return 0;
  if (rule.mode === 'strict') return W.STRICT;
  if (rule.mode === 'flexible') return W.FLEXIBLE;
  return PREF_WEIGHT[key] || 2;
}

/* ───────────────────────── time helpers ───────────────────────── */

function toMin(t) {
  if (!t || typeof t !== 'string' || !t.includes(':')) return null;
  const [h, m] = t.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function mondayOf(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const wd = (d.getUTCDay() + 6) % 7; // Mon = 0
  d.setUTCDate(d.getUTCDate() - wd);
  return d.toISOString().slice(0, 10);
}

function weekStart(semester, weekNo) {
  return addDays(mondayOf(semester.startDate), 7 * (weekNo - 1));
}

function dateOfDay(semester, weekNo, dayKey) {
  return addDays(weekStart(semester, weekNo), DAY_KEYS.indexOf(dayKey));
}

/**
 * Teaching periods of a timing profile, with break information.
 * breakBefore: any break (or time gap) right before this period  → practice blocks may not span it
 * restBefore:  a break that counts as rest for instructors          → resets the back-to-back counter
 */
function classPeriods(profile) {
  const out = [];
  let pendingBreak = false, pendingRest = false, prevEnd = null;
  for (const s of profile.slots || []) {
    const st = toMin(s.start), en = toMin(s.end);
    if (s.kind === 'break') {
      pendingBreak = true;
      const restFlag = s.rest !== undefined ? !!s.rest : (st != null && en != null && en - st >= 20);
      if (restFlag) pendingRest = true;
      prevEnd = en ?? prevEnd;
      continue;
    }
    if (prevEnd != null && st != null && st > prevEnd) {
      pendingBreak = true;
      if (st - prevEnd >= 20) pendingRest = true;
    }
    out.push({
      id: s.id, label: s.label || s.id, start: s.start || '', end: s.end || '',
      breakBefore: out.length > 0 && pendingBreak,
      restBefore: out.length > 0 && pendingRest,
    });
    pendingBreak = false; pendingRest = false; prevEnd = en ?? prevEnd;
  }
  return out;
}

function periodsForDay(profile, dayKey) {
  const all = classPeriods(profile);
  const cfg = (profile.days || []).find(d => d.key === dayKey);
  if (cfg && cfg.classLimit && cfg.classLimit > 0) return all.slice(0, cfg.classLimit);
  return all;
}

/** The days a given week will actually run, after holidays and make-up days. */
function buildWeekDays(semester, profile, weekNo, holidays = [], makeupDays = []) {
  const hol = new Set(holidays);
  const mk = new Set(makeupDays);
  const days = [];
  for (const d of profile.days || []) {
    const isWorking = d.mode === 'working';
    const isMakeup = d.mode === 'makeup' && mk.has(d.key);
    if (!isWorking && !isMakeup) continue;
    if (hol.has(d.key)) continue;
    const periods = periodsForDay(profile, d.key);
    if (!periods.length) continue;
    days.push({ key: d.key, date: dateOfDay(semester, weekNo, d.key), makeup: isMakeup, periods });
  }
  days.sort((a, b) => DAY_KEYS.indexOf(a.key) - DAY_KEYS.indexOf(b.key));
  return days;
}

/* ───────────────────────── demand ───────────────────────── */

function instructorFor(subject, sectionId, kind) {
  const ov = subject.overrides && subject.overrides[sectionId];
  if (kind === 'lecture') return (ov && ov.lectureInstructorId) || subject.lectureInstructorId || null;
  return (ov && ov.practiceInstructorId) || subject.practiceInstructorId || subject.lectureInstructorId || null;
}

function practiceBlocks(subject) {
  const total = Math.max(0, subject.practicePerWeek | 0);
  const len = Math.max(1, subject.practiceLen | 0 || 1);
  const blocks = [];
  let left = total;
  while (left > 0) { const l = Math.min(len, left); blocks.push(l); left -= l; }
  return blocks;
}

/** Units of demand for one week (regular weekly hours + carried-over sessions). */
function weeklyDemand(semester, carryIn = []) {
  const units = [];
  for (const sec of semester.sections || []) {
    for (const subj of semester.subjects || []) {
      for (let i = 0; i < (subj.lecturesPerWeek | 0); i++) {
        units.push({ sectionId: sec.id, subjectId: subj.id, kind: 'lecture', len: 1, instructorId: instructorFor(subj, sec.id, 'lecture'), makeup: false });
      }
      for (const len of practiceBlocks(subj)) {
        units.push({ sectionId: sec.id, subjectId: subj.id, kind: 'practice', len, instructorId: instructorFor(subj, sec.id, 'practice'), makeup: false });
      }
    }
  }
  for (const c of carryIn) {
    const subj = (semester.subjects || []).find(s => s.id === c.subjectId);
    const sec = (semester.sections || []).find(s => s.id === c.sectionId);
    if (!subj || !sec) continue;
    units.push({ sectionId: sec.id, subjectId: subj.id, kind: c.kind, len: c.len || 1, instructorId: instructorFor(subj, sec.id, c.kind), makeup: true });
  }
  return units;
}

/* ───────────────────────── problem ───────────────────────── */

/**
 * Build an indexed problem.
 * ctx = { semester, profile, instructors, days (from buildWeekDays), units (weeklyDemand), rules,
 *         sectionDays?: { [sectionId]: days }   ← sections with their own timing (staggered breaks/lunch)
 *         calendarBlocks?, lockedDays? }
 * Each section gets its own period grid; instructors are checked by real clock time, so two sections
 * with different timings can never book the same person at overlapping times.
 * Each unit may carry `start: {day, periodId}` (initial/pinned placement) and `pinned: true`.
 */
const REST_GAP = 20; // minutes: a gap this long (or a break marked "rest") resets the back-to-back count

function makeGrid(days) {
  const slots = [];
  const dayFirst = [];
  days.forEach((day, d) => {
    dayFirst.push(slots.length);
    day.periods.forEach((per, p) => slots.push({ d, p, a: toMin(per.start) ?? p * 60, b: toMin(per.end) ?? p * 60 + 50, rest: !!per.restBefore, brk: !!per.breakBefore }));
  });
  const G = slots.length;
  const contig = new Uint8Array(G);
  for (let g = 0; g < G - 1; g++) if (slots[g].d === slots[g + 1].d && !slots[g + 1].brk) contig[g] = 1;
  return { days, slots, dayFirst, contig, G };
}

function buildProblem(ctx) {
  const { semester, instructors = [], days, units } = ctx;
  const rules = mergeRules(ctx.rules || semester.rules);
  const sections = semester.sections || [];
  const secIdx = new Map(sections.map((s, i) => [s.id, i]));
  const instrIdx = new Map(instructors.map((t, i) => [t.id, i]));

  // one grid per section (shared object when sections use the semester timing)
  const baseGrid = makeGrid(days);
  const grid = sections.map(sec => {
    const sd = ctx.sectionDays && ctx.sectionDays[sec.id];
    if (!sd) return baseGrid;
    // keep the same day order as the week; a missing day means no classes for this section that day
    return makeGrid(days.map(day => sd.find(x => x.key === day.key) || { ...day, periods: [] }));
  });
  const gOf = (s, dayKey, periodId) => {
    const gr = grid[s];
    const d = gr.days.findIndex(x => x.key === dayKey);
    if (d < 0) return -1;
    const p = gr.days[d].periods.findIndex(x => x.id === periodId);
    return p < 0 ? -1 : gr.dayFirst[d] + p;
  };

  const blocked = sections.map((_, s) => new Array(grid[s].G).fill(null));
  const instrBlockedIv = instructors.map(() => days.map(() => []));
  const busyLoad = instructors.map(() => days.map(() => ({ lec: 0, prac: 0 })));

  // Fixed weekly slots (quiz, sports, library…) block section periods, and the instructor if one is attached
  for (const ev of semester.fixedEvents || []) {
    const secs = ev.sectionIds && ev.sectionIds.length ? ev.sectionIds : sections.map(s => s.id);
    for (const sid of secs) {
      const s = secIdx.get(sid);
      if (s === undefined) continue;
      const g = gOf(s, ev.day, ev.periodId);
      if (g >= 0) blocked[s][g] = { eventId: ev.id, label: ev.label, color: ev.color || '' };
    }
    if (ev.instructorId && instrIdx.has(ev.instructorId)) {
      const d = days.findIndex(x => x.key === ev.day);
      const per = d >= 0 ? days[d].periods.find(x => x.id === ev.periodId) : null;
      if (per) instrBlockedIv[instrIdx.get(ev.instructorId)][d].push([toMin(per.start), toMin(per.end)]);
    }
  }
  // Academic calendar blocks for specific dates (internal exams, events, hackathons, partial holidays)
  for (const cb of ctx.calendarBlocks || []) {
    const secs = cb.sectionIds && cb.sectionIds.length ? cb.sectionIds : sections.map(s => s.id);
    for (const sid of secs) {
      const s = secIdx.get(sid);
      if (s === undefined) continue;
      const gr = grid[s];
      gr.days.forEach((day, d) => {
        if (day.date !== cb.date) return;
        day.periods.forEach((per, p) => {
          if (cb.periodIds && cb.periodIds.length && !cb.periodIds.includes(per.id)) return;
          blocked[s][gr.dayFirst[d] + p] = { eventId: cb.id, label: cb.label, color: cb.color || '', calendar: true };
        });
      });
    }
  }
  // Instructor unavailability, leave days and teaching in other semesters — all as clock intervals
  instructors.forEach((t, ii) => {
    for (const u of t.unavailable || []) {
      days.forEach((day, d) => {
        if (day.key !== u.day) return;
        if (u.periodId === '*') { instrBlockedIv[ii][d].push([0, 24 * 60]); return; }
        const per = day.periods.find(x => x.id === u.periodId);
        if (per) instrBlockedIv[ii][d].push([toMin(per.start), toMin(per.end)]);
      });
    }
    for (const date of t.leaves || []) days.forEach((day, d) => { if (day.date === date) instrBlockedIv[ii][d].push([0, 24 * 60]); });
    for (const b of t.busy || []) {
      const d = days.findIndex(day => day.date === b.date);
      if (d < 0) continue;
      busyLoad[ii][d][b.kind === 'practice' ? 'prac' : 'lec'] += b.periods || 1;
      instrBlockedIv[ii][d].push([b.start, b.end]);
    }
  });

  const ssKey = new Map();
  const U = units.map((u, i) => {
    const s = secIdx.get(u.sectionId);
    if (s === undefined) return null;
    const k = s + '|' + u.subjectId;
    if (!ssKey.has(k)) ssKey.set(k, ssKey.size);
    let pinnedStart = -1, initStart = -1, prefStart = -1;
    if (u.start) {
      const g = gOf(s, u.start.day, u.start.periodId);
      if (g >= 0) { if (u.pinned) pinnedStart = g; else initStart = g; }
    }
    if (u.prefer) prefStart = gOf(s, u.prefer.day, u.prefer.periodId);
    return {
      i, s, subjectId: u.subjectId, kind: u.kind, len: u.len || 1,
      instr: u.instructorId && instrIdx.has(u.instructorId) ? instrIdx.get(u.instructorId) : -1,
      makeup: !!u.makeup, ss: ssKey.get(k), pinnedStart, initStart, prefStart, src: u,
    };
  }).filter(Boolean);
  U.forEach((u, i) => { u.i = i; });

  // Locked days (already taught when re-planning one day): only their pinned sessions stay
  const locked = new Set(ctx.lockedDays || []);
  if (locked.size) {
    const covered = sections.map(() => new Set());
    for (const u of U) if (u.pinnedStart >= 0) for (let k = 0; k < u.len; k++) covered[u.s].add(u.pinnedStart + k);
    sections.forEach((_, s) => {
      const gr = grid[s];
      gr.days.forEach((day, d) => {
        if (!locked.has(day.key)) return;
        day.periods.forEach((_, p) => { const g = gr.dayFirst[d] + p; if (!blocked[s][g] && !covered[s].has(g)) blocked[s][g] = { label: 'locked', locked: true }; });
      });
    });
  }

  const unitsByInstr = instructors.map(() => []);
  const unitsBySS = Array.from({ length: ssKey.size }, () => []);
  const unitsBySec = sections.map(() => []);
  for (const u of U) {
    if (u.instr >= 0) unitsByInstr[u.instr].push(u.i);
    unitsBySS[u.ss].push(u.i);
    unitsBySec[u.s].push(u.i);
  }
  const ssTotalLectures = unitsBySS.map(list => list.filter(i => U[i].kind === 'lecture').length);
  const secDemand = unitsBySec.map(list => list.reduce((a, i) => a + U[i].len, 0));

  return {
    semester, instructors, sections, days, rules, grid, baseGrid,
    blocked, instrBlockedIv, busyLoad, units: U, unitsByInstr, unitsBySS, unitsBySec, ssTotalLectures, secDemand,
    D: days.length, S: sections.length, I: instructors.length,
  };
}

const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/* ───────────────────────── state + costs ───────────────────────── */

class State {
  constructor(P) {
    this.P = P;
    this.start = new Int32Array(P.units.length).fill(-1);
    this.occ = P.sections.map((_, s) => {
      const a = new Int32Array(P.grid[s].G).fill(-1);
      for (let g = 0; g < a.length; g++) if (P.blocked[s][g]) a[g] = -2;
      return a;
    });
    this.cIS = new Float64Array(Math.max(1, P.I * P.D));
    this.cSD = new Float64Array(Math.max(1, P.S * P.D));
    this.cSS = new Float64Array(Math.max(1, P.unitsBySS.length));
    this.unplaced = P.units.length;
    this.total = 0;
  }

  clone() {
    const c = Object.create(State.prototype);
    c.P = this.P;
    c.start = Int32Array.from(this.start);
    c.occ = this.occ.map(a => Int32Array.from(a));
    c.cIS = Float64Array.from(this.cIS);
    c.cSD = Float64Array.from(this.cSD);
    c.cSS = Float64Array.from(this.cSS);
    c.unplaced = this.unplaced;
    c.total = this.total;
    return c;
  }

  rangeOK(s, t, len) {
    const gr = this.P.grid[s];
    if (t < 0 || t + len > gr.G) return false;
    for (let k = 0; k < len; k++) {
      if (this.occ[s][t + k] === -2) return false;
      if (k < len - 1 && !gr.contig[t + k]) return false;
    }
    return true;
  }

  /** set new starts for a list of [unit, newStart] (newStart -1 = bin) */
  apply(changes) {
    const P = this.P;
    for (const [u] of changes) {
      const st = this.start[u];
      if (st >= 0) { const s = P.units[u].s; for (let k = 0; k < P.units[u].len; k++) this.occ[s][st + k] = -1; this.unplaced++; }
    }
    for (const [u, ns] of changes) {
      this.start[u] = ns;
      if (ns >= 0) { const s = P.units[u].s; for (let k = 0; k < P.units[u].len; k++) this.occ[s][ns + k] = u; this.unplaced--; }
    }
  }

  dayOfStart(u) { const st = this.start[u]; return st < 0 ? -1 : this.P.grid[this.P.units[u].s].slots[st].d; }

  /* ── component: instructor × day (clock-time based) ── */
  costIS(ii, d, explain) {
    const P = this.P, R = P.rules;
    const sess = [], items = [];
    let lec = 0, prac = 0;
    for (const u of P.unitsByInstr[ii]) {
      const st = this.start[u];
      if (st < 0) continue;
      const U = P.units[u], gr = P.grid[U.s];
      if (gr.slots[st].d !== d) continue;
      sess.push([gr.slots[st].a, gr.slots[st + U.len - 1].b, u]);
      for (let k = 0; k < U.len; k++) { const sl = gr.slots[st + k]; items.push([sl.a, sl.b, sl.rest]); }
      if (U.kind === 'lecture') lec += U.len; else prac += U.len;
    }
    if (!sess.length) return 0;
    const other = P.busyLoad ? P.busyLoad[ii][d] : { lec: 0, prac: 0 };
    const hasOther = other.lec + other.prac > 0;
    lec += other.lec; prac += other.prac;
    let c = 0;
    const name = explain ? P.instructors[ii].name : '';
    const dayName = explain ? DAY_NAMES[P.days[d].key] : '';
    // double-booking: overlapping clock times
    for (let i = 0; i < sess.length; i++) for (let j = i + 1; j < sess.length; j++) {
      if (sess[i][0] < sess[j][1] && sess[j][0] < sess[i][1]) {
        c += W.ABS;
        if (explain) explain.push({ level: 'absolute', rule: 'instructorClash', text: `${name} is booked in two sections at the same time (${dayName} ${hhmm(Math.max(sess[i][0], sess[j][0]))})` });
      }
    }
    // unavailable / on leave / teaching another batch
    for (const [a, b] of sess) for (const [x, y] of P.instrBlockedIv[ii][d]) {
      if (a < y && x < b) {
        c += W.ABS;
        if (explain) explain.push({ level: 'absolute', rule: 'instructorUnavailable', text: `${name} is unavailable (leave or teaching another batch) on ${dayName} at ${hhmm(a)}` });
        break;
      }
    }
    const lim = (key, val, what) => {
      const r = R[key];
      if (!r.on || val <= r.value) return;
      c += (val - r.value) * ruleWeight(r, key);
      if (explain) explain.push({ level: r.mode, rule: key, text: `${name} has ${val} ${what} on ${dayName}${hasOther ? ' including other batches' : ''} (limit ${r.value})` });
    };
    lim('maxLecturesPerDay', lec, 'lecture periods');
    lim('maxPracticePerDay', prac, 'practice periods');
    lim('maxClassesPerDay', lec + prac, 'periods in total');
    const rc = R.maxConsecutive;
    if (rc.on) {
      items.sort((x, y) => x[0] - y[0]);
      let run = 0, worst = 0, excess = 0, prevEnd = -1e9;
      for (const [a, b, rest] of items) {
        const gap = a - prevEnd;
        run = gap < REST_GAP && !(gap > 0 && rest) ? run + 1 : 1;
        if (run > rc.value) excess++;
        worst = Math.max(worst, run);
        prevEnd = Math.max(prevEnd, b);
      }
      if (excess) {
        c += excess * ruleWeight(rc, 'maxConsecutive');
        if (explain) explain.push({ level: rc.mode, rule: 'maxConsecutive', text: `${name} teaches ${worst} periods back-to-back on ${dayName} (limit ${rc.value})` });
      }
    }
    return c;
  }

  /* ── component: section × day ── */
  costSD(s, d, explain) {
    const P = this.P, R = P.rules, gr = P.grid[s];
    const nP = gr.days[d].periods.length, g0 = gr.dayFirst[d];
    const occ = this.occ[s];
    let c = 0, load = 0, first = -1, last = -1, anyClass = false;
    const secName = explain ? P.sections[s].name : '';
    const dayName = explain ? DAY_NAMES[P.days[d].key] : '';
    const perSubj = new Map();
    for (let p = 0; p < nP; p++) {
      const o = occ[g0 + p];
      if (o === -1) continue;
      if (first < 0) first = p;
      last = p;
      if (o < 0) continue; // fixed event
      anyClass = true;
      load++;
      const U = P.units[o];
      if (this.start[o] === g0 + p) {
        if (U.prefStart >= 0 && U.prefStart !== g0 + p) c += W.MOVED;
        const key = U.subjectId + '|' + U.kind;
        perSubj.set(key, (perSubj.get(key) || 0) + 1);
        if (p === 0 && U.kind === 'practice' && R.noPracticeFirstPeriod.on) {
          c += ruleWeight(R.noPracticeFirstPeriod, 'noPracticeFirstPeriod');
          if (explain) explain.push({ level: R.noPracticeFirstPeriod.mode, rule: 'noPracticeFirstPeriod', text: `${secName}: practice in the first period on ${dayName}` });
        }
      }
    }
    const rs = R.maxSameSubjectPerDay;
    if (rs.on) {
      for (const [key, n] of perSubj) {
        if (n > rs.value) {
          c += (n - rs.value) * ruleWeight(rs, 'maxSameSubjectPerDay');
          if (explain) {
            const [sid, kind] = key.split('|');
            const subj = (P.semester.subjects || []).find(x => x.id === sid);
            explain.push({ level: rs.mode, rule: 'maxSameSubjectPerDay', text: `${secName}: ${n} ${kind} sessions of ${subj ? subj.name : sid} on ${dayName} (limit ${rs.value})` });
          }
        }
      }
    }
    if (anyClass && R.fillFirstPeriod.on && nP && occ[g0] === -1) {
      c += ruleWeight(R.fillFirstPeriod, 'fillFirstPeriod');
      if (explain) explain.push({ level: R.fillFirstPeriod.mode, rule: 'fillFirstPeriod', text: `${secName}: first period is free on ${dayName}` });
    }
    if (R.avoidGaps.on && first >= 0) {
      let gaps = 0;
      for (let p = first; p <= last; p++) if (occ[g0 + p] === -1) gaps++;
      if (gaps) { c += gaps * ruleWeight(R.avoidGaps, 'avoidGaps'); if (explain) explain.push({ level: R.avoidGaps.mode, rule: 'avoidGaps', text: `${secName}: ${gaps} free period(s) in the middle of ${dayName}` }); }
    }
    if (R.balanceDays.on && P.D > 0) {
      const target = Math.ceil(P.secDemand[s] / P.D);
      const over = load - target;
      if (over > 0) c += over * over * ruleWeight(R.balanceDays, 'balanceDays');
    }
    return c;
  }

  /* ── component: section × subject (lecture → practice order) ──
   * In each section a subject's sessions, in time order, must start with a lecture and every
   * practice must come right after a lecture (never two practices in a row):
   *   2L+2P → L P L P      2L+1P → L P L | L L P      3L+1P → L L P L | L L L P | L P L L
   * L lectures and P practices give C(L, P) allowed orders. If a subject has more practice
   * sessions than lectures, the unavoidable extra practices are allowed.
   */
  costSS(ss, explain) {
    const P = this.P, r = P.rules.lectureBeforePractice;
    if (!r.on) return 0;
    const L = P.ssTotalLectures[ss];
    const list = P.unitsBySS[ss];
    const totalP = list.length - L;
    if (!L || !totalP) return 0;
    const seq = [];
    for (const u of list) { const st = this.start[u]; if (st >= 0) seq.push([st, P.units[u].kind]); }
    if (!seq.length) return 0;
    seq.sort((a, b) => a[0] - b[0]);
    let bad = 0, prev = '';
    for (const [, kind] of seq) { if (kind === 'practice' && prev !== 'lecture') bad++; prev = kind; }
    const excess = Math.max(0, bad - Math.max(0, totalP - L));
    if (!excess) return 0;
    if (explain) {
      const U0 = P.units[list[0]];
      const subj = (P.semester.subjects || []).find(x => x.id === U0.subjectId);
      const order = seq.map(([, k]) => (k === 'lecture' ? 'L' : 'P')).join(' ');
      explain.push({ level: r.mode, rule: 'lectureBeforePractice', text: `${P.sections[U0.s].name}: ${subj ? subj.name : U0.subjectId} order is ${order} — every practice must come right after a lecture` });
    }
    return excess * ruleWeight(r, 'lectureBeforePractice');
  }

  fullRecompute() {
    const P = this.P;
    let t = 0;
    for (let ii = 0; ii < P.I; ii++) for (let d = 0; d < P.D; d++) { const v = this.costIS(ii, d); this.cIS[ii * P.D + d] = v; t += v; }
    for (let s = 0; s < P.S; s++) for (let d = 0; d < P.D; d++) { const v = this.costSD(s, d); this.cSD[s * P.D + d] = v; t += v; }
    for (let k = 0; k < P.unitsBySS.length; k++) { const v = this.costSS(k); this.cSS[k] = v; t += v; }
    this.unplaced = 0;
    for (let u = 0; u < P.units.length; u++) if (this.start[u] < 0) this.unplaced++;
    t += this.unplaced * W.UNPLACED;
    this.total = t;
    return t;
  }

  /** Try a change set. Returns delta; state is left CHANGED, call commit() or revert(). */
  tryChange(changes) {
    const P = this.P;
    const old = changes.map(([u]) => [u, this.start[u]]);
    const dset = new Set(), isSet = new Set(), ssSet = new Set();
    const touch = (u, st) => {
      if (st < 0) return;
      const U = P.units[u], d = P.grid[U.s].slots[st].d;
      dset.add(U.s * P.D + d);
      if (U.instr >= 0) isSet.add(U.instr * P.D + d);
    };
    for (const [u, ns] of changes) { touch(u, this.start[u]); touch(u, ns); ssSet.add(P.units[u].ss); }
    let before = 0;
    for (const k of dset) before += this.cSD[k];
    for (const k of isSet) before += this.cIS[k];
    for (const k of ssSet) before += this.cSS[k];
    const unBefore = this.unplaced;
    this.apply(changes);
    const newVals = [];
    let after = 0;
    for (const k of dset) { const v = this.costSD(Math.floor(k / P.D), k % P.D); newVals.push(['SD', k, v]); after += v; }
    for (const k of isSet) { const v = this.costIS(Math.floor(k / P.D), k % P.D); newVals.push(['IS', k, v]); after += v; }
    for (const k of ssSet) { const v = this.costSS(k); newVals.push(['SS', k, v]); after += v; }
    const delta = after - before + (this.unplaced - unBefore) * W.UNPLACED;
    this._pending = { old, newVals, delta };
    return delta;
  }

  commit() {
    const { newVals, delta } = this._pending;
    for (const [t, k, v] of newVals) { if (t === 'SD') this.cSD[k] = v; else if (t === 'IS') this.cIS[k] = v; else this.cSS[k] = v; }
    this.total += delta;
    this._pending = null;
  }

  revert() {
    this.apply(this._pending.old);
    this._pending = null;
  }
}

/* ───────────────────────── moves ───────────────────────── */

/** Build the change set that puts unit u at start t (swapping whatever is there into u's old place, or into the bin). */
function moveChanges(st, u, t) {
  const P = st.P, U = P.units[u];
  if (U.pinnedStart >= 0) return null;
  const s = U.s, len = U.len, from = st.start[u];
  if (t === from) return null;
  if (!st.rangeOK(s, t, len)) return null;
  if (from >= 0 && t < from + len && from < t + len) return null; // overlapping ranges
  const occ = st.occ[s];
  const inside = [];
  for (let k = 0; k < len; k++) {
    const v = occ[t + k];
    if (v < 0 || inside.includes(v)) continue;
    const V = P.units[v];
    if (V.pinnedStart >= 0) return null;
    if (st.start[v] < t || st.start[v] + V.len > t + len) return null; // straddles
    inside.push(v);
  }
  const changes = [[u, t]];
  for (const v of inside) changes.push([v, from >= 0 ? from + (st.start[v] - t) : -1]);
  return changes;
}

/* ───────────────────────── solver ───────────────────────── */

function makeRng(seed) {
  let x = (seed >>> 0) || 0x9e3779b9;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
}

function freeAt(st, U, t) {
  for (let k = 0; k < U.len; k++) if (st.occ[U.s][t + k] !== -1) return false;
  return true;
}

function construct(P, rng) {
  const st = new State(P);
  st.fullRecompute();
  // pinned sessions first, exactly where they were pinned
  for (const U of P.units) {
    if (U.pinnedStart >= 0 && st.rangeOK(U.s, U.pinnedStart, U.len) && freeAt(st, U, U.pinnedStart)) { st.tryChange([[U.i, U.pinnedStart]]); st.commit(); }
    else U.pinnedStart = -1;
  }
  const instrLoad = new Map();
  for (const U of P.units) if (U.instr >= 0) instrLoad.set(U.instr, (instrLoad.get(U.instr) || 0) + U.len);
  const order = P.units.filter(U => st.start[U.i] < 0).map(U => ({
    U, key: U.len * 1000 + (U.instr >= 0 ? instrLoad.get(U.instr) : 0) * 3 + (U.kind === 'practice' ? 1 : 0) + rng() * 2,
  })).sort((a, b) => b.key - a.key);
  for (const { U } of order) {
    // seed with the previous placement if still available
    if (U.initStart >= 0 && st.rangeOK(U.s, U.initStart, U.len) && freeAt(st, U, U.initStart)) {
      const dlt = st.tryChange([[U.i, U.initStart]]);
      if (dlt < 0) { st.commit(); continue; }
      st.revert();
    }
    let best = 0, bestT = -1;
    const G = P.grid[U.s].G;
    for (let t = 0; t < G; t++) {
      if (!st.rangeOK(U.s, t, U.len) || !freeAt(st, U, t)) continue;
      const dlt = st.tryChange([[U.i, t]]) + rng() * 0.5;
      st.revert();
      if (dlt < best) { best = dlt; bestT = t; }
    }
    if (bestT >= 0) { st.tryChange([[U.i, bestT]]); st.commit(); }
  }
  return st;
}

function anneal(st, rng, iterations, T0, T1, deadline = Infinity) {
  const P = st.P;
  const movable = P.units.filter(U => U.pinnedStart < 0).map(U => U.i);
  if (!movable.length) return st;
  let best = st.clone();
  const cool = Math.pow(T1 / T0, 1 / iterations);
  let T = T0;
  for (let it = 0; it < iterations; it++, T *= cool) {
    if ((it & 4095) === 0 && Date.now() > deadline) break;
    const u = movable[(rng() * movable.length) | 0];
    const G = P.grid[P.units[u].s].G;
    if (!G) continue;
    let changes;
    if (st.start[u] >= 0 && rng() < 0.02) changes = [[u, -1]];
    else changes = moveChanges(st, u, (rng() * G) | 0);
    if (!changes) continue;
    const delta = st.tryChange(changes);
    if (delta <= 0 || rng() < Math.exp(-delta / T)) {
      st.commit();
      if (st.total < best.total - 1e-9) best = st.clone();
    } else st.revert();
  }
  return best;
}

/** Steepest-descent polish: try every single move for every unit until nothing improves. */
function polish(st, maxRounds = 6) {
  const P = st.P;
  for (let round = 0; round < maxRounds; round++) {
    let improved = false;
    for (const U of P.units) {
      if (U.pinnedStart >= 0) continue;
      let bestDelta = -1e-9, bestChanges = null;
      const G = P.grid[U.s].G;
      for (let t = 0; t < G; t++) {
        const ch = moveChanges(st, U.i, t);
        if (!ch) continue;
        const d = st.tryChange(ch);
        st.revert();
        if (d < bestDelta) { bestDelta = d; bestChanges = ch; }
      }
      if (bestChanges) { st.tryChange(bestChanges); st.commit(); improved = true; }
    }
    if (!improved) break;
  }
  return st;
}

/**
 * Ejection-chain repair for sessions still in the carry-over bin:
 * put the leftover session into a period (moving whoever was there out), then find the best
 * free place for each displaced session. Keeps the best result. Fixes most 1–3 session leftovers.
 */
function repair(st, maxPasses = 3) {
  const P = st.P;
  let best = st;
  for (let pass = 0; pass < maxPasses; pass++) {
    const binned = P.units.filter(U => best.start[U.i] < 0 && U.pinnedStart < 0);
    if (!binned.length) break;
    let improved = false;
    for (const U of binned) {
      if (best.start[U.i] >= 0) continue;
      const G = P.grid[U.s].G;
      let bestTry = best;
      for (let t = 0; t < G; t++) {
        const trial = best.clone();
        const ch = moveChanges(trial, U.i, t);
        if (!ch) continue;
        trial.tryChange(ch); trial.commit();
        // re-place every session that was pushed out, each at its best free spot
        for (const [v] of ch.slice(1)) {
          const V = P.units[v];
          let bd = Infinity, bt = -1;
          for (let t2 = 0; t2 < P.grid[V.s].G; t2++) {
            if (!trial.rangeOK(V.s, t2, V.len) || !freeAt(trial, V, t2)) continue;
            const d = trial.tryChange([[v, t2]]); trial.revert();
            if (d < bd) { bd = d; bt = t2; }
          }
          if (bt >= 0 && bd < 0) { trial.tryChange([[v, bt]]); trial.commit(); }
        }
        if (trial.total < bestTry.total - 1e-9) bestTry = trial;
      }
      if (bestTry !== best) { best = polish(bestTry, 2); improved = true; }
    }
    if (!improved) break;
  }
  return best;
}

function classify(st) {
  const issues = explainAll(st);
  const count = lvl => issues.filter(i => i.level === lvl).length;
  return { absolute: count('absolute'), strict: count('strict'), flexible: count('flexible'), unplaced: st.unplaced, issues };
}

function explainAll(st) {
  const P = st.P, out = [];
  for (let ii = 0; ii < P.I; ii++) for (let d = 0; d < P.D; d++) st.costIS(ii, d, out);
  for (let s = 0; s < P.S; s++) for (let d = 0; d < P.D; d++) st.costSD(s, d, out);
  for (let k = 0; k < P.unitsBySS.length; k++) st.costSS(k, out);
  return out;
}

/** Why could this unit not be placed? (checked against the final timetable) */
function unplacedReasons(st, u) {
  const P = st.P, U = P.units[u], gr = P.grid[U.s];
  const reasons = new Map();
  let freeRanges = 0;
  for (let t = 0; t < gr.G; t++) {
    if (!st.rangeOK(U.s, t, U.len) || !freeAt(st, U, t)) continue;
    freeRanges++;
    st.tryChange([[u, t]]);
    const tmp = [];
    const d = gr.slots[t].d;
    if (U.instr >= 0) st.costIS(U.instr, d, tmp);
    st.costSD(U.s, d, tmp);
    st.costSS(U.ss, tmp);
    st.revert();
    for (const it of tmp) if (it.level === 'absolute' || it.level === 'strict') reasons.set(it.rule, (reasons.get(it.rule) || 0) + 1);
  }
  if (!freeRanges) {
    return [U.len > 1 ? `No ${U.len} back-to-back free periods left for this section` : 'This section has no free period left this week'];
  }
  const names = {
    instructorClash: 'instructor already teaching another section at every free time',
    instructorUnavailable: 'instructor on leave or teaching another batch at the free times',
  };
  return [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => names[k] || ('blocked by rule: ' + (RULE_LABELS[k] || k)));
}

/**
 * Solve a week.
 * opts: { timeLimitMs (default 4000), seed, restarts }
 */
function solve(P, opts = {}) {
  const t0 = Date.now();
  const timeLimit = opts.timeLimitMs ?? 4000;
  const rng = makeRng(opts.seed ?? (Date.now() & 0xffffffff));
  const nUnits = P.units.length;
  if (!nUnits) return finalize(new State(P), t0, 0);
  const iters = Math.min(400_000, Math.max(40_000, nUnits * 1500));
  let best = null, runs = 0;
  while (true) {
    runs++;
    let st = construct(P, rng);
    st = anneal(st, rng, iters, 800, 0.2, t0 + timeLimit * 1.5);
    st = polish(st);
    st.fullRecompute();
    if (st.unplaced > 0) { st = repair(st); st.fullRecompute(); }
    if (!best || st.total < best.total) best = st;
    const c = classify(best);
    const perfect = c.absolute === 0 && c.strict === 0 && c.unplaced === 0;
    const elapsed = Date.now() - t0;
    const perRun = elapsed / runs;
    if (perfect && (runs >= 2 || elapsed > timeLimit / 3)) break;
    if (elapsed + perRun > timeLimit) break;
    if (opts.restarts && runs >= opts.restarts) break;
  }
  return finalize(best, t0, runs);
}

function finalize(st, t0, runs) {
  const P = st.P;
  st.fullRecompute();
  const placements = [];
  const unplaced = [];
  for (const U of P.units) {
    const g = st.start[U.i];
    const base = {
      sectionId: P.sections[U.s].id, subjectId: U.subjectId, kind: U.kind, len: U.len,
      instructorId: U.instr >= 0 ? P.instructors[U.instr].id : (U.src.instructorId || null),
      makeup: U.makeup,
    };
    if (g < 0) { unplaced.push({ ...base, reasons: unplacedReasons(st, U.i) }); continue; }
    const gr = P.grid[U.s];
    const { d, p } = gr.slots[g];
    const day = gr.days[d];
    placements.push({ ...base, day: day.key, date: day.date, periodId: day.periods[p].id, pinned: U.src.userPinned !== undefined ? !!U.src.userPinned : U.pinnedStart >= 0 });
  }
  const c = classify(st);
  return {
    placements,
    unplaced,
    stats: {
      totalSessions: P.units.length,
      placed: placements.length,
      carriedOver: unplaced.length,
      absoluteIssues: c.absolute,
      strictIssues: c.strict,
      flexibleIssues: c.flexible,
      score: Math.round(st.total),
      runs,
      ms: Date.now() - t0,
    },
    issues: c.issues.filter(i => i.level !== 'preferred'),
    preferences: c.issues.filter(i => i.level === 'preferred'),
  };
}

/**
 * Check a timetable that was edited by hand.
 * placements: same shape as solve() output. Returns issues + duplicates.
 */
function evaluatePlacements(ctx, placements, unplaced = []) {
  const units = [];
  for (const p of placements) units.push({ ...p, start: { day: p.day, periodId: p.periodId }, pinned: true });
  for (const u of unplaced) units.push({ ...u, start: null });
  const P = buildProblem({ ...ctx, units });
  const st = new State(P);
  const extra = [];
  for (const U of P.units) {
    const g = U.pinnedStart;
    if (g < 0) {
      if (U.src.start) extra.push({ level: 'absolute', rule: 'invalidSlot', text: `A ${U.kind} of ${subjName(P, U.subjectId)} (${P.sections[U.s].name}) is on a day/period that is not available this week` });
      continue;
    }
    let clash = false;
    for (let k = 0; k < U.len; k++) {
      const o = st.occ[U.s][g + k];
      if (o === -2) { extra.push({ level: 'absolute', rule: 'fixedClash', text: `${P.sections[U.s].name}: ${subjName(P, U.subjectId)} is on top of a fixed slot` }); clash = true; break; }
      if (o >= 0) { extra.push({ level: 'absolute', rule: 'sectionClash', text: `${P.sections[U.s].name}: two sessions in the same period` }); clash = true; break; }
    }
    if (U.len > 1 && !st.rangeOK(U.s, g, U.len)) { extra.push({ level: 'absolute', rule: 'blockSplit', text: `${P.sections[U.s].name}: a ${U.len}-period practice of ${subjName(P, U.subjectId)} is split by a break or the end of the day` }); clash = true; }
    if (!clash) st.apply([[U.i, g]]);
  }
  st.fullRecompute();
  const issues = [...extra, ...explainAll(st)];
  return {
    issues: issues.filter(i => i.level !== 'preferred'),
    preferences: issues.filter(i => i.level === 'preferred'),
    counts: {
      absolute: issues.filter(i => i.level === 'absolute').length,
      strict: issues.filter(i => i.level === 'strict').length,
      flexible: issues.filter(i => i.level === 'flexible').length,
    },
  };
}

function subjName(P, id) {
  const s = (P.semester.subjects || []).find(x => x.id === id);
  return s ? s.name : id;
}

/** Quick capacity check before generating. */
function capacityCheck(ctx) {
  const P = buildProblem(ctx);
  const warnings = [];
  P.sections.forEach((sec, s) => {
    let free = 0;
    for (let g = 0; g < P.grid[s].G; g++) if (!P.blocked[s][g]) free++;
    const need = P.secDemand[s];
    if (need > free) warnings.push({ type: 'section', text: `${sec.name} needs ${need} periods but only ${free} are free this week — ${need - free} will be carried over unless you add a make-up day.` });
  });
  const strictVal = key => (P.rules[key].on && P.rules[key].mode === 'strict' ? P.rules[key].value : Infinity);
  P.instructors.forEach((t, ii) => {
    const mine = P.unitsByInstr[ii].map(u => P.units[u]);
    const need = mine.reduce((a, U) => a + U.len, 0);
    if (!need) return;
    const needLec = mine.filter(U => U.kind === 'lecture').length;
    const pracBlocks = mine.filter(U => U.kind === 'practice');
    const needPrac = pracBlocks.reduce((a, U) => a + U.len, 0);
    const maxLen = pracBlocks.reduce((a, U) => Math.max(a, U.len), 1);
    let cap = 0, capLec = 0, capPrac = 0;
    P.days.forEach((day, d) => {
      let avail = 0;
      day.periods.forEach(per => {
        const a = toMin(per.start), b = toMin(per.end);
        if (!P.instrBlockedIv[ii][d].some(([x, y]) => a < y && x < b)) avail++;
      });
      const other = P.busyLoad[ii][d].lec + P.busyLoad[ii][d].prac;
      const dayCap = Math.max(0, Math.min(avail, strictVal('maxClassesPerDay') - other));
      cap += dayCap;
      capLec += Math.min(dayCap, strictVal('maxLecturesPerDay'));
      const pr = Math.min(dayCap, strictVal('maxPracticePerDay'));
      capPrac += Math.floor(pr / maxLen) * maxLen;
    });
    if (need > cap) warnings.push({ type: 'instructor', text: `${t.name} needs ${need} periods but can teach at most ${cap} this week with the current rules.` });
    else if (needLec > capLec) warnings.push({ type: 'instructor', text: `${t.name} needs ${needLec} lecture periods but "${RULE_LABELS.maxLecturesPerDay}" allows only ${capLec} this week.` });
    if (needPrac > capPrac) warnings.push({ type: 'instructor', text: `${t.name} needs ${needPrac} practice periods${maxLen > 1 ? ` (in ${maxLen}-period blocks)` : ''} but "${RULE_LABELS.maxPracticePerDay}" allows only ${capPrac} this week. Raise the limit or make the rule flexible.` });
  });
  return { warnings, sessions: P.units.length, days: P.days.map(d => d.key) };
}

module.exports = {
  DAY_KEYS, DAY_NAMES, DEFAULT_RULES, RULE_LABELS, W,
  mergeRules, classPeriods, periodsForDay, buildWeekDays, weeklyDemand, instructorFor, practiceBlocks,
  buildProblem, solve, evaluatePlacements, capacityCheck,
  weekStart, dateOfDay, mondayOf, addDays, toMin,
};

'use strict';
const E = require('../src/engine');
const db = require('./fixtures/niat.json');
const sem = db.semesters[0], prof = db.institutions[0];
function run(label, { holidays = [], makeup = [], carry = [], semester = sem, profile = prof, instructors = db.instructors, seed = 1, time = 4000 } = {}) {
  const days = E.buildWeekDays(semester, profile, 1, holidays, makeup);
  const units = E.weeklyDemand(semester, carry);
  const ctx = { semester, profile, instructors, days, units, rules: semester.rules };
  const cap = E.capacityCheck(ctx);
  const P = E.buildProblem(ctx);
  const r = E.solve(P, { seed, timeLimitMs: time });
  // independent validation of the result
  const ev = E.evaluatePlacements(ctx, r.placements, r.unplaced);
  console.log(`\n== ${label}: days=${days.map(d=>d.key).join(',')} sessions=${r.stats.totalSessions} placed=${r.stats.placed} carried=${r.stats.carriedOver} abs=${r.stats.absoluteIssues} strict=${r.stats.strictIssues} flex=${r.stats.flexibleIssues} runs=${r.stats.runs} ${r.stats.ms}ms | recheck abs=${ev.counts.absolute} strict=${ev.counts.strict}`);
  cap.warnings.forEach(w => console.log('  cap:', w.text));
  r.issues.slice(0, 6).forEach(i => console.log('  issue:', i.level, i.text));
  r.unplaced.slice(0, 6).forEach(u => console.log('  carried:', u.sectionId.slice(-4), u.subjectId.slice(-4), u.kind, u.reasons.join('; ')));
  return r;
}
module.exports = { run };
if (require.main === module) {
  const r1 = run('Normal week');
  run('Normal week seed2', { seed: 2 });
  run('Normal week seed3', { seed: 3 });
  const r2 = run('Holiday Wed', { holidays: ['Wed'] });
  run('Holiday Wed + Sat make-up', { holidays: ['Wed'], makeup: ['Sat'] });
  run('Next week with carry-in', { carry: r2.unplaced });
  run('Two holidays', { holidays: ['Mon', 'Fri'] });
}

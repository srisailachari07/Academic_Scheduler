'use strict';
// Two batches (semesters) share the same instructors in the same week: no instructor may be double-booked across them.
const assert = require('assert');
const svc = require('../src/schedule-service');
const engine = require('../src/engine');
const db = require('./fixtures/niat.json');
(async () => {
  const a = db.semesters[0];
  const b = JSON.parse(JSON.stringify(a));
  b.id = 'semB'; b.name = 'Second batch'; b.weeks = {};
  b.sections = [{ id: 'bx', name: 'B-1' }];
  b.fixedEvents = [];
  db.semesters.push(b);
  a.weeks[1] = await svc.generateWeek(db, a, 1, {});
  b.weeks[1] = await svc.generateWeek(db, b, 1, {});
  const busy = new Map();
  let clashes = 0;
  for (const s of [a, b]) for (const p of s.weeks[1].placements) {
    if (!p.instructorId) continue;
    const day = s.weeks[1].days.find(d => d.key === p.day);
    const i = day.periods.findIndex(x => x.id === p.periodId);
    for (let k = 0; k < p.len; k++) {
      const key = `${p.instructorId}|${p.date}|${day.periods[i + k].start}`;
      if (busy.has(key) && busy.get(key) !== s.id) clashes++;
      busy.set(key, s.id);
    }
  }
  console.log(`batch A: ${a.weeks[1].stats.placed}/${a.weeks[1].stats.totalSessions}, batch B: ${b.weeks[1].stats.placed}/${b.weeks[1].stats.totalSessions}, cross-batch clashes: ${clashes}`);
  assert.strictEqual(clashes, 0, 'instructor double-booked across semesters');
  assert.strictEqual(a.weeks[1].stats.absoluteIssues + b.weeks[1].stats.absoluteIssues, 0);
  void engine;
  console.log('cross-semester test passed');
})().catch(e => { console.error(e); process.exit(1); });

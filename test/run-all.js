'use strict';
// npm test — checks the engine on the real NIAT semester and on other timings.
const assert = require('assert');
const { execFileSync } = require('child_process');
const path = require('path');
const { run } = require('./engine.test');

const normal = run('Normal week', { seed: 11 });
assert.strictEqual(normal.stats.carriedOver, 0, 'normal week should schedule everything');
assert.strictEqual(normal.stats.absoluteIssues + normal.stats.strictIssues, 0, 'no clashes or strict breaks');

const hol = run('Holiday Wednesday', { holidays: ['Wed'], seed: 12 });
assert.strictEqual(hol.stats.absoluteIssues + hol.stats.strictIssues, 0);
assert.ok(hol.stats.carriedOver <= 10, 'holiday week should carry over only what cannot fit (10 periods)');

const mk = run('Holiday Wednesday + Saturday make-up', { holidays: ['Wed'], makeup: ['Sat'], seed: 13 });
assert.strictEqual(mk.stats.carriedOver, 0, 'make-up day should absorb the holiday');

const next = run('Next week with carry-over', { carry: hol.unplaced, seed: 14 });
assert.strictEqual(next.stats.absoluteIssues + next.stats.strictIssues, 0);

execFileSync(process.execPath, [path.join(__dirname, 'cross-semester.test.js')], { stdio: 'inherit' });
execFileSync(process.execPath, [path.join(__dirname, 'patterns.test.js')], { stdio: 'inherit' });
execFileSync(process.execPath, [path.join(__dirname, 'timings.test.js')], { stdio: 'inherit' });
execFileSync(process.execPath, [path.join(__dirname, 'stagger.test.js')], { stdio: 'inherit' });
console.log('\nAll engine tests passed.');

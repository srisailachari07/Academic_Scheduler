'use strict';
// Runs the solver off the main thread so the server stays responsive while a week is generated.
const { parentPort, workerData } = require('worker_threads');
const engine = require('./engine');

try {
  const P = engine.buildProblem(workerData.ctx);
  const result = engine.solve(P, workerData.opts || {});
  parentPort.postMessage({ ok: true, result });
} catch (e) {
  parentPort.postMessage({ ok: false, error: e.message });
}

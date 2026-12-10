'use strict';
/**
 * Copy your local database (data/unisched.db) into Turso — run once, on your PC, before going live on Render.
 *
 *   1. Put TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in .env
 *   2. npm run turso:import            (stops if Turso already has data)
 *      npm run turso:import -- --force (replaces what is in Turso)
 *
 * Your local file is only read, never changed.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { TABLES, tursoClient } = require('../src/store');

const url = (process.env.TURSO_DATABASE_URL || '').trim();
const token = (process.env.TURSO_AUTH_TOKEN || '').trim();
const file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'unisched.db');
const force = process.argv.includes('--force');

(async () => {
  if (!url) throw new Error('TURSO_DATABASE_URL is missing in .env');
  if (!fs.existsSync(file)) throw new Error(`Local database not found: ${file}`);
  const local = new DatabaseSync(file, { readOnly: true });
  const remote = tursoClient(url, token);

  await remote.batch(Object.entries(TABLES).map(([t, cols]) => `CREATE TABLE IF NOT EXISTS ${t} (${cols})`), 'write');
  const existing = Number((await remote.execute('SELECT (SELECT COUNT(*) FROM semesters) + (SELECT COUNT(*) FROM users) AS n')).rows[0].n);
  if (existing && !force) {
    console.log('Turso already has data. Nothing copied.\nTo replace it with your local data run:  npm run turso:import -- --force');
    process.exit(1);
  }
  if (existing) await remote.batch(Object.keys(TABLES).map(t => `DELETE FROM ${t}`), 'write');

  let total = 0;
  for (const table of Object.keys(TABLES)) {
    const rows = local.prepare(`SELECT * FROM ${table}`).all();
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]);
    const q = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
    for (let i = 0; i < rows.length; i += 40) {
      await remote.batch(rows.slice(i, i + 40).map(r => ({ sql: q, args: cols.map(c => r[c]) })), 'write');
    }
    console.log(`  ${table.padEnd(13)} ${rows.length}`);
    total += rows.length;
  }
  console.log(`Done — ${total} rows copied to Turso.`);
  remote.close();
})().catch(e => { console.error('Import failed:', e.message); process.exit(1); });

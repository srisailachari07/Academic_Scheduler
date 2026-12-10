'use strict';
/**
 * Data store — SQLite (built into Node 22, no extra install).
 *
 *   data/unisched.db   (or DB_FILE)
 *
 * Tables: institutions, instructors, users, semesters, weeks, settings, reset_tokens, secrets.
 * The app works on an in-memory copy; every change is written to SQLite in one transaction
 * before the API answers (only rows that changed are written).
 * A dated copy of the database is kept in data/backups (one per day, last 14 kept).
 *
 * First start: if data/db.json exists (older versions), it is imported automatically.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'unisched.db');
const LEGACY_JSON = path.join(DATA_DIR, 'db.json');
const BACKUP_DIR = path.join(path.dirname(DB_FILE), 'backups');
const KEEP_BACKUPS = 14;

let sql = null;
let db = null;
let saved = new Map(); // "table|key" -> json last written
let queue = Promise.resolve();

const TABLES = {
  institutions: 'id TEXT PRIMARY KEY, data TEXT NOT NULL',
  instructors: 'id TEXT PRIMARY KEY, data TEXT NOT NULL',
  users: 'id TEXT PRIMARY KEY, data TEXT NOT NULL',
  semesters: 'id TEXT PRIMARY KEY, data TEXT NOT NULL',
  weeks: 'semester_id TEXT NOT NULL, week_no INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (semester_id, week_no)',
  settings: 'key TEXT PRIMARY KEY, value TEXT NOT NULL',
  reset_tokens: 'hash TEXT PRIMARY KEY, data TEXT NOT NULL',
};

function defaultInstitution() {
  return {
    id: 'col_default',
    name: 'Standard 8-period day',
    slots: [
      { id: 'P1', kind: 'class', label: 'P1', start: '09:00', end: '09:50' },
      { id: 'P2', kind: 'class', label: 'P2', start: '09:50', end: '10:40' },
      { id: 'B1', kind: 'break', label: 'Short break', start: '10:40', end: '10:50', rest: false },
      { id: 'P3', kind: 'class', label: 'P3', start: '10:50', end: '11:40' },
      { id: 'P4', kind: 'class', label: 'P4', start: '11:40', end: '12:30' },
      { id: 'LB', kind: 'break', label: 'Lunch', start: '12:30', end: '13:10', rest: true },
      { id: 'P5', kind: 'class', label: 'P5', start: '13:10', end: '14:00' },
      { id: 'P6', kind: 'class', label: 'P6', start: '14:00', end: '14:50' },
      { id: 'B2', kind: 'break', label: 'Short break', start: '14:50', end: '15:00', rest: false },
      { id: 'P7', kind: 'class', label: 'P7', start: '15:00', end: '15:50' },
      { id: 'P8', kind: 'class', label: 'P8', start: '15:50', end: '16:40' },
    ],
    days: [
      { key: 'Mon', mode: 'working' }, { key: 'Tue', mode: 'working' }, { key: 'Wed', mode: 'working' },
      { key: 'Thu', mode: 'working' }, { key: 'Fri', mode: 'working' },
      { key: 'Sat', mode: 'makeup', classLimit: 4 }, { key: 'Sun', mode: 'off' },
    ],
  };
}

function emptyDb() {
  return { version: 2, institutions: [defaultInstitution()], instructors: [], users: [], semesters: [], settings: { activeSemesterId: null }, resetTokens: [], secrets: {} };
}

/** Bring older data up to the current shape. */
function normalize(d) {
  const base = emptyDb();
  const out = { ...base, ...d };
  for (const k of ['institutions', 'instructors', 'users', 'semesters', 'resetTokens']) if (!Array.isArray(out[k])) out[k] = base[k];
  if (!out.institutions.length) out.institutions = base.institutions;
  out.settings = { ...base.settings, ...(d && d.settings) };
  out.secrets = { ...(d && d.secrets) };
  if (!out.secrets.sessionSecret) out.secrets.sessionSecret = crypto.randomBytes(32).toString('hex');
  for (const s of out.semesters) {
    if (!s.weeks || typeof s.weeks !== 'object') s.weeks = {};
    if (!Array.isArray(s.calendar)) {
      s.calendar = (s.holidays || []).map((h, i) => ({ id: `cal_h${i}_${h.date}`, type: 'holiday', name: h.name || 'Holiday', from: h.date, to: h.date, sectionIds: [], periodIds: [] }));
    }
    delete s.holidays;
    if (s.universityName === undefined) s.universityName = '';
  }
  for (const t of out.instructors) { if (!t.role) t.role = 'instructor'; }
  return out;
}

/* ── SQLite ⇄ document ── */

function rowsOf(d) {
  const rows = new Map();
  const put = (table, key, value) => rows.set(`${table}|${key}`, { table, key, json: JSON.stringify(value) });
  for (const i of d.institutions) put('institutions', i.id, i);
  for (const t of d.instructors) put('instructors', t.id, t);
  for (const u of d.users) put('users', u.id, u);
  for (const s of d.semesters) {
    const { weeks, ...rest } = s;
    put('semesters', s.id, rest);
    for (const [n, w] of Object.entries(weeks || {})) put('weeks', `${s.id}#${n}`, w);
  }
  for (const [k, v] of Object.entries(d.settings || {})) put('settings', k, v);
  put('settings', '__secrets', d.secrets || {});
  put('settings', '__version', d.version || 2);
  for (const r of d.resetTokens || []) put('reset_tokens', r.hash, r);
  return rows;
}

function readAll() {
  const d = emptyDb();
  d.institutions = sql.prepare('SELECT data FROM institutions').all().map(r => JSON.parse(r.data));
  d.instructors = sql.prepare('SELECT data FROM instructors').all().map(r => JSON.parse(r.data));
  d.users = sql.prepare('SELECT data FROM users').all().map(r => JSON.parse(r.data));
  d.semesters = sql.prepare('SELECT data FROM semesters').all().map(r => ({ ...JSON.parse(r.data), weeks: {} }));
  for (const r of sql.prepare('SELECT semester_id, week_no, data FROM weeks').all()) {
    const s = d.semesters.find(x => x.id === r.semester_id);
    if (s) s.weeks[r.week_no] = JSON.parse(r.data);
  }
  d.settings = {};
  for (const r of sql.prepare('SELECT key, value FROM settings').all()) {
    if (r.key === '__secrets') d.secrets = JSON.parse(r.value);
    else if (r.key === '__version') d.version = JSON.parse(r.value);
    else d.settings[r.key] = JSON.parse(r.value);
  }
  d.resetTokens = sql.prepare('SELECT data FROM reset_tokens').all().map(r => JSON.parse(r.data));
  return d;
}

function writeChanges() {
  const now = rowsOf(db);
  const changes = [];
  for (const [k, r] of now) if (saved.get(k) !== r.json) changes.push(['put', r]);
  for (const k of saved.keys()) if (!now.has(k)) { const [table, key] = [k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)]; changes.push(['del', { table, key }]); }
  if (!changes.length) return 0;
  sql.exec('BEGIN');
  try {
    for (const [op, r] of changes) {
      if (r.table === 'weeks') {
        const [sid, n] = r.key.split('#');
        if (op === 'put') sql.prepare('INSERT INTO weeks (semester_id, week_no, data) VALUES (?, ?, ?) ON CONFLICT(semester_id, week_no) DO UPDATE SET data = excluded.data').run(sid, Number(n), r.json);
        else sql.prepare('DELETE FROM weeks WHERE semester_id = ? AND week_no = ?').run(sid, Number(n));
      } else if (r.table === 'settings') {
        if (op === 'put') sql.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(r.key, r.json);
        else sql.prepare('DELETE FROM settings WHERE key = ?').run(r.key);
      } else {
        const keyCol = r.table === 'reset_tokens' ? 'hash' : 'id';
        if (op === 'put') sql.prepare(`INSERT INTO ${r.table} (${keyCol}, data) VALUES (?, ?) ON CONFLICT(${keyCol}) DO UPDATE SET data = excluded.data`).run(r.key, r.json);
        else sql.prepare(`DELETE FROM ${r.table} WHERE ${keyCol} = ?`).run(r.key);
      }
    }
    sql.exec('COMMIT');
  } catch (e) {
    sql.exec('ROLLBACK');
    throw e;
  }
  saved = new Map([...now].map(([k, r]) => [k, r.json]));
  return changes.length;
}

/* ── daily backup ── */

function dailyBackup() {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const target = path.join(BACKUP_DIR, `unisched-${day}.db`);
    if (fs.existsSync(target)) return;
    sql.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    const files = fs.readdirSync(BACKUP_DIR).filter(f => /^unisched-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - KEEP_BACKUPS))) fs.unlinkSync(path.join(BACKUP_DIR, f));
  } catch (e) {
    console.warn('[store] backup skipped:', e.message);
  }
}

/* ── public API ── */

async function load() {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  sql = new DatabaseSync(DB_FILE);
  sql.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
  for (const [t, cols] of Object.entries(TABLES)) sql.exec(`CREATE TABLE IF NOT EXISTS ${t} (${cols})`);
  const isEmpty = sql.prepare('SELECT COUNT(*) AS n FROM settings').get().n === 0 && sql.prepare('SELECT COUNT(*) AS n FROM semesters').get().n === 0;
  if (isEmpty && fs.existsSync(LEGACY_JSON)) {
    db = normalize(JSON.parse(fs.readFileSync(LEGACY_JSON, 'utf8')));
    saved = new Map();
    writeChanges();
    fs.renameSync(LEGACY_JSON, LEGACY_JSON + '.imported');
    console.log(`[store] imported ${LEGACY_JSON} into SQLite (old file renamed to db.json.imported)`);
  } else if (isEmpty) {
    db = normalize(emptyDb());
    saved = new Map();
    writeChanges();
  } else {
    db = normalize(readAll());
    saved = new Map([...rowsOf(readAll())].map(([k, r]) => [k, r.json]));
    writeChanges(); // store anything normalize() upgraded
  }
  dailyBackup();
  setInterval(dailyBackup, 6 * 3600e3).unref();
  return db;
}

function get() {
  if (!db) throw new Error('store not loaded');
  return db;
}

/** Run fn(db) and save. Writes are serialised; resolves with fn's result once saved. */
function mutate(fn) {
  const job = queue.then(async () => {
    const result = await fn(db);
    writeChanges();
    return result;
  });
  queue = job.catch(() => {});
  return job;
}

/** Full JSON copy for the "Download backup" button (password hashes stay out). */
function exportJson() {
  const copy = JSON.parse(JSON.stringify(db));
  copy.users = copy.users.map(u => ({ ...u, passwordHash: undefined }));
  delete copy.secrets;
  delete copy.resetTokens;
  return copy;
}

function info() {
  let size = 0;
  try { size = fs.statSync(DB_FILE).size; } catch { /* new */ }
  let backups = [];
  try { backups = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.db')).sort().reverse(); } catch { /* none */ }
  return { engine: 'sqlite', file: path.relative(path.join(__dirname, '..'), DB_FILE), size, backups: backups.slice(0, 5), backupCount: backups.length };
}

module.exports = { load, get, mutate, exportJson, info, defaultInstitution, DB_FILE };

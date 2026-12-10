'use strict';
/**
 * UniSched v5 — server
 * Only the /public folder is served. Every /api route checks the login token and role.
 */
require('dotenv').config({ quiet: true });
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');

const store = require('./src/store');
const auth = require('./src/auth');
const V = require('./src/validate');
const engine = require('./src/engine');
const svc = require('./src/schedule-service');
const excel = require('./src/excel');
const notify = require('./src/notify');
const { newId } = require('./src/ids');

const PORT = process.env.PORT || 3000;
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  next();
});
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], index: 'index.html' }));
app.use('/api', auth.authenticate);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const admin = auth.requireRole('admin');
const appUrl = req => (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');

const wrap = fn => async (req, res) => {
  try { await fn(req, res); } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    console.error('[api]', req.method, req.path, e);
    res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
  }
};
const notFound = msg => Object.assign(new Error(msg), { status: 404 });
const conflict = msg => Object.assign(new Error(msg), { status: 409 });

function getSem(db, sid) {
  const s = db.semesters.find(x => x.id === sid);
  if (!s) throw notFound('Semester not found.');
  return s;
}
function weekNo(req) {
  const n = parseInt(req.params.n, 10);
  if (!Number.isFinite(n) || n < 1 || n > 60) throw new V.BadRequest('Invalid week number.');
  return n;
}

/* ───────── public ───────── */

app.get('/api/health', (_req, res) => res.json({ ok: true, version: '5.6.0', storage: store.info().engine }));

app.post('/api/auth/login', auth.rateLimit(10, 15 * 60e3), wrap(async (req, res) => {
  const username = V.str(req.body.username, 80).toLowerCase();
  const password = String(req.body.password || '');
  const user = store.get().users.find(u => u.role === 'admin' && u.username.toLowerCase() === username && !u.disabled);
  if (!user || !auth.verifyPassword(password, user.passwordHash)) return res.status(401).json({ error: 'Wrong username or password.' });
  res.json({ token: auth.signToken(user), user: auth.publicUser(user) });
}));

app.post('/api/auth/forgot', auth.rateLimit(5, 15 * 60e3), wrap(async (req, res) => {
  const email = V.str(req.body.email, 120).toLowerCase();
  const db = store.get();
  const generic = { ok: true, message: 'If that email belongs to an account, a reset link has been sent.' };
  if (!email) return res.json(generic);
  const user = db.users.find(u => u.role === 'admin' && !u.disabled && (u.email || '').toLowerCase() === email);
  if (!user) return res.json(generic);
  const raw = crypto.randomBytes(32).toString('base64url');
  await store.mutate(d => {
    d.resetTokens = d.resetTokens.filter(t => t.exp > Date.now() && t.userId !== user.id);
    d.resetTokens.push({ hash: crypto.createHash('sha256').update(raw).digest('hex'), userId: user.id, exp: Date.now() + 30 * 60e3 });
  });
  const link = `${appUrl(req)}/reset.html#token=${raw}`;
  const r = await notify.sendEmail({
    to: email, subject: 'Reset your UniSched password',
    text: `Use this link within 30 minutes to set a new password:\n${link}\n\nIf you did not ask for this, ignore this email.`,
    html: `<p>Use this link within 30 minutes to set a new password:</p><p><a href="${link}">Set a new password</a></p><p>If you did not ask for this, ignore this email.</p>`,
  });
  if (!r.ok) console.warn('[forgot] email not sent:', r.error);
  res.json(generic);
}));

app.post('/api/auth/reset', auth.rateLimit(10, 15 * 60e3), wrap(async (req, res) => {
  const raw = String(req.body.token || '');
  const pw = String(req.body.password || '');
  if (pw.length < 8) throw new V.BadRequest('Use at least 8 characters.');
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  const ok = await store.mutate(d => {
    const t = d.resetTokens.find(x => x.hash === hash && x.exp > Date.now());
    if (!t) return false;
    const u = d.users.find(x => x.id === t.userId);
    if (!u) return false;
    u.passwordHash = auth.hashPassword(pw);
    u.tokenVersion = (u.tokenVersion || 0) + 1;
    u.mustChangePassword = false;
    d.resetTokens = d.resetTokens.filter(x => x !== t);
    return true;
  });
  if (!ok) throw new V.BadRequest('This reset link is invalid or has expired. Ask for a new one.');
  res.json({ ok: true });
}));

/* ───────── signed-in (any role) ───────── */

app.get('/api/auth/me', admin, (req, res) => res.json({ user: auth.publicUser(req.user) }));

app.post('/api/auth/change-password', admin, wrap(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!auth.verifyPassword(currentPassword || '', req.user.passwordHash)) throw new V.BadRequest('Current password is wrong.');
  if (String(newPassword || '').length < 8) throw new V.BadRequest('Use at least 8 characters for the new password.');
  const user = await store.mutate(d => {
    const u = d.users.find(x => x.id === req.user.id);
    u.passwordHash = auth.hashPassword(newPassword);
    u.tokenVersion = (u.tokenVersion || 0) + 1;
    u.mustChangePassword = false;
    return u;
  });
  res.json({ token: auth.signToken(user), user: auth.publicUser(user) });
}));

/* ───────── admin: data ───────── */

function bootstrap(req) {
  const db = store.get();
  return {
    me: auth.publicUser(req.user),
    institutions: db.institutions,
    instructors: db.instructors,
    semesters: db.semesters.map(s => ({ ...s, weekState: Object.fromEntries(Object.keys(s.weeks).map(n => [n, svc.weekStatus(s, +n)])) })),
    settings: db.settings,
    admins: db.users.filter(u => u.role === 'admin').map(auth.publicUser),
    engine: { defaultRules: engine.DEFAULT_RULES, ruleLabels: engine.RULE_LABELS, dayKeys: engine.DAY_KEYS, dayNames: engine.DAY_NAMES },
    services: { email: notify.emailProvider(), whatsapp: notify.whatsappConfigured(), storage: store.info().engine, db: store.info() },
  };
}

app.get('/api/bootstrap', admin, (req, res) => res.json(bootstrap(req)));

app.put('/api/settings', admin, wrap(async (req, res) => {
  const db = store.get();
  const active = db.semesters.some(s => s.id === req.body.activeSemesterId) ? req.body.activeSemesterId : db.settings.activeSemesterId;
  await store.mutate(d => { d.settings.activeSemesterId = active; });
  res.json({ settings: store.get().settings });
}));

// Colleges & timings
app.put('/api/institutions/:id', admin, wrap(async (req, res) => {
  const inst = V.institution({ ...req.body, id: req.params.id });
  await store.mutate(d => {
    const i = d.institutions.findIndex(x => x.id === inst.id);
    if (i >= 0) d.institutions[i] = inst; else d.institutions.push(inst);
  });
  res.json({ institution: inst });
}));

app.delete('/api/institutions/:id', admin, wrap(async (req, res) => {
  const db = store.get();
  const used = db.semesters.filter(s => s.institutionId === req.params.id);
  if (used.length) throw conflict(`Used by semester "${used[0].name}". Move that semester to another timing first.`);
  if (db.institutions.length <= 1) throw conflict('Keep at least one college timing.');
  await store.mutate(d => { d.institutions = d.institutions.filter(x => x.id !== req.params.id); });
  res.json({ ok: true });
}));

// Instructors
app.put('/api/instructors/:id', admin, wrap(async (req, res) => {
  const t = V.instructor({ ...req.body, id: req.params.id });
  const db = store.get();
  if (db.instructors.some(x => x.id !== t.id && x.name === t.name)) throw conflict(`An instructor named ${t.name} already exists.`);
  await store.mutate(d => {
    const i = d.instructors.findIndex(x => x.id === t.id);
    if (i >= 0) d.instructors[i] = t; else d.instructors.push(t);
  });
  res.json({ instructor: t });
}));

app.delete('/api/instructors/:id', admin, wrap(async (req, res) => {
  const tid = req.params.id;
  await store.mutate(d => {
    d.instructors = d.instructors.filter(x => x.id !== tid);
    for (const s of d.semesters) {
      for (const sub of s.subjects) {
        if (sub.lectureInstructorId === tid) sub.lectureInstructorId = null;
        if (sub.practiceInstructorId === tid) sub.practiceInstructorId = null;
        for (const o of Object.values(sub.overrides || {})) {
          if (o.lectureInstructorId === tid) o.lectureInstructorId = null;
          if (o.practiceInstructorId === tid) o.practiceInstructorId = null;
        }
      }
      for (const e of s.fixedEvents) if (e.instructorId === tid) e.instructorId = null;
    }
  });
  res.json({ ok: true });
}));

// Admin users
app.post('/api/admins', admin, wrap(async (req, res) => {
  const username = V.str(req.body.username, 40).toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (!username) throw new V.BadRequest('Username is required.');
  if (store.get().users.some(u => u.username.toLowerCase() === username)) throw conflict('That username is taken.');
  const pw = auth.tempPassword();
  const u = { id: newId('usr'), role: 'admin', username, name: V.str(req.body.name, 80) || username, email: V.str(req.body.email, 120), passwordHash: auth.hashPassword(pw), mustChangePassword: true, tokenVersion: 0, createdAt: new Date().toISOString() };
  await store.mutate(d => { d.users.push(u); });
  res.json({ admin: auth.publicUser(u), temporaryPassword: pw });
}));

app.put('/api/admins/me', admin, wrap(async (req, res) => {
  const user = await store.mutate(d => {
    const u = d.users.find(x => x.id === req.user.id);
    u.email = V.str(req.body.email, 120);
    u.name = V.str(req.body.name, 80) || u.username;
    return u;
  });
  res.json({ user: auth.publicUser(user) });
}));

app.delete('/api/admins/:id', admin, wrap(async (req, res) => {
  if (req.params.id === req.user.id) throw conflict('You cannot remove your own account.');
  await store.mutate(d => { d.users = d.users.filter(u => !(u.id === req.params.id && u.role === 'admin')); });
  res.json({ ok: true });
}));

// Semesters
app.put('/api/semesters/:id', admin, wrap(async (req, res) => {
  const db = store.get();
  const sem = V.semester({ ...req.body, id: req.params.id }, db);
  const saved = await store.mutate(d => {
    const old = d.semesters.find(x => x.id === sem.id);
    const full = { ...sem, weeks: old ? old.weeks : {} };
    if (old) Object.assign(old, full); else d.semesters.push(full);
    if (!d.settings.activeSemesterId) d.settings.activeSemesterId = sem.id;
    return d.semesters.find(x => x.id === sem.id);
  });
  res.json({ semester: saved });
}));

app.delete('/api/semesters/:id', admin, wrap(async (req, res) => {
  await store.mutate(d => {
    d.semesters = d.semesters.filter(x => x.id !== req.params.id);
    if (d.settings.activeSemesterId === req.params.id) d.settings.activeSemesterId = d.semesters[0] ? d.semesters[0].id : null;
  });
  res.json({ ok: true });
}));

/* ───────── admin: weekly timetable ───────── */

app.post('/api/semesters/:id/weeks/:n/capacity', admin, wrap(async (req, res) => {
  const db = store.get();
  const sem = getSem(db, req.params.id);
  const out = svc.capacity(db, sem, weekNo(req), { holidays: arrOfDays(req.body.holidays), makeupDays: arrOfDays(req.body.makeupDays) });
  res.json(out);
}));

const arrOfDays = v => (Array.isArray(v) ? [...new Set(v.filter(d => engine.DAY_KEYS.includes(d)))] : []);
const generating = new Set();

app.post('/api/semesters/:id/weeks/:n/generate', admin, wrap(async (req, res) => {
  const n = weekNo(req);
  const key = req.params.id + '#' + n;
  if (generating.has(key)) throw conflict('This week is already being generated.');
  generating.add(key);
  try {
    const db = store.get();
    const sem = getSem(db, req.params.id);
    if (sem.weeks[n] && sem.weeks[n].status === 'published' && !req.body.confirmRepublish) throw conflict('This week is already published. Confirm to regenerate it.');
    const week = await svc.generateWeek(db, sem, n, {
      holidays: arrOfDays(req.body.holidays), holidayNote: V.str(req.body.holidayNote, 120),
      makeupDays: arrOfDays(req.body.makeupDays), keepPinned: req.body.keepPinned !== false,
    });
    await store.mutate(d => { const s = d.semesters.find(x => x.id === sem.id); if (s) s.weeks[n] = week; });
    res.json({ week, weekState: svc.weekStatus(store.get().semesters.find(x => x.id === sem.id), n) });
  } finally { generating.delete(key); }
}));

// Save a hand-edited week (move / swap / pin / carry-over changes). Server re-checks every rule.
app.put('/api/semesters/:id/weeks/:n', admin, wrap(async (req, res) => {
  const n = weekNo(req);
  const db = store.get();
  const sem = getSem(db, req.params.id);
  const week = sem.weeks[n];
  if (!week) throw notFound('Generate this week first.');
  const valid = new Set(week.days.map(d => d.key));
  const clean = p => ({
    sectionId: V.str(p.sectionId, 40), subjectId: V.str(p.subjectId, 40), kind: p.kind === 'practice' ? 'practice' : 'lecture',
    len: Math.max(1, Math.min(4, p.len | 0 || 1)), instructorId: p.instructorId ? V.str(p.instructorId, 40) : null, makeup: !!p.makeup,
  });
  const placements = (req.body.placements || []).filter(p => valid.has(p.day)).map(p => {
    const day = week.days.find(d => d.key === p.day);
    return { ...clean(p), day: p.day, date: day.date, periodId: V.str(p.periodId, 20), pinned: !!p.pinned };
  });
  const unplaced = (req.body.unplaced || []).map(u => ({ ...clean(u), reasons: Array.isArray(u.reasons) ? u.reasons.slice(0, 3).map(r => V.str(r, 200)) : ['Moved to carry-over by hand'] }));
  const before = week.placements.length + week.unplaced.length;
  if (placements.length + unplaced.length !== before) throw new V.BadRequest('Sessions were lost in this edit. Reload the page and try again.');
  const saved = await store.mutate(d => {
    const s = d.semesters.find(x => x.id === sem.id);
    const w = s.weeks[n];
    w.placements = placements; w.unplaced = unplaced; w.editedAt = new Date().toISOString();
    if (w.status === 'published') w.status = 'changed';
    svc.revalidateWeek(d, s, w);
    return w;
  });
  res.json({ week: saved });
}));

// Day re-planner: rearrange one day (leave, event, holiday) without touching the rest of the week.
app.post('/api/semesters/:id/weeks/:n/replan-day', admin, wrap(async (req, res) => {
  const n = weekNo(req);
  const key = req.params.id + '#' + n;
  if (generating.has(key)) throw conflict('This week is being generated. Try again in a moment.');
  const db0 = store.get();
  const sem0 = getSem(db0, req.params.id);
  const week0 = sem0.weeks[n];
  if (!week0) throw notFound('Generate this week first.');
  const day = String(req.body.day || '');
  const target = week0.days.find(d => d.key === day);
  if (!target) throw new V.BadRequest('Pick a teaching day of this week.');
  const leaveIds = (Array.isArray(req.body.leaveInstructorIds) ? req.body.leaveInstructorIds : []).filter(x => db0.instructors.some(t => t.id === x));
  const ev = req.body.event && req.body.event.type ? req.body.event : null;
  const holiday = !!req.body.holiday;
  generating.add(key);
  try {
    // save the leave days and the calendar entry first, so they also apply to future regenerations
    await store.mutate(d => {
      for (const t of d.instructors) if (leaveIds.includes(t.id) && !t.leaves.includes(target.date)) { t.leaves.push(target.date); t.leaves.sort(); }
      const s = d.semesters.find(x => x.id === sem0.id);
      if (ev) {
        const clean = V.semester({ ...s, calendar: [{ ...ev, from: target.date, to: target.date }] }, d).calendar[0];
        if (clean) s.calendar.push(clean);
      }
      if (holiday) s.calendar.push({ id: newId('cal'), type: 'holiday', name: V.str(req.body.holidayNote, 80) || 'Holiday', from: target.date, to: target.date, sectionIds: [], periodIds: [] });
    });
    const db = store.get();
    const sem = getSem(db, req.params.id);
    const week = await svc.replanDay(db, sem, n, day, { holiday, holidayNote: V.str(req.body.holidayNote, 80) });
    await store.mutate(d => { const s = d.semesters.find(x => x.id === sem.id); if (s) s.weeks[n] = week; });
    res.json({ week, instructors: store.get().instructors, calendar: store.get().semesters.find(x => x.id === sem.id).calendar });
  } finally { generating.delete(key); }
}));

// Email one day's schedule to every instructor teaching that day.
app.post('/api/semesters/:id/weeks/:n/notify-day', admin, wrap(async (req, res) => {
  const n = weekNo(req);
  const db = store.get();
  const sem = getSem(db, req.params.id);
  const week = sem.weeks[n];
  if (!week) throw notFound('Generate this week first.');
  const day = String(req.body.day || '');
  if (!week.days.some(d => d.key === day)) throw new V.BadRequest('Pick a teaching day of this week.');
  if (!notify.emailProvider()) throw new V.BadRequest('Email is not set up on the server yet (see Settings).');
  const targets = db.instructors.filter(t => week.placements.some(p => p.instructorId === t.id && p.day === day));
  const results = [];
  for (const t of targets) {
    const msg = svc.workloadMessage(sem, week, t, { day });
    const r = await notify.sendEmail({ to: t.email, subject: msg.subject, text: msg.text, html: msg.html });
    results.push({ name: t.name, ok: r.ok, error: r.ok ? '' : r.error });
  }
  res.json({ results });
}));

app.delete('/api/semesters/:id/weeks/:n', admin, wrap(async (req, res) => {
  const n = weekNo(req);
  await store.mutate(d => { const s = d.semesters.find(x => x.id === req.params.id); if (s) delete s.weeks[n]; });
  res.json({ ok: true });
}));

app.get('/api/semesters/:id/weeks/:n/export.xlsx', admin, wrap(async (req, res) => {
  const db = store.get();
  const sem = getSem(db, req.params.id);
  const n = weekNo(req);
  const week = sem.weeks[n];
  if (!week) throw notFound('Generate this week first.');
  const buf = await excel.exportWeek(db, sem, week);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="Timetable_${sem.name.replace(/[^A-Za-z0-9_-]+/g, '_')}_Week_${n}.xlsx"`);
  res.send(Buffer.from(buf));
}));

// Publish: mark published and notify instructors in the background. Progress is in week.publish.
app.post('/api/semesters/:id/weeks/:n/publish', admin, wrap(async (req, res) => {
  const n = weekNo(req);
  const db = store.get();
  const sem = getSem(db, req.params.id);
  const week = sem.weeks[n];
  if (!week) throw notFound('Generate this week first.');
  if (week.publish && week.publish.state === 'sending') throw conflict('Already sending.');
  if (week.stats && week.stats.absoluteIssues > 0) throw conflict('Fix the double-bookings first (see the issues list).');
  const sendEmail = req.body.email !== false, sendWa = req.body.whatsapp !== false;
  const targets = db.instructors.filter(t => week.placements.some(p => p.instructorId === t.id));
  await store.mutate(d => {
    const w = d.semesters.find(x => x.id === sem.id).weeks[n];
    w.status = 'published'; w.publishedAt = new Date().toISOString();
    w.publish = { state: 'sending', startedAt: w.publishedAt, results: targets.map(t => ({ instructorId: t.id, name: t.name, email: sendEmail ? 'pending' : 'off', whatsapp: sendWa ? 'pending' : 'off' })) };
  });
  res.json({ ok: true, count: targets.length });

  (async () => {
    for (const t of targets) {
      const msg = svc.workloadMessage(sem, week, t);
      const e = sendEmail ? await notify.sendEmail({ to: t.email, subject: msg.subject, text: msg.text, html: msg.html }) : null;
      const w = sendWa ? await notify.sendWhatsApp({ to: t.phone, body: msg.wa }) : null;
      await store.mutate(d => {
        const wk = d.semesters.find(x => x.id === sem.id)?.weeks[n];
        const r = wk && wk.publish && wk.publish.results.find(x => x.instructorId === t.id);
        if (!r) return;
        if (e) { r.email = e.ok ? 'sent' : (e.skipped ? 'not set up' : 'failed'); r.emailError = e.ok ? '' : e.error; }
        if (w) { r.whatsapp = w.ok ? 'sent' : (w.skipped ? 'not set up' : 'failed'); r.whatsappError = w.ok ? '' : w.error; }
      });
    }
    await store.mutate(d => { const wk = d.semesters.find(x => x.id === sem.id)?.weeks[n]; if (wk && wk.publish) { wk.publish.state = 'done'; wk.publish.finishedAt = new Date().toISOString(); } });
  })().catch(err => console.error('[publish]', err));
}));

app.get('/api/semesters/:id/weeks/:n/publish', admin, wrap(async (req, res) => {
  const sem = getSem(store.get(), req.params.id);
  const w = sem.weeks[weekNo(req)];
  res.json({ status: w ? w.status : null, publish: w ? w.publish : null });
}));

app.get('/api/semesters/:id/weeks/:n/email-preview/:instructorId', admin, wrap(async (req, res) => {
  const db = store.get();
  const sem = getSem(db, req.params.id);
  const week = sem.weeks[weekNo(req)];
  if (!week) throw notFound('Generate this week first.');
  const t = db.instructors.find(x => x.id === req.params.instructorId);
  if (!t) throw notFound('Instructor not found.');
  const day = week.days.some(d => d.key === req.query.day) ? req.query.day : undefined;
  const msg = svc.workloadMessage(sem, week, t, { day });
  res.json({ to: t.email, subject: msg.subject, html: msg.html, whatsapp: msg.wa, sessions: msg.count, periods: msg.periods });
}));

/* ───────── admin: Excel import ───────── */

app.get('/api/import/template.xlsx', admin, wrap(async (_req, res) => {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="UniSched_Import_Template.xlsx"');
  res.send(Buffer.from(await excel.template()));
}));

app.post('/api/semesters/:id/import/preview', admin, upload.single('file'), wrap(async (req, res) => {
  getSem(store.get(), req.params.id);
  if (!req.file) throw new V.BadRequest('Choose an .xlsx file.');
  if (!/\.xlsx$/i.test(req.file.originalname)) throw new V.BadRequest('Only .xlsx files are supported.');
  let parsed;
  try { parsed = await excel.parseImport(req.file.buffer); } catch { throw new V.BadRequest('Could not read this file. Save it as .xlsx and use the template.'); }
  const db = store.get();
  const sem = getSem(db, req.params.id);
  const known = new Set([...db.instructors.map(t => t.name), ...parsed.instructors.map(t => t.name)]);
  parsed.subjects.forEach(s => {
    [s.lectureInstructor, s.practiceInstructor].filter(Boolean).forEach(n => { if (!known.has(n)) parsed.errors.push(`Subject ${s.code}: instructor "${n}" is not in the Instructors sheet or directory — it will be added.`); });
    s.status = sem.subjects.some(x => x.code.toLowerCase() === s.code.toLowerCase()) ? 'update' : 'new';
  });
  parsed.instructors.forEach(t => { t.status = db.instructors.some(x => x.name === t.name) ? 'update' : 'new'; });
  res.json(parsed);
}));

app.post('/api/semesters/:id/import/apply', admin, wrap(async (req, res) => {
  const { instructors = [], subjects = [], replaceSubjects = false } = req.body;
  const PALETTE = ['#a5d8ff', '#b2f2bb', '#ffd8a8', '#d0bfff', '#ffc9c9', '#99e9f2', '#fcc2d7', '#c0eb75', '#ffe066', '#bac8ff', '#96f2d7', '#eebefa'];
  const result = await store.mutate(d => {
    const sem = d.semesters.find(x => x.id === req.params.id);
    if (!sem) throw notFound('Semester not found.');
    const byName = new Map(d.instructors.map(t => [t.name, t]));
    const ensure = (name, extra = {}) => {
      name = V.str(name, 80).toUpperCase();
      if (!name) return null;
      let t = byName.get(name);
      if (!t) { t = { id: newId('ins'), name, email: '', phone: '', unavailable: [], leaves: [] }; d.instructors.push(t); byName.set(name, t); }
      if (extra.email) t.email = V.str(extra.email, 120);
      if (extra.phone) t.phone = V.str(extra.phone, 30);
      return t.id;
    };
    instructors.forEach(t => ensure(t.name, t));
    if (replaceSubjects) sem.subjects = [];
    let added = 0, updated = 0;
    subjects.forEach((s, i) => {
      const code = V.str(s.code, 30), name = V.str(s.name, 120);
      if (!code || !name) return;
      let sub = sem.subjects.find(x => x.code.toLowerCase() === code.toLowerCase());
      if (!sub) { sub = { id: newId('sub'), code, color: PALETTE[(sem.subjects.length + i) % PALETTE.length], overrides: {} }; sem.subjects.push(sub); added++; } else updated++;
      Object.assign(sub, {
        name,
        lecturesPerWeek: Math.max(0, Math.min(30, s.lecturesPerWeek | 0)),
        practicePerWeek: Math.max(0, Math.min(30, s.practicePerWeek | 0)),
        practiceLen: Math.max(1, Math.min(4, s.practiceLen | 0 || 1)),
        lectureInstructorId: ensure(s.lectureInstructor),
        practiceInstructorId: ensure(s.practiceInstructor),
      });
      if (s.color && /^#[0-9a-fA-F]{6}$/.test(s.color)) sub.color = s.color;
    });
    return { added, updated };
  });
  res.json(result);
}));

/* ───────── settings: backup ───────── */

app.get('/api/backup.json', admin, wrap(async (_req, res) => {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="UniSched_backup_${stamp}.json"`);
  res.send(JSON.stringify(store.exportJson(), null, 2));
}));

/* ───────── settings: test email ───────── */

app.post('/api/settings/test-email', admin, wrap(async (req, res) => {
  const to = V.str(req.body.to, 120);
  const r = await notify.sendEmail({ to, subject: 'UniSched test email', text: 'Email sending works.', html: '<p>Email sending works.</p>' });
  if (!r.ok) throw new V.BadRequest(r.error || 'Could not send.');
  res.json({ ok: true });
}));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

/* ───────── boot ───────── */

async function ensureAdmin() {
  const db = store.get();
  const admins = db.users.filter(u => u.role === 'admin');
  const username = (process.env.ADMIN_USER || 'admin').toLowerCase();
  if (admins.length && process.env.ADMIN_RESET !== '1') return;
  let pw = process.env.ADMIN_PASS;
  const generated = !pw;
  if (generated) pw = auth.tempPassword();
  await store.mutate(d => {
    let u = d.users.find(x => x.role === 'admin' && x.username === username);
    if (!u) { u = { id: newId('usr'), role: 'admin', username, name: username, createdAt: new Date().toISOString() }; d.users.push(u); }
    u.email = process.env.ADMIN_EMAIL || u.email || '';
    u.passwordHash = auth.hashPassword(pw);
    u.tokenVersion = (u.tokenVersion || 0) + 1;
    u.mustChangePassword = generated;
  });
  console.log(`[auth] admin account "${username}" ${admins.length ? 'password reset from ADMIN_PASS' : 'created'}.`);
  if (generated) console.log(`[auth] temporary admin password: ${pw}   (change it after logging in)`);
}

store.load()
  .then(ensureAdmin)
  .then(() => {
    if (!process.env.SESSION_SECRET) console.warn('[auth] SESSION_SECRET is not set; using a generated secret stored with the data.');
    app.listen(PORT, () => console.log(`UniSched v5.6 running on http://localhost:${PORT}  (database: ${store.info().file})`));
  })
  .catch(e => { console.error('Failed to start:', e); process.exit(1); });

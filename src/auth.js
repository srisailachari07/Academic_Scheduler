'use strict';
const crypto = require('crypto');
const store = require('./store');

const TOKEN_HOURS = 12;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(pw, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const [algo, saltHex, hashHex] = stored.split('$');
  if (algo !== 'scrypt' || !saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(hashHex, 'hex');
  return expected.length === hash.length && crypto.timingSafeEqual(hash, expected);
}

function secret() {
  return process.env.SESSION_SECRET || store.get().secrets.sessionSecret;
}

const b64 = s => Buffer.from(s).toString('base64url');

function signToken(user) {
  const payload = b64(JSON.stringify({ u: user.id, r: user.role, v: user.tokenVersion || 0, e: Date.now() + TOKEN_HOURS * 3600e3 }));
  const sig = crypto.createHmac('sha256', secret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function readToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', secret()).update(payload).digest('base64url');
  const a = Buffer.from(sig || ''), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { return null; }
  if (!data.e || data.e < Date.now()) return null;
  const user = store.get().users.find(u => u.id === data.u);
  if (!user || (user.tokenVersion || 0) !== data.v || user.disabled) return null;
  return user;
}

function authenticate(req, _res, next) {
  const h = req.headers.authorization || '';
  req.user = h.startsWith('Bearer ') ? readToken(h.slice(7)) : null;
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Please log in again.' });
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'You do not have access to this.' });
    next();
  };
}

/* simple in-memory rate limiter */
const hits = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const key = req.ip + '|' + req.path;
    const now = Date.now();
    const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
    if (arr.length >= max) return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes and try again.' });
    arr.push(now);
    hits.set(key, arr);
    next();
  };
}

function tempPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  const bytes = crypto.randomBytes(10);
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return s;
}

function publicUser(u) {
  return { id: u.id, username: u.username, role: u.role, name: u.name || u.username, email: u.email || '', instructorId: u.instructorId || null, mustChangePassword: !!u.mustChangePassword };
}

module.exports = { hashPassword, verifyPassword, signToken, readToken, authenticate, requireRole, rateLimit, tempPassword, publicUser };

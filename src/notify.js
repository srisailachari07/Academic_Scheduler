'use strict';
/**
 * Email + WhatsApp.
 * Email goes over HTTPS APIs first (works on Render's free plan, which blocks SMTP ports):
 *   BREVO_API_KEY  → Brevo
 *   RESEND_API_KEY → Resend
 *   SMTP_HOST ...  → SMTP (local machine or paid hosting only)
 * WhatsApp: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM
 */
let nodemailer = null;
try { nodemailer = require('nodemailer'); } catch { /* optional */ }

function parseFrom() {
  const raw = process.env.MAIL_FROM || '';
  const m = raw.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1] || 'Academic Office', email: m[2] };
  return { name: 'Academic Office', email: raw.trim() };
}

function emailProvider() {
  if (process.env.BREVO_API_KEY) return 'brevo';
  if (process.env.RESEND_API_KEY) return 'resend';
  if (process.env.SMTP_HOST && process.env.SMTP_USER) return 'smtp';
  return null;
}

function whatsappConfigured() {
  return !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_WHATSAPP_FROM);
}

async function sendEmail({ to, subject, text, html }) {
  const provider = emailProvider();
  if (!to) return { ok: false, error: 'No email address' };
  if (!provider) return { ok: false, skipped: true, error: 'Email is not set up on the server' };
  const from = parseFrom();
  if (!from.email) return { ok: false, error: 'MAIL_FROM is not set' };
  try {
    if (provider === 'brevo') {
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sender: from, to: [{ email: to }], subject, htmlContent: html, textContent: text }),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) return { ok: false, error: `Brevo ${r.status}: ${(await r.text()).slice(0, 200)}` };
      return { ok: true };
    }
    if (provider === 'resend') {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: `${from.name} <${from.email}>`, to: [to], subject, html, text }),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) return { ok: false, error: `Resend ${r.status}: ${(await r.text()).slice(0, 200)}` };
      return { ok: true };
    }
    if (!nodemailer) return { ok: false, error: 'nodemailer not installed' };
    const port = Number(process.env.SMTP_PORT || 587);
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST, port, secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    });
    await transporter.sendMail({ from: `"${from.name}" <${from.email}>`, to, subject, text, html });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function normalizePhone(p) {
  if (!p) return '';
  let s = String(p).replace(/[^\d+]/g, '');
  if (!s) return '';
  if (s.startsWith('+')) return s;
  if (s.startsWith('00')) return '+' + s.slice(2);
  const cc = (process.env.DEFAULT_COUNTRY_CODE || '+91').replace(/[^\d+]/g, '');
  if (s.length === 10) return cc + s;
  return '+' + s;
}

async function sendWhatsApp({ to, body }) {
  if (!whatsappConfigured()) return { ok: false, skipped: true, error: 'WhatsApp is not set up on the server' };
  const num = normalizePhone(to);
  if (!num) return { ok: false, error: 'No phone number' };
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const from = process.env.TWILIO_WHATSAPP_FROM.startsWith('whatsapp:') ? process.env.TWILIO_WHATSAPP_FROM : `whatsapp:${normalizePhone(process.env.TWILIO_WHATSAPP_FROM)}`;
  try {
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ From: from, To: `whatsapp:${num}`, Body: body }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return { ok: false, error: `Twilio ${r.status}: ${(await r.text()).slice(0, 200)}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = { sendEmail, sendWhatsApp, emailProvider, whatsappConfigured, normalizePhone };

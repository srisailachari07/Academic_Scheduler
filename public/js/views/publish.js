import { api } from '../api.js';
import { esc, delegate, toast, busy, confirmBox, fresh, fmtDate, modal } from '../ui.js';
import { S, sem, weekDates, weekState, currentWeekNo, instructorName } from '../state.js';

let poll = null;

export function render(host, ctx) {
  clearTimeout(poll);
  const el = fresh(host);
  const s = sem();
  if (!s) { el.innerHTML = '<div class="card empty">Create a semester first.</div>'; return; }
  if (!S.weekNo) S.weekNo = currentWeekNo(s);
  const n = S.weekNo;
  const week = s.weeks[n];
  const svc = S.data.services;
  const st = week ? week.stats || {} : {};
  const teaching = week ? S.data.instructors.filter(t => week.placements.some(p => p.instructorId === t.id)) : [];
  const noEmail = teaching.filter(t => !t.email);
  const noPhone = teaching.filter(t => !t.phone);
  const pub = week && week.publish;

  el.innerHTML = `
  <div class="page-head"><div><h1>Publish & Export</h1><p>Send each instructor their week, download Excel, or print.</p></div>
    <div class="row"><select id="weeksel">${Array.from({ length: s.weeksCount }, (_, i) => i + 1).map(k => { const d = weekDates(s, k); return `<option value="${k}" ${k === n ? 'selected' : ''}>Week ${k} · ${esc(fmtDate(d.start))}${s.weeks[k] ? ' · ' + esc(weekState(s, k).label) : ''}</option>`; }).join('')}</select></div></div>
  ${!week ? `<div class="card empty">Week ${n} is not generated yet.<br><br><button class="btn primary" data-action="tt">Go to Timetable</button></div>` : `
  <div class="grid2">
    <div class="card"><h2>Week ${n} check</h2>
      <ul class="list-compact">
        <li>${st.absoluteIssues ? `❌ ${st.absoluteIssues} double-booking(s) — fix them on the Timetable first` : '✅ No double-bookings'}</li>
        <li>${st.strictIssues ? `⚠️ ${st.strictIssues} strict rule break(s) from hand edits` : '✅ All strict rules met'}</li>
        <li>${st.carriedOver ? `ℹ️ ${st.carriedOver} session(s) carried over to Week ${n + 1}` : `✅ All ${st.totalSessions} sessions scheduled`}</li>
        <li>${week.holidays.length ? `ℹ️ Holiday: ${esc(week.holidays.join(', '))} ${esc(week.holidayNote || '')}` : 'ℹ️ No holidays this week'}</li>
        <li>Status: <span class="chip ${weekState(s, n).cls}">${esc(weekState(s, n).label)}</span>${week.publishedAt ? ` <span class="small muted">last published ${esc(new Date(week.publishedAt).toLocaleString())}</span>` : ''}</li>
      </ul>
    </div>
    <div class="card"><h2>Send to instructors (${teaching.length})</h2>
      <label class="row"><input type="checkbox" id="em" ${svc.email ? 'checked' : 'disabled'}> Email ${svc.email ? `<span class="muted small">via ${esc(svc.email)}</span>` : '<span class="chip warn">not set up</span>'}</label>
      <label class="row" style="margin-top:6px"><input type="checkbox" id="wa" ${svc.whatsapp ? 'checked' : 'disabled'}> WhatsApp ${svc.whatsapp ? '' : '<span class="chip">not set up</span>'}</label>
      ${noEmail.length && svc.email ? `<div class="alert warn" style="margin-top:10px">No email for: ${esc(noEmail.map(t => t.name).join(', '))}</div>` : ''}
      ${noPhone.length && svc.whatsapp ? `<div class="alert warn" style="margin-top:10px">No phone for: ${esc(noPhone.map(t => t.name).join(', '))}</div>` : ''}
      <p class="small muted">Each instructor gets only their own schedule for this week, with their total periods.</p>
      <div class="row"><button class="btn primary" data-action="publish" ${st.absoluteIssues ? 'disabled' : ''}>${week.status === 'draft' ? 'Publish' : 'Publish again'} Week ${n}</button></div>
    </div>
  </div>
  <div class="card"><h2>Who gets what</h2>
    <table class="t"><tr><th>Instructor</th><th>Periods this week</th><th>Email</th><th>Phone</th><th></th></tr>
    ${teaching.sort((a, b) => a.name.localeCompare(b.name)).map(t => `<tr><td><b>${esc(t.name)}</b></td>
      <td>${week.placements.filter(p => p.instructorId === t.id).reduce((a, p) => a + (p.len || 1), 0)}</td>
      <td>${t.email ? esc(t.email) : '<span class="chip warn">missing</span>'}</td><td>${t.phone ? esc(t.phone) : '<span class="muted">—</span>'}</td>
      <td style="text-align:right"><button class="btn sm" data-action="preview" data-id="${t.id}">Preview email</button></td></tr>`).join('')}</table>
    <p class="small muted">Add missing emails on the Instructors page.</p></div>
  <div class="card"><h2>Send one day only</h2>
    <p class="small muted" style="margin-top:0">For day-to-day changes (after <b>Timetable → Re-plan a day</b>): emails only the instructors teaching that day, with that day's schedule.</p>
    <div class="row"><select id="daysel">${week.days.map(d => `<option value="${d.key}">${d.key} ${esc(fmtDate(d.date))}</option>`).join('')}</select>
      <button class="btn" data-action="sendDay" ${svc.email ? '' : 'disabled'}>Email this day</button>${svc.email ? '' : '<span class="chip warn">email not set up</span>'}</div></div>
  <div class="card"><div class="row between"><h2 style="margin:0">Export</h2></div>
    <div class="row" style="margin-top:10px"><button class="btn" data-action="excel">Download Excel (all sections + instructors)</button><button class="btn" data-action="print">Print / save as PDF</button></div></div>
  ${pub ? `<div class="card"><h2>Delivery ${pub.state === 'sending' ? '<span class="spinner dark"></span>' : ''}</h2>
    <table class="t"><tr><th>Instructor</th><th>Email</th><th>WhatsApp</th></tr>
    ${pub.results.map(r => `<tr><td>${esc(r.name)}</td><td>${chip(r.email, r.emailError)}</td><td>${chip(r.whatsapp, r.whatsappError)}</td></tr>`).join('')}</table></div>` : ''}`}`;

  el.querySelector('#weeksel').addEventListener('change', e => { S.weekNo = +e.target.value; render(host, ctx); });
  delegate(el, 'click', {
    tt: () => ctx.go('timetable'),
    sendDay: async (e, b) => {
      const day = el.querySelector('#daysel').value;
      if (!await confirmBox('Email this day?', 'Instructors teaching that day will get their schedule for the day.', { okText: 'Send' })) return;
      busy(b, async () => {
        const r = await api.post(`/api/semesters/${s.id}/weeks/${n}/notify-day`, { day });
        const bad = r.results.filter(x => !x.ok);
        toast(bad.length ? `Sent ${r.results.length - bad.length}, failed ${bad.length}` : `Sent to ${r.results.length} instructor(s).`, bad.length ? 'error' : 'success');
      });
    },
    preview: (e, b) => busy(b, async () => {
      const r = await api.get(`/api/semesters/${s.id}/weeks/${n}/email-preview/${b.dataset.id}`);
      modal({
        title: 'Email preview',
        wide: true,
        body: `<p class="small muted" style="margin-top:0">To: <b>${esc(r.to || 'no email address')}</b><br>Subject: <b>${esc(r.subject)}</b></p>
          <div class="card" style="box-shadow:none">${r.html}</div>`,
        foot: '<button class="btn primary" data-action="__close">Close</button>',
      });
    }),
    excel: (e, b) => busy(b, () => api.download(`/api/semesters/${s.id}/weeks/${n}/export.xlsx`, `Timetable_Week_${n}.xlsx`)),
    print: () => { ctx.go('timetable'); setTimeout(() => { const b = document.querySelector('[data-action=print]'); if (b) b.click(); }, 150); },
    publish: async (e, b) => {
      const email = el.querySelector('#em').checked, whatsapp = el.querySelector('#wa').checked;
      if (!await confirmBox(`Publish Week ${n}?`, `${teaching.length} instructor(s) will ${email || whatsapp ? 'get their schedule' + (email && whatsapp ? ' by email and WhatsApp' : email ? ' by email' : ' on WhatsApp') : 'not be notified (no channel selected); the week is only marked as published'}.`, { okText: 'Publish' })) return;
      busy(b, async () => {
        await api.post(`/api/semesters/${s.id}/weeks/${n}/publish`, { email, whatsapp });
        week.status = 'published';
        toast('Publishing…', 'success');
        refresh();
      });
    },
  });

  async function refresh() {
    try {
      const r = await api.get(`/api/semesters/${s.id}/weeks/${n}/publish`);
      week.publish = r.publish; week.status = r.status;
      if (location.hash === '#/publish') { render(host, ctx); if (r.publish && r.publish.state === 'sending') poll = setTimeout(refresh, 2000); }
    } catch (e) { toast(e.message, 'error'); }
  }
  if (pub && pub.state === 'sending') poll = setTimeout(refresh, 2000);
  void instructorName;
}

function chip(state, err) {
  const cls = { sent: 'ok', failed: 'bad', pending: 'info', 'not set up': 'warn', off: '' }[state] || '';
  return `<span class="chip ${cls}" title="${esc(err || '')}">${esc(state)}</span>${err && state === 'failed' ? `<div class="small muted">${esc(err)}</div>` : ''}`;
}

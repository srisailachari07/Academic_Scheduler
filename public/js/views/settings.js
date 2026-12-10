import { api, session } from '../api.js';
import { esc, delegate, toast, busy, confirmBox, fresh, formData, showTempPassword, changePasswordModal } from '../ui.js';
import { S } from '../state.js';

export function render(host, ctx) {
  const el = fresh(host);
  const me = S.data.me;
  const svc = S.data.services;
  el.innerHTML = `
  <div class="page-head"><div><h1>Settings</h1><p>Your account, other admins, and connected services.</p></div></div>
  <div class="grid2">
    <div class="card"><h2>My account</h2>
      <div class="stack" id="acct">
        <label class="f">Username<input value="${esc(me.username)}" disabled></label>
        <label class="f">Name<input name="name" value="${esc(me.name)}"></label>
        <label class="f">Email (used for “Forgot password”)<input name="email" type="email" value="${esc(me.email)}"></label>
      </div>
      <div class="row" style="margin-top:12px"><button class="btn primary" data-action="saveMe">Save</button><button class="btn" data-action="pw">Change password</button></div>
    </div>
    <div class="card"><h2>Admins</h2>
      <table class="t">${S.data.admins.map(a => `<tr><td><b>${esc(a.username)}</b><div class="small muted">${esc(a.email || 'no email')}</div></td><td>${a.mustChangePassword ? '<span class="chip">temp password</span>' : ''}</td><td style="text-align:right">${a.id === me.id ? '<span class="muted small">you</span>' : `<button class="btn sm danger" data-action="rmAdmin" data-id="${a.id}">Remove</button>`}</td></tr>`).join('')}</table>
      <div class="row" style="margin-top:12px" id="newadmin"><input name="username" placeholder="username" style="width:140px"><input name="email" placeholder="email" style="width:180px"><button class="btn sm" data-action="addAdmin">+ Add admin</button></div>
    </div>
  </div>
  <div class="card"><h2>Services</h2>
    <table class="t">
      <tr><td style="width:160px">Database</td><td>${svc.db.engine === 'turso'
          ? `<span class="chip ok">Turso (cloud SQLite)</span> <span class="small muted">${esc(svc.db.file)} · saved online, safe across restarts · download a backup now and then</span>`
          : `<span class="chip ok">SQLite</span> <span class="small muted">${esc(svc.db.file)} · ${(svc.db.size / 1024).toFixed(0)} KB · a copy is saved every day in data/backups (last 14 kept${svc.db.backups.length ? ', latest ' + esc(svc.db.backups[0].replace('unisched-', '').replace('.db', '')) : ''})</span>`}
        <div class="row" style="margin-top:8px"><button class="btn sm" data-action="backup">Download backup (JSON)</button><span class="small muted">Keep this file somewhere safe, e.g. Google Drive.</span></div></td></tr>
      <tr><td>Email</td><td>${svc.email ? `<span class="chip ok">${esc(svc.email)}</span>` : '<span class="chip warn">Not set up</span> Add BREVO_API_KEY (or RESEND_API_KEY) and MAIL_FROM. Gmail SMTP does not work on Render\'s free plan.'}
        <div class="row" style="margin-top:8px"><input id="testto" type="email" placeholder="send a test to…" value="${esc(me.email)}" style="width:240px"><button class="btn sm" data-action="testEmail" ${svc.email ? '' : 'disabled'}>Send test email</button></div></td></tr>
      <tr><td>WhatsApp</td><td>${svc.whatsapp ? '<span class="chip ok">Twilio</span>' : '<span class="chip">Not set up</span> Optional: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM.'}</td></tr>
    </table>
    <p class="small muted">These are set as environment variables on the server (see README). They are never shown in the browser.</p>
  </div>`;

  delegate(el, 'click', {
    saveMe: (e, b) => busy(b, async () => {
      const r = await api.put('/api/admins/me', formData(el.querySelector('#acct')));
      S.data.me = r.user;
      const a = S.data.admins.find(x => x.id === r.user.id); if (a) Object.assign(a, r.user);
      session.set(session.token, r.user);
      toast('Saved', 'success');
      render(host, ctx);
    }),
    pw: () => changePasswordModal(api, session),
    addAdmin: (e, b) => busy(b, async () => {
      const v = formData(el.querySelector('#newadmin'));
      const r = await api.post('/api/admins', v);
      S.data.admins.push(r.admin);
      render(host, ctx);
      showTempPassword(r.admin.username, r.temporaryPassword, 'the new admin');
    }),
    rmAdmin: async (e, b) => {
      if (!await confirmBox('Remove admin?', 'They will no longer be able to log in.', { okText: 'Remove', danger: true })) return;
      busy(b, async () => { await api.del(`/api/admins/${b.dataset.id}`); S.data.admins = S.data.admins.filter(a => a.id !== b.dataset.id); render(host, ctx); });
    },
    backup: (e, b) => busy(b, () => api.download('/api/backup.json', 'UniSched_backup.json')),
    testEmail: (e, b) => busy(b, async () => { await api.post('/api/settings/test-email', { to: el.querySelector('#testto').value }); toast('Test email sent', 'success'); }),
  });
}

// UI helpers: escaping, toasts, modals, delegated events (no inline handlers — the CSP blocks them).

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);

/** Replace el's content with a new box, so listeners from an earlier render are dropped. */
export function fresh(el) {
  el.innerHTML = '';
  const box = document.createElement('div');
  el.appendChild(box);
  return box;
}
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function toast(msg, type = '') {
  let box = $('.toasts');
  if (!box) { box = document.createElement('div'); box.className = 'toasts'; document.body.appendChild(box); }
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => t.remove(), type === 'error' ? 6000 : 3200);
}

/**
 * Open a modal. Returns { el, close, body }.
 * actions: { [data-action]: handler(event, el) }
 */
export function modal({ title, body, foot = '', wide = false, actions = {}, onClose } = {}) {
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
    <div class="modal-head"><h2>${esc(title)}</h2><button class="btn ghost sm" data-action="__close" aria-label="Close">✕</button></div>
    <div class="modal-body">${body}</div>
    ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
  </div>`;
  document.body.appendChild(ov);
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); onClose && onClose(); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  ov.addEventListener('mousedown', e => { if (e.target === ov) close(); });
  delegate(ov, 'click', { __close: close, ...actions }, { el: ov, close });
  const first = ov.querySelector('input, select, textarea');
  if (first) setTimeout(() => first.focus(), 30);
  return { el: ov, close, body: ov.querySelector('.modal-body') };
}

export function confirmBox(title, text, { okText = 'Confirm', danger = false } = {}) {
  return new Promise(resolve => {
    let done = false;
    const m = modal({
      title,
      body: `<p style="margin:0">${text}</p>`,
      foot: `<button class="btn" data-action="no">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-action="yes">${esc(okText)}</button>`,
      actions: { yes: () => { done = true; m.close(); resolve(true); }, no: () => m.close() },
      onClose: () => { if (!done) resolve(false); },
    });
  });
}

/** Delegate events: elements with data-action="name" call handlers[name](event, element, ctx). */
export function delegate(root, type, handlers, ctx) {
  root.addEventListener(type, e => {
    const t = e.target.closest('[data-action]');
    if (!t || !root.contains(t)) return;
    const h = handlers[t.dataset.action];
    if (h) { if (type === 'click' && t.tagName === 'A') e.preventDefault(); h(e, t, ctx); }
  });
}

/** Run an async action with a busy button. */
export async function busy(btn, fn) {
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = `<span class="spinner ${btn.classList.contains('primary') ? '' : 'dark'}"></span> ${old}`; }
  try { return await fn(); } catch (e) { toast(e.message, 'error'); return undefined; } finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = old; } }
}

export function textOn(hex) {
  const h = String(hex || '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return '#111827';
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#111827' : '#ffffff';
}

export const PALETTE = ['#a5d8ff', '#b2f2bb', '#ffd8a8', '#d0bfff', '#ffc9c9', '#99e9f2', '#fcc2d7', '#c0eb75', '#ffe066', '#bac8ff', '#96f2d7', '#eebefa', '#74c0fc', '#8ce99a', '#ffa94d', '#9775fa'];

export const uid = p => `${p}_${Math.random().toString(16).slice(2, 12)}`;

export function fmtDate(d) {
  if (!d) return '';
  const dt = new Date(d + 'T00:00:00');
  return dt.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function formData(root) {
  const o = {};
  $$('[name]', root).forEach(el => {
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else o[el.name] = el.value;
  });
  return o;
}

export function showTempPassword(username, pw, who = 'this instructor') {
  modal({
    title: 'Login details',
    body: `<p>Share these with ${esc(who)}. The password is shown <b>only once</b>; they will be asked to change it after logging in.</p>
      <p>Username<br><span class="secret">${esc(username)}</span></p>
      <p>Temporary password<br><span class="secret">${esc(pw)}</span></p>`,
    foot: '<button class="btn primary" data-action="__close">Done</button>',
  });
}

export function changePasswordModal(api, session, { forced = false } = {}) {
  const m = modal({
    title: forced ? 'Set your own password' : 'Change password',
    body: `${forced ? '<div class="alert info" style="margin-bottom:12px">You are using a temporary password. Please choose your own.</div>' : ''}
      <div class="stack">
        <label class="f">Current password<input type="password" name="cur" autocomplete="current-password"></label>
        <label class="f">New password (at least 8 characters)<input type="password" name="pw1" autocomplete="new-password"></label>
        <label class="f">Repeat new password<input type="password" name="pw2" autocomplete="new-password"></label>
      </div>`,
    foot: '<button class="btn primary" data-action="save">Save password</button>',
    actions: {
      save: (e, btn, { el, close }) => busy(btn, async () => {
        const v = formData(el);
        if (v.pw1 !== v.pw2) throw new Error('The new passwords do not match.');
        const r = await api.post('/api/auth/change-password', { currentPassword: v.cur, newPassword: v.pw1 });
        session.set(r.token, r.user);
        toast('Password changed', 'success');
        close();
      }),
    },
  });
  return m;
}

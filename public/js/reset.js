import { api } from './api.js';

const form = document.getElementById('reset');
const msg = document.getElementById('msg');
const token = new URLSearchParams(location.hash.slice(1)).get('token') || '';
// keep the token out of browser history
history.replaceState(null, '', location.pathname);

form.addEventListener('submit', async e => {
  e.preventDefault();
  const show = (cls, text) => { msg.className = 'alert ' + cls; msg.textContent = text; };
  if (form.pw1.value !== form.pw2.value) return show('bad', 'The passwords do not match.');
  if (!token) return show('bad', 'This link is incomplete. Open the link from the email again.');
  try {
    await api.post('/api/auth/reset', { token, password: form.pw1.value });
    show('ok', 'Password saved. You can sign in now.');
    form.querySelector('button').disabled = true;
    setTimeout(() => location.replace('/login.html'), 1500);
  } catch (ex) { show('bad', ex.message); }
});

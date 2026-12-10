import { api, session } from './api.js';

const login = document.getElementById('login');
const forgot = document.getElementById('forgot');
const err = document.getElementById('err');

if (session.token && session.user) location.replace('/');

login.addEventListener('submit', async e => {
  e.preventDefault();
  err.classList.add('hidden');
  const btn = login.querySelector('button');
  btn.disabled = true;
  try {
    const r = await api.post('/api/auth/login', { username: login.username.value.trim(), password: login.password.value });
    session.set(r.token, r.user);
    location.replace('/');
  } catch (ex) {
    err.textContent = ex.message;
    err.classList.remove('hidden');
  } finally { btn.disabled = false; }
});

document.getElementById('forgotLink').addEventListener('click', e => { e.preventDefault(); login.classList.add('hidden'); forgot.classList.remove('hidden'); });
document.getElementById('backLink').addEventListener('click', e => { e.preventDefault(); forgot.classList.add('hidden'); login.classList.remove('hidden'); });

forgot.addEventListener('submit', async e => {
  e.preventDefault();
  const msg = document.getElementById('fmsg');
  const btn = forgot.querySelector('button');
  btn.disabled = true;
  try {
    const r = await api.post('/api/auth/forgot', { email: forgot.email.value.trim() });
    msg.className = 'alert ok';
    msg.textContent = r.message;
  } catch (ex) {
    msg.className = 'alert bad';
    msg.textContent = ex.message;
  } finally { btn.disabled = false; }
});

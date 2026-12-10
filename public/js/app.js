import { api, session, logout } from './api.js';
import { esc, toast, delegate, changePasswordModal } from './ui.js';
import { S, reload, sem } from './state.js';
import { icon } from './icons.js';

import * as dashboard from './views/dashboard.js';
import * as timings from './views/timings.js';
import * as semesters from './views/semesters.js';
import * as instructors from './views/instructors.js';
import * as subjects from './views/subjects.js';
import * as rules from './views/rules.js';
import * as timetable from './views/timetable.js';
import * as publish from './views/publish.js';
import * as settings from './views/settings.js';

const NAV = [
  { group: 'Overview', items: [{ id: 'dashboard', label: 'Dashboard', icon: 'dashboard', view: dashboard }] },
  {
    group: 'Setup', items: [
      { id: 'timings', label: 'Class Timings', step: 1, icon: 'clock', view: timings },
      { id: 'semesters', label: 'Semesters & Sections', step: 2, icon: 'layers', view: semesters },
      { id: 'instructors', label: 'Instructors & Mentors', step: 3, icon: 'users', view: instructors },
      { id: 'subjects', label: 'Subjects', step: 4, icon: 'book', view: subjects },
      { id: 'rules', label: 'Rules & Fixed Slots', step: 5, icon: 'sliders', view: rules },
    ],
  },
  {
    group: 'Weekly plan', items: [
      { id: 'timetable', label: 'Timetable', icon: 'calendar', view: timetable },
      { id: 'publish', label: 'Publish & Export', icon: 'send', view: publish },
    ],
  },
  { group: 'Admin', items: [{ id: 'settings', label: 'Settings', icon: 'settings', view: settings }] },
];
const ALL = NAV.flatMap(g => g.items.map(it => ({ ...it, group: g.group })));

const redirecting = !session.token;
if (redirecting) location.replace('/login.html');

const root = document.getElementById('app');
if (document.documentElement.classList.contains('pre-collapsed')) document.body.classList.add('collapsed');

/* ── theme ── */
function theme() { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; }
function setTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem('unisched_theme', t); } catch { /* ignore */ }
  const b = root.querySelector('[data-action=theme]');
  if (b) { b.innerHTML = icon(t === 'dark' ? 'sun' : 'moon'); b.title = t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'; }
}

function setupGaps() {
  const s = sem();
  const gaps = {};
  if (!s) { gaps.semesters = true; return gaps; }
  if (!s.startDate || !s.sections.length) gaps.semesters = true;
  if (!S.data.instructors.length) gaps.instructors = true;
  if (!s.subjects.length) gaps.subjects = true;
  return gaps;
}

function shell() {
  const me = S.data.me;
  const gaps = setupGaps();
  const initials = (me.name || me.username || '?').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  root.innerHTML = `<div class="app">
    <aside class="sidebar">
      <div class="brand"><div class="logo">U</div><div><b>UniSched</b><span>Timetable planner</span></div></div>
      <nav class="nav">${NAV.map(g => `<div class="nav-group"><div class="nav-label">${g.group}</div>
        ${g.items.map(it => `<a href="#/${it.id}" data-nav="${it.id}" title="${esc(it.label)}">${icon(it.icon)}<span class="txt">${esc(it.label)}</span>${gaps[it.id] ? '<span class="dot" title="Needs setup"></span>' : ''}${it.step ? `<span class="step">${it.step}</span>` : ''}</a>`).join('')}
      </div>`).join('')}</nav>
      <div class="side-foot">
        <div class="user-card"><div class="avatar">${esc(initials)}</div><div class="grow"><b>${esc(me.name || me.username)}</b><span>Administrator</span></div>
          <button class="icon-btn" data-action="logout" title="Log out">${icon('logout')}</button></div>
      </div>
    </aside>
    <div class="main">
      <header class="topbar">
        <button class="icon-btn" data-action="collapse" title="Collapse menu">${icon('collapse')}</button>
        <div class="crumb"><small id="crumb-group"></small><b id="crumb-title"></b></div>
        <div class="search">${icon('search')}<input id="gsearch" placeholder="Search instructors, subjects, sections, pages…" autocomplete="off"><kbd>Ctrl K</kbd><div class="search-results hidden" id="gresults"></div></div>
        <div class="grow"></div>
        <div class="sem-pick"><select id="semsel" title="Active semester">${S.data.semesters.map(s => `<option value="${s.id}" ${sem() && sem().id === s.id ? 'selected' : ''}>${esc(s.name)}${s.universityName ? ' · ' + esc(s.universityName) : ''}</option>`).join('') || '<option value="">No semester yet</option>'}</select></div>
        <button class="icon-btn" data-action="theme" title="Switch theme">${icon(theme() === 'dark' ? 'sun' : 'moon')}</button>
      </header>
      <main class="content" id="view"></main>
    </div>
  </div>`;
  delegate(root, 'click', {
    logout,
    theme: () => setTheme(theme() === 'dark' ? 'light' : 'dark'),
    collapse: () => {
      document.body.classList.toggle('collapsed');
      try { localStorage.setItem('unisched_sidebar', document.body.classList.contains('collapsed') ? 'collapsed' : 'open'); } catch { /* ignore */ }
    },
  });
  root.querySelector('#semsel').addEventListener('change', async e => {
    try {
      const r = await api.put('/api/settings', { activeSemesterId: e.target.value });
      S.data.settings = r.settings;
      S.weekNo = null; S.ttSection = null;
      route();
    } catch (err) { toast(err.message, 'error'); }
  });
  wireSearch();
}

/* ── global search ── */
function searchItems() {
  const s = sem();
  const items = ALL.map(it => ({ label: it.label, type: 'Page', icon: it.icon, go: () => go(it.id) }));
  for (const t of S.data.instructors) items.push({ label: t.name, type: t.role === 'mentor' ? 'Mentor' : 'Instructor', icon: 'users', go: () => { S.ttView = 'instructor'; S.ttInstructor = t.id; go('timetable'); } });
  if (s) {
    for (const x of s.subjects) items.push({ label: `${x.code} — ${x.name}`, type: 'Subject', icon: 'book', go: () => go('subjects') });
    for (const x of s.sections) items.push({ label: x.name, type: 'Section', icon: 'layers', go: () => { S.ttView = 'section'; S.ttSection = x.id; go('timetable'); } });
  }
  return items;
}

function wireSearch() {
  const input = root.querySelector('#gsearch');
  const box = root.querySelector('#gresults');
  let results = [], on = 0;
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    if (!q) { box.classList.add('hidden'); return; }
    results = searchItems().filter(x => x.label.toLowerCase().includes(q)).slice(0, 10);
    on = Math.min(on, Math.max(0, results.length - 1));
    box.innerHTML = results.length ? results.map((r, i) => `<a href="#" data-i="${i}" class="${i === on ? 'on' : ''}">${icon(r.icon)}<span>${esc(r.label)}</span><span class="type">${esc(r.type)}</span></a>`).join('') : '<div class="empty" style="padding:14px">No matches</div>';
    box.classList.remove('hidden');
  };
  const pick = i => { const r = results[i]; if (!r) return; input.value = ''; box.classList.add('hidden'); input.blur(); r.go(); };
  input.addEventListener('input', () => { on = 0; draw(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { on = Math.min(results.length - 1, on + 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { on = Math.max(0, on - 1); draw(); e.preventDefault(); }
    else if (e.key === 'Enter') { pick(on); e.preventDefault(); }
    else if (e.key === 'Escape') { input.value = ''; box.classList.add('hidden'); input.blur(); }
  });
  box.addEventListener('mousedown', e => { const a = e.target.closest('a[data-i]'); if (a) { e.preventDefault(); pick(+a.dataset.i); } });
  input.addEventListener('blur', () => setTimeout(() => box.classList.add('hidden'), 150));
}

document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    const i = document.getElementById('gsearch');
    if (i) { e.preventDefault(); i.focus(); i.select(); }
  }
});

export function refreshShell() {
  shell();
  route();
}

function route() {
  const id = (location.hash.replace(/^#\/?/, '').split('?')[0]) || 'dashboard';
  const item = ALL.find(x => x.id === id) || ALL[0];
  root.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === item.id));
  const g = root.querySelector('#crumb-group'), t = root.querySelector('#crumb-title');
  if (g) g.textContent = item.group;
  if (t) t.textContent = item.label;
  document.title = `${item.label} — UniSched`;
  const view = document.getElementById('view');
  const fresh = document.createElement('main');
  fresh.className = 'content';
  fresh.id = 'view';
  view.replaceWith(fresh);
  try {
    item.view.render(fresh, { go, refreshShell });
  } catch (e) {
    console.error(e);
    fresh.innerHTML = `<div class="alert bad">This page failed to load: ${esc(e.message)}</div>`;
  }
  window.scrollTo(0, 0);
}

export function go(id) {
  if (location.hash === '#/' + id) route(); else location.hash = '#/' + id;
}

window.addEventListener('hashchange', route);

(async function start() {
  if (redirecting) return;
  try {
    await reload();
  } catch (e) {
    root.innerHTML = `<div class="content"><div class="alert bad">${esc(e.message)}</div></div>`;
    return;
  }
  shell();
  route();
  if (S.data.me.mustChangePassword) changePasswordModal(api, session, { forced: true });
})();

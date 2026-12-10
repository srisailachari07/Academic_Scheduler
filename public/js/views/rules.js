import { esc, delegate, toast, busy, uid, fresh, modal, formData, textOn } from '../ui.js';
import { S, sem, saveSemester, institutionOf, classPeriods, DAY_NAMES } from '../state.js';

let secTab = 'all';

export function render(host, ctx) {
  const el = fresh(host);
  const s = sem();
  if (!s) { el.innerHTML = '<div class="card empty">Create a semester first.</div>'; return; }
  const E = S.data.engine;
  const rules = Object.fromEntries(Object.entries(E.defaultRules).map(([k, d]) => [k, { ...d, ...(s.rules || {})[k] }]));
  const inst = institutionOf(s);
  const periods = classPeriods(inst);
  const days = inst.days.filter(d => d.mode !== 'off');
  if (secTab !== 'all' && !s.sections.some(x => x.id === secTab)) secTab = 'all';

  const evAt = (day, pid) => s.fixedEvents.filter(e => e.day === day && e.periodId === pid && (secTab === 'all' ? true : (!e.sectionIds.length || e.sectionIds.includes(secTab))));

  el.innerHTML = `
  <div class="page-head"><div><h1>Rules & Fixed Slots</h1><p>Rules for <b>${esc(s.name)}</b>. Fixed slots (quiz, sports, library…) are kept free in every week.</p></div></div>

  <div class="card">
    <h2>Scheduling rules</h2>
    <div class="alert info"><b>Always enforced:</b> an instructor is never in two places at once, never booked when unavailable or on leave, and nothing is placed on holidays or on fixed slots.<br>
      <b>Strict</b> = never broken; if a session cannot fit, it is carried over to next week and you are told why.
      <b>Flexible</b> = broken only when that is the only way to fit every session.
      <b>Preferred</b> = used to choose the nicer timetable.</div>
    <table class="t" style="margin-top:10px"><thead><tr><th style="width:40px">On</th><th>Rule</th><th style="width:110px">Limit</th><th style="width:160px">How strict</th></tr></thead><tbody>
    ${Object.entries(rules).map(([k, r]) => `<tr>
      <td><input type="checkbox" data-rule="${k}" data-k="on" ${r.on ? 'checked' : ''}></td>
      <td>${esc(E.ruleLabels[k] || k)}</td>
      <td>${'value' in E.defaultRules[k] ? `<input type="number" class="num" min="1" max="12" data-rule="${k}" data-k="value" value="${r.value}">` : ''}</td>
      <td><select data-rule="${k}" data-k="mode">${['strict', 'flexible', 'preferred'].map(m => `<option value="${m}" ${r.mode === m ? 'selected' : ''}>${m[0].toUpperCase() + m.slice(1)}</option>`).join('')}</select></td></tr>`).join('')}
    </tbody></table>
    <div class="row between" style="margin-top:12px"><button class="btn" data-action="resetRules">Reset to defaults</button><button class="btn primary" data-action="saveRules">Save rules</button></div>
  </div>

  <div class="card">
    <div class="row between"><h2 style="margin:0">Fixed slots</h2><button class="btn primary sm" data-action="addFixed">+ Add fixed slot</button></div>
    <p class="small muted">Click an empty cell to add a fixed slot there, or click a slot to change it.</p>
    <div class="tabs"><button class="${secTab === 'all' ? 'on' : ''}" data-action="tab" data-id="all">All sections</button>${s.sections.map(x => `<button class="${secTab === x.id ? 'on' : ''}" data-action="tab" data-id="${x.id}">${esc(x.name)}</button>`).join('')}</div>
    <div class="tt-wrap"><table class="tt editable"><tr><th class="dayh"></th>${periods.map(p => `<th>${esc(p.label)}<br><span class="muted">${esc(p.start)}</span></th>`).join('')}</tr>
    ${days.map(d => {
      const ps = d.classLimit ? periods.slice(0, d.classLimit) : periods;
      return `<tr><td class="dayc">${DAY_NAMES[d.key]}${d.mode === 'makeup' ? '<span>make-up only</span>' : ''}</td>${periods.map(p => {
        if (!ps.includes(p)) return '<td class="na"></td>';
        const evs = evAt(d.key, p.id);
        if (!evs.length) return `<td class="free" data-action="addAt" data-day="${d.key}" data-p="${p.id}"></td>`;
        const scopeOf = e => (e.rotate ? `Rotates ${e.rotate.size}/week · ` : '') + (e.sectionIds.length ? e.sectionIds.map(id => (s.sections.find(x => x.id === id) || {}).name).filter(Boolean).join(', ') : 'All sections');
        if (evs.length === 1) {
          const e = evs[0];
          return `<td><div class="sess" style="background:${esc(e.color)};color:${textOn(e.color)}" data-action="editFixed" data-id="${e.id}" title="${esc(e.label)} — ${esc(scopeOf(e))}">
            <span class="s1">${esc(e.label)}</span><span class="s2">${esc(scopeOf(e))}</span></div></td>`;
        }
        // several slots in one cell (different sections): one clickable line each
        return `<td><div class="multi">${evs.map(e => `<div class="mini" style="background:${esc(e.color)};color:${textOn(e.color)}" data-action="editFixed" data-id="${e.id}" title="${esc(e.label)} — ${esc(scopeOf(e))}">${esc(e.label)}${e.rotate ? ' ↻' : ''}</div>`).join('')}</div></td>`;
      }).join('')}</tr>`;
    }).join('')}</table></div>
  </div>`;

  const collectRules = () => {
    const out = {};
    for (const k of Object.keys(E.defaultRules)) {
      const on = el.querySelector(`[data-rule="${k}"][data-k=on]`).checked;
      const mode = el.querySelector(`[data-rule="${k}"][data-k=mode]`).value;
      const vEl = el.querySelector(`[data-rule="${k}"][data-k=value]`);
      out[k] = { on, mode, ...(vEl ? { value: parseInt(vEl.value, 10) || E.defaultRules[k].value } : {}) };
    }
    return out;
  };

  delegate(el, 'click', {
    tab: (e, b) => { secTab = b.dataset.id; render(host, ctx); },
    saveRules: (e, b) => busy(b, async () => { await saveSemester({ ...s, rules: collectRules() }); toast('Rules saved. Regenerate weeks to apply them.', 'success'); render(host, ctx); }),
    resetRules: (e, b) => busy(b, async () => { await saveSemester({ ...s, rules: {} }); toast('Rules reset', 'success'); render(host, ctx); }),
    addFixed: () => fixedModal(s, { id: uid('fix'), label: '', color: '#e2e8f0', day: days[0]?.key || 'Mon', periodId: periods[0]?.id, sectionIds: secTab === 'all' ? [] : [secTab], instructorId: null, _new: true }, periods, days, () => render(host, ctx)),
    addAt: (e, td) => fixedModal(s, { id: uid('fix'), label: '', color: '#e2e8f0', day: td.dataset.day, periodId: td.dataset.p, sectionIds: secTab === 'all' ? [] : [secTab], instructorId: null, _new: true }, periods, days, () => render(host, ctx)),
    editFixed: (e, d) => fixedModal(s, JSON.parse(JSON.stringify(s.fixedEvents.find(x => x.id === d.dataset.id))), periods, days, () => render(host, ctx)),
  });
}

function fixedModal(s, ev, periods, days, done) {
  const m = modal({
    title: ev._new ? 'Add fixed slot' : 'Edit fixed slot',
    body: `<div class="stack">
      <div class="row"><label class="f grow">Name<input name="label" value="${esc(ev.label)}" placeholder="Module Quiz, Sports, Library…"></label><label class="f">Colour<input type="color" name="color" value="${esc(ev.color)}"></label></div>
      <div class="row"><label class="f">Day<select name="day">${days.map(d => `<option value="${d.key}" ${d.key === ev.day ? 'selected' : ''}>${DAY_NAMES[d.key]}</option>`).join('')}</select></label>
        <label class="f">Period<select name="periodId">${periods.map(p => `<option value="${p.id}" ${p.id === ev.periodId ? 'selected' : ''}>${esc(p.label)} (${esc(p.start)}–${esc(p.end)})</option>`).join('')}</select></label></div>
      <div><div class="small muted" style="margin-bottom:6px">Sections</div>
        <label class="row small"><input type="checkbox" id="allsec" ${!ev.sectionIds.length ? 'checked' : ''}> All sections</label>
        <div class="row" id="secs" style="margin-top:6px">${s.sections.map(x => `<label class="row small"><input type="checkbox" data-sec="${x.id}" ${ev.sectionIds.includes(x.id) ? 'checked' : ''}> ${esc(x.name)}</label>`).join('')}</div></div>
      <div class="card tight" style="box-shadow:none">
        <label class="row"><input type="checkbox" id="rot" ${ev.rotate ? 'checked' : ''}> <b>Rotate week by week</b> <span class="small muted">(e.g. sports: only 2 sections per week)</span></label>
        <div class="row" style="margin-top:8px" id="rotbox"><span class="small">Sections per week</span><input type="number" class="num" id="rotsize" min="1" max="20" value="${ev.rotate ? ev.rotate.size : 2}"></div>
        <div class="small muted" id="rotprev" style="margin-top:6px"></div>
        <div class="small muted">The sections ticked above (or all sections) take turns in this order. Sections not playing that week get normal classes in this slot.</div>
      </div>
      <label class="f">Instructor busy in this slot (optional)<select name="instructorId"><option value="">None</option>${S.data.instructors.map(t => `<option value="${t.id}" ${t.id === ev.instructorId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
      ${ev._new ? '' : '<p class="small muted">Tip: to repeat a slot on other days, add it again with a different day.</p>'}
    </div>`,
    foot: `${ev._new ? '' : '<button class="btn danger" data-action="del" style="margin-right:auto">Delete</button>'}<button class="btn" data-action="__close">Cancel</button><button class="btn primary" data-action="save">Save</button>`,
    actions: {
      save: (e, b) => busy(b, async () => {
        const v = formData(m.el.querySelector('.stack'));
        const all = m.el.querySelector('#allsec').checked;
        const sectionIds = all ? [] : [...m.el.querySelectorAll('[data-sec]')].filter(c => c.checked).map(c => c.dataset.sec);
        if (!all && !sectionIds.length) throw new Error('Pick at least one section, or tick “All sections”.');
        if (!v.label.trim()) throw new Error('Give the slot a name.');
        const item = { id: ev.id, label: v.label.trim(), color: v.color, day: v.day, periodId: v.periodId, sectionIds, instructorId: v.instructorId || null };
        if (m.el.querySelector('#rot').checked) item.rotate = { size: Math.max(1, parseInt(m.el.querySelector('#rotsize').value, 10) || 1) };
        const next = JSON.parse(JSON.stringify(s));
        const i = next.fixedEvents.findIndex(x => x.id === ev.id);
        if (i >= 0) next.fixedEvents[i] = item; else next.fixedEvents.push(item);
        await saveSemester(next);
        toast('Fixed slot saved', 'success');
        m.close(); done();
      }),
      del: (e, b) => busy(b, async () => {
        const next = JSON.parse(JSON.stringify(s));
        next.fixedEvents = next.fixedEvents.filter(x => x.id !== ev.id);
        await saveSemester(next);
        m.close(); done();
      }),
    },
  });
  const preview = () => {
    const on = m.el.querySelector('#rot').checked;
    m.el.querySelector('#rotbox').style.opacity = on ? 1 : 0.5;
    const box = m.el.querySelector('#rotprev');
    if (!on) { box.textContent = ''; return; }
    const all = m.el.querySelector('#allsec').checked;
    const order = all ? s.sections.map(x => x.id) : [...m.el.querySelectorAll('[data-sec]')].filter(c => c.checked).map(c => c.dataset.sec);
    const size = Math.max(1, parseInt(m.el.querySelector('#rotsize').value, 10) || 1);
    const groups = [];
    for (let i = 0; i < order.length; i += size) groups.push(order.slice(i, i + size).map(id => (s.sections.find(x => x.id === id) || {}).name).join(' + '));
    box.innerHTML = groups.length ? groups.map((g, i) => `Week ${i + 1}: <b>${esc(g)}</b>`).join(' · ') + (groups.length > 1 ? ` · Week ${groups.length + 1}: <b>${esc(groups[0])}</b> again…` : '') : 'Pick sections first.';
  };
  m.el.addEventListener('change', e => {
    if (e.target.id === 'allsec' && e.target.checked) m.el.querySelectorAll('[data-sec]').forEach(c => { c.checked = false; });
    if (e.target.dataset.sec && e.target.checked) m.el.querySelector('#allsec').checked = false;
    preview();
  });
  m.el.addEventListener('input', e => { if (e.target.id === 'rotsize') preview(); });
  preview();
}

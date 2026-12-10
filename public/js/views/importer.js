import { api } from '../api.js';
import { esc, toast, busy, modal } from '../ui.js';
import { sem, reload } from '../state.js';

/** Excel import: download template → choose file → preview → apply. */
export function openImport(done) {
  const s = sem();
  if (!s) return toast('Create a semester first.', 'error');
  let parsed = null;
  const m = modal({
    title: 'Import instructors and subjects from Excel',
    wide: true,
    body: `<ol style="margin-top:0;padding-left:18px">
        <li><a href="#" data-action="tpl">Download the template</a> and fill the <b>Instructors</b> and <b>Subjects</b> sheets.</li>
        <li>Choose the file below. You will see a preview before anything is saved.</li></ol>
      <div class="row"><input type="file" id="file" accept=".xlsx"><button class="btn" data-action="preview">Preview</button></div>
      <div id="pv" style="margin-top:14px"></div>`,
    foot: `<label class="row small" style="margin-right:auto"><input type="checkbox" id="replace"> Replace all subjects of “${esc(s.name)}” (otherwise matching codes are updated, new ones added)</label>
      <button class="btn" data-action="__close">Cancel</button><button class="btn primary" data-action="apply" disabled id="applyBtn">Import</button>`,
    actions: {
      tpl: () => api.download('/api/import/template.xlsx', 'UniSched_Import_Template.xlsx').catch(e => toast(e.message, 'error')),
      preview: (e, b) => busy(b, async () => {
        const f = m.el.querySelector('#file').files[0];
        if (!f) throw new Error('Choose a file first.');
        const fd = new FormData();
        fd.append('file', f);
        parsed = await api.upload(`/api/semesters/${s.id}/import/preview`, fd);
        m.el.querySelector('#pv').innerHTML = `
          ${parsed.errors.length ? `<div class="alert warn"><b>Check these:</b><ul>${parsed.errors.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
          <h3 style="margin-top:12px">Instructors (${parsed.instructors.length})</h3>
          <table class="t"><tr><th>Name</th><th>Email</th><th>Phone</th><th></th></tr>${parsed.instructors.map(t => `<tr><td>${esc(t.name)}</td><td>${esc(t.email)}</td><td>${esc(t.phone)}</td><td><span class="chip ${t.status === 'new' ? 'info' : ''}">${t.status}</span></td></tr>`).join('')}</table>
          <h3 style="margin-top:12px">Subjects (${parsed.subjects.length})</h3>
          <table class="t"><tr><th>Code</th><th>Name</th><th>Lectures</th><th>Practice</th><th>Block</th><th>Lecture by</th><th>Practice by</th><th></th></tr>${parsed.subjects.map(x => `<tr><td>${esc(x.code)}</td><td>${esc(x.name)}</td><td>${x.lecturesPerWeek}</td><td>${x.practicePerWeek}</td><td>${x.practiceLen}</td><td>${esc(x.lectureInstructor || 'University faculty')}</td><td>${esc(x.practiceInstructor || '(same)')}</td><td><span class="chip ${x.status === 'new' ? 'info' : ''}">${x.status}</span></td></tr>`).join('')}</table>`;
        m.el.querySelector('#applyBtn').disabled = !(parsed.instructors.length || parsed.subjects.length);
      }),
      apply: (e, b) => busy(b, async () => {
        const r = await api.post(`/api/semesters/${s.id}/import/apply`, { instructors: parsed.instructors, subjects: parsed.subjects, replaceSubjects: m.el.querySelector('#replace').checked });
        await reload();
        toast(`Imported: ${r.added} new, ${r.updated} updated subjects`, 'success');
        m.close();
        done && done();
      }),
    },
  });
}

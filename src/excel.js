'use strict';
const ExcelJS = require('exceljs');
const engine = require('./engine');
const { sessionsForInstructor, daysOf, slotsOf } = require('./schedule-service');

const argb = hex => {
  const h = String(hex || '').replace('#', '');
  return /^[0-9a-fA-F]{6}$/.test(h) ? 'FF' + h.toUpperCase() : 'FFE5E7EB';
};
const textOn = hex => {
  const h = String(hex || '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return 'FF111827';
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? 'FF111827' : 'FFFFFFFF';
};
const thin = { style: 'thin', color: { argb: 'FFD1D5DB' } };
const border = { top: thin, left: thin, bottom: thin, right: thin };

async function exportWeek(db, sem, week) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'UniSched';
  const subj = id => sem.subjects.find(s => s.id === id) || { name: '?', code: '', color: '#e5e7eb' };
  const instr = id => (db.instructors.find(t => t.id === id) || { name: id ? '?' : 'University faculty' }).name;
  for (const sec of sem.sections) {
    const slots = slotsOf(week, sec.id);
    const secDays = daysOf(week, sec.id);
    const ws = wb.addWorksheet(sec.name.slice(0, 31).replace(/[\\/?*[\]:]/g, '-'));
    ws.addRow([`${sem.name} — ${sec.name} — Week ${week.weekNo} (${week.days[0]?.date || ''} to ${week.days[week.days.length - 1]?.date || ''})`]).font = { bold: true, size: 13 };
    if (week.holidays.length) ws.addRow([`Holidays: ${week.holidays.map(d => engine.DAY_NAMES[d]).join(', ')} ${week.holidayNote || ''}`]).font = { italic: true, color: { argb: 'FFB45309' } };
    ws.addRow([]);
    const head = ws.addRow(['Day', ...slots.map(s => `${s.label || s.id}\n${s.start}–${s.end}`)]);
    head.eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00236F' } }; c.alignment = { wrapText: true, horizontal: 'center', vertical: 'middle' }; c.border = border; });
    head.height = 32;
    for (const day of secDays) {
      const row = ws.addRow([`${engine.DAY_NAMES[day.key]}\n${day.date}${day.makeup ? '\n(make-up)' : ''}`]);
      row.height = 46;
      row.getCell(1).font = { bold: true };
      row.getCell(1).alignment = { wrapText: true, vertical: 'middle' };
      row.getCell(1).border = border;
      const periodIds = new Set(day.periods.map(p => p.id));
      slots.forEach((s, i) => {
        const cell = row.getCell(i + 2);
        cell.border = border;
        cell.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' };
        if (s.kind === 'break') { cell.value = s.label || 'Break'; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } }; cell.font = { color: { argb: 'FF6B7280' }, size: 9 }; return; }
        if (!periodIds.has(s.id)) { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF9FAFB' } }; return; }
        const p = week.placements.find(x => x.sectionId === sec.id && x.day === day.key && (x.periodId === s.id || coveredBy(day, x, s.id)));
        if (p) {
          const sb = subj(p.subjectId);
          cell.value = `${sb.name}${p.kind === 'practice' ? ' (Practice)' : ''}${p.makeup ? ' *' : ''}\n${instr(p.instructorId)}`;
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(sb.color) } };
          cell.font = { color: { argb: textOn(sb.color) }, size: 10 };
          return;
        }
        const cb = (week.calendarBlocks || []).find(b => b.date === day.date && (!b.periodIds?.length || b.periodIds.includes(s.id)) && (!b.sectionIds?.length || b.sectionIds.includes(sec.id)));
        if (cb) { cell.value = cb.label; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(cb.color) } }; cell.font = { color: { argb: 'FF111827' }, size: 10, italic: true }; return; }
        const ev = (week.fixedEvents || []).find(e => e.day === day.key && e.periodId === s.id && (!e.sectionIds?.length || e.sectionIds.includes(sec.id)));
        if (ev) { cell.value = ev.label; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(ev.color) } }; cell.font = { color: { argb: textOn(ev.color) }, size: 10 }; }
      });
    }
    ws.getColumn(1).width = 14;
    slots.forEach((s, i) => { ws.getColumn(i + 2).width = s.kind === 'break' ? 9 : 22; });
    ws.addRow([]);
    ws.addRow(['* make-up session carried over from an earlier week']).font = { italic: true, size: 9 };
  }

  const wi = wb.addWorksheet('Instructors');
  wi.columns = [{ header: 'Instructor', width: 24 }, { header: 'Day', width: 12 }, { header: 'Date', width: 12 }, { header: 'Time', width: 14 }, { header: 'Subject', width: 34 }, { header: 'Section', width: 14 }, { header: 'Type', width: 10 }];
  wi.getRow(1).font = { bold: true };
  for (const t of db.instructors) {
    const rows = sessionsForInstructor(sem, week, t.id);
    if (!rows.length) continue;
    rows.forEach(r => wi.addRow([t.name, engine.DAY_NAMES[r.day], r.date, `${r.start}–${r.end}`, r.subject + (r.makeup ? ' (make-up)' : ''), r.section, r.kind === 'practice' ? 'Practice' : 'Lecture']));
    wi.addRow([`${t.name}: ${rows.reduce((a, r) => a + r.len, 0)} periods`]).font = { italic: true, color: { argb: 'FF4B5563' } };
    wi.addRow([]);
  }

  const wsum = wb.addWorksheet('Summary');
  wsum.columns = [{ width: 30 }, { width: 70 }];
  const st = week.stats || {};
  [['Week', week.weekNo], ['Sessions required', st.totalSessions], ['Scheduled', st.placed], ['Carried over to next week', st.carriedOver]].forEach(r => wsum.addRow(r));
  if (week.unplaced.length) {
    wsum.addRow([]);
    wsum.addRow(['Carried over', 'Reason']).font = { bold: true };
    week.unplaced.forEach(u => wsum.addRow([`${subj(u.subjectId).name} (${u.kind}) — ${(sem.sections.find(s => s.id === u.sectionId) || {}).name || ''}`, (u.reasons || []).join('; ')]));
  }
  if (week.issues.length) {
    wsum.addRow([]);
    wsum.addRow(['Rule notes']).font = { bold: true };
    week.issues.forEach(i => wsum.addRow([i.level, i.text]));
  }
  return wb.xlsx.writeBuffer();
}

function coveredBy(day, placement, periodId) {
  if ((placement.len || 1) < 2) return false;
  const i = day.periods.findIndex(p => p.id === placement.periodId);
  const j = day.periods.findIndex(p => p.id === periodId);
  return i >= 0 && j > i && j < i + placement.len;
}

/* ── import ── */

async function template() {
  const wb = new ExcelJS.Workbook();
  const wi = wb.addWorksheet('Instructors');
  wi.addRow(['Name', 'Email', 'Phone']).font = { bold: true };
  wi.addRow(['DILEEP KUMAR', 'dileep@example.com', '9876543210']);
  wi.columns.forEach(c => { c.width = 26; });
  const ws = wb.addWorksheet('Subjects');
  ws.addRow(['Code', 'Name', 'Lectures per week', 'Practice periods per week', 'Practice block length', 'Lecture instructor', 'Practice instructor', 'Color']).font = { bold: true };
  ws.addRow(['BTNX212', 'Mathematics 2', 3, 2, 1, 'DILEEP KUMAR', '', '#a5d8ff']);
  ws.columns.forEach(c => { c.width = 22; });
  const wn = wb.addWorksheet('Read me');
  ['Fill the Instructors sheet first, then Subjects.',
    'Practice block length = how many back-to-back periods one practice session takes (1, 2 or 3).',
    'Leave Practice instructor empty if the lecture instructor also takes practice.',
    'Leave Lecture instructor empty for university faculty that UniSched should not track.',
    'Rows are matched by Code (subjects) and Name (instructors): existing ones are updated, new ones added.'].forEach(t => wn.addRow([t]));
  wn.getColumn(1).width = 110;
  return wb.xlsx.writeBuffer();
}

function cellText(cell) {
  const v = cell.value;
  if (v == null) return '';
  if (typeof v === 'object') {
    if (v.text) return String(v.text).trim();
    if (v.richText) return v.richText.map(r => r.text).join('').trim();
    if (v.result != null) return String(v.result).trim();
    if (v.hyperlink) return String(v.hyperlink).replace(/^mailto:/, '').trim();
  }
  return String(v).trim();
}

function sheetRows(ws) {
  if (!ws) return [];
  const header = [];
  ws.getRow(1).eachCell((c, i) => { header[i] = cellText(c).toLowerCase(); });
  const rows = [];
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const o = {};
    header.forEach((h, i) => { if (h) o[h] = cellText(row.getCell(i)); });
    if (Object.values(o).some(Boolean)) rows.push({ n, ...o });
  });
  return rows;
}

async function parseImport(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const find = name => wb.worksheets.find(w => w.name.trim().toLowerCase() === name);
  const errors = [];
  const instructors = sheetRows(find('instructors')).map(r => ({ name: (r['name'] || '').toUpperCase(), email: r['email'] || '', phone: r['phone'] || r['whatsapp'] || '' })).filter(r => r.name);
  const subjects = [];
  for (const r of sheetRows(find('subjects'))) {
    const code = r['code'] || r['subject code'];
    const name = r['name'] || r['subject name'];
    if (!code || !name) { errors.push(`Subjects row ${r.n}: code and name are required`); continue; }
    const num = (k, d = 0) => { const x = parseInt(r[k], 10); return Number.isFinite(x) && x >= 0 ? x : d; };
    subjects.push({
      code, name,
      lecturesPerWeek: num('lectures per week'),
      practicePerWeek: num('practice periods per week'),
      practiceLen: Math.min(4, Math.max(1, num('practice block length', 1))),
      lectureInstructor: (r['lecture instructor'] || r['instructor'] || '').toUpperCase(),
      practiceInstructor: (r['practice instructor'] || '').toUpperCase(),
      color: /^#[0-9a-fA-F]{6}$/.test(r['color'] || '') ? r['color'] : '',
    });
  }
  if (!instructors.length && !subjects.length) errors.push('No rows found. Use the template: sheets named "Instructors" and "Subjects".');
  return { instructors, subjects, errors };
}

module.exports = { exportWeek, template, parseImport };

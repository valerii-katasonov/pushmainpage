// ═══════════════════════════════════════════════════════════════
// class-report.js — 📑 СЕМЕСТРОВІ ТАБЕЛІ КЛАСУ (14.12.2026)
//
// Наприкінці семестру класний керівник збирає семестрові з усіх предметів:
// зведену відомість класу й табель кожному учневі. Досі табель можна було
// вивантажити лише по одному учню, а зведеної відомості не було зовсім —
// її переписували руками з журналів.
//
// Тут:
//   • перегляд «учні × предмети» за обраний семестр — одразу видно, де
//     вчитель ще не виставив семестрову;
//   • 📄 відомість PDF (A4 альбомна, у стилі школи), 📊 відомість Excel;
//   • 📚 табелі всіх учнів одним PDF — сторінка на учня.
//
// Хто: класний керівник (і майстер-роль) — свій клас, директор і
// адміністратор — будь-який. Права на читання ті самі, що й у журналу.
//
// Дані — ті самі, що ставить учитель у журналі (стовпець 🎓) або у вікні
// «Підсумкові оцінки»:  semester_grades/{клас}/{семестр}/{предмет}/{учень}
// Предмети класу — з каталогу «Предмети класу й учителі» плюс усі, за які
// семестрові вже є (щоб не загубити предмет, якого нема в каталозі).
// ═══════════════════════════════════════════════════════════════
import { ref, get, child } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-database.js";
import { db, escHtml, showToast, currentUserData, displayGrade, levelNum, getClassNum, LEVEL_MAX_CLASS,
         isHeadOf, isMasterTeacher, getActiveClass, fetchSubjectTeachers, subjKey } from './common.js';
import { ACTIVE_YEAR } from './director.js';

const SCHOOL = 'Push School Warsaw';
const clsLabel = c => `${String(c || '').replace('class_', '')} клас`;
const dmy = s => String(s || '').split('-').reverse().join('.');
const norm = s => String(s || '').trim().toLowerCase();

// ── Чисті функції (tests-class-report.mjs) ──────────────────────

// Предмети відомості: каталог + усі, за які вже є семестрові в цьому
// семестрі. key — назва, під якою лежать оцінки (може відрізнятися
// регістром від каталогу), name — що показуємо.
export function reportSubjects(catalog, semNode){
  const graded = Object.keys(semNode || {});
  const out = [], seen = new Set();
  for(const name of (catalog || [])){
    const n = String(name || '').trim(); if(!n || seen.has(norm(n))) continue;
    const key = graded.find(g => norm(g) === norm(n)) || n;
    seen.add(norm(n)); out.push({ name: n, key });
  }
  for(const g of graded){
    if(seen.has(norm(g))) continue;
    seen.add(norm(g)); out.push({ name: g, key: g });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'uk'));
}

// Зведена відомість: рядки учнів, порожні клітинки, середні.
//   students — {sid: імʼя}; semNode — semester_grades/{клас}/{семестр}
//   onlyGraded — прибрати предмети, за які в класі немає жодної оцінки
export function classSheet({ students, semNode, catalog, numeric = false, onlyGraded = false }){
  let subjects = reportSubjects(catalog, semNode);
  const valOf = (key, sid, nm) => {
    const by = (semNode || {})[key] || {};
    const r = by[sid] || (nm ? by[nm] : null);
    return r && r.value != null && r.value !== '' ? String(r.value) : '';
  };
  const list = Object.entries(students || {}).map(([sid, nm]) => ({ sid, nm: String(nm) }))
    .sort((a, b) => a.nm.localeCompare(b.nm, 'uk'));
  if(onlyGraded) subjects = subjects.filter(s => list.some(st => valOf(s.key, st.sid, st.nm)));
  const rows = list.map(st => {
    const cells = {}; let sum = 0, n = 0, missing = 0;
    for(const s of subjects){
      const v = valOf(s.key, st.sid, st.nm); cells[s.key] = v;
      if(!v){ missing++; continue; }
      const x = levelNum(v); if(numeric && x !== null){ sum += x; n++; }
    }
    return { ...st, cells, missing, avg: numeric && n ? sum / n : null };
  });
  const bySubject = {};
  for(const s of subjects){
    let filled = 0, sum = 0, n = 0;
    for(const r of rows){ const v = r.cells[s.key]; if(!v) continue; filled++;
      const x = levelNum(v); if(numeric && x !== null){ sum += x; n++; } }
    bySubject[s.key] = { filled, missing: rows.length - filled, avg: numeric && n ? sum / n : null };
  }
  const filled = Object.values(bySubject).reduce((a, b) => a + b.filled, 0);
  return { subjects, rows, bySubject, filled, total: subjects.length * rows.length };
}

// Розподіл рівнів у молодших класах (П/С/Д/В) — замість середнього
export function levelCounts(rows, key){
  const c = { 'П': 0, 'С': 0, 'Д': 0, 'В': 0 };
  for(const r of rows){ const v = String(r.cells[key] || '').toUpperCase(); if(c[v] !== undefined) c[v]++; }
  return c;
}

// Семестр за замовчуванням: той, що йде зараз; інакше останній, що завершився
export function defaultSemester(sems, today){
  const list = Object.entries(sems || {}).filter(([, s]) => s && s.startDate && s.endDate)
    .sort((a, b) => a[1].startDate.localeCompare(b[1].startDate));
  const now = list.find(([, s]) => s.startDate <= today && s.endDate >= today);
  if(now) return now[0];
  const past = list.filter(([, s]) => s.endDate < today);
  return past.length ? past[past.length - 1][0] : (list[0] ? list[0][0] : '');
}

export function chunk(arr, n){ const out = []; for(let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out.length ? out : [[]]; }

// ── HTML сторінок для PDF ───────────────────────────────────────
function brandHead(title, sub){
  return `<div class="tb-head">
    <img class="tb-logo" src="logo.png" alt="">
    <div class="tb-ht"><div class="tb-school">${SCHOOL}</div><div class="tb-title">${escHtml(title)}</div>
    <div class="tb-sub">${sub}</div></div>
  </div>`;
}
function signs(teacher){
  return `<div class="tb-signs">
    <div><span>Класний керівник</span><i></i><b>${escHtml(teacher || '')}</b></div>
    <div><span>Директор</span><i></i><b></b></div>
  </div>`;
}

export function sheetPagesHtml(meta, sheet, perPage = 16){
  const { cls, semName, semDates, year, teacher } = meta;
  // numeric — старші класи (бали), avg — чи має сенс середній: лише коли
  // всі предмети в одній шкалі (12 і 6 балів не усереднюються)
  const numeric = meta.avg ?? meta.numeric;
  const levels = !meta.numeric;
  const pages = chunk(sheet.rows, perPage);
  const thSubj = sheet.subjects.map(s => `<th class="tb-sj"><div>${escHtml(s.name)}</div></th>`).join('');
  const valCell = (v, s) => {
    if(!v) return '<td class="tb-v tb-miss">—</td>';
    const shown = displayGrade(v, cls, meta.numeric && meta.numSubj?.[s.key]);
    return `<td class="tb-v">${escHtml(shown)}</td>`;
  };
  const avgFoot = !numeric && !levels ? '' : numeric
    ? `<tr class="tb-foot"><td></td><td>Середній бал</td>${sheet.subjects.map(s => { const a = sheet.bySubject[s.key].avg; return `<td class="tb-v">${a !== null ? a.toFixed(1) : ''}</td>`; }).join('')}<td></td></tr>`
    : `<tr class="tb-foot"><td></td><td>П / С / Д / В</td>${sheet.subjects.map(s => { const c = levelCounts(sheet.rows, s.key); return `<td class="tb-v tb-lv">${c['П']}/${c['С']}/${c['Д']}/${c['В']}</td>`; }).join('')}</tr>`;
  const missFoot = `<tr class="tb-foot"><td></td><td>Не виставлено</td>${sheet.subjects.map(s => { const m = sheet.bySubject[s.key].missing; return `<td class="tb-v${m ? ' tb-miss' : ''}">${m || ''}</td>`; }).join('')}${numeric ? '<td></td>' : ''}</tr>`;
  let idx = 0;
  return pages.map((rows, pi) => {
    const body = rows.map(r => `<tr><td class="tb-n">${++idx}</td><td class="tb-nm">${escHtml(r.nm)}</td>`
      + sheet.subjects.map(s => valCell(r.cells[s.key], s)).join('')
      + (numeric ? `<td class="tb-v tb-avg">${r.avg !== null ? r.avg.toFixed(2) : '—'}</td>` : '') + '</tr>').join('');
    const last = pi === pages.length - 1;
    return `<div class="tb-page tb-land">
      ${brandHead('Зведена відомість семестрових оцінок', `${escHtml(clsLabel(cls))} · ${escHtml(semName)} (${escHtml(semDates)}) · ${escHtml(year)} н.р.`)}
      <table class="tb-table"><thead><tr><th class="tb-n">№</th><th class="tb-nm">Прізвище та імʼя учня</th>${thSubj}${numeric ? '<th class="tb-sj tb-avg"><div>Сер. бал</div></th>' : ''}</tr></thead>
      <tbody>${body}${last ? avgFoot + missFoot : ''}</tbody></table>
      ${last ? signs(teacher) : ''}
      <div class="tb-page-foot"><span>Сформовано ${new Date().toLocaleDateString('uk-UA')} · push.school</span>${pages.length > 1 ? `<span>Сторінка ${pi + 1} з ${pages.length}</span>` : ''}</div>
    </div>`;
  });
}

// Табель одного учня: усі семестри року стовпцями, предмети рядками.
//   sems — [{id, name}], subjects — [{name, key}], valueOf(semId, key) → показ
export function reportCardPageHtml({ studentName, cls, birthDate, year, sems, subjects, valueOf, teacher }){
  const head = sems.map(s => `<th>${escHtml(s.name)}</th>`).join('');
  const body = subjects.map(s => `<tr><td class="tb-subj">${escHtml(s.name)}</td>`
    + sems.map(sm => { const v = valueOf(sm.id, s.key); return `<td class="tb-v${v ? '' : ' tb-miss'}">${v ? escHtml(v) : '—'}</td>`; }).join('') + '</tr>').join('');
  return `<div class="tb-page tb-port">
    ${brandHead('Табель успішності', `${escHtml(year)} навчальний рік`)}
    <div class="tb-meta">
      <div><span>Учень</span><b>${escHtml(studentName)}</b></div>
      <div><span>Клас</span><b>${escHtml(clsLabel(cls))}</b></div>
      ${birthDate ? `<div><span>Дата народження</span><b>${escHtml(dmy(birthDate))}</b></div>` : ''}
    </div>
    <table class="tb-table tb-card"><thead><tr><th class="tb-subj">Предмет</th>${head}</tr></thead><tbody>${body}</tbody></table>
    ${signs(teacher)}
    <div class="tb-page-foot"><span>Сформовано ${new Date().toLocaleDateString('uk-UA')} · push.school</span></div>
  </div>`;
}
window.reportCardPageHtml = reportCardPageHtml;

// ── Рендер у PDF ────────────────────────────────────────────────
// Кирилиця: знімаємо HTML через html2canvas (вбудовані шрифти jsPDF її не
// мають) — так само, як табель учня й експорт журналу. #report-card-render
// завжди світлий (.force-light у токенах), тож PDF не темніє з темою.
async function pagesToPdf(pages, orient, fileName, onProgress){
  if(!window.html2canvas || !window.jspdf) throw new Error('Бібліотеки експорту не завантажились. Оновіть сторінку.');
  const holder = document.getElementById('report-card-render');
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF(orient, 'mm', 'a4');
  const W = orient === 'l' ? 297 : 210, H = orient === 'l' ? 210 : 297, M = 8;
  try{
    for(let i = 0; i < pages.length; i++){
      if(onProgress) onProgress(i + 1, pages.length);
      holder.innerHTML = pages[i];
      const img = holder.querySelector('img.tb-logo');
      if(img && !img.complete) await new Promise(r => { img.onload = img.onerror = r; });
      const canvas = await window.html2canvas(holder.firstElementChild, { scale: 2, backgroundColor: '#fff', useCORS: true });
      let w = W - 2 * M, h = canvas.height * w / canvas.width;
      if(h > H - 2 * M){ h = H - 2 * M; w = canvas.width * h / canvas.height; }
      if(i) pdf.addPage();
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.93), 'JPEG', (W - w) / 2, M, w, h);
    }
    pdf.save(fileName);
  }finally{ holder.innerHTML = ''; }
}

// ── Вікно ───────────────────────────────────────────────────────
let S = null;
const isAdmin = () => ['director', 'administrator'].includes(currentUserData?.role);

window.openClassReport = async function(clsArg){
  const role = currentUserData?.role;
  const anyClass = isAdmin() || isMasterTeacher(role);
  const cls = clsArg || getActiveClass() || '';
  if(!anyClass && !(await isHeadOf(cls))) return showToast('⚠️ Табелі класу вивантажує класний керівник цього класу');
  document.querySelectorAll('.tb-ov').forEach(x => x.remove());
  const ov = document.createElement('div');
  ov.className = 'modal-overlay tb-ov'; ov.style.display = 'flex'; ov.style.zIndex = '1030';
  ov.innerHTML = `<div class="modal-content xo tbm" role="dialog" aria-modal="true" aria-label="Семестрові табелі класу">
    <div class="xo-h"><h3>📑 Семестрові табелі</h3><button type="button" class="xo-x" aria-label="Закрити">✕</button></div>
    <div class="xo-bar tbm-bar">
      ${anyClass ? `<select class="tbm-cls" aria-label="Клас">${Array.from({ length: 11 }, (_, i) => `class_${i + 1}`).map(c => `<option value="${c}"${c === cls ? ' selected' : ''}>${clsLabel(c)}</option>`).join('')}</select>` : `<b class="tbm-fixed">${escHtml(clsLabel(cls))}</b>`}
      <select class="tbm-sem" aria-label="Семестр"><option value="">Завантаження...</option></select>
      <label class="tbm-only"><input type="checkbox" class="tbm-og"> лише предмети з оцінками</label>
    </div>
    <div class="tbm-body"><p class="empty-msg is-loading">Завантаження...</p></div>
    <div class="tbm-acts">
      <button type="button" class="tbm-pdf" disabled>📄 Відомість PDF</button>
      <button type="button" class="tbm-xls" disabled>📊 Відомість Excel</button>
      <button type="button" class="tbm-cards" disabled>📚 Табелі всіх учнів (PDF)</button>
    </div>
    <p class="xo-note">Семестрові ставлять учителі предметів — у журналі (стовпець 🎓) або «🎓 Підсумкові оцінки». Порожні клітинки — ще не виставлено.</p>
  </div>`;
  document.body.appendChild(ov);
  const box = ov.querySelector('.tbm');
  S = { ov, box, cls, semId: '', data: null, onlyGraded: false, busy: false };
  const close = () => { if(!S || !S.busy) ov.remove(); };
  ov.addEventListener('click', e => { if(e.target === ov) close(); });
  box.querySelector('.xo-x').onclick = close;
  const clsSel = box.querySelector('.tbm-cls');
  if(clsSel) clsSel.onchange = () => { S.cls = clsSel.value; load(); };
  box.querySelector('.tbm-sem').onchange = e => { S.semId = e.target.value; paint(); };
  box.querySelector('.tbm-og').onchange = e => { S.onlyGraded = e.target.checked; paint(); };
  box.querySelector('.tbm-pdf').onclick = () => run(exportSheetPdf);
  box.querySelector('.tbm-xls').onclick = () => run(exportSheetXlsx);
  box.querySelector('.tbm-cards').onclick = () => run(exportCards);
  load();
};

async function run(fn){
  if(!S || S.busy) return;
  S.busy = true;
  const btns = S.box.querySelectorAll('.tbm-acts button'); btns.forEach(b => b.disabled = true);
  try{ await fn(); }
  catch(e){ alert('Не вдалося вивантажити: ' + (e.message || e)); }
  finally{ S.busy = false; btns.forEach(b => b.disabled = false); progress(''); }
}
function progress(t){
  let p = S.box.querySelector('.tbm-prog');
  if(!p){ p = document.createElement('p'); p.className = 'tbm-prog'; S.box.querySelector('.tbm-acts').after(p); }
  p.textContent = t; p.hidden = !t;
}

async function load(){
  const cls = S.cls, body = S.box.querySelector('.tbm-body');
  body.innerHTML = '<p class="empty-msg is-loading">Завантаження...</p>';
  const opt = p => get(child(ref(db), p)).then(s => s.exists() ? s.val() : null).catch(() => null);
  try{
    const [sems, students, semAll, scales, ct, cards, catalog, teachers] = await Promise.all([
      opt(`academic_year/${ACTIVE_YEAR}/semesters`),
      get(child(ref(db), `students_list/${cls}`)).then(s => s.exists() ? s.val() : {}),
      get(child(ref(db), `semester_grades/${cls}`)).then(s => s.exists() ? s.val() : {}),
      opt(`grade_scales/${cls}`), opt(`class_teachers/${cls}`), opt(`student_cards/${cls}`),
      window.catalogNames ? window.catalogNames(cls).catch(() => []) : [],
      fetchSubjectTeachers(cls).catch(() => ({}))
    ]);
    if(!S || S.cls !== cls) return;
    S.data = { sems: sems || {}, students, semAll, scales: scales || {}, teacher: ct?.teacherName || '', cards: cards || {}, catalog, teachers: teachers || {} };
    const ids = Object.keys(S.data.sems).sort((a, b) => String(S.data.sems[a].startDate || '').localeCompare(String(S.data.sems[b].startDate || '')));
    const sel = S.box.querySelector('.tbm-sem');
    if(!ids.length){
      sel.innerHTML = '<option value="">Семестри не задані</option>';
      body.innerHTML = '<p class="empty-msg">Директор ще не створив семестри — розділ «Навчальний рік».</p>';
      return;
    }
    const today = new Date(); const td = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    if(!S.semId || !S.data.sems[S.semId]) S.semId = defaultSemester(S.data.sems, td);
    sel.innerHTML = ids.map(id => `<option value="${escHtml(id)}"${id === S.semId ? ' selected' : ''}>${escHtml(S.data.sems[id].name || id)}</option>`).join('');
    paint();
  }catch(e){ body.innerHTML = `<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити: ${escHtml(e.message || e.code || 'відмова')}</p>`; }
}

const isNumeric = cls => getClassNum(cls) > LEVEL_MAX_CLASS;
// Середній бал учня має сенс лише в одній шкалі: якщо частина предметів
// у 12 балах, а частина в 6, середнє з них — нісенітниця. Тоді його не
// показуємо зовсім (і в PDF, і в Excel).
export function sameScale(subjects, scales){
  return new Set((subjects || []).map(s => Number((scales || {})[s.key]?.max) || 6)).size <= 1;
}
function currentSheet(){
  const d = S.data, cls = S.cls;
  const base = classSheet({ students: d.students, semNode: d.semAll[S.semId] || {}, catalog: d.catalog, numeric: false, onlyGraded: S.onlyGraded });
  const avg = isNumeric(cls) && sameScale(base.subjects, d.scales);
  return avg ? classSheet({ students: d.students, semNode: d.semAll[S.semId] || {}, catalog: d.catalog, numeric: true, onlyGraded: S.onlyGraded }) : { ...base, noAvg: isNumeric(cls) };
}
function meta(){
  const s = S.data.sems[S.semId] || {};
  const numSubj = {}; for(const k in S.data.scales) numSubj[k] = !!(S.data.scales[k] && S.data.scales[k].max);
  return { cls: S.cls, semName: s.name || S.semId, semDates: `${dmy(s.startDate)} – ${dmy(s.endDate)}`,
           year: ACTIVE_YEAR, teacher: S.data.teacher, numeric: isNumeric(S.cls), numSubj,
           avg: isNumeric(S.cls) && sameScale(currentSheet().subjects, S.data.scales) };
}

function paint(){
  const body = S.box.querySelector('.tbm-body');
  if(!S.data || !S.semId){ return; }
  const sh = currentSheet(), m = meta();
  const has = sh.rows.length > 0 && sh.subjects.length > 0;
  S.box.querySelectorAll('.tbm-acts button').forEach(b => b.disabled = !has);
  if(!sh.rows.length){ body.innerHTML = '<p class="empty-msg">У класі немає учнів.</p>'; return; }
  if(!sh.subjects.length){ body.innerHTML = '<p class="empty-msg">Предметів класу немає ні в каталозі, ні в семестрових оцінках.</p>'; return; }
  const miss = sh.subjects.filter(s => sh.bySubject[s.key].missing).map(s => {
    const t = S.data.teachers[subjKey(s.name)] || S.data.teachers[String(s.name).trim()] || '';
    return `<li><b>${escHtml(s.name)}</b> — не виставлено ${sh.bySubject[s.key].missing} з ${sh.rows.length}${t ? ` <small>(${escHtml(t)})</small>` : ''}</li>`;
  });
  const pct = sh.total ? Math.round(sh.filled / sh.total * 100) : 0;
  const scaleNote = sh.noAvg ? '<p class="xo-note" style="margin:4px 0;">ℹ️ Предмети класу в різних шкалах — середній бал учня не рахуємо.</p>' : '';
  body.innerHTML = scaleNote + `<p class="xo-sum">${escHtml(m.semName)} · ${escHtml(m.semDates)} · виставлено <b>${sh.filled} з ${sh.total}</b> (${pct}%)${m.teacher ? ` · класний керівник: ${escHtml(m.teacher)}` : ''}</p>
    ${miss.length ? `<details class="tbm-miss"${miss.length <= 4 ? ' open' : ''}><summary>⚠️ Ще не виставлено з ${miss.length} ${miss.length === 1 ? 'предмета' : 'предметів'}</summary><ul>${miss.join('')}</ul></details>` : '<p class="tbm-ok">✅ Усі семестрові виставлено</p>'}
    <div class="tbm-wrap"><table class="tbm-table"><thead><tr><th class="tbm-nm">Учень</th>${sh.subjects.map(s => `<th title="${escHtml(s.name)}">${escHtml(s.name)}</th>`).join('')}${m.avg ? '<th>Сер.</th>' : ''}</tr></thead>
    <tbody>${sh.rows.map(r => `<tr><td class="tbm-nm">${escHtml(r.nm)}</td>${sh.subjects.map(s => { const v = r.cells[s.key]; return v ? `<td>${escHtml(displayGrade(v, S.cls, m.numeric && m.numSubj[s.key]))}</td>` : '<td class="tbm-empty">—</td>'; }).join('')}${m.avg ? `<td class="tbm-avg">${r.avg !== null ? r.avg.toFixed(2) : '—'}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
}

const fileBase = () => `${clsLabel(S.cls).replace(' ', '_')}_${String(meta().semName).replace(/[^\p{L}\p{N}]+/gu, '_')}`;

async function exportSheetPdf(){
  const sh = currentSheet();
  const pages = sheetPagesHtml(meta(), sh);
  await pagesToPdf(pages, 'l', `Відомість_${fileBase()}.pdf`, (i, n) => progress(`Готую сторінку ${i} з ${n}…`));
  showToast('📄 Відомість завантажено');
}

// Excel: значення числами (для старших), рівні — літерами
export function sheetAoa(meta, sheet){
  const { cls, semName, semDates, year, teacher } = meta;
  const numeric = meta.avg ?? meta.numeric;
  const asVal = v => { if(!v) return ''; const n = Number(v); return meta.numeric && Number.isFinite(n) && /^\d+$/.test(v) ? n : displayGrade(v, cls, false); };
  const aoa = [
    [`${SCHOOL} — Зведена відомість семестрових оцінок`],
    [`${clsLabel(cls)} · ${semName} (${semDates}) · ${year} н.р.`],
    [`Класний керівник: ${teacher || '—'}`],
    [],
    ['№', 'Прізвище та імʼя учня', ...sheet.subjects.map(s => s.name), ...(numeric ? ['Середній бал'] : [])]
  ];
  sheet.rows.forEach((r, i) => aoa.push([i + 1, r.nm, ...sheet.subjects.map(s => asVal(r.cells[s.key])),
    ...(numeric ? [r.avg !== null ? Math.round(r.avg * 100) / 100 : ''] : [])]));
  if(numeric) aoa.push(['', 'Середній бал', ...sheet.subjects.map(s => { const a = sheet.bySubject[s.key].avg; return a !== null ? Math.round(a * 100) / 100 : ''; })]);
  else if(!meta.numeric) aoa.push(['', 'П / С / Д / В', ...sheet.subjects.map(s => { const c = levelCounts(sheet.rows, s.key); return `${c['П']}/${c['С']}/${c['Д']}/${c['В']}`; })]);
  aoa.push(['', 'Не виставлено', ...sheet.subjects.map(s => sheet.bySubject[s.key].missing || '')]);
  aoa.push([]);
  aoa.push(['', `Сформовано: ${new Date().toLocaleDateString('uk-UA')}`]);
  aoa.push(['', 'Класний керівник ____________________', '', '', 'Директор ____________________']);
  return aoa;
}

async function exportSheetXlsx(){
  if(!window.XLSX) throw new Error('Бібліотека Excel не завантажилась. Оновіть сторінку.');
  const sh = currentSheet(), m = meta();
  const aoa = sheetAoa(m, sh);
  const ws = window.XLSX.utils.aoa_to_sheet(aoa);
  const lastCol = 1 + sh.subjects.length + (m.avg ? 1 : 0);
  ws['!merges'] = [0, 1, 2].map(r => ({ s: { r, c: 0 }, e: { r, c: lastCol } }));
  ws['!cols'] = [{ wch: 4 }, { wch: 30 }, ...sh.subjects.map(s => ({ wch: Math.min(18, Math.max(7, s.name.length + 1)) })), ...(m.avg ? [{ wch: 12 }] : [])];
  ws['!freeze'] = { xSplit: 2, ySplit: 5 };
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, 'Відомість');
  window.XLSX.writeFile(wb, `Відомість_${fileBase()}.xlsx`);
  showToast('📊 Відомість Excel завантажено');
}

async function exportCards(){
  const d = S.data, cls = S.cls, m = meta();
  // У табелі — усі семестри року до обраного включно: у другому семестрі
  // поруч видно й перший.
  const all = Object.entries(d.sems).sort((a, b) => String(a[1].startDate || '').localeCompare(String(b[1].startDate || '')));
  const upto = all.findIndex(([id]) => id === S.semId);
  const sems = all.slice(0, upto + 1).map(([id, s]) => ({ id, name: s.name || id }));
  const sh = currentSheet();
  // Предмети — ті самі, що у відомості обраного семестру, плюс усі, за які
  // учень мав оцінку в попередніх семестрах
  const extra = sems.flatMap(s => Object.keys(d.semAll[s.id] || {}));
  const subjects = reportSubjects([...sh.subjects.map(s => s.name), ...extra], d.semAll[S.semId] || {})
    .filter(s => !S.onlyGraded || sems.some(sm => Object.keys((d.semAll[sm.id] || {})[s.key] || {}).length));
  const keyIn = (semId, name) => Object.keys(d.semAll[semId] || {}).find(k => norm(k) === norm(name)) || name;
  const pages = sh.rows.map(r => reportCardPageHtml({
    studentName: r.nm, cls, birthDate: d.cards[r.sid]?.birthDate || '', year: m.year, sems, subjects, teacher: m.teacher,
    valueOf: (semId, key) => {
      const by = (d.semAll[semId] || {})[keyIn(semId, key)] || {};
      const rec = by[r.sid] || by[r.nm];
      return rec && rec.value ? displayGrade(rec.value, cls, m.numeric && m.numSubj[key]) : '';
    }
  }));
  await pagesToPdf(pages, 'p', `Табелі_${fileBase()}.pdf`, (i, n) => progress(`Готую табель ${i} з ${n}…`));
  showToast(`📚 Табелі завантажено (${pages.length})`);
}

// ═══════════════════════════════════════════════════════════════
// semester-col.js — 🎓 СЕМЕСТРОВА В ЖУРНАЛІ (14.12.2026)
//
// Семестрову досі ставили в окремому вікні «🎓 Підсумкові оцінки». Учителі
// звикли до тематичної — її ставлять прямо в журналі, у клітинку, і бачать
// поруч поточні. Тепер так само й семестрова: у журналі праворуч, перед
// середнім балом, — стовпець «🎓 <назва семестру>» для кожного семестру,
// що перетинається з видимим періодом.
//
// ДЖЕРЕЛО ПРАВДИ ТЕ САМЕ, що й у вікна «Підсумкові»:
//   semester_grades/{клас}/{семестр}/{предмет}/{учень} = {value, auto, by, ts}
//   + дзеркало родини student_semester/{клас}/{учень}/{семестр}/{предмет}
// Поставили в журналі — видно у вікні, і навпаки. Табелі читають звідси ж.
//
// ПРОПОЗИЦІЯ — за тим самим правилом, що й у вікні: середнє арифметичне
// тематичних за ВЕСЬ семестр (не лише за видимі місяці), а якщо
// тематичних немає — середньозважений поточних. Останнє слово за вчителем.
// ═══════════════════════════════════════════════════════════════
import { ref, get, child, update } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-database.js";
import { db, escHtml, escJs, showToast, logAction, currentUserData, displayGrade, gradeClass6,
         calculateStudentWeightedAvg, topicBreakdown, getClassNum, LEVEL_MAX_CLASS, journalBaseDate } from './common.js';
import { ACTIVE_YEAR } from './director.js';

export const SEM_LEVELS = [
  { v:'П', label:'Початковий' }, { v:'С', label:'Середній' },
  { v:'Д', label:'Достатній' },  { v:'В', label:'Високий' }
];

// «yyyy-MM» з дат семестру
export function monthsOfRange(a, b){
  const out = []; if(!a || !b) return out;
  let [y, m] = a.slice(0, 7).split('-').map(Number); const [ey, em] = b.slice(0, 7).split('-').map(Number);
  while(y < ey || (y === ey && m <= em)){ out.push(`${y}-${String(m).padStart(2, '0')}`); if(++m > 12){ m = 1; y++; } }
  return out;
}

// Семестри, що перетинаються з видимими місяцями журналу, — за датою початку
export function semestersInRange(sems, months){
  if(!months || !months.length) return [];
  const from = months[0] + '-01', to = months[months.length - 1] + '-31';
  return Object.entries(sems || {})
    .filter(([, s]) => s && s.startDate && s.endDate && s.startDate <= to && s.endDate >= from)
    .map(([id, s]) => ({ id, name: s.name || id, startDate: s.startDate, endDate: s.endDate }))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
}

// Пропозиція семестрової для одного учня — те саме правило, що у вікні
// «Підсумкові» (journal.js → renderSemesterTable).
//   grades/types — {ключ журналу: значення} цього учня за будь-який період;
//   беруться лише дати в межах семестру.
export function semesterSuggest(grades, types, sem, opts = {}){
  const junior = !!opts.junior, scaleMax = opts.scaleMax || 6;
  const g = {}, t = {};
  for(const k in (grades || {})){
    const d = journalBaseDate(k);
    if(d < sem.startDate || d > sem.endDate) continue;
    if(grades[k] === '' || grades[k] == null) continue;
    if(junior && Number(grades[k]) > 6) continue;   // старі бали понад 6 — не враховуємо
    g[k] = grades[k]; t[k] = (types || {})[k] || 'П';
  }
  const th = topicBreakdown(g, t).thematic.map(x => x.n).filter(n => n !== null);
  const byThematic = th.length > 0;
  const avg = byThematic ? th.reduce((a, b) => a + b, 0) / th.length : calculateStudentWeightedAvg(g, t);
  const auto = avg !== null && (!junior || avg <= 6) ? String(Math.min(scaleMax, Math.max(1, Math.round(avg)))) : '';
  return { avg, byThematic, count: byThematic ? th.length : Object.keys(g).length, auto };
}

// Перевірка значення так само, як у вікні «Підсумкові»
export function semesterValueOk(v, junior, scaleMax){
  if(!v) return true;
  return junior ? SEM_LEVELS.some(l => l.v === v) : (/^[1-9]\d*$/.test(v) && Number(v) <= scaleMax);
}

let ctx = null;   // останній рендер журналу: клас, предмет, семестри, дані

// Викликає journal.js одразу після того, як таблиця намальована.
// Дочитує семестри й дописує стовпці — журнал на це не чекає.
window.addJournalSemesterCols = async function(o){
  try{
    const semSnap = await get(child(ref(db), `academic_year/${ACTIVE_YEAR}/semesters`));
    if(!o.isCurrent()) return;
    const sems = semestersInRange(semSnap.exists() ? semSnap.val() : {}, o.months);
    if(!sems.length) return;
    const junior = getClassNum(o.cls) <= LEVEL_MAX_CLASS;
    // Оцінки за ВЕСЬ семестр — видимого періоду для пропозиції замало
    const need = [...new Set(sems.flatMap(s => monthsOfRange(s.startDate, s.endDate)))];
    const [savedSnaps, monthSnaps] = await Promise.all([
      Promise.all(sems.map(s => get(child(ref(db), `semester_grades/${o.cls}/${s.id}/${o.subj}`)).catch(() => null))),
      Promise.all(need.map(ym => Promise.all([
        get(child(ref(db), `grades/${o.cls}/${ym}/${o.subj}`)).catch(() => null),
        get(child(ref(db), `grade_types/${o.cls}/${ym}/${o.subj}`)).catch(() => null)])))
    ]);
    if(!o.isCurrent()) return;
    const per = {};   // sid → {g:{}, t:{}}
    monthSnaps.forEach(([gs, ts]) => {
      const gd = gs && gs.exists() ? gs.val() : {}, td = ts && ts.exists() ? ts.val() : {};
      for(const key in gd) for(const sid in (gd[key] || {})){
        const p = per[sid] || (per[sid] = { g: {}, t: {} });
        p.g[key] = gd[key][sid]; if(td[key] && td[key][sid]) p.t[key] = td[key][sid];
      }
    });
    const saved = sems.map((s, i) => savedSnaps[i] && savedSnaps[i].exists() ? savedSnaps[i].val() : {});
    ctx = { ...o, sems, saved, per, junior };
    paint();
  }catch(e){ console.warn('Семестрова в журналі:', e.message || e); }
};

function cellHtml(si, sid, nm){
  const { cls, subj, sems, saved, per, junior, numeric, scaleMax, canEdit } = ctx;
  const s = sems[si], rec = saved[si][sid];
  const sug = semesterSuggest(per[sid]?.g, per[sid]?.t, s, { junior, scaleMax });
  const sugShow = sug.auto ? displayGrade(sug.auto, cls, numeric) : '';
  const tip = sug.avg !== null
    ? `${sug.byThematic ? `Середнє ${sug.count} тематичних` : `Середньозважений ${sug.count} поточних`}: ${sug.avg.toFixed(2)} → пропонується ${sugShow}`
    : 'Оцінок за семестр немає';
  const act = canEdit ? ` role="button" tabindex="0" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();this.click()}" onclick="openSemesterCell(${si},'${escJs(sid)}','${escJs(nm)}')"` : '';
  if(rec && rec.value){
    const v = displayGrade(rec.value, cls, numeric);
    const gc = numeric ? 'g-scale' : gradeClass6(rec.value);
    return `<span class="g-cell g-sem ${gc}"${act} aria-label="Семестрова ${escHtml(nm)}: ${escHtml(v)}" data-tip="${escHtml(tip)}"><span class="g-val">${escHtml(v)}</span></span>`;
  }
  if(canEdit) return `<span class="g-cell g-empty g-sem-empty"${act} aria-label="Поставити семестрову ${escHtml(nm)}" data-tip="${escHtml(tip)}">${sugShow ? `<span class="sem-sug">${escHtml(sugShow)}?</span>` : '+'}</span>`;
  return `<span class="sem-none" data-tip="${escHtml(tip)}">—</span>`;
}

function paint(){
  const { table, sems, students } = ctx;
  table.querySelectorAll('.sem-col').forEach(x => x.remove());
  const headRow = table.querySelector('thead tr.jt-month-row');
  const avgTh = headRow && headRow.querySelector('th.avg-col');
  sems.forEach((s, si) => {
    const th = document.createElement('th');
    th.className = 'sem-col sem-th'; th.rowSpan = 2;
    th.title = `${s.name}: ${s.startDate.split('-').reverse().join('.')} – ${s.endDate.split('-').reverse().join('.')}`;
    th.innerHTML = `🎓<br>${escHtml(s.name)}`;
    if(headRow) headRow.insertBefore(th, avgTh || null);
  });
  const byId = {}; students.forEach(st => byId[st.sid] = st.nm);
  table.querySelectorAll('tbody tr[data-sid]').forEach(tr => {
    const sid = tr.dataset.sid, avgTd = tr.querySelector('td.avg-col');
    sems.forEach((s, si) => {
      const td = document.createElement('td');
      td.className = 'sem-col'; td.dataset.si = String(si);
      td.innerHTML = cellHtml(si, sid, byId[sid] || sid);
      tr.insertBefore(td, avgTd || null);
    });
  });
  if(ctx.refit) ctx.refit();
}

// ── Віконце однієї клітинки ─────────────────────────────────────
window.openSemesterCell = function(si, sid, nm){
  if(!ctx || !ctx.canEdit) return;
  const { cls, subj, sems, saved, per, junior, numeric, scaleMax } = ctx;
  const s = sems[si], rec = saved[si][sid] || null;
  const sug = semesterSuggest(per[sid]?.g, per[sid]?.t, s, { junior, scaleMax });
  const sugShow = sug.auto ? displayGrade(sug.auto, cls, numeric) : '';
  const cur = rec && rec.value ? String(rec.value) : '';
  document.querySelectorAll('.semc-ov').forEach(x => x.remove());
  const ov = document.createElement('div');
  ov.className = 'modal-overlay semc-ov'; ov.style.display = 'flex'; ov.style.zIndex = '1040';
  const how = sug.avg === null ? 'Оцінок за семестр немає — оцінку ставите самостійно.'
    : `${sug.byThematic ? `📘 Середнє арифметичне ${sug.count} тематичних` : `Тематичних немає — середньозважений ${sug.count} поточних`}: <b>${sug.avg.toFixed(2)}</b>`
      + (sugShow ? ` → пропонується <button type="button" class="semc-sug" data-v="${escHtml(junior ? sugShow : sug.auto)}">${escHtml(sugShow)}</button>` : '');
  const input = junior
    ? `<div class="semc-levels">${SEM_LEVELS.map(l => `<button type="button" class="semc-lv${cur === l.v ? ' on' : ''}" data-v="${l.v}"><b>${l.v}</b><small>${l.label}</small></button>`).join('')}</div>`
    : `<input type="text" inputmode="numeric" class="semc-in" maxlength="${String(scaleMax).length}" value="${escHtml(cur)}" placeholder="1–${scaleMax}" aria-label="Семестрова оцінка">`;
  ov.innerHTML = `<div class="modal-content semc" role="dialog" aria-modal="true" aria-label="Семестрова оцінка">
    <div class="xo-h"><h3>🎓 ${escHtml(s.name)}</h3><button type="button" class="xo-x" aria-label="Закрити">✕</button></div>
    <p class="semc-who"><b>${escHtml(nm)}</b> · ${escHtml(subj)}</p>
    <p class="semc-how">${how}</p>
    ${input}
    ${rec && rec.auto && String(rec.auto) !== String(rec.value) ? `<p class="semc-note">✎ Змінено вручну (система пропонувала ${escHtml(displayGrade(rec.auto, cls, numeric))})</p>` : ''}
    <div class="semc-acts">
      ${cur ? '<button type="button" class="semc-del">Прибрати</button>' : ''}
      <button type="button" class="semc-save">💾 Зберегти</button>
    </div></div>`;
  document.body.appendChild(ov);
  const box = ov.querySelector('.semc');
  let pick = cur, saving = false;
  const close = () => { if(!saving){ ov.remove(); document.removeEventListener('keydown', onEsc); } };
  const onEsc = e => { if(e.key === 'Escape') close(); };
  document.addEventListener('keydown', onEsc);
  ov.addEventListener('click', e => { if(e.target === ov) close(); });
  box.querySelector('.xo-x').onclick = close;
  box.querySelectorAll('.semc-lv').forEach(b => b.onclick = () => {
    pick = b.dataset.v; box.querySelectorAll('.semc-lv').forEach(x => x.classList.toggle('on', x === b)); });
  const sb = box.querySelector('.semc-sug');
  if(sb) sb.onclick = () => {
    if(junior){ pick = sb.dataset.v; box.querySelectorAll('.semc-lv').forEach(x => x.classList.toggle('on', x.dataset.v === pick)); }
    else box.querySelector('.semc-in').value = sb.dataset.v;
  };
  const inp = box.querySelector('.semc-in');
  if(inp){ inp.focus(); inp.addEventListener('keydown', e => { if(e.key === 'Enter') save(); }); }
  const save = async (remove) => {
    if(saving) return;   // Enter і клік одночасно — лише один запис
    const v = remove ? '' : (junior ? pick : String(inp.value || '').trim());
    if(!remove && !v) return showToast(junior ? '⚠️ Оберіть рівень' : '⚠️ Введіть оцінку');
    if(!semesterValueOk(v, junior, scaleMax))
      return alert(junior ? 'Оберіть рівень: П, С, Д або В.' : `Оцінка «${v}» некоректна. Допустимі значення — від 1 до ${scaleMax}.`);
    const auto = junior ? sugShow : sug.auto;
    const rec2 = v ? { value: v, auto: auto || '', by: currentUserData?.email || '', ts: Date.now() } : null;
    saving = true;
    box.querySelectorAll('button').forEach(b => b.disabled = true);
    try{
      await update(ref(db), {
        [`semester_grades/${cls}/${s.id}/${subj}/${sid}`]: rec2,
        [`student_semester/${cls}/${sid}/${s.id}/${subj}`]: rec2 ? { value: v } : null
      });
      logAction('semester_grade', { cls, subject: subj,
        value: `${s.name}: ${nm} — ${v ? displayGrade(v, cls, numeric) : 'прибрано'}` + (v && auto && auto !== v ? ` (пропонувалось ${displayGrade(auto, cls, numeric)})` : '') });
      if(rec2) saved[si][sid] = rec2; else delete saved[si][sid];
      // Пуш родині — лише коли оцінку поставили або змінили (не «прибрано»
      // і не повторне збереження того самого). Тихий: оцінка вже збережена.
      if(v && v !== cur && typeof window.notifyEvent === 'function')
        window.notifyEvent('semester', { class: cls, studentName: nm, subject: subj, value: `${displayGrade(v, cls, numeric)} · ${s.name}` });
      showToast(v ? '✅ Семестрову збережено' : '🗑 Семестрову прибрано');
      saving = false; close();
      const td = ctx.table.querySelector(`tbody tr[data-sid="${CSS.escape(sid)}"] td.sem-col[data-si="${si}"]`);
      if(td) td.innerHTML = cellHtml(si, sid, nm);
    }catch(e){
      saving = false;
      alert('Не вдалося зберегти: ' + (e.message || e));
      box.querySelectorAll('button').forEach(b => b.disabled = false);
    }
  };
  box.querySelector('.semc-save').onclick = () => save(false);
  const del = box.querySelector('.semc-del');
  if(del) del.onclick = () => { if(confirm(`Прибрати семестрову «${displayGrade(cur, cls, numeric)}» у ${nm}?`)) save(true); };
};

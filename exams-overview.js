// ═══════════════════════════════════════════════════════════════
// exams-overview.js — 📅 КОНТРОЛЬНІ ПО ВСІХ КЛАСАХ (для директора)
//
// Учитель бачить календар контрольних лише свого обраного класу. Директору
// треба навпаки — усю школу одразу: що й коли пишуть класи, чи не зібрались
// дві контрольні в один день, у кого тиждень перевантажений.
//
// Дані ті самі, що в календарі вчителя:
//   exams/{клас}/{РРРР-ММ}/{дата}/{предмет} = uid учителя, який вніс
// Тут лише читаємо — вносять і прибирають контрольні вчителі.
// ═══════════════════════════════════════════════════════════════
import { ref, get } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-database.js";
import { db, escHtml, localDateString } from './common.js';

const DOW = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const MON_G = ['січня','лютого','березня','квітня','травня','червня','липня','серпня','вересня','жовтня','листопада','грудня'];
const MON = ['Січень','Лютий','Березень','Квітень','Травень','Червень','Липень','Серпень','Вересень','Жовтень','Листопад','Грудень'];
const clsNum = c => Number(String(c).replace('class_', '')) || 0;
const dObj = ds => { const [y, m, d] = ds.split('-').map(Number); return new Date(y, m - 1, d); };
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function mondayOfIso(ds){ const d = dObj(ds); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return iso(d); }

// Чиста функція (tests-exams-overview.mjs):
// exams → [{date, items:[{cls, subj, uid, who}]}] за місяць, відсортовано;
// byClass — скільки контрольних у класу; flags — «2 в один день» і «3+ за тиждень»
export function examsOfMonth(exams, ym, names = {}, onlyCls = ''){
  const days = {};
  for(const [cls, byYm] of Object.entries(exams || {})){
    if(onlyCls && cls !== onlyCls) continue;
    for(const [date, subj] of Object.entries((byYm || {})[ym] || {})){
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      for(const [s, uid] of Object.entries(subj || {}))
        (days[date] = days[date] || []).push({ cls, subj: s, uid: String(uid || ''), who: names[uid] || '' });
    }
  }
  const list = Object.keys(days).sort().map(date => ({ date,
    items: days[date].sort((a, b) => clsNum(a.cls) - clsNum(b.cls) || a.subj.localeCompare(b.subj, 'uk')) }));
  const byClass = {}, perDay = {}, perWeek = {};
  for(const d of list) for(const it of d.items){
    byClass[it.cls] = (byClass[it.cls] || 0) + 1;
    const k1 = `${it.cls}|${d.date}`, k2 = `${it.cls}|${mondayOfIso(d.date)}`;
    perDay[k1] = (perDay[k1] || 0) + 1; perWeek[k2] = (perWeek[k2] || 0) + 1;
  }
  for(const d of list) for(const it of d.items){
    it.sameDay = perDay[`${it.cls}|${d.date}`] >= 2;
    it.heavyWeek = perWeek[`${it.cls}|${mondayOfIso(d.date)}`] >= 3;
  }
  const total = list.reduce((s, d) => s + d.items.length, 0);
  return { list, byClass, total };
}

let st = null;
function ymShift(ym, k){ const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }
window.openExamsOverview = async function(){
  document.querySelectorAll('.xo-ov').forEach(x => x.remove());
  const ov = document.createElement('div');
  ov.className = 'modal-overlay xo-ov'; ov.style.display = 'flex'; ov.style.zIndex = '1030';
  ov.innerHTML = '<div class="modal-content xo" role="dialog" aria-modal="true" aria-label="Контрольні по класах"><p class="empty-msg is-loading">Завантаження...</p></div>';
  document.body.appendChild(ov);
  st = { ov, box: ov.querySelector('.xo'), ym: localDateString.slice(0, 7), cls: '', exams: null, names: {} };
  const close = () => { ov.remove(); st = null; };
  ov.addEventListener('click', e => {
    if(e.target === ov || e.target.closest('[data-xo="close"]')) return close();
    const b = e.target.closest('[data-xo]'); if(!b || !st) return;
    if(b.dataset.xo === 'm'){ st.ym = ymShift(st.ym, Number(b.dataset.v)); paint(); }
    if(b.dataset.xo === 'c'){ st.cls = st.cls === b.dataset.v ? '' : b.dataset.v; paint(); }
  });
  ov.addEventListener('change', e => { if(e.target.matches('[data-xo="cls"]') && st){ st.cls = e.target.value; paint(); } });
  ov.addEventListener('keydown', e => { if(e.key === 'Escape') close(); });
  try{
    const [ex, users] = await Promise.all([
      get(ref(db, 'exams')).then(s => s.exists() ? s.val() : {}),
      get(ref(db, 'users')).then(s => s.exists() ? s.val() : {}).catch(() => ({}))
    ]);
    if(!st) return;
    st.exams = ex;
    st.names = Object.fromEntries(Object.entries(users || {}).map(([uid, u]) => [uid, [u && u.firstName, u && u.lastName].filter(Boolean).join(' ').trim() || (u && u.email) || '']));
    paint();
  }catch(e){ if(st) st.box.innerHTML = `<p class="empty-msg">Не вдалося завантажити: ${escHtml(e.message || e)}</p><button type="button" class="ui-btn ui-btn-2" data-xo="close">Закрити</button>`; }
};
function paint(){
  const s = st; if(!s || !s.exams) return;
  const all = examsOfMonth(s.exams, s.ym, s.names);
  const r = s.cls ? examsOfMonth(s.exams, s.ym, s.names, s.cls) : all;
  const [y, m] = s.ym.split('-').map(Number);
  const classes = Array.from({ length: 11 }, (_, i) => `class_${i + 1}`);
  // Скільки разів у класу дві контрольні в один день
  const warnN = new Set(r.list.flatMap(d => d.items.filter(i => i.sameDay).map(i => i.cls + d.date))).size;
  // Групуємо дні за тижнями
  const weeks = [];
  for(const d of r.list){ const mon = mondayOfIso(d.date); if(!weeks.length || weeks[weeks.length - 1].mon !== mon) weeks.push({ mon, days: [] }); weeks[weeks.length - 1].days.push(d); }
  const wLabel = mon => { const a = dObj(mon), b = dObj(mon); b.setDate(b.getDate() + 4);
    return a.getMonth() === b.getMonth() ? `${a.getDate()}–${b.getDate()} ${MON_G[a.getMonth()]}` : `${a.getDate()} ${MON_G[a.getMonth()]} – ${b.getDate()} ${MON_G[b.getMonth()]}`; };
  s.box.innerHTML = `<div class="xo-h"><h3>📅 Контрольні по класах</h3><button type="button" class="xo-x" data-xo="close" aria-label="Закрити">✕</button></div>
    <div class="xo-bar">
      <div class="xo-mon"><button type="button" data-xo="m" data-v="-1" aria-label="Попередній місяць">‹</button><b>${MON[m - 1]} ${y}</b><button type="button" data-xo="m" data-v="1" aria-label="Наступний місяць">›</button></div>
      <select data-xo="cls" aria-label="Клас"><option value="">Усі класи</option>${classes.map(c => `<option value="${c}"${c === s.cls ? ' selected' : ''}>${clsNum(c)} клас</option>`).join('')}</select>
    </div>
    <div class="xo-chips" role="group" aria-label="Скільки контрольних у класів">${classes.filter(c => all.byClass[c]).map(c => `<button type="button" class="xo-chip${c === s.cls ? ' on' : ''}" data-xo="c" data-v="${c}" aria-pressed="${c === s.cls}">${clsNum(c)} кл <b>${all.byClass[c]}</b></button>`).join('') || '<span class="xo-none">У жодного класу контрольних цього місяця немає.</span>'}</div>
    <p class="xo-sum">Усього: <b>${r.total}</b>${warnN ? ` · <span class="xo-w">⚠️ дві в один день: ${warnN}</span>` : ''}</p>
    ${weeks.length ? weeks.map(w => `<section class="xo-week"><h4>Тиждень ${escHtml(wLabel(w.mon))}</h4>
      ${w.days.map(d => { const dd = dObj(d.date); return `<div class="xo-day${d.date === localDateString ? ' today' : ''}"><div class="xo-dl"><b>${DOW[dd.getDay()]}</b><span>${String(dd.getDate()).padStart(2, '0')}.${String(dd.getMonth() + 1).padStart(2, '0')}</span></div>
        <ul>${d.items.map(it => `<li class="${it.sameDay ? 'warn' : ''}"><span class="xo-cls">${clsNum(it.cls)} кл</span><b data-no-i18n>${escHtml(it.subj)}</b>${it.who ? `<small data-no-i18n>${escHtml(it.who)}</small>` : ''}${it.sameDay ? '<i title="Дві контрольні в цього класу в один день">2 в день</i>' : it.heavyWeek ? '<i class="soft" title="3 і більше контрольних у класу за тиждень">3+ за тиждень</i>' : ''}</li>`).join('')}</ul></div>`; }).join('')}</section>`).join('')
      : `<p class="empty-msg">${s.cls ? `У ${clsNum(s.cls)} класу` : 'У жодного класу'} контрольних на ${MON[m - 1].toLowerCase()} не внесено.</p>`}
    <p class="xo-note">Контрольні вносять учителі в календарі свого класу (кабінет учителя → «📅 Контрольні»). Тут — лише перегляд.</p>`;
}

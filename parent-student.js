// ═══════════════════════════════════════════════════════════════
// parent-student.js — parent-screen and student-screen: dynamic
// "today's schedule" widget, payments mockup, attendance submit,
// grade reactions, and retake-request submission (the review side
// lives in teacher.js).
// ═══════════════════════════════════════════════════════════════
import { ref, set, get, child, remove, update } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-database.js";
import { db, getActiveClass, currentUserData, getClassNum, LEVEL_MAX_CLASS, STICKER_GOAL, stickerGoal, ribbonState, ribbonsHtml, getWeekDates, displayGrade, gradeClass6, showToast, renderHwItem, renderHwList, dayKeys, dayNamesUA, isBreakItem, parseTimeRange, fmtTimeRange, localDateString, formatAttendanceSlotLabel, renderGradeFormulaInfo, escJs, escHtml, safeUrl, renderBirthdays, stuName, stuId, auth, normalizeChildren, gradesFromMirror, mondayOf, altChoiceFor, resolveAlt, classHourItem, insertAtTime, minsOf, subjKey, planKeyWith, notifyEvent, getStudentDir, resolveStudentKey } from './common.js';
import { ACTIVE_YEAR } from './director.js';
import { offDaysMap, addDays, offTitle, ddmm } from './offdays.js';
import { pickedDate, setPickedDate, onDatePick, mountDatePicks } from './date-pick.js';
export { offDaysMap, addDays, offTitle };
import { renderParentMenu } from './kitchen.js';
import { renderNewsFeed } from './news.js';

// parentLessonInterval is reassigned only here and read/cleared from
// common.js's logoutUser — plain export/import.
export let parentLessonInterval=null;
export function stickerEntries(data){
  const rows=Object.entries(data||{}).map(([key,value])=>{
    const modern=value&&typeof value==='object';
    return {date:modern&&value.date?String(value.date):String(key).slice(0,10),subject:modern&&value.subject?String(value.subject):String(key).split('_').slice(1).join('_'),reason:modern?String(value.reason||''):'',batch:modern&&value.batch?String(value.batch):'',count:1};
  }).filter(x=>x.subject);
  // Учитель видає наліпки пачкою — «за тиждень назбиралося чотири». У базі
  // це чотири окремі записи (так їх рахує і стрічка до призу, і «Пушики»),
  // але в історії чотири однакові рядки виглядали б як помилка й витіснили
  // б усе інше: показуємо їх одним рядком із ×4.
  //
  // Групуємо ЛИШЕ за явною міткою пачки. Збігом дати й предмета звʼязувати
  // не можна: дві наліпки, видані в різні моменти за різне, — це справді
  // дві події, і дитина памʼятає обидві.
  const merged=[],byBatch={};
  for(const r of rows){
    if(r.batch&&byBatch[r.batch]){byBatch[r.batch].count++;continue;}
    if(r.batch)byBatch[r.batch]=r;
    merged.push(r);
  }
  return merged.sort((a,b)=>b.date.localeCompare(a.date)).slice(0,5);
}
// Стрічка наліпок у кабінеті родини й учня: зібрані стрічки значками,
// смужка — лише поточна, і святкуємо НОВУ стрічку один раз (на цьому
// пристрої), а не щоразу при відкритті кабінету, як було з «Ура!».
export function paintRibbon(prefix, cls, who, cnt, goal){
  const st = ribbonState(cnt, goal);
  const rb = document.getElementById(`${prefix}-ribbons`);
  if(rb){
    rb.hidden = !st.ribbons;
    rb.innerHTML = st.ribbons ? `${ribbonsHtml(st.ribbons)} <span class="rb-cap">Зібрано стрічок: ${st.ribbons}</span>` : '';
  }
  const progEl = document.getElementById(`${prefix}-ribbon-progress`);
  if(progEl) progEl.style.width = st.pct + '%';
  const countEl = document.getElementById(`${prefix}-ribbon-count`);
  if(countEl) countEl.textContent = `${st.rem} / ${st.goal} до ${st.ribbons + 1}-ї стрічки`;
  const me = document.getElementById(`${prefix}-ribbon-msg`);
  const key = `push_rb_${cls}_${who}`;
  let seen = null;
  try{ const v = localStorage.getItem(key); seen = v === null ? null : parseInt(v, 10) || 0; }catch(e){}
  const fresh = st.ribbons > (seen || 0);
  if(me){
    me.textContent = fresh
      ? (st.ribbons === 1 ? '🎉 Першу стрічку зібрано! Відлік почався заново.' : `🎉 Нова стрічка! Уже ${st.ribbons}. Відлік почався заново.`)
      : (st.ribbons && st.rem === 0 ? '🎗️ Стрічку зібрано — збираємо наступну!' : '');
  }
  if(fresh && typeof confetti === 'function') confetti({ particleCount: 150, spread: 80, origin: { y: 0.5 } });
  try{ localStorage.setItem(key, String(st.ribbons)); }catch(e){}
  return st;
}

export function renderStickerHistory(data){
  const rows=stickerEntries(data);if(!rows.length)return '';
  return `<div style="font-size:.76rem;color:var(--warn);"><b>Останні наліпки</b>${rows.map(x=>`<div style="padding:7px 0;border-bottom:1px solid var(--warn-line);"><span style="color:var(--warn);">${escHtml(x.date.split('-').reverse().join('.'))}</span> · <b>${escHtml(x.subject)}</b>${x.count>1?` <b>×${x.count}</b>`:''}${x.reason?`<br><span>${escHtml(x.reason)}</span>`:''}</div>`).join('')}</div>`;
}

const SELF_REPORT_SLOT='all';
// Checks today's attendance/{cls}/{date}/{student} slot-map for teacher-marked
// entries that the parent/student hasn't acknowledged (no "all" self-report
// and no self-report on that exact slotKey), and shows/hides a persistent
// alert banner (#p-teacher-att-alert / #s-teacher-att-alert).
async function checkTeacherAttendanceAlert(role='parent'){
  const prefix=role==='student'?'s':'p';
  // У розмітці цей блок називається ...-teacher-att-alert. Через
  // розбіжність банер «Вчитель відмітив відсутність» не показувався
  // жодного разу: getElementById повертав null, і функція виходила.
  const banner=document.getElementById(`${prefix}-teacher-att-alert`);
  if(!banner||!currentUserData)return;
  const date=famDate();
  const cls=getActiveClass();
  const snap=await get(child(ref(db),`attendance/${cls}/${date}/${currentUserData.studentId||currentUserData.studentName}`));
  if(!snap.exists()){banner.style.display='none';return;}
  const slots=snap.val();
  const selfSlotKeys=new Set(Object.entries(slots).filter(([,r])=>r&&(r.markedBy==='parent'||r.markedBy==='student')).map(([k])=>k));
  const hasSelfAll=selfSlotKeys.has(SELF_REPORT_SLOT);
  const uncovered=Object.entries(slots).filter(([k,r])=>r&&r.markedBy==='teacher'&&!hasSelfAll&&!selfSlotKeys.has(k));
  if(uncovered.length>0){
    const list=uncovered.map(([k,r])=>`${formatAttendanceSlotLabel(k,r.status)} — ${r.status==='absent'?'відсутність':'запізнення'}`).join(', ');
    banner.innerHTML=`🚨 <b>Вчитель відмітив:</b> ${list}. Якщо це помилка або вам відомі причини — повідомте вчителя.`;
    banner.style.display='block';
  } else banner.style.display='none';
}


// ══════════ ПОВІДОМЛЕННЯ РОДИНИ ПРО ВІДСУТНІСТЬ ══════════
//
// Батько натиснув «Відсутній» не на ту дитину, не той день або просто
// передумав — дитина все-таки пішла до школи. Досі зняти це було нічим:
// запис лежав у базі, кухня не рахувала обід, учитель бачив «не буде».
// Лишалося дзвонити до школи.
//
// СКАСУВАТИ МОЖНА ЛИШЕ СЬОГОДНІШНЄ і лише СВОЄ повідомлення. Вчорашній
// пропуск — це вже факт відвідуваності, і переписувати його родина не
// може; відмітку вчителя родина не чіпає взагалі. Обидва випадки
// прибирає класний керівник або директор, у них обмеження за днем немає.
export async function renderSelfAttStatus(role='parent'){
  const prefix=role==='student'?'s':'p';
  const el=document.getElementById(`${prefix}-att-status`);
  if(!el||!currentUserData)return;
  const cls=getActiveClass(), date=famDate();
  let rec=null;
  try{
    const dir=await getStudentDir(cls).catch(()=>null);
    const key=resolveStudentKey(dir,currentUserData.studentId,currentUserData.studentName).key
      ||currentUserData.studentId||currentUserData.studentName;
    const snap=await get(child(ref(db),`attendance/${cls}/${date}/${key}/${SELF_REPORT_SLOT}`));
    rec=snap.exists()?snap.val():null;
  }catch(e){ el.style.display='none'; return; }
  if(!rec||!rec.status){ el.style.display='none'; return; }
  const mine=rec.markedBy==='parent'||rec.markedBy==='student';
  const label=rec.status==='late'?'Запізнення':'Відсутність';
  // Скасувати можна сьогоднішнє й майбутнє, минуле — ні
  const today=date>=localDateString;
  el.style.display='block';
  el.innerHTML=`${mine?'✅ Ви повідомили':'🚨 Відмітила школа'}: ${escHtml(label)}`
    +(rec.reason?` (${escHtml(rec.reason)})`:'')
    +(mine&&today
      ? ` <button type="button" class="att-undo" onclick="cancelSelfAttendance('${escJs(role)}')">Скасувати</button>`
      : mine ? ` <span class="att-undo-note">Скасувати можна лише того самого дня — зверніться до класного керівника.</span>` : '');
}
window.renderSelfAttStatus=renderSelfAttStatus;

window.cancelSelfAttendance=async function(role='parent'){
  const cls=getActiveClass(), date=famDate();
  if(date<localDateString)
    return alert('Скасувати повідомлення можна лише того самого дня. Зверніться до класного керівника.');
  let key='', rec=null;
  try{
    const dir=await getStudentDir(cls).catch(()=>null);
    key=resolveStudentKey(dir,currentUserData.studentId,currentUserData.studentName).key
      ||currentUserData.studentId||currentUserData.studentName;
    // Перечитуємо ДО питання: за цей час відмітку могла поставити школа,
    // і стерти чужу відмітку родина не має права.
    const snap=await get(child(ref(db),`attendance/${cls}/${date}/${key}/${SELF_REPORT_SLOT}`));
    rec=snap.exists()?snap.val():null;
  }catch(e){
    return alert('Не вдалося прочитати відмітку: '+e.message+'\n\nСпробуйте ще раз або зателефонуйте до школи.');
  }
  if(!rec){ await renderSelfAttStatus(role); return; }
  if(!(rec.markedBy==='parent'||rec.markedBy==='student'))
    return alert('Цю відмітку поставила школа — скасувати її може класний керівник або директор.');
  // ОБІД САМ НЕ ПОВЕРНЕТЬСЯ. У кожного прийому їжі своя межа, після якої
  // кухня вже порахувала продукти (сталі *_CUTOFF_HOUR у kitchen.js —
  // годин тут не дублюємо, бо вони змінюються). Якщо родина передумала
  // пізніше, на екрані обід знову зʼявиться, а порції на кухні не буде —
  // і дитина прийде до школи голодною, бо всі вважали, що питання закрите.
  const note=(window.absenceClearedMealNote&&window.absenceClearedMealNote(date,rec.ts))||'';
  if(!confirm('Скасувати повідомлення про відсутність? Школа побачить, що дитина буде.'
      +(note?`\n\n${note}`:'')))return;
  try{
    await remove(ref(db,`attendance/${cls}/${date}/${key}/${SELF_REPORT_SLOT}`));
  }catch(e){
    return alert('Не вдалося скасувати: '+e.message+'\n\nСпробуйте ще раз або зателефонуйте до школи.');
  }
  await renderSelfAttStatus(role);
  checkTeacherAttendanceAlert(role);
  if(window.invalidateMealBalance) window.invalidateMealBalance();
  if(window.renderParentMenu) window.renderParentMenu();
  if(note) alert('Повідомлення скасовано.\n\n'+note);
  else showToast('✓ Повідомлення скасовано — харчування на сьогодні повернуто');
};

// ══════════ DYNAMIC SCHEDULE (PARENT/STUDENT) ══════════
// Розклад дня для кабінету родини.
//
// ЩО ЗМІНИЛОСЯ. Раніше звідси викидалося все, у назві чого є «перерва», —
// але обіди називаються «Обід 1-3 класи», тож вони проходили як звичайні
// уроки й отримували номер. На екрані було «4. Обід 1-3 класи» між
// математикою та англійською.
//
// Тепер перерви НЕ викидаються, а позначаються: показати їх треба, просто
// інакше — без номера й іншим кольором.
//
// _slot — номер слота в розкладі дня. Він потрібен для замін: директор
// зберігає заміну за індексом слота, а кабінет раніше шукав її за
// індексом у відфільтрованому списку. Через кожну перерву на початку дня
// значок «заміна» зʼїжджав на сусідній урок.
// dateStr потрібен лише урокам, що чергуються: вибір «що саме цього тижня»
// живе під понеділком того тижня. Без дати просто показуємо обидві назви.
function buildDynamicSchedule(schedule,dayName,isToday,dateStr){
  if(!schedule||!schedule[dayName])return null;
  const week = dateStr ? mondayOf(dateStr) : '';
  const out=[];
  (schedule[dayName]||[]).forEach((slot,slotIdx)=>{
    const items=Array.isArray(slot)?slot:(slot&&slot.subject?[slot]:[]);
    items.forEach(l=>{
      // УРОК БЕЗ ЧАСУ ПОКАЗУЄМО, А НЕ ВИКИДАЄМО.
      //
      // Раніше умова була `!l.time || !l.subject` — і урок, якому не
      // проставили час, зникав з кабінету цілком. Батько бачив або
      // порожньо, або чужий день, і жодного натяку, що урок узагалі є.
      //
      // Час береться з дзвінків класу за номером уроку. У старших класах
      // уроків більше, ніж рядків у розкладі дзвінків, — і саме останні
      // уроки дня лишалися без часу. Через це день «закінчувався»
      // раніше, ніж насправді (див. dayIsOver), і кабінет перемикався на
      // завтра, поки урок ще йшов.
      //
      // Тепер такий урок видно, він позначений «час не вказано» і не
      // бере участі в підрахунку поточного/минулого.
      if(!l||!l.subject)return;
      // Урок передаємо в altChoiceFor: вибір шукається за парою предметів,
      // і без самого уроку пару не дізнатися.
      const r = week ? resolveAlt(l, altChoiceFor(week, dayName, slotIdx, l)) : resolveAlt(l, '');
      // _noTime — саме «час не читається», а не «рядок порожній»: після
      // терпимого розбору порожнє і «14:00 приблизно» для нас однакові —
      // ні там, ні там немає меж уроку.
      out.push({ ...r, _slot:slotIdx, _break:isBreakItem(r),
                 _noTime: parseTimeRange(r.time).start == null });
    });
  });
  // ПАРАЛЕЛЬНІ ЗАНЯТТЯ (кілька записів в одній клітинці, напр. гурток для
  // одних і індивідуальне для інших) — у межах слота за часом початку,
  // інакше 14:50 стояло б над 14:30. Між слотами порядок не чіпаємо.
  const st = l => { const v = parseTimeRange(l.time).start; return v == null ? 1e9 : v; };
  out.sort((a, b) => a._slot - b._slot || st(a) - st(b));
  // Класна година живе окремо від розкладу — розклад цілком перезаписує
  // імпорт із Word, і дописана туди година зникла б мовчки. Тому підмішуємо
  // її аж тут, у готовий список для показу.
  //
  // ВАЖЛИВО: вставляємо ПІСЛЯ того, як проставлено _slot. Це індекс у
  // початковому масиві дня, за ним шукається заміна вчителя. Якби класна
  // година вставлялася раніше, вона зсунула б індекси — і значок «заміна»
  // поїхав би на сусідній урок. Рівно так колись і ламали перерви.
  return insertClassHour(out, dayName, window.classHour);
}

// Вставка в готовий список для показу. Правило місця спільне з друком —
// див. insertAtTime у common.js.
export function insertClassHour(list, dayName, hour){
  const item = (hour && hour.day === dayName) ? classHourItem(hour) : null;
  if(!item) return list;
  return insertAtTime(list, { ...item, _slot:null, _break:false }, l => l.time);
}

// Дата, що відстоїть від сьогодні на offset днів → 'YYYY-MM-DD'
function dateWithOffset(offset){
  const d = new Date(); d.setDate(d.getDate() + (offset||0));
  const p2 = n => String(n).padStart(2,'0');
  return `${d.getFullYear()}-${p2(d.getMonth()+1)}-${p2(d.getDate())}`;
}
// Скільки в дні справжніх уроків (без перерв)
function realLessons(list){ return (list||[]).filter(l=>!l._break).length; }
// Заміни на обрану дату: {індекс слота → дані}. Тримаємо окремо, щоб
// renderDynamicSchedule лишався синхронним — він викликається щохвилини
// з таймера, і читати базу звідти не можна.
// Дата екрана «Сьогодні» в родини (date-pick.js, сфера 'day').
// Змінили її — перемальовуємо лише свій дашборд.
function famDate(){ return pickedDate('day'); }
onDatePick('day', () => {
  if(!currentUserData) return;
  if(currentUserData.role==='student') loadStudentDashboard(); else loadParentDashboard();
});
let todaySubs={};
export async function loadTodaySubstitutions(cls,date){
  try{
    const snap=await get(child(ref(db),`substitutions/${date}/${cls}`));
    todaySubs=snap.exists()?snap.val():{};
  }catch(e){todaySubs={};}
}

// ── Теми уроків, які вже відбулися ──────────────────────────────
//
// НАВІЩО. Батьки бачили домашнє завдання, але не бачили, ЩО саме дитина
// проходила. «Що було в школі?» — «Не памʼятаю». Тему вчитель і так
// записує в журнал, і показати її родині нічого не коштує.
//
// ПОКАЗУЄМО ЛИШЕ ЗА УРОКИ, ЩО МИНУЛИ. Тема, яку вчитель вписав наперед, —
// це план, а не факт; показувати її як «вивчали» було б неправдою.
//
// ЧОМУ ЧИТАЄМО ВЕСЬ ВУЗОЛ КЛАСУ. Теми лежать як {предмет}/{дата}, тож
// дістати всі предмети за один день інакше не можна: Firebase не вміє
// шукати за внуком. Вузол невеликий — рядок теми на урок.
// Запис теми → рядок для показу.
//
// ФОРМА ЗАПИСУ МІНЯЛАСЯ ТРИЧІ: спершу просто рядок, потім один обʼєкт
// {topicId|customText}, тепер масив із двох тем. У базі лежать усі три —
// давні уроки ніхто не переписував. Читаємо всі, інакше в батьків
// частина тем буде порожня без жодної причини.
export function topicNames(rec, planForSubject){
  if(!rec) return '';
  let list = [];
  if(typeof rec === 'string') list = [{ customText: rec }];
  else if(Array.isArray(rec.topics)) list = rec.topics;
  else if(rec.topicId || rec.customText) list = [rec];
  const topics = (planForSubject && planForSubject.topics) || {};
  const named = list.map(e => {
    if(!e) return null;
    const text = e.customText ? String(e.customText).trim()
      : (topics[e.topicId] ? String(topics[e.topicId].title || '').trim() : '');
    return text ? { text, lesson: e.lesson ? String(e.lesson) : '' } : null;
  }).filter(Boolean);
  // Спарений урок (записи з номером уроку): одна тема на обох — показуємо
  // раз із позначкою, різні — з номерами уроків.
  if(named.some(n => n.lesson)){
    if(named.length === 2 && named[0].text === named[1].text) return `${named[0].text} (2 уроки)`;
    return named.map(n => n.lesson ? `урок ${n.lesson}: ${n.text}` : n.text).join(' · ');
  }
  return named.map(n => n.text).join(' · ');
}
let dayTopics = {};
export async function loadDayTopics(cls, date){
  dayTopics = {};
  if(!cls || !date) return;
  try{
    const [topSnap, planSnap, alSnap] = await Promise.all([
      get(child(ref(db), `lesson_topics/${cls}`)),
      get(child(ref(db), `curriculum_plans/${cls}`)).catch(()=>null),
      get(child(ref(db), `curriculum_aliases/${cls}`)).catch(()=>null)
    ]);
    if(!topSnap.exists()) return;
    const byKey = topSnap.val() || {};
    const plans = (planSnap && planSnap.exists()) ? planSnap.val() : {};
    const aliases = (alSnap && alSnap.exists()) ? (alSnap.val() || {}) : {};
    for(const sk in byKey){
      const rec = byKey[sk] && byKey[sk][date];
      if(!rec) continue;
      // Тема уроку записана під власною назвою предмета, а НАЗВА теми
      // лежить у плані — можливо, спільному. Було plans[sk] на обидва
      // випадки: щойно план ставав спільним, батько бачив урок без теми.
      //
      // sk тут уже очищений ключ, а не сира назва — але planKeyWith
      // спирається на subjKey, яка на очищеному нічого не змінює, тож
      // підстановка спрацьовує однаково.
      const names = topicNames(rec, plans[planKeyWith(aliases, sk)]);
      if(names) dayTopics[sk] = names;
    }
  }catch(e){ dayTopics = {}; }
}
// Ключ предмета в lesson_topics «безпечний»: крапки й слеші замінені
function topicFor(subjectName){
  const sk = subjKey(subjectName);
  return dayTopics[sk] || '';
}

// Список «що вивчали» за обрану дату.
//
// ЧОМУ ОКРЕМО ВІД РОЗКЛАДУ. Блок розкладу завжди показує сьогодні або
// завтра — він про «коли йти», а не про «що було». А дата згори керує
// оцінками й домашнім завданням, і саме там людина гортає минулі дні.
// Тому теми за обрану дату живуть поруч із домашнім завданням.
export function renderDayTopics(prefix, dateStr){
  const box = document.getElementById(`${prefix}-day-topics`);
  if(!box) return;
  const keys = Object.keys(dayTopics);
  if(!keys.length){ box.style.display = 'none'; box.innerHTML = ''; return; }
  // Показуємо назву предмета в тому вигляді, як її бачить сімʼя: у ключі
  // крапки замінені, і «Я і Україна_ 3 кл» виглядало б дивно. Беремо
  // назву з розкладу дня, а до ключа звертаємось лише як до ключа.
  const nice = {};
  Object.values(window.schedule || {}).forEach(day => {
    (Array.isArray(day) ? day : Object.values(day || {})).forEach(slot => {
      const items = Array.isArray(slot) ? slot : (slot && slot.subject ? [slot] : []);
      items.forEach(l => {
        const nm = typeof l?.subject === 'string' ? l.subject : (l?.subject?.ua || '');
        if(nm) nice[subjKey(nm)] = nm;
      });
    });
  });
  const d = String(dateStr || '').split('-').reverse().join('.');
  box.innerHTML = `<div class="tb-head">📘 Що вивчали ${escHtml(d)}</div>`
    + keys.sort((a,b)=>String(nice[a]||a).localeCompare(String(nice[b]||b),'uk'))
        .map(k => `<div class="topics-row">
          <span class="topics-subj">${escHtml(nice[k] || k)}</span>
          <span class="topics-what">${escHtml(dayTopics[k])}</span>
        </div>`).join('');
  box.style.display = 'block';
}
// ── Коли показувати завтрашній розклад ──
//
// ЩО БУЛО. Перемикання спрацьовувало лише за трьох умов одразу: сьогодні
// є уроки, у них проставлено час, і час останнього вже минув. Досить було
// одного уроку без часу в кінці дня — і портал до ночі показував уже
// відпрацьований день. А в суботу чи на канікулах він писав «вихідний» і
// не заглядав уперед зовсім.
//
// ЯК ТЕПЕР. День вважається завершеним, якщо минув час останнього уроку.
// Якщо часу немає в жодного уроку — покладатися нема на що, лишаємо
// сьогодні. Якщо уроків сьогодні немає взагалі — одразу шукаємо
// найближчий навчальний день.
// ДОПОВНЕНО. Мало перевірити час останнього уроку, У ЯКОГО він є: у
// старших класах уроків на день більше, ніж рядків у розкладі дзвінків,
// і без часу лишаються саме ОСТАННІ уроки. Виходило, що о 13:20
// закінчувався останній «відомий» урок — і кабінет оголошував день
// завершеним, хоча в класі ще два уроки попереду. Батько бачив завтрашній
// розклад і жодної смужки поточного уроку.
//
// Тепер: якщо після останнього уроку з часом стоїть хоч один справжній
// урок без часу — день не завершений. Коли він закінчиться, ми не знаємо,
// а вгадувати тут гірше, ніж зачекати до півночі.
// Час, яким у розкладі закінчується день, — для пояснення на екрані.
export function lastEndLabel(lessons){
  let last = 0;
  (lessons || []).forEach(l => {
    const { end } = parseTimeRange(l && l.time);
    if(end == null) return;
    last = Math.max(last, end);
  });
  return last ? `${String(Math.floor(last/60)).padStart(2,'0')}:${String(last%60).padStart(2,'0')}` : '—';
}

export function dayIsOver(lessons, currentMins){
  const list = lessons || [];
  let last = 0, lastIdx = -1;
  list.forEach((l, i) => {
    const { end } = parseTimeRange(l && l.time);
    if(end == null) return;
    if(end >= last){ last = end; lastIdx = i; }
  });
  if(!last) return false;          // часу не знаємо — не вгадуємо
  // Перерва без часу нічого не означає — рахуємо лише уроки.
  const tailUntimed = list.slice(lastIdx + 1)
    .some(l => l && !l._break && parseTimeRange(l.time).end == null);
  if(tailUntimed) return false;
  return currentMins >= last;
}

// Найближчий день з уроками, починаючи з fromDow (0 = неділя).
// hasLessons(dayName) → чи є в цей день уроки.
// Повертає {dayName, offset} або null, якщо тиждень порожній.
export function nextSchoolDay(dayKeysList, fromDow, hasLessons){
  for(let i = 0; i < 7; i++){
    const dow = (fromDow + i) % 7;
    const name = dayKeysList[dow];
    if(hasLessons(name)) return { dayName: name, offset: i };
  }
  return null;
}

// ── ВИХІДНІ ЗА КАЛЕНДАРЕМ ШКОЛИ ──────────────────────────────────
// Розклад знає лише дні тижня: у середу — п'ять уроків, і все. Свято чи
// канікули в календарі (директор → «Навчальний рік») він не бачив, тож у
// вівторок увечері перед святом писав «Розклад на завтра», а в саме свято —
// розклад, ніби день навчальний.
//
// Тут календар перетворюється на мапу {дата: {title, until}} для класу
// дитини (свята мають classes і тип календаря, як і в «Календарі»).
// Найближчий навчальний день ПІСЛЯ today: день тижня з уроками і не
// вихідний за календарем. → {dayName, offset (днів від сьогодні), date} | null
export function nextSchoolDate(today, hasLessons, off, maxDays = 60){
  for(let i = 1; i <= maxDays; i++){
    const date = addDays(today, i);
    const [y, m, d] = date.split('-').map(Number);
    const dayName = dayKeys[new Date(y, m - 1, d).getDay()];
    if(!(off && off[date]) && hasLessons(dayName)) return { dayName, offset: i, date };
  }
  return null;
}
// Що сказати людині над розкладом:
//   сьогодні вихідний → «Сьогодні вихідний — День незалежності»;
//   уроки скінчилися, а завтра не навчальний → «Завтра вихідний — …».
export function offNotice({ today, noToday, over, offToday, offTomorrow, next }){
  if(noToday){
    if(offToday) return `🎉 Сьогодні вихідний — ${offTitle(offToday, today)}`;
    return '🎉 Сьогодні вихідний';
  }
  if(over && next && next.offset > 1){
    const tomorrow = addDays(today, 1);
    return offTomorrow ? `🎉 Завтра вихідний — ${offTitle(offTomorrow, tomorrow)}` : '🎉 Завтра вихідний';
  }
  return '';
}
const OFF_TTL = 10 * 60 * 1000;
let offCache = { key: '', map: null, at: 0, loading: false };
function offDaysFor(cls, role){
  const calType = currentUserData?.isArtSchool ? 'art_school' : 'general';
  const key = `${ACTIVE_YEAR}|${cls}|${calType}`;
  const fresh = offCache.key === key && offCache.map && Date.now() - offCache.at < OFF_TTL;
  if(!fresh && !(offCache.loading && offCache.key === key)){
    offCache = { key, map: offCache.key === key ? offCache.map : null, at: 0, loading: true };
    Promise.all([
      get(ref(db, `academic_year/${ACTIVE_YEAR}/holidays`)),
      get(ref(db, `academic_year/${ACTIVE_YEAR}/breaks`))
    ]).then(([h, b]) => {
      if(offCache.key !== key) return;
      offCache = { key, map: offDaysMap(h.exists() ? h.val() : {}, b.exists() ? b.val() : {}, cls, calType), at: Date.now(), loading: false };
      try{ renderDynamicSchedule(role); }catch(e){}
    }).catch(() => { if(offCache.key === key){ offCache.loading = false; offCache.at = Date.now(); offCache.map = offCache.map || {}; } });
  }
  return offCache.map || {};
}

function renderDynamicSchedule(role='parent'){
  if(!window.schedule)return;
  const prefix = role==='student'?'s':'p';
  const now=new Date();const currentMins=now.getHours()*60+now.getMinutes();
  const todayDow=now.getDay();const todayDayName=dayKeys[todayDow];
  const tomorrowDate=new Date(now);tomorrowDate.setDate(tomorrowDate.getDate()+1);
  const tomorrowDow=tomorrowDate.getDay();const tomorrowDayName=dayKeys[tomorrowDow];
  const todayStr=dateWithOffset(0);
  const todayLessons=buildDynamicSchedule(window.schedule,todayDayName,true,todayStr)||[];
  const hasLessons=(dn)=>realLessons(buildDynamicSchedule(window.schedule,dn,false))>0;
  const off       = offDaysFor(getActiveClass(), role);
  const offToday  = off[todayStr] || null;
  // Свято чи канікули за календарем — сьогодні уроків немає, хоч би що
  // стояло в розкладі на цей день тижня
  const noToday   = !!offToday || realLessons(todayLessons)===0;
  const over      = !noToday && dayIsOver(todayLessons,currentMins);
  const todayDone = noToday || over;

  // Причина, чому показуємо не сьогодні, потрібна для підказки під
  // заголовком — див. нижче. Окремого дампу в консоль більше немає:
  // він додавався, щоб розібратися з розкладом старших класів, і своє
  // відпрацював.

  // Шукаємо з завтрашнього дня — сьогоднішній уже або порожній, або минув.
  // Вихідні за календарем школи пропускаємо (offset — днів від сьогодні).
  const nextDay = todayDone ? nextSchoolDate(todayStr, hasLessons, off) : null;
  const showTomorrow = !!nextDay;
  const targetDayName = showTomorrow ? nextDay.dayName : todayDayName;
  const label = !showTomorrow ? '📅 Розклад на сьогодні'
    : (nextDay.offset===1 ? `📅 Розклад на завтра (${dayNamesUA[targetDayName]||''})`
                          : `📅 Розклад на ${dayNamesUA[targetDayName]||'наступний день'}, ${ddmm(nextDay.date)}`);
  const notice = offNotice({ today: todayStr, noToday, over, offToday,
    offTomorrow: off[addDays(todayStr, 1)] || null, next: nextDay });
  // Коли показуємо не сьогодні — кажемо, чому. Батько, у якого дитина
  // зараз на уроці, має побачити не мовчазне «розклад на завтра», а
  // причину: тоді видно, що саме в школі заповнено не так.
  const lblEl=document.getElementById(`${prefix}-schedule-day-label`);
  if(lblEl){
    lblEl.textContent = label;
    const why = showTomorrow
      ? (noToday ? 'сьогодні уроків у розкладі немає'
                 : `сьогоднішні уроки в розкладі закінчилися о ${lastEndLabel(todayLessons)}`)
      : '';
    lblEl.title = why;
    const hintId = `${prefix}-schedule-why`;
    const hint = document.getElementById(hintId);
    if(hint) hint.remove();
    // «Сьогодні / завтра вихідний» — над розкладом наступного навчального дня
    const offEl = document.getElementById(`${prefix}-schedule-off`);
    if(offEl){ offEl.textContent = notice; offEl.hidden = !notice; }
  }
  const lessons=buildDynamicSchedule(window.schedule,targetDayName,!showTomorrow,
                                    showTomorrow?nextDay.date:todayStr)||[];
  // Заміни завантажені на дату, обрану на екрані «Сьогодні». На уроках
  // іншого дня (завтрашній список, або в полі обрано іншу дату) їх
  // показувати не можна — «заміна» потрапила б на чужий урок.
  const subsOk = !showTomorrow && famDate() === todayStr;
  // Блок «Зараз» нагорі вкладки «Сьогодні» (ui-today.js). Той самий
  // список уроків, що й нижче, — лише перерахований у прості числа.
  if(window.renderNowCard){
    try{
      const toItems=list=>{ const nn=weekRowNumbers(list||[]); return (list||[]).map((l,i)=>[l,i]).filter(([l])=>!l._break).map(([l,i])=>{
        const k=l._classHour?0:Number(nn[i]);
        const b=lessonBounds(l), sub=subsOk&&todaySubs[l._slot];
        return { subj: typeof l.subject==='string'?l.subject:(l.subject&&l.subject.ua)||'',
                 start:b.start, end:b.end, num:k, classHour:!!l._classHour,
                 sub: sub ? (sub.subName||'заміна') : '' };
      }).filter(x=>x.start!=null&&x.end!=null); };
      if(showTomorrow){
        const it=toItems(lessons);
        window.renderNowCard(prefix,[],currentMins,{ over:!noToday, note: notice.replace(/^🎉 /,''),
          nextDay:{ label: nextDay.offset===1?'Завтра':`${dayNamesUA[targetDayName]||'Наступний день'}, ${ddmm(nextDay.date)}`, first:it[0], count:it.length } });
      } else window.renderNowCard(prefix,toItems(todayLessons),currentMins);
    }catch(e){ console.warn('Блок «Зараз»:', e); }
  }
  const container=document.getElementById(`${prefix}-dynamic-schedule`);if(!container)return;
  if(realLessons(lessons)===0){
    // Три різні причини порожнього списку — і три різні відповіді.
    // Раніше «розкладу класу немає в базі» виглядало як «уроків цього
    // тижня більше немає»: батько другої дитини бачив бадьоре 🎉 і не
    // здогадувався, що школі просто не завели розклад його класу.
    const noSchedule = !window.schedule || !Object.keys(window.schedule).length;
    container.innerHTML = noSchedule
      ? '<div class="no-lessons-msg">📋 Розклад цього класу ще не заведено в порталі.'
        + '<br><span style="font-size:.78rem;opacity:.8;">Зверніться до класного керівника.</span></div>'
      : (todayDone
          ? '<div class="no-lessons-msg">🎉 Уроків цього тижня більше немає</div>'
          : '<div class="no-lessons-msg">🎉 Уроків немає — вихідний!</div>');
    return;
  }
  let html='';
  // Нумеруємо ЛИШЕ уроки (перерви й класна година — ні), паралельні
  // заняття однієї клітинки — одним номером. Правило спільне з тижнем.
  const nums = weekRowNumbers(lessons);
  lessons.forEach((l,i)=>{
    const sn=typeof l.subject==='string'?l.subject:(l.subject.ua||'');
    const [startStr,endStr]=fmtTimeRange(l.time).split(' – ');
    const b=lessonBounds(l);
    const live = !showTomorrow && b.start!=null && b.end!=null;
    const isCurrent = live && currentMins>=b.start && currentMins<b.end;
    const isPassed  = live && currentMins>=b.end;

    // ── Перерва або обід ──
    if(l._break){
      const left = isCurrent ? b.end-currentMins : 0;
      html += `<div class="lesson-break named${isCurrent?' now':''}${isPassed?' passed':''}">
        <span class="lb-label">${escHtml(sn)}</span>
        <span class="lb-time">${isCurrent?`ще ${left} хв`:escHtml(l.time||'')}</span>
      </div>`;
      return;
    }

    // ── Урок ──
    // Класна година не забирає номер: інакше наступний урок отримав би
    // чужий номер, і в щоденнику з розкладом на порталі вони б розійшлися.
    const num = nums[i];
    let countdown='', progress=0;
    if(isCurrent){
      countdown = `${b.end-currentMins} хв`;
      progress  = Math.round(((currentMins-b.start)/(b.end-b.start))*100);
    }
    // Заміну директор зберігає за номером слота в розкладі, а не за
    // порядком у списку — тому шукаємо саме за _slot.
    const sub=subsOk&&todaySubs[l._slot];
    // Гурток (type 'extra') — окремим кольором: індивідуальне заняття й
    // групове. Без extraData це гурток із каталогу — він груповий.
    const club = l.type==='extra' ? (l.extraData&&l.extraData.format==='individual' ? 'ind' : 'grp') : '';
    const clubBadge = club==='ind' ? ' <span class="club-badge ind">👤 індивідуальне</span>'
                    : club==='grp' ? ' <span class="club-badge grp">👥 гурток</span>' : '';
    html+=`<div class="lesson-row${isCurrent?' current':isPassed?' passed':''}${l._classHour?' class-hour':''}${club?' club-'+club:''}">
      <div class="lesson-num">${l._classHour?'🕘':num}</div>
      <div class="lesson-info">
        <div class="lesson-subj">${escHtml(sn)}${clubBadge}${sub?' <span class="sub-badge">заміна</span>':''}${l._altPending?' <span class="alt-badge pending">🔁 уточнюється</span>':(l._altOptions?' <span class="alt-badge">🔁 чергування</span>':'')}</div>
        <div class="lesson-time${l._noTime?' lesson-notime':''}">${l._noTime
            ? 'час не вказано'
            : escHtml(l.time)}${sub&&sub.subName?` · ${escHtml(sub.subName)}`:''}</div>
        ${l._altPending?`<div class="alt-hint">Учитель ще не позначив, що саме буде цього тижня</div>`:(l._altOther?`<div class="alt-hint">наступного разу: ${escHtml(l._altOther)}</div>`:'')}
        ${isPassed&&topicFor(sn)?`<div class="lesson-topic">📘 ${escHtml(topicFor(sn))}</div>`:''}
        ${isCurrent?`<div class="progress-thin"><div class="progress-thin-fill" style="width:${progress}%"></div></div>`:''}
      </div>
      ${isCurrent?`<div class="lesson-countdown">⏱ ${countdown}</div>`:''}
    </div>`;

    // Проміжок між уроками, не заповнений явною перервою. Якщо наступний
    // запис — перерва, вона вже все показала, другий рядок не потрібен.
    const nxt = lessons[i+1];
    if(nxt && !nxt._break){
      const br = breakAfter(lessons, i);
      if(br){
        const nowBreak = !showTomorrow && currentMins >= br.from && currentMins < br.to;
        html += `<div class="lesson-break${nowBreak?' now':''}">
          <span class="lb-label">${nowBreak?'Зараз перерва':'перерва'} ${br.mins} хв</span>
          <span class="lb-time">${nowBreak?`ще ${br.to-currentMins} хв`:`${hhmm(br.from)} – ${hhmm(br.to)}`}</span>
        </div>`;
      }
    }
  });
  container.innerHTML=html;
}
// ══════════ PAYMENTS MOCKUP ══════════
export function renderPaymentsMockup(){
  const el=document.getElementById('payments-section');
  if(!el)return;
  // ЧОМУ ТУТ НЕМАЄ СУМ. Раніше стояв макет із вигаданими цифрами: борг
  // 4150 грн, оплачені місяці, кнопки «оплатити». Виглядало як справжні
  // дані — батько міг повірити, що заборгував школі, або навпаки що вже
  // все сплатив. Розмити такі числа мало: розмите число все одно читається
  // як число, у нього просто вдивляються. Тому їх немає зовсім.
  el.innerHTML=`
  <div class="pay-soon">
    <div class="pay-soon-icon">💳</div>
    <div>
      <b>Розділ у розробці</b>
      <p>Оплата за навчання, харчування та додаткові послуги зʼявиться тут пізніше.
         Поки що все — як і раніше, через адміністрацію школи.</p>
      <p class="pay-soon-note">Коли розділ запрацює, ми повідомимо окремо.</p>
    </div>
  </div>`;
}

// ══════════ TEXTBOOKS (parent/student side) ══════════
export async function loadTextbooksForParent(role='parent'){
  const prefix = role==='student'?'s':'p';
  const cls=getActiveClass();const snap=await get(ref(db,`textbooks/${cls}`));
  const container=document.getElementById(`${prefix}-textbooks-list`);if(!container)return;
  container.innerHTML='';
  if(snap.exists()){const data=snap.val();let html='';for(let subj in data){for(let k in data[subj]){const tb=data[subj][k];html+=`<div class="textbook-item">📘 <b>${escHtml(subj)}:</b> <a href="${safeUrl(tb.url)}" target="_blank" rel="noopener noreferrer">${escHtml(tb.title||tb.url)}</a></div>`;}}container.innerHTML=html||'<p class="empty-msg">Підручників немає.</p>';}
  else container.innerHTML='<p class="empty-msg">Підручників немає.</p>';
}
// ══════════ CALENDAR (read-only): holidays / breaks / exams ══════════
// Reuses the .cal-grid/.cal-day CSS already used by teacher.js's exams
// calendar (renderExamsCalendar/manageDayExams — untouched). Three new
// highlight classes (has-exam-p/has-holiday-p/has-break-p, "-p" so they
// never collide with the teacher-side .has-1/.has-2) are added in the
// stylesheet; see the accompanying CSS block.
// currentUserData.isArtSchool doesn't exist in the schema yet — if it's
// ever added (e.g. at registration/linking time) this immediately starts
// filtering "art_school" holidays correctly; until then every family sees
// the "general" school calendar, per the task's explicit fallback.
// Дата → «РРРР-ММ-ДД» локальним часом. toISOString() тут не годиться:
// він переводить у UTC і на вечірніх годинах зсуває день назад.
const iso=(d)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
// «РРРР-ММ-ДД» → локальна північ. new Date('2026-12-23') дає північ UTC
// (01:00 у Варшаві), і порівняння з кінцем місяця (31.12 00:00) губило 31-ше.
const localDay=(str)=>{const [Y,M,D]=String(str).slice(0,10).split('-').map(Number);return new Date(Y,M-1,D);};
window.renderParentCalendar=async function(role='parent'){
  const prefix=role==='student'?'s':'p';
  const monthInput=document.getElementById(`${prefix}-cal-month-select`);
  if(!monthInput)return;
  if(!monthInput.value){const now=new Date();monthInput.value=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;}
  const ym=monthInput.value;const [y,m]=ym.split('-');
  const cls=getActiveClass();
  const grid=document.getElementById(`${prefix}-cal-grid`);
  if(!grid)return;
  grid.innerHTML='<p class="empty-msg is-loading">⏳ Завантаження...</p>';
  // Без перехоплення відмова лишала б вічне «Завантаження...» — людина
  // дивилася б на спінер і не знала, зламалося щось чи просто повільно.
  let examsSnap,holidaysSnap,breaksSnap,eventsSnap;
  try{
    [examsSnap,holidaysSnap,breaksSnap,eventsSnap]=await Promise.all([
      get(ref(db,`exams/${cls}/${ym}`)),
      get(ref(db,`academic_year/${ACTIVE_YEAR}/holidays`)),
      get(ref(db,`academic_year/${ACTIVE_YEAR}/breaks`)),
      // Культурно-виховні заходи (school-events.js). Окремий вузол: захід не
      // скасовує уроків. Відмова в читанні не має валити весь календар.
      get(ref(db,`academic_year/${ACTIVE_YEAR}/events`)).catch(()=>null)
    ]);
  }catch(e){
    grid.innerHTML=`<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити календар: ${escHtml(e.message||e.code||'відмова')}</p>`;
    return;
  }
  const examsData=examsSnap.exists()?examsSnap.val():{};
  const allHolidays=holidaysSnap.exists()?Object.values(holidaysSnap.val()):[];
  const allBreaks=breaksSnap.exists()?Object.values(breaksSnap.val()):[];
  const myCalendarType=currentUserData?.isArtSchool?'art_school':'general';
  const classMatches=cs=>cs==='all'||(Array.isArray(cs)&&cs.includes(cls));
  const holidaysInMonth={};
  allHolidays.forEach(h=>{if(h.date&&h.date.startsWith(ym)&&(!h.calendarType||h.calendarType===myCalendarType)&&classMatches(h.classes))(holidaysInMonth[h.date]=holidaysInMonth[h.date]||[]).push(h);});
  const eventsInMonth={};
  (eventsSnap&&eventsSnap.exists()?Object.values(eventsSnap.val()):[]).forEach(e=>{
    if(e&&e.date&&e.date.startsWith(ym)&&classMatches(e.classes))(eventsInMonth[e.date]=eventsInMonth[e.date]||[]).push(e);
  });
  const breaksInMonth={};
  const monthStart=new Date(y,parseInt(m)-1,1);const monthEnd=new Date(y,parseInt(m),0);
  const breakSpans=[];   // цілі періоди — для списку під календарем
  allBreaks.forEach(b=>{
    if(!b.startDate||!b.endDate||!classMatches(b.classes))return;
    const s=localDay(b.startDate)<monthStart?monthStart:localDay(b.startDate);
    const e=localDay(b.endDate)>monthEnd?monthEnd:localDay(b.endDate);
    if(s>e)return;
    breakSpans.push({ title:b.title||'Канікули', from:b.startDate, to:b.endDate, sort:iso(s) });
    for(let cur=new Date(s);cur<=e;cur.setDate(cur.getDate()+1)){
      const ds=iso(cur);
      (breaksInMonth[ds]=breaksInMonth[ds]||[]).push(b);
    }
  });
  const dim=new Date(y,parseInt(m),0).getDate();let fd=new Date(y,parseInt(m)-1,1).getDay();if(fd===0)fd=7;
  let h='<div class="cal-grid">';
  ['Пн','Вт','Ср','Чт','Пт','Сб','Нд'].forEach(d2=>h+=`<div class="cal-header">${d2}</div>`);
  for(let i=1;i<fd;i++)h+='<div></div>';
  for(let i=1;i<=dim;i++){
    const ds=`${y}-${m}-${String(i).padStart(2,'0')}`;
    const hasExam=!!(examsData[ds]&&Object.keys(examsData[ds]).length>0);
    const hasHoliday=!!holidaysInMonth[ds];
    const hasBreak=!!breaksInMonth[ds];
    const hasEvent=!!eventsInMonth[ds];
    const typesCount=[hasExam,hasHoliday,hasBreak,hasEvent].filter(Boolean).length;
    let cc='';
    if(typesCount>1)cc='has-multiple-p';
    else if(hasExam)cc='has-exam-p';
    else if(hasHoliday)cc='has-holiday-p';
    else if(hasBreak)cc='has-break-p';
    else if(hasEvent)cc='has-event-p';
    const dayEvents=[hasExam&&'контрольна',hasHoliday&&'свято',hasBreak&&'канікули',hasEvent&&'захід'].filter(Boolean).join(', ');
    const clickable=typesCount>0?` role="button" tabindex="0" aria-label="Події ${i}.${m}.${y}: ${dayEvents}" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();this.click()}" onclick="showParentCalDayDetails('${role}','${ds}')"`:'';
    h+=`<div class="cal-day ${cc}"${clickable}>${i}</div>`;
  }
  h+='</div>';

  // ЧОМУ СПИСОК, А НЕ ЛИШЕ ПІДСВІТКА. Розфарбовані клітинки кажуть «тут
  // щось є», але не кажуть що. Дізнатися можна було тільки натиснувши на
  // кожен день по черзі — а дані вже завантажені, ховати їх нема сенсу.
  const events=[];
  Object.keys(holidaysInMonth).forEach(ds=>{
    holidaysInMonth[ds].forEach(x=>events.push({
      kind:'holiday', sort:ds, when:humanDay(ds), title:x.title||'Свято'
    }));
  });
  Object.keys(eventsInMonth).forEach(ds=>{
    eventsInMonth[ds].forEach(x=>events.push({
      kind:'event', sort:ds+(x.time||''), when:humanDay(ds)+(x.time?' · '+x.time:''), title:'🎭 '+(x.title||'Захід')+(x.place?' — '+x.place:'')
    }));
  });
  breakSpans.forEach(b=>events.push({
    kind:'brk', sort:b.sort, when:`${humanDay(b.from)} – ${humanDay(b.to)}`, title:b.title
  }));
  Object.keys(examsData).forEach(ds=>{
    const subjects=Object.keys(examsData[ds]||{});
    if(subjects.length) events.push({
      kind:'exam', sort:ds, when:humanDay(ds), title:'Контрольна: '+subjects.join(', ')
    });
  });
  events.sort((a,b)=>a.sort.localeCompare(b.sort));

  h += events.length
    ? `<ul class="cal-list">${events.map(e=>`
        <li class="ev ${e.kind}">
          <span class="ev-when">${escHtml(e.when)}</span>
          <span class="ev-title">${escHtml(e.title)}</span>
        </li>`).join('')}</ul>`
    : '<p class="cal-none">Цього місяця подій немає.</p>';

  grid.innerHTML=h;
  document.getElementById(`${prefix}-cal-day-details`).style.display='none';
};
// «2026-12-23» → «23 груд.»
function humanDay(ds){
  const [,m,d]=String(ds||'').split('-');
  if(!m||!d)return ds||'';
  return `${parseInt(d)} ${MONTHS_SHORT_UA[parseInt(m)-1]||''}`.trim();
}
const MONTHS_SHORT_UA=['січ.','лют.','бер.','квіт.','трав.','черв.',
                       'лип.','серп.','вер.','жовт.','лист.','груд.'];
window.showParentCalDayDetails=async function(role,ds){
  const prefix=role==='student'?'s':'p';
  const dd=document.getElementById(`${prefix}-cal-day-details`);
  if(!dd)return;
  dd.style.display='block';dd.innerHTML='<p class="empty-msg is-loading">⏳ Завантаження...</p>';
  const cls=getActiveClass();const ym=ds.substring(0,7);
  const myCalendarType=currentUserData?.isArtSchool?'art_school':'general';
  const classMatches=cs=>cs==='all'||(Array.isArray(cs)&&cs.includes(cls));
  let examsSnap,holidaysSnap,breaksSnap,eventsSnap;
  try{
    [examsSnap,holidaysSnap,breaksSnap,eventsSnap]=await Promise.all([
      get(ref(db,`exams/${cls}/${ym}/${ds}`)),
      get(ref(db,`academic_year/${ACTIVE_YEAR}/holidays`)),
      get(ref(db,`academic_year/${ACTIVE_YEAR}/breaks`)),
      get(ref(db,`academic_year/${ACTIVE_YEAR}/events`)).catch(()=>null)
    ]);
  }catch(e){
    dd.innerHTML=`<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити подробиці: ${escHtml(e.message||e.code||'відмова')}</p>`;
    return;
  }
  let h=`<h4 style="margin-top:0;color:var(--brand-deep);border-bottom:1px dashed var(--brand-deep);padding-bottom:9px;">${ds.split('-').reverse().join('.')}</h4>`;
  let hasAny=false;
  if(examsSnap.exists()){
    hasAny=true;
    h+=`<p style="margin:8px 0;"><b style="color:var(--brand-deep);">📝 Контрольні:</b> ${escHtml(Object.keys(examsSnap.val()).join(', '))}</p>`;
  }
  if(holidaysSnap.exists()){
    const hs=Object.values(holidaysSnap.val()).filter(hd=>hd.date===ds&&(!hd.calendarType||hd.calendarType===myCalendarType)&&classMatches(hd.classes));
    if(hs.length>0){hasAny=true;h+=`<p style="margin:8px 0;"><b style="color:var(--ok);">🎉 Свято:</b> ${escHtml(hs.map(hd=>hd.title).join(', '))}</p>`;}
  }
  if(breaksSnap.exists()){
    const bs=Object.values(breaksSnap.val()).filter(b=>b.startDate<=ds&&b.endDate>=ds&&classMatches(b.classes));
    if(bs.length>0){hasAny=true;bs.forEach(b=>{h+=`<p style="margin:8px 0;"><b style="color:var(--brand-deep);">🏖️ Канікули:</b> ${escHtml(b.title)} (${escHtml(b.startDate.split('-').reverse().join('.'))} — ${escHtml(b.endDate.split('-').reverse().join('.'))})</p>`;});}
  }
  if(eventsSnap&&eventsSnap.exists()){
    const es=Object.values(eventsSnap.val()).filter(e=>e&&e.date===ds&&classMatches(e.classes)).sort((a,b)=>(a.time||'').localeCompare(b.time||''));
    es.forEach(e=>{hasAny=true;h+=`<p style="margin:8px 0;"><b style="color:var(--accent-ink);">🎭 Захід:</b> ${escHtml(e.title||'')}${e.time?` · ${escHtml(e.time)}`:''}${e.place?` · 📍 ${escHtml(e.place)}`:''}${e.note?`<br><span style="font-size:.85em;color:var(--ink-2);">${escHtml(e.note)}</span>`:''}</p>`;});
  }
  if(!hasAny)h+='<p class="empty-msg">Подій немає.</p>';
  dd.innerHTML=h;
};
// ══════════ BELL SCHEDULE (read-only, from Phase 2's bell_schedules) ══════════
window.loadParentBellSchedule=async function(role='parent'){
  const prefix=role==='student'?'s':'p';
  // Ідентифікатор мав бути ...-container. Через розбіжність у назві
  // getElementById повертав null, функція мовчки виходила — і в блоці
  // назавжди лишалося «Завантаження...», без жодного сліду в консолі.
  const container=document.getElementById(`${prefix}-bell-schedule-container`);
  if(!container){ console.warn('bell schedule: контейнера немає'); return; }
  const cls=getActiveClass();
  let snap;
  try{
    snap=await get(ref(db,`bell_schedules/${cls}`));
  }catch(e){
    container.innerHTML=`<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити розклад дзвінків: ${escHtml(e.message||e.code||'відмова')}</p>`;
    return;
  }
  if(!snap.exists()){container.innerHTML='<p class="empty-msg">Розклад дзвінків ще не задано.</p>';return;}
  const d=snap.val();
  const rows=Object.keys(d).sort((a,b)=>(parseInt(a)||0)-(parseInt(b)||0)).map(k=>d[k]);
  let h='<table style="width:100%;border-collapse:collapse;font-size:.85rem;">';
  rows.forEach(s=>{h+=`<tr><td style="padding:5px 8px;border-bottom:1px solid var(--line-soft);font-weight:700;color:var(--brand-deep);">${s.number}</td><td style="padding:5px 8px;border-bottom:1px solid var(--line-soft);">${s.start} — ${s.end}</td></tr>`;});
  h+='</table>';
  container.innerHTML=h;
};
// Ключ дитини в дзеркалі — той самий, яким пише вчитель
function mySid(){ return stuId(getActiveClass(),currentUserData?.studentName)
  || currentUserData?.studentId || currentUserData?.studentName || ''; }

// ══════════ RETAKE REQUEST (parent/student submit side) ══════════
async function sendRetakeRequest(cls,subj,date,student,grade){
  // ЛИШЕ СЕМЕСТРОВА (рішення школи, 31.10.2026): ключ sem_{семестр}.
  // Ліміт «10% оцінок предмета» прибрано — на кожну семестрову одна
  // заявка (правила бази приймають лише нову).
  if(!String(date).startsWith('sem_')) return showToast('ℹ️ Перездати можна лише семестрову оцінку.');
  try{
    await set(ref(db,`retake_requests/${cls}/${subj}/${date}/${student}`),{status:'pending',grade,requestDate:localDateString,ts:Date.now()});
  }catch(e){
    // Правила приймають лише нову заявку: на цю оцінку її вже подавали
    return showToast(/permission/i.test(e.message||'')?'ℹ️ Заявку на цю оцінку вже подано — рішення за вчителем':'❌ Не надіслано: '+(e.message||''));
  }
  showToast(`🔄 Запит на перездачу надіслано вчителю!`);
  // Кнопка біля оцінки → «⏳ Заявку подано»
  document.querySelectorAll('.rt-slot').forEach(el=>{ if(el.dataset.c===cls&&el.dataset.s===subj&&el.dataset.d===date&&el.dataset.w===student) el.innerHTML='<span class="rt-chip wait" title="Заявка чекає рішення вчителя">⏳ Заявку подано</span>'; });
  // Push учителю предмета. Лише адреса заявки — текст складає сервер із
  // бази (netlify/functions/notify.js → retakePlan). Не дійшов — заявка
  // однаково в кабінеті вчителя, тож родину не лякаємо.
  try{ notifyEvent('retake',{class:cls,subject:subj,date,who:student}).catch(()=>{}); }catch(e){}
}
window.sendRetakeRequest=sendRetakeRequest;
// ══════════ PARENT DASHBOARD ══════════
export function loadParentDashboard(){
  if(!currentUserData)return;mountDatePicks();const date=famDate();const cls=getActiveClass();
  // Басейн і автобус — ПЕРШИМ ділом і під власним try. Спершу цей виклик
  // стояв у кінці функції, і будь-яка помилка вище (розклад, наліпки,
  // підручники) забирала його з собою: блок просто не з'являвся, мовчки.
  // Питання до батьків не має залежати від того, чи завантажилися наліпки.
  try{ if(window.renderActivities) window.renderActivities('p-activities'); }
  catch(e){ console.error('Басейн/автобус:', e); }
  // Список причин будується тут, а не лише в onchange: інакше до першої
  // зміни типу в полі висів би єдиний варіант, зашитий у розмітці.
  fillAttReasons('p');
  // Dynamic schedule
  if(window.schedule){renderDynamicSchedule();if(parentLessonInterval)clearInterval(parentLessonInterval);parentLessonInterval=setInterval(renderDynamicSchedule,30000);}
  // Stickers
  (async () => {
    try {
      const sName = currentUserData?.studentName || '';
      let sId = currentUserData?.studentId || '';
      let resolvedSid = '';
      try {
        const dir = await getStudentDir(cls);
        resolvedSid = resolveStudentKey(dir, sId, sName).key || '';
      } catch(e) {}
      if (!sId && resolvedSid) sId = resolvedSid;
      const keysToTry = [...new Set([sId, resolvedSid, sName].filter(Boolean))];

      const [classStickersSnap, ...directSnaps] = await Promise.all([
        // Клас цілком родині закритий — лише гілки своєї дитини нижче
        Promise.resolve(null),
        ...keysToTry.map(k => get(child(ref(db), `stickers/${cls}/${k}`)).catch(() => null))
      ]);

      const goal = stickerGoal(cls);
      const data = {};
      directSnaps.forEach(snap => {
        if (snap && snap.exists()) {
          const val = snap.val();
          if (val && typeof val === 'object') Object.assign(data, val);
        }
      });
      if (classStickersSnap && classStickersSnap.exists()) {
        const classData = classStickersSnap.val() || {};
        keysToTry.forEach(k => {
          if (classData[k] && typeof classData[k] === 'object') {
            Object.assign(data, classData[k]);
          }
        });
      }

      const cnt = Object.keys(data).length;
      const history = document.getElementById('p-sticker-history');
      if (history) history.innerHTML = renderStickerHistory(data);
      paintRibbon('p', cls, sId || resolvedSid || sName, cnt, goal);
    } catch(e) {
      console.warn('loadParentStickers:', e.message);
      const countEl = document.getElementById('p-ribbon-count');
      if (countEl) countEl.innerText = "Помилка";
    }
  })();
  // Att status (self-report confirmation lives under the "all" slot)
  renderSelfAttStatus('parent');
  // Persistent alert if the teacher marked something the parent hasn't acknowledged
  checkTeacherAttendanceAlert('parent');
  // Calendar (holidays/breaks/exams) + bell schedule — Phase 3
  renderParentCalendar('parent');loadParentBellSchedule('parent');
  // HW
  // Блок «Задано на сьогодні» прибрано з цієї вкладки: його цілком
  // замінила вкладка «📚 ДЗ» — там і навігація по тижнях, і теми уроків,
  // і «Як допомогти» по кожному предмету окремо, а не одна кнопка на день.
  // Разом із розміткою прибрано й виклики, які її наповнювали:
  // renderHwList('p-daily-hw-list'), loadAiDayContext('p'), renderDayTopics('p').
  // Свіжі оголошення школи — навпаки, тепер найперші на екрані.
  if(window.renderFreshNews) window.renderFreshNews('p-fresh-news');
  // Плитки «що нового»: ДЗ дня, оцінки й коментарі за тиждень (ui-today.js)
  if(window.renderTodayTiles) window.renderTodayTiles('p',cls,mySid(),date);
  // Textbooks
  loadTextbooksForParent();
  renderBirthdays('p-birthdays',cls,currentUserData.studentName);
  // 🎂 Свято своєї дитини — картка нагорі й конфеті (ui-today.js)
  if(window.renderBirthdayHero) window.renderBirthdayHero('p');
  if(window.renderMonthEvents) window.renderMonthEvents('p-month-events',cls);
  if(window.renderWeekDigest) window.renderWeekDigest('p-week-digest');
  if(window.renderCatchUp) window.renderCatchUp('p-catchup');
  if(window.renderSchedChanges) window.renderSchedChanges('p-sched-changes');
  if(window.renderTalkParent) window.renderTalkParent('p-talk');
  renderFinalGrades('p-final-grades',cls,currentUserData.studentName);
  // Оцінки за тиждень і за предметом: одночасні виклики ділять один
  // запит, а при наступному відкритті вкладки перечитують зміни з бази.
  if(window.renderGradesWeek) window.renderGradesWeek();
  if(window.renderGradesSubject) window.renderGradesSubject();
  if(window.renderGradesJournal) window.renderGradesJournal();
  Promise.all([loadTodaySubstitutions(cls,date),loadDayTopics(cls,date)])
    .then(()=>{renderDynamicSchedule('parent');});
  renderConsents();
  // 🗓 Вільний час учителів для консультацій (consult.js)
  if(window.renderParentConsult) window.renderParentConsult();
  // 🔥 Серія виконаного ДЗ (streaks.js)
  if(window.renderStreaks) window.renderStreaks();
  renderNewsFeed('p-news-feed');
  // Ключ дитини НЕ передаємо: хай renderParentMenu візьме його через
  // mealKey(). Раніше тут стояло studentId||studentName — сирий запасний
  // варіант із профілю. Запис же йшов через mealKey(), який знаходить
  // справжній ідентифікатор у списку класу. Тож у батька, у профілі якого
  // ідентифікатора ще не було, показ читав дані під ІМʼЯМ, а збереження
  // писало під ідентифікатором. Мама відкривала — і бачила порожньо там,
  // де тато щойно обрав гарнір Б.
  renderParentMenu(cls,null,date);
  renderDashboardBehavior('p',cls,date);
}
// Оцінки й коментарі вже показує grades-view.js. Старі списки прибрані
// з HTML: спроба їх заповнити зривала завантаження кабінету родини.
async function renderDashboardBehavior(prefix,cls,date){
  const box=document.getElementById(`${prefix}-behavior-list`);
  if(!box)return;
  box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
  try{
    // Лише свої листки: поведінка всього класу родині закрита.
    // Тиждень може зачепити два місяці — місяць беремо з кожної дати.
    const keys=[...new Set([mySid(),currentUserData?.studentId,currentUserData?.studentName].filter(Boolean))];
    const data={};let ok=0,fail=null;
    await Promise.all(getWeekDates(date).flatMap(day=>keys.map(k=>
      get(child(ref(db),`behavior_grades/${cls}/${day.slice(0,7)}/${day}/${k}`))
        .then(sn=>{ok++;if(sn.exists()&&(data[day]||{})[k]===undefined)(data[day]||={})[k]=sn.val();}).catch(e=>{fail=e;}))));
    // Окремий ключ може не пройти правила (старе імʼя) — це не біда. Але
    // якщо не пройшло жодне читання, мовчати «оцінок немає» не можна.
    if(!ok&&fail)throw fail;
    let html='';
    for(const day of getWeekDates(date)){
      if(!data[day]||mineOf(data[day])===undefined)continue;
      const value=mineOf(data[day]);
      html+=`<div style="display:flex;align-items:center;gap:8px;padding:5px 0;border-bottom:1px dashed var(--line);font-size:.85rem;"><span style="color:var(--ink-3);flex:1;">${escHtml(day.split('-').slice(1).reverse().join('.'))}</span><span class="g-cell ${gradeClass6(value)}" style="padding:3px 8px;">${escHtml(displayGrade(String(value),cls))}</span></div>`;
    }
    box.innerHTML=html||'<p class="empty-msg" style="font-size:.82rem;">Оцінок поведінки немає.</p>';
  }catch(e){
    box.innerHTML=`<p class="empty-msg">Не вдалося завантажити оцінки поведінки: ${escHtml(e.message||'невідома помилка')}</p>`;
  }
}
// ══════════ ПІДСУМКОВІ ОЦІНКИ У БАТЬКІВ/УЧНЯ ══════════
// Показуємо лише виставлені вчителем підсумкові — жодних «попередніх»
// розрахунків: сім'я не має бачити прогноз, який учитель ще не підтвердив.
export async function renderFinalGrades(containerId,cls,studentName){
  const box=document.getElementById(containerId);
  if(!box)return;
  try{
    const dir0=await getStudentDir(cls).catch(()=>null);
    const sid0=resolveStudentKey(dir0,currentUserData?.studentId,studentName).key;
    // Підсумкові — з дзеркала своєї дитини (вузол класу родині закритий)
    const [semSnap,semAll,scaleSnap]=await Promise.all([
      get(child(ref(db),`academic_year/${ACTIVE_YEAR}/semesters`)),
      window.semesterGradesOf(cls,sid0,studentName),
      get(child(ref(db),`grade_scales/${cls}`)).catch(()=>null)
    ]);
    const dir=dir0;
    const gradesSnap={exists:()=>Object.keys(semAll||{}).length>0,val:()=>semAll};
    if(!gradesSnap.exists()){box.style.display='none';return;}
    const sems=semSnap.exists()?semSnap.val():{};
    const scales=getClassNum(cls)<=LEVEL_MAX_CLASS?{}:(scaleSnap?.exists()?scaleSnap.val():{});
    const sid=resolveStudentKey(dir,currentUserData?.studentId,studentName).key;
    const all=gradesSnap.val();
    let html='';
    for(const semId in all){
      const rows=[];
      for(const subj in all[semId]){
        const byStudent=all[semId][subj]||{};
        const rec=(sid&&byStudent[sid])||byStudent[studentName];
        if(rec&&rec.value)rows.push({subj,v:rec.value,key:(sid&&byStudent[sid])?sid:studentName});
      }
      if(rows.length===0)continue;
      rows.sort((a,b)=>a.subj.localeCompare(b.subj,'uk'));
      // ↻ Перездати — лише семестрову (рішення школи, 31.10.2026).
      // Заявка: retake_requests/{клас}/{предмет}/sem_{семестр}/{учень}
      html+=`<div class="fin-title">🎓 ${escHtml(sems[semId]?.name||semId)}</div>`+
        rows.map(r=>`<div class="fin-row">
          <span>${escHtml(r.subj)}</span>
          <span class="fin-grade"><span class="fin-c fin-v"><span class="g-cell ${scales[r.subj]?.max?'g-scale':gradeClass6(r.v)}" style="padding:3px 9px;">${escHtml(displayGrade(r.v,cls,!!scales[r.subj]?.max))}</span></span><span class="fin-c fin-act">${window.retakeSemBtn?window.retakeSemBtn(cls,r.subj,`sem_${semId}`,r.v,r.key):''}</span></span>
        </div>`).join('');
    }
    if(!html){box.style.display='none';return;}
    box.style.display='block';box.innerHTML=html
      +'<p class="rt-sem-note">ℹ️ Перездати можна лише семестрову оцінку. Учитель отримає вашу заявку й повідомить рішення та дату.</p>';
    window.hydrateRetakes?.(box);
  }catch(e){
    // Раніше тут писалося «згоди» (скопійовано з іншого блоку), а сам блок
    // лишався схованим — помилку ніхто не бачив.
    box.style.display='block';
    box.innerHTML='<p class="empty-msg">Не вдалося завантажити підсумкові оцінки.</p>';
  }
}
// Табель активної дитини (у батьків) або власний (в учня)
window.downloadMyReportCard=function(){
  if(!currentUserData?.class||!currentUserData?.studentName)
    return showToast('⚠️ Дитина не визначена');
  window.downloadReportCard(currentUserData.class,currentUserData.studentName);
};
// ══════════ ЗГОДИ БАТЬКІВ ══════════
// Показуємо лише ті запити, що стосуються класу дитини. Уже відповіді
// не ховаємо — батьки мають бачити, що саме вони підтвердили і коли.
export async function renderConsents(){
  const box=document.getElementById('p-consents');
  if(!box||currentUserData?.role!=='parent')return;
  // Ховаємо/показуємо весь блок разом із заголовком «Запити школи»: без
  // запитів на вкладці не має висіти порожній заголовок.
  const wrap=document.getElementById('p-consents-block');
  const show=v=>{ box.style.display=v; if(wrap) wrap.style.display=v; };
  const cls=currentUserData.class, sid=currentUserData.studentId||currentUserData.studentName;
  try{
    // Відповіді читаємо ЛИШЕ СВОЇ — по листку на запит. Раніше тут
    // читався весь consent_responses, а правила дають родині тільки
    // власний листок: читання падало, і блок запитів ховався в catch —
    // батьки не бачили жодного запиту школи.
    const cSnap=await get(child(ref(db),'consents'));
    if(!cSnap.exists()){show('none');return;}
    const all=cSnap.val();
    const mine=Object.keys(all).filter(id=>{
      const c=all[id];
      const list=Array.isArray(c.classes)?c.classes:[];
      return list.includes(cls);
    }).sort((a,b)=>(all[b].createdAt||0)-(all[a].createdAt||0));
    if(mine.length===0){show('none');return;}
    const resp={};
    await Promise.all(mine.map(id=>get(child(ref(db),`consent_responses/${id}/${cls}/${sid}`))
      .then(s=>{ if(s.exists()) resp[id]={[cls]:{[sid]:s.val()}}; }).catch(()=>{})));
    show('block');
    box.innerHTML=mine.map(id=>{
      const c=all[id];
      const my=resp[id]&&resp[id][cls]&&resp[id][cls][sid];
      const over=c.deadline&&c.deadline<localDateString;
      return `<div class="pc-card${my?' answered':''}">
        <div class="pc-title">${escHtml(c.title||'')}</div>
        ${c.text?`<div class="pc-text">${escHtml(c.text)}</div>`:''}
        ${c.deadline?`<div class="pc-deadline">Відповісти до ${escHtml(c.deadline.split('-').reverse().join('.'))}${over&&!my?' · термін минув':''}</div>`:''}
        ${my
          ? `<div class="pc-done">${my.answer==='yes'?'✓ Ви погодились':'✕ Ви відмовились'}
               <span class="pc-when">${new Date(my.ts).toLocaleDateString('uk-UA')}</span>
               <button class="pc-change" onclick="answerConsent('${escJs(id)}','${my.answer==='yes'?'no':'yes'}')">змінити</button>
             </div>`
          : `<div class="pc-btns">
               <button class="pc-yes" onclick="answerConsent('${escJs(id)}','yes')">✓ Погоджуюсь</button>
               <button class="pc-no" onclick="answerConsent('${escJs(id)}','no')">✕ Не погоджуюсь</button>
             </div>`}
      </div>`;
    }).join('');
  }catch(e){show('none');}
}
window.answerConsent=async function(id,answer){
  const cls=currentUserData?.class, sid=currentUserData?.studentId||currentUserData?.studentName;
  if(!cls||!sid)return;
  if(answer==='no'&&!confirm('Підтвердити відмову?'))return;
  try{
    await set(ref(db,`consent_responses/${id}/${cls}/${sid}`),
      {answer,by:currentUserData.email||'',ts:Date.now()});
    showToast(answer==='yes'?'✓ Згоду зафіксовано':'✕ Відмову зафіксовано');
    renderConsents();
  }catch(e){alert('Помилка: '+e.message);}
};
// Право батьків отримати всі дані про свою дитину (GDPR)
window.exportMyChildData=function(){
  if(!currentUserData?.class||!currentUserData?.studentName)
    return showToast('⚠️ Дитина не визначена');
  window.exportChildData(currentUserData.class,currentUserData.studentName);
};
// ══════════ AI У КАБІНЕТАХ БАТЬКІВ ТА УЧНЯ ══════════
// У сервіс іде ЛИШЕ предмет, тема уроку, текст ДЗ і номер класу — жодних
// імен, оцінок чи інших персональних даних.
// Кеш «предмет → {тема, ДЗ}» на обрану дату, щоб не читати базу двічі.
let aiDayContext={};
async function loadAiDayContext(prefix){
  const cls=getActiveClass();
  const date=famDate();
  const sel=document.getElementById(`${prefix}-help-subject`);
  if(!sel)return;
  aiDayContext={};
  const [hwSnap,topSnap]=await Promise.all([
    get(child(ref(db),`homeworks/${cls}/${date}`)),
    get(child(ref(db),`lesson_topics/${cls}`))
  ]);
  // Домашні завдання за цей день
  if(hwSnap.exists()){
    const d=hwSnap.val();
    for(const s in d){
      const v=d[s];
      aiDayContext[s]={homework:typeof v==='string'?v:(v.text||''),topic:''};
    }
  }
  // Теми уроків: ключ предмета в lesson_topics «безпечний» (крапки замінені),
  // тому зіставляємо за нормалізованою назвою.
  if(topSnap.exists()){
    const byKey=topSnap.val();
    for(const s in aiDayContext){
      const sk=subjKey(s);
      const rec=byKey[sk]&&byKey[sk][date];
      if(!rec)continue;
      let t='';
      if(typeof rec==='string')t=rec;
      else if(Array.isArray(rec.topics)&&rec.topics[0])t=rec.topics[0].customText||'';
      else t=rec.customText||'';
      if(t)aiDayContext[s].topic=t;
    }
  }
  const subjects=Object.keys(aiDayContext);
  sel.innerHTML=subjects.length
    ? subjects.map(s=>`<option value="${escHtml(s)}">${escHtml(s)}</option>`).join('')
    // Список будується з ДЗ (див. вище), а не з розкладу, тож «немає уроків»
    // тут було неправдою: уроки є, немає саме завдань. Учитель через це
    // шукав поламане розкладом, хоча ДЗ просто не збереглося.
    : '<option value="">На цей день учитель ще не вніс завдань</option>';
}
function aiOut(prefix,text,isErr){
  const msg=document.getElementById(`ai-${prefix}-msg`);
  if(msg){msg.textContent=text||'';msg.className='ai-hw-msg'+(isErr?' err':'');msg.style.display=text?'block':'none';}
}
async function runDayAI(task,prefix,btnId,outId){
  const sel=document.getElementById(task==='parentHelp'?'p-help-subject':'s-help-subject');
  const subject=sel?sel.value:'';
  const ctx=aiDayContext[subject]||{};
  const classNum=parseInt(String(getActiveClass()||'').replace('class_',''),10);
  const btn=document.getElementById(btnId);
  const out=document.getElementById(outId);
  if(!subject)return aiOut(prefix,'На цей день уроків із завданнями немає.',true);
  if(!ctx.topic&&!ctx.homework)return aiOut(prefix,'Вчитель ще не вказав тему уроку чи завдання.',true);
  btn.disabled=true;const label=btn.textContent;btn.textContent='⏳ Хвилинку...';
  aiOut(prefix,'');out.style.display='none';
  try{
    const r=await fetch('/.netlify/functions/ai-assist',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({task,subject,topic:ctx.topic,homework:ctx.homework,classNum,idToken:await window.authIdToken()})
    });
    const data=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(data.error||`Помилка ${r.status}`);
    out.textContent=data.text||'';out.style.display='block';
    aiOut(prefix,task==='parentHelp'
      ?'💡 Це загальні поради — орієнтуйтесь на свою дитину.'
      :'💡 Спробуй відповісти сам(а), не підглядаючи в зошит.');
  }catch(e){aiOut(prefix,'Не вдалося отримати відповідь: '+e.message,true);}
  finally{btn.disabled=false;btn.textContent=label;}
}
window.parentHelpAI=()=>runDayAI('parentHelp','parent','btn-ai-parent','ai-parent-out');
window.selfCheckAI=()=>runDayAI('selfCheck','student','btn-ai-student','ai-student-out');
window.loadParentDashboard=loadParentDashboard;
// ── Причини запізнення та відсутності ──
// Раніше цей перелік був двічі переписаний рядком у коді — окремо для
// батька, окремо для учня. Дві копії одного списку рано чи пізно
// розходяться, тому тепер він один і будується з чисел.
//
// Хвилини: від 5 до 30 з кроком 5. Усі ці числа беруть форму «хвилин»
// (5, 10, 15, 20, 25, 30), тож окремої обробки відмінків не потрібно.
export const LATE_MINUTES = [5, 10, 15, 20, 25, 30];

// Запізнення «до N-го уроку» — це вже не хвилини, а інша ситуація:
// дитина приїде значно пізніше. Лишаємо як окремі варіанти в кінці.
export const LATE_REASONS = [
  ...LATE_MINUTES.map(m => `на ${m} хвилин`),
  'до 2-го уроку',
  'до 3-го уроку'
];
export const ABSENT_REASONS = [
  { v:'за сімейними обставинами', t:'За сімейними обставинами' },
  { v:'через хворобу',            t:'Через хворобу' }
];

function attReasonOptions(type){
  const list = type === 'late'
    ? LATE_REASONS.map(v => ({ v, t:v }))
    : ABSENT_REASONS;
  return list.map(o => `<option value="${escHtml(o.v)}">${escHtml(o.t)}</option>`).join('');
}

// prefix: 'p' — батько, 's' — учень. Одна функція на обидва кабінети.
export function fillAttReasons(prefix){
  const ts = document.getElementById(`${prefix}-att-type`);
  const rs = document.getElementById(`${prefix}-att-reason`);
  if(!ts || !rs) return;
  rs.innerHTML = attReasonOptions(ts.value);
}
window.fillAttReasons = fillAttReasons;

window.updateAttOptions=function(){ fillAttReasons('p'); };
window.submitAttendance=async function(role='parent'){
  const cls=getActiveClass(), profile=currentUserData;
  const prefix=role==='student'?'s':'p';
  // Своя дата у формі: повідомити можна й про завтра, не гортаючи
  // для цього весь екран. Минуле — не можна.
  const dIn=document.getElementById(`${prefix}-att-date`);
  const date=(dIn&&/^\d{4}-\d{2}-\d{2}$/.test(dIn.value))?dIn.value:localDateString;
  if(date<localDateString){ alert('Повідомити можна лише про сьогодні або наступні дні.'); return false; }
  const type=document.getElementById(`${prefix}-att-type`).value;
  const reason=document.getElementById(`${prefix}-att-reason`).value;
  const markedBy=role==='student'?'student':'parent';
  try{
    const dir=await getStudentDir(cls);
    const {key}=resolveStudentKey(dir,profile.studentId,profile.studentName);
    if(!key)throw new Error('Учня не знайдено у списку класу');
    await set(ref(db,`attendance/${cls}/${date}/${key}/${SELF_REPORT_SLOT}`),{status:type,reason,markedBy,by:(currentUserData&&currentUserData.email)||'',ts:Date.now()});
  }catch(e){
    alert('Не вдалося надіслати: '+e.message+'\n\nШкола цього не побачила. Спробуйте ще раз або зателефонуйте.');
    return false;   // шторка (ui-today.js) не має закриватися з «✅»
  }
  const el=document.getElementById(`${prefix}-att-status`);
  // Повідомили не про той день, що на екрані, — переходимо на нього,
  // інакше батько не побачив би свого ж повідомлення й кнопки «Скасувати».
  if(date!==famDate()) setPickedDate('day', date);
  await renderSelfAttStatus(role);
  checkTeacherAttendanceAlert(role);
  // Дата й хвилини запізнення — щоб учитель зі сповіщення одразу бачив
  // день і відкрив портал саме на ньому
  const result=await notifyEvent('attendance_report',{class:cls,studentName:profile.studentName,value:type,
    date, reason: type==='late' ? reason : ''});
  // ЩО ТУТ ВАЖЛИВО СКАЗАТИ БАТЬКОВІ, А ЩО НІ.
  //
  // Відмітка вже в базі, і вчитель побачить її в кабінеті незалежно від
  // того, чи дійшов push. Тому головне речення — «школа це бачить».
  //
  // Раніше сюди виводився дослівний текст помилки Firebase, і батько о
  // восьмій ранку читав «Device unregistered». Він не може з цим нічого
  // зробити, і зрозуміти з цього, чи попередив він школу, теж не може.
  // Технічна причина (мертві токени після переїзду на новий домен) —
  // наша робота, а не його.
  // Уночі (21:00–7:00) класного керівника не будимо: сповіщення — о 7:00
  el.innerHTML += result.ok && result.deferred
    ? ' · Класний керівник отримає сповіщення о 7:00, учителі — перед своїми уроками.'
    : result.ok && result.sent
    ? ' · Класному керівнику надіслано сповіщення, учителям — перед їхніми уроками.'
    : ' · Учитель побачить це в кабінеті.';
  // А от у консоль пишемо все як є: без цього мертві підписки знову
  // стануть невидимими.
  if(!(result.ok && (result.sent || result.deferred)))
    console.warn('Відмітка збережена, push не надіслано:', result.error || 'немає підписаних отримувачів');
  return true;
};
window.updateAttOptionsStudent=function(){ fillAttReasons('s'); };
// cur — реакція, що вже стоїть: натиснули її ж — знімаємо.
// key — під яким ключем лежить сам коментар (його дає grades-view).
// Пишемо двічі одним запитом: у reactions (бачить учитель) і в дзеркало
// student_comments (бачить сама родина — клас їй закритий).
window.sendReaction=function(date,subject,emoji,cur,key){if(!currentUserData)return;
  const next=cur===emoji?null:emoji;
  const cls=getActiveClass(), k=key||currentUserData.studentId||currentUserData.studentName;
  update(ref(db),{[`reactions/${cls}/${date}/${subject}/${k}`]:next,[`student_comments/${cls}/${k}/${date}/${subject}/r`]:next})
    .then(()=>{
      // Хто й коли поставив — для вчителя (comments-view.js)
      window.markCommentReact?.(cls,date,subject,k,next);
      // «Є питання» — не кінець розмови: підказуємо, де її почати
      if(next==='🤔')showToast('🤔 Учитель побачить реакцію. Щоб поставити питання — «💬 Хочу обговорити» у вкладці «Школа» (натисніть сюди)',()=>window.openTabByKey?.('parent-screen','talk'));
      // Перемальовувати весь кабінет не треба: рядок реакцій оновить
      // підписка на дзеркало коментарів (grades-view.js). Раніше тут стояв
      // loadParentDashboard() — і в учня він підміняв таймер «Зараз» на
      // батьківський, а в батьків щоразу перечитував увесь дашборд.
      window.refreshNotifs?.();
    })
    .catch(e=>showToast('Не вдалося надіслати: ' + e.message));};
// ══════════ STUDENT DASHBOARD ══════════
export function loadStudentDashboard(){
  renderNewsFeed('s-news-feed');
  if(!currentUserData)return;mountDatePicks();const date=famDate();const cls=getActiveClass();
  fillAttReasons('s');
  if(window.schedule){renderDynamicSchedule('student');if(parentLessonInterval)clearInterval(parentLessonInterval);parentLessonInterval=setInterval(()=>renderDynamicSchedule('student'),30000);}
  (async () => {
    try {
      const sName = currentUserData?.studentName || '';
      let sId = currentUserData?.studentId || '';
      let resolvedSid = '';
      try {
        const dir = await getStudentDir(cls);
        resolvedSid = resolveStudentKey(dir, sId, sName).key || '';
      } catch(e) {}
      if (!sId && resolvedSid) sId = resolvedSid;
      const keysToTry = [...new Set([sId, resolvedSid, sName].filter(Boolean))];

      const [classStickersSnap, ...directSnaps] = await Promise.all([
        // Клас цілком родині закритий — лише гілки своєї дитини нижче
        Promise.resolve(null),
        ...keysToTry.map(k => get(child(ref(db), `stickers/${cls}/${k}`)).catch(() => null))
      ]);

      const goal = stickerGoal(cls);
      const data = {};
      directSnaps.forEach(snap => {
        if (snap && snap.exists()) {
          const val = snap.val();
          if (val && typeof val === 'object') Object.assign(data, val);
        }
      });
      if (classStickersSnap && classStickersSnap.exists()) {
        const classData = classStickersSnap.val() || {};
        keysToTry.forEach(k => {
          if (classData[k] && typeof classData[k] === 'object') {
            Object.assign(data, classData[k]);
          }
        });
      }

      const cnt = Object.keys(data).length;
      const history = document.getElementById('s-sticker-history');
      if (history) history.innerHTML = renderStickerHistory(data);
      paintRibbon('s', cls, sId || resolvedSid || sName, cnt, goal);
    } catch(e) {
      console.warn('loadStudentStickers:', e.message);
    }
  })();
  renderSelfAttStatus('student');
  checkTeacherAttendanceAlert('student');
  renderParentCalendar('student');loadParentBellSchedule('student');
  renderHwList(cls,date,'s-daily-hw-list');
  loadTextbooksForParent('student');
  loadAiDayContext('s');
  if(window.renderFreshNews) window.renderFreshNews('s-fresh-news');
  // Плитки «що нового» — як у батьків (ui-today.js)
  if(window.renderTodayTiles) window.renderTodayTiles('s',cls,mySid(),date);
  // 🔥 Серія виконаного ДЗ (streaks.js)
  if(window.renderStreaks) window.renderStreaks();
  renderBirthdays('s-birthdays',cls,currentUserData.studentName);
  if(window.renderBirthdayHero) window.renderBirthdayHero('s');
  if(window.renderMonthEvents) window.renderMonthEvents('s-month-events',cls);
  if(window.renderWeekDigest) window.renderWeekDigest('s-week-digest');
  if(window.renderCatchUp) window.renderCatchUp('s-catchup');
  if(window.renderSchedChanges) window.renderSchedChanges('s-sched-changes');
  renderFinalGrades('s-final-grades',cls,currentUserData.studentName);
  if(window.renderGradesWeek) window.renderGradesWeek();
  if(window.renderGradesSubject) window.renderGradesSubject();
  if(window.renderGradesJournal) window.renderGradesJournal();
  Promise.all([loadTodaySubstitutions(cls,date),loadDayTopics(cls,date)])
    .then(()=>{renderDynamicSchedule('student');renderDayTopics('s',date);});
  renderDashboardBehavior('s',cls,date);
}
window.loadStudentDashboard=loadStudentDashboard;

// ═══════════ ДОСТУП ДИТИНИ ДО ПОРТАЛУ ═══════════
// Батько створює дитині вхід, змінює пароль і вимикає доступ.
//
// ЧОМУ ЧЕРЕЗ СЕРВЕРНУ ФУНКЦІЮ: створення чужого акаунта і зміна чужого
// пароля — операції адміністратора Firebase. З браузера їх зробити не
// можна, і добре: інакше ключ адміністратора лежав би у коді сторінки.
// Тут ми лише збираємо форму й показуємо відповідь.
//
// ЧОМУ НІКНЕЙМ, А НЕ ПОШТА: у молодших класах пошти в дитини немає.
// Нікнейм усередині системи стає адресою nick@pupil.push.local — для
// Firebase це звичайна пошта, для дитини просто логін.
const CA_FN = '/.netlify/functions/child-access';
// Мітка збірки. Якщо в кабінеті під розділом стоїть інша дата — на сайті
// лежить стара версія файлу, і шукати помилку в коді немає сенсу.
// Список дітей приходить із сервера — з того самого parent_links, за яким
// перевіряється право міняти дитині пароль. Локальний профіль сюди більше
// не втручається: у старих акаунтів він буває неповним, і розділ казав
// «дитину не привʼязано» на дитині, яка видно в меню поруч.
let caKids = null;
let caKidsLoading = false;   // щоб два виклики поспіль не били сервер двічі

// ── Слід виконання ──
// Один рядок «Завантаження...» не розрізняє «повільно» і «зупинилося
// назавжди», а показ лише останнього кроку ховає те, що було до нього.
// Тому ведемо список кроків: зі знімка екрана одразу видно весь шлях.
const caTrail = [];
const caT0 = Date.now();
function caStep(text){
  caTrail.push(`${((Date.now() - caT0) / 1000).toFixed(1)}s  ${text}`);
  if(caTrail.length > 12) caTrail.shift();
  const el = document.getElementById('ca-trail');
  if(el){
    el.style.display = 'block';
    el.textContent = caTrail.join('\n');
  }
}
window.caStep = caStep;

async function caCall(action, payload){
  caStep(`→ ${action}`);
  try{
    const d = await caCallInner(action, payload);
    caStep(`✓ ${action}`);
    return d;
  }catch(e){
    caStep(`✗ ${action}: ${e.message}`);
    throw e;
  }
}

async function caCallInner(action, payload){
  const user = auth.currentUser;
  if(!user) throw new Error('Ви не увійшли в портал.');
  // getIdToken може піти оновлювати токен у Google — теж під наглядом,
  // інакше зависання тут виглядало б так само, як зависання запиту.
  const idToken = await Promise.race([
    user.getIdToken(),
    new Promise((_, rej) => setTimeout(
      () => rej(new Error('Не вдалося оновити вхідний токен. Вийдіть і зайдіть у портал заново.')), 10000))
  ]);
  // Тайм-аут обовʼязковий: якщо серверна функція впаде або застрягне,
  // fetch чекатиме мовчки, а людина дивитиметься на «Завантаження...»
  // і не знатиме, зламалося чи просто повільно.
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  let r;
  try{
    r = await fetch(CA_FN, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify(Object.assign({ action, idToken }, payload)),
      signal: ctl.signal
    });
  }catch(e){
    if(e.name === 'AbortError')
      throw new Error('Сервер не відповів за 20 секунд. Перевірте журнал функції child-access у Netlify.');
    throw new Error('Немає звʼязку із сервером: ' + e.message);
  }finally{
    clearTimeout(timer);
  }
  // Читаємо текстом, а не одразу JSON: коли щось не так, Netlify віддає
  // HTML-сторінку помилки, і .json() падає. Раніше через це назовні йшло
  // безпорадне «сервер відповів не тим, що очікувалося» — без коду
  // відповіді, за яким видно причину.
  const raw = await r.text();
  let d = null;
  try{ d = JSON.parse(raw); }catch(e){ /* не JSON — розберемо нижче */ }

  if(!d){
    if(r.status === 404) throw new Error(
      'Серверна функція child-access не знайдена (404). Її ще не викладено на Netlify.');
    const snippet = raw.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,160);
    throw new Error(`Сервер відповів кодом ${r.status}` + (snippet ? `: ${snippet}` : '.'));
  }
  if(!r.ok || d.error) throw new Error(d.error || `Помилка ${r.status}`);
  return d;
}

export async function initChildAccess(){
  const sel = document.getElementById('ca-child');
  const box = document.getElementById('ca-body');
  if(!sel || !box) return;
  try{
    await caLoadChildren(sel, box);
  }catch(e){
    // Остання лінія оборони: що б не сталося, людина бачить причину,
    // а не нескінченне «Завантаження...».
    box.innerHTML = `<p class="empty-msg" style="color:var(--danger);">Збій розділу: ${escHtml(e && e.message || String(e))}</p>`;
    caKidsLoading = false;
  }
}

async function caLoadChildren(sel, box){
  if(caKidsLoading) return;
  caKidsLoading = true;
  box.innerHTML = '<p class="empty-msg is-loading">Завантаження...</p>';
  try{
    const d = await caCall('children', {});
    caKids = (d.children || []).filter(k => k && k.studentName);
  }catch(e){
    caKids = null;
    sel.innerHTML = '<option value="">—</option>';
    box.innerHTML = `<p class="empty-msg" style="color:var(--danger);">Не вдалося отримати список дітей: ${escHtml(e.message)}</p>`;
    return;
  }finally{
    caKidsLoading = false;
  }
  if(!caKids.length){
    sel.innerHTML = '<option value="">Дітей не привʼязано</option>';
    box.innerHTML = '<p class="empty-msg">До вашого акаунта не привʼязано жодної дитини. Зверніться до класного керівника.</p>';
    return;
  }
  caStep(`список: ${caKids.length} дит.`);
  sel.innerHTML = caKids.map((k,i)=>
    `<option value="${i}">${escHtml(k.studentName)}${
      k.class ? ' · ' + escHtml(String(k.class).replace('class_','')) + ' клас' : ''}</option>`
  ).join('');
  caStep('малюю картку');
  caRenderLocal();
}
window.caInit = initChildAccess;

// Кабінет батьків відкриває common.js, а цей файл браузер міг ще не встигнути
// виконати — тоді виклик просто нікуди не потрапляв, і в розділі назавжди
// лишалося «Завантаження...». Тому підстраховуємося двома шляхами.
function caAutoInit(){
  const scr = document.getElementById('parent-screen');
  if(scr && scr.style.display !== 'none' && document.getElementById('ca-child')) initChildAccess();
}
if(document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', () => setTimeout(caAutoInit, 600));
else setTimeout(caAutoInit, 600);
// Розділ згорнутий: відкриття — надійний момент, щоб оновити стан
document.addEventListener('toggle', (e) => {
  if(e.target && e.target.tagName === 'DETAILS' && e.target.open
     && e.target.querySelector('#ca-child')) initChildAccess();
}, true);

async function caRenderLocal(){
  const box = document.getElementById('ca-body');
  if(!box) return;
  const sel = document.getElementById('ca-child');
  if(!caKids || !caKids.length) return initChildAccess();
  // Дитину беремо за позицією у випадайці — список будувався з цього ж
  // масиву, тож розійтися вони не можуть.
  const kid = caKids[Math.max(0, sel ? sel.selectedIndex : 0)] || caKids[0];
  caStep(`обрано: ${kid.studentName}`);
  box.innerHTML = '<p class="empty-msg">Перевіряю доступ...</p>';

  // Що саме надсилати серверу, щоб він упізнав дитину
  // Імʼя і клас — запасні ключі: у старих записах постійного
  // ідентифікатора може не бути зовсім.
  window._caTarget = {
    studentId: kid.studentId || '',
    class: kid.class || '',
    studentName: kid.studentName || ''
  };

  let acc = null, known = '';
  try{
    // Питаємо сервер, а не базу: він бачить і акаунти, заведені школою
    // раніше, і сам підбирає їх до дитини.
    const d = await caCall('status', window._caTarget);
    acc = d.access;
    known = d.known || '';
  }catch(e){
    box.innerHTML = `<p class="empty-msg" style="color:var(--danger);">Не вдалося перевірити: ${escHtml(e.message)}</p>`;
    return;
  }

  caStep(acc && acc.login ? 'доступ є' : ('доступу немає' + (known ? ', відома пошта: ' + known : '')));
  if(!acc || !acc.login){
    box.innerHTML = `
      <label for="ca-nick" style="margin-top:0;">Нікнейм</label>
      <input type="text" id="ca-nick" placeholder="напр. olya2015" autocapitalize="none" spellcheck="false">
      <p style="font-size:.75rem;color:var(--ink-3);margin:3px 0 0 0;">Латинські літери, цифри, крапка або дефіс. Це і буде логін.</p>
      <label for="ca-mail">Пошта дитини <span style="font-weight:400;color:var(--ink-3);">— за бажанням</span></label>
      <input type="email" id="ca-mail" value="${escHtml(known)}"
             placeholder="можна залишити порожнім" autocapitalize="none" spellcheck="false">
      ${known ? `<p style="font-size:.75rem;color:var(--brand-ink);margin:3px 0 0 0;">Цю адресу школа вже записала дитині. Входу за нею ще немає — залиште її, щоб не заводити другу.</p>` : ''}
      <label for="ca-pass">Пароль</label>
      <input type="text" id="ca-pass" placeholder="мінімум 6 символів" autocapitalize="none">
      <p style="font-size:.75rem;color:var(--ink-3);margin:3px 0 0 0;">Пароль видно навмисне — ви маєте продиктувати його дитині.</p>
      <button onclick="caCreate()" id="ca-create"
              style="background:var(--brand-ink);color:var(--on-fill);padding:11px;margin-top:13px;width:100%;">Створити доступ</button>
      <div id="ca-msg" style="display:none;font-size:.82rem;margin-top:9px;"></div>`;
    return;
  }

  const off = !!acc.disabled;
  box.innerHTML = `
    <div class="data-card" style="border-left-color:${off ? 'var(--line)' : 'var(--ok)'};margin-top:0;">
      <div style="font-size:.8rem;color:var(--ink-3);">Логін дитини</div>
      <div style="font-weight:700;font-size:.98rem;word-break:break-all;">${escHtml(acc.nick || acc.login)}</div>
      ${acc.email ? `<div style="font-size:.78rem;color:var(--ink-3);margin-top:3px;">Вхід за поштою — пароль можна відновити листом</div>` : ''}
      <div style="font-size:.78rem;color:${off ? 'var(--danger)' : 'var(--ok)'};font-weight:700;margin-top:5px;">
        ${off ? 'Доступ вимкнено' : 'Доступ активний'}</div>
    </div>
    <label for="ca-newpass" style="margin-top:13px;">Новий пароль</label>
    <input type="text" id="ca-newpass" placeholder="мінімум 6 символів" autocapitalize="none">
    <button onclick="caPassword()" id="ca-pwd"
            style="background:var(--brand-ink);color:var(--on-fill);padding:11px;margin-top:9px;width:100%;">Змінити пароль</button>
    <button onclick="caDisable(${off ? 'false' : 'true'})" id="ca-toggle"
            style="background:${off ? 'var(--ok)' : 'var(--line-soft)'};color:${off ? '#fff' : 'var(--ink-2)'};padding:10px;margin-top:7px;width:100%;">
      ${off ? 'Увімкнути доступ' : 'Вимкнути доступ'}</button>
    <div id="ca-msg" style="display:none;font-size:.82rem;margin-top:9px;"></div>`;
};

function caMsg(text, bad){
  const m = document.getElementById('ca-msg');
  if(!m) return;
  m.style.display = 'block';
  m.style.color = bad ? 'var(--danger)' : 'var(--ok)';
  m.innerText = text;
}
function caBusy(id, on, label){
  const b = document.getElementById(id);
  if(!b) return;
  b.disabled = on;
  if(label) b.textContent = label;
}

window.caCreate = async function(){
  const nick = document.getElementById('ca-nick').value.trim();
  const email = document.getElementById('ca-mail').value.trim();
  const password = document.getElementById('ca-pass').value;
  if(!nick && !email) return caMsg('Вкажіть нікнейм або пошту дитини.', true);
  if(password.length < 6) return caMsg('Пароль — щонайменше 6 символів.', true);
  caBusy('ca-create', true, 'Створюю...');
  try{
    const d = await caCall('create', Object.assign({}, window._caTarget, { nick, email, password }));
    showToast('Доступ створено');
    caMsg(`Готово. Логін: ${d.nick || d.login}`);
    caRenderLocal();
  }catch(e){
    caMsg(e.message, true);
  }finally{
    caBusy('ca-create', false, 'Створити доступ');
  }
};

window.caPassword = async function(){
  const password = document.getElementById('ca-newpass').value;
  if(password.length < 6) return caMsg('Пароль — щонайменше 6 символів.', true);
  caBusy('ca-pwd', true, 'Змінюю...');
  try{
    await caCall('password', Object.assign({}, window._caTarget, { password }));
    showToast('Пароль змінено');
    caMsg('Пароль змінено. Продиктуйте його дитині.');
    document.getElementById('ca-newpass').value = '';
  }catch(e){
    caMsg(e.message, true);
  }finally{
    caBusy('ca-pwd', false, 'Змінити пароль');
  }
};

window.caDisable = async function(off){
  if(off && !confirm('Вимкнути доступ? Дитина не зможе увійти, поки ви не увімкнете його знову.')) return;
  caBusy('ca-toggle', true, '...');
  try{
    await caCall(off ? 'disable' : 'enable', Object.assign({}, window._caTarget));
    showToast(off ? 'Доступ вимкнено' : 'Доступ увімкнено');
    caRenderLocal();
  }catch(e){
    caMsg(e.message, true);
    caBusy('ca-toggle', false, off ? 'Вимкнути доступ' : 'Увімкнути доступ');
  }
};
window.caRender = caRenderLocal;

// ── Перерви ──
// У базі лежать лише уроки з їхнім часом. Перерва — це проміжок між
// кінцем одного уроку і початком наступного, тож рахуємо її самі, а не
// просимо школу заповнювати ще одну таблицю.
function lessonBounds(l){
  const { start, end } = parseTimeRange(l && l.time);
  return { start, end };
}
// Проміжок між уроками i та i+1 у хвилинах; null, якщо часу немає або
// уроки йдуть впритул
function breakAfter(lessons, i){
  const cur = { ...lessonBounds(lessons[i]) };
  const nxt = lessons[i+1] ? lessonBounds(lessons[i+1]) : null;
  // Паралельні заняття однієї клітинки: перерви між ними немає, а після
  // групи вона рахується від того, яке закінчилося пізніше.
  const slot = lessons[i] && lessons[i]._slot;
  if(slot != null){
    if(lessons[i+1] && lessons[i+1]._slot === slot) return null;
    lessons.forEach(l => { if(l && l._slot === slot){ const e = lessonBounds(l).end; if(e != null && (cur.end == null || e > cur.end)) cur.end = e; } });
  }
  if(cur.end == null || !nxt || nxt.start == null) return null;
  const gap = nxt.start - cur.end;
  return gap > 0 ? { mins: gap, from: cur.end, to: nxt.start } : null;
}
const hhmm = (m) => `${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`;

// ══════════ ПОВНИЙ РОЗКЛАД НА ТИЖДЕНЬ ══════════
// РАНІШЕ: кнопка «Відкрити повний розклад» вела на окрему сторінку сайту.
// Людина виходила з кабінету, дивилася розклад і поверталася назад руками —
// а на телефоні ще й втрачала місце, де була. Тепер тиждень розгортається
// тут же, з тих самих даних, які вже завантажені для сьогоднішнього дня:
// window.schedule приходить одним запитом на вході і містить усі дні.
// Викликається з common.js, коли прилетів новий вибір чергування
window.refreshScheduleViews = function(){
  const role = document.getElementById('student-screen')?.classList.contains('active') ? 'student' : 'parent';
  try{ renderDynamicSchedule(role); }catch(e){}
  try{ renderWeekSchedule(role === 'student' ? 's' : 'p'); }catch(e){}
};

const WEEK_DAYS = [
  { key:'Monday',    label:'Понеділок' },
  { key:'Tuesday',   label:'Вівторок'  },
  { key:'Wednesday', label:'Середа'    },
  { key:'Thursday',  label:'Четвер'    },
  { key:'Friday',    label:'Пʼятниця'  }
];

// Номери рядків тижневого огляду.
//
// ЩО БУЛО НЕ ТАК. Номер брався просто з позиції в списку (i+1), а в списку
// поруч з уроками лежать перерви, обід і класна година. Тому в дні з
// обідом уроки нумерувалися 1, 2, 3, 4, 5 там, де насправді їх було
// чотири, — і номер у порталі не збігався з номером у щоденнику дитини.
//
// Рахуємо лише справжні уроки. Службовим рядкам номер не потрібен: у них
// і так написано, що це — «Обід», «Перерва», «Класна година».
export function weekRowNumbers(list){
  // Паралельні заняття в одній клітинці розкладу (той самий _slot) —
  // це один урок за номером, а не два: гурток і індивідуальне на 7-му
  // уроці обидва «7», інакше наступний урок отримав би чужий номер.
  let n = 0, lastSlot;
  return (list || []).map(l => {
    if(l && l._classHour) return '🕘';
    if(l && l._break) return '·';
    const slot = l ? l._slot : undefined;
    if(!(slot != null && slot === lastSlot)) n++;
    lastSlot = slot;
    return String(n);
  });
}

// Запис ПРО МОЮ ДИТИНУ з вузла, ключованого учнем.
//
// ЧОМУ ЦЕ ОКРЕМА ФУНКЦІЯ. Персонал пише за постійним ідентифікатором
// (він у списку класу), а кабінет родини роками читав за ІМʼЯМ. Поки
// ідентифікатора в профілі не було, обидва збігалися, і ніхто не помічав.
// Щойно він зʼявився — реакція зберігалася під ідентифікатором, а
// зчитувалася під імʼям, тож кнопка лишалася сірою: ніби нічого й не
// сталося. Так само зникали коментарі вчителя й оцінки поведінки.
//
// Дивимося за обома ключами: спершу за ідентифікатором, потім за імʼям.
function mineOf(map){
  if(!map) return undefined;
  const id = mySid();
  if(id && map[id] !== undefined) return map[id];
  const oldId=currentUserData?.studentId;
  if(oldId && map[oldId] !== undefined) return map[oldId];
  const nm = currentUserData?.studentName;
  return (nm && map[nm] !== undefined) ? map[nm] : undefined;
}

function renderWeekSchedule(prefix){
  const box = document.getElementById(`${prefix}-week-schedule`);
  if(!box) return;
  if(!window.schedule || !Object.keys(window.schedule).length){
    box.innerHTML = '<p class="empty-msg">Розклад ще не заповнено школою.</p>';
    return;
  }
  const todayKey = dayKeys[new Date().getDay()];
  const weekDates = getWeekDates(dateWithOffset(0));
  let html = '';
  let anyLesson = false;
  WEEK_DAYS.forEach((d, di) => {
    // isToday=false: у тижневому огляді не потрібні заміни й підсвітка уроку,
    // це довідка «що коли», а не годинник
    const lessons = buildDynamicSchedule(window.schedule, d.key, false, weekDates[di]) || [];
    if(lessons.length) anyLesson = true;
    html += `<div class="wk-day${d.key===todayKey?' today':''}">
      <div class="wk-day-name">${escHtml(d.label)}${d.key===todayKey?' <span class="wk-today">сьогодні</span>':''}</div>
      ${lessons.length
        ? weekRowNumbers(lessons).map((numLabel,i)=>{
            const l = lessons[i];
            const sn = typeof l.subject==='string' ? l.subject : (l.subject?.ua || '');
            const br = breakAfter(lessons, i);
            const club = l.type==='extra' ? (l.extraData&&l.extraData.format==='individual' ? 'ind' : 'grp') : '';
            return `<div class="wk-row${l._break?' wk-service':''}${club?' club-'+club:''}">
              <span class="wk-num">${numLabel}</span>
              <span class="wk-subj">${escHtml(sn)}${club==='ind'?' <i class="club-mini ind" title="Індивідуальне заняття">👤</i>':club==='grp'?' <i class="club-mini grp" title="Груповий гурток">👥</i>':''}${l._altPending?' <i class="alt-mini">🔁 уточнюється</i>':(l._altOptions?' <i class="alt-mini">🔁</i>':'')}</span>
              <span class="wk-time${l._noTime?' lesson-notime':''}">${l._noTime?'без часу':escHtml(l.time)}</span>
            </div>`
            + (br ? `<div class="wk-break">
                 <span class="wk-break-label">перерва ${br.mins} хв</span>
                 <span class="wk-break-time">${hhmm(br.from)} – ${hhmm(br.to)}</span>
               </div>` : '');
          }).join('')
        : '<div class="wk-empty">Уроків немає</div>'}
    </div>`;
  });
  box.innerHTML = anyLesson ? html : '<p class="empty-msg">Розклад ще не заповнено школою.</p>';
}

window.toggleWeekSchedule = function(prefix){
  const box = document.getElementById(`${prefix}-week-schedule`);
  const btn = document.getElementById(`${prefix}-week-btn`);
  if(!box) return;
  const opening = box.style.display === 'none' || !box.style.display;
  if(opening) renderWeekSchedule(prefix);   // перемальовуємо щоразу: розклад міг оновитися
  box.style.display = opening ? 'block' : 'none';
  if(btn) btn.textContent = opening ? '▲ Згорнути тиждень' : (btn.classList.contains('ui-btn') ? '📅 Весь тиждень' : '📅 Показати весь тиждень');
};

// ══════════════════════════════════════════════════════════════════
//  КАЛЕНДАР НА ВЕСЬ НАВЧАЛЬНИЙ РІК
// ══════════════════════════════════════════════════════════════════
// Помісячний перегляд відповідає на питання «що цього місяця», але не на
// «коли канікули» й «скільки ще до свят». Для цього доводилося клацати
// місяць за місяцем. Тут — усі 12 місяців року одразу, з підсвіченими
// датами, і під ними суцільний список подій із датами.
//
// Дані читаються ОДИН раз на весь рік, а не по місяцю: свята й канікули
// лежать в одному вузлі, а контрольні — по місяцях, тож їх беремо
// діапазоном ключів.
// Рік починається із серпня — так само, як його визначає getAcademicYearId.
// Якби тут був вересень, а там серпень, серпневі свята потрапляли б
// у клітинку наступного календарного року.
const YEAR_MONTHS = ['08','09','10','11','12','01','02','03','04','05','06','07'];

// Місяць «08» року «2026-2027» → 2026; «01» → 2027
export function monthYear(ym, academicYear){
  const [a, b] = String(academicYear || '').split('-').map(Number);
  const m = parseInt(ym, 10);
  if(!a || !b || !m) return null;
  return m >= 8 ? a : b;
}

window.toggleYearCalendar = async function(role = 'parent'){
  const prefix = role === 'student' ? 's' : 'p';
  const box = document.getElementById(`${prefix}-cal-year`);
  const btn = document.getElementById(`${prefix}-cal-year-btn`);
  if(!box) return;
  const opening = box.style.display === 'none' || !box.style.display;
  box.style.display = opening ? 'block' : 'none';
  if(btn) btn.textContent = opening ? '📅 Згорнути рік' : '📅 Показати весь навчальний рік';
  if(!opening) return;
  await renderYearCalendar(role);
};

async function renderYearCalendar(role){
  const prefix = role === 'student' ? 's' : 'p';
  const box = document.getElementById(`${prefix}-cal-year`);
  const cls = getActiveClass();
  box.innerHTML = '<p class="empty-msg is-loading">⏳ Завантаження...</p>';

  let holidaysSnap, breaksSnap, examsSnap;
  try{
    [holidaysSnap, breaksSnap, examsSnap] = await Promise.all([
      get(ref(db, `academic_year/${ACTIVE_YEAR}/holidays`)),
      get(ref(db, `academic_year/${ACTIVE_YEAR}/breaks`)),
      get(ref(db, `exams/${cls}`))
    ]);
  }catch(e){
    box.innerHTML = `<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити рік: ${escHtml(e.message||'відмова')}</p>`;
    return;
  }

  const holidays = holidaysSnap.exists() ? Object.values(holidaysSnap.val()) : [];
  const breaks   = breaksSnap.exists()   ? Object.values(breaksSnap.val())   : [];
  const exams    = examsSnap.exists()    ? examsSnap.val()                   : {};
  const myType = currentUserData?.isArtSchool ? 'art_school' : 'general';
  const mine = cs => cs === 'all' || (Array.isArray(cs) && cs.includes(cls));

  // Розкладаємо все по днях один раз
  const byDay = {};
  const mark = (ds, kind) => { (byDay[ds] = byDay[ds] || new Set()).add(kind); };
  const events = [];

  holidays.forEach(x => {
    if(!x.date || (x.calendarType && x.calendarType !== myType) || !mine(x.classes)) return;
    mark(x.date, 'holiday');
    events.push({ kind:'holiday', sort:x.date, when:humanDay(x.date), title:x.title || 'Свято' });
  });
  breaks.forEach(b => {
    if(!b.startDate || !b.endDate || !mine(b.classes)) return;
    for(let cur = localDay(b.startDate), end = localDay(b.endDate); cur <= end; cur.setDate(cur.getDate()+1)) mark(iso(cur), 'brk');
    events.push({ kind:'brk', sort:b.startDate,
                  when:`${humanDay(b.startDate)} – ${humanDay(b.endDate)}`, title:b.title || 'Канікули' });
  });
  Object.keys(exams).forEach(ym => {
    Object.keys(exams[ym] || {}).forEach(ds => {
      const subjects = Object.keys(exams[ym][ds] || {});
      if(!subjects.length) return;
      mark(ds, 'exam');
      events.push({ kind:'exam', sort:ds, when:humanDay(ds), title:'Контрольна: ' + subjects.join(', ') });
    });
  });
  events.sort((a, b) => a.sort.localeCompare(b.sort));

  const MN = { '09':'Вересень','10':'Жовтень','11':'Листопад','12':'Грудень','01':'Січень','02':'Лютий',
               '03':'Березень','04':'Квітень','05':'Травень','06':'Червень','07':'Липень','08':'Серпень' };
  let h = '<div class="yc-wrap">';
  YEAR_MONTHS.forEach(mm => {
    const yy = monthYear(mm, ACTIVE_YEAR);
    const dim = new Date(yy, parseInt(mm), 0).getDate();
    let fd = new Date(yy, parseInt(mm)-1, 1).getDay(); if(fd === 0) fd = 7;
    h += `<div class="yc-month"><div class="yc-name">${MN[mm]} <span>${yy}</span></div><div class="yc-grid">`;
    ['Пн','Вт','Ср','Чт','Пт','Сб','Нд'].forEach(d => h += `<i class="yc-h">${d}</i>`);
    for(let i = 1; i < fd; i++) h += '<i></i>';
    for(let d = 1; d <= dim; d++){
      const ds = `${yy}-${mm}-${String(d).padStart(2,'0')}`;
      const kinds = byDay[ds];
      let c = '';
      if(kinds) c = kinds.size > 1 ? 'yc-multi' : ('yc-' + [...kinds][0]);
      h += `<i class="${c}" data-tip="${kinds ? escHtml([...kinds].join(', ')) : ''}">${d}</i>`;
    }
    h += '</div></div>';
  });
  h += '</div>';

  h += '<div class="yc-legend"><span class="yc-holiday"></span>свято'
     + '<span class="yc-brk"></span>канікули<span class="yc-exam"></span>контрольна</div>';

  h += events.length
    ? `<ul class="cal-list">${events.map(e => `
        <li class="ev ${e.kind}">
          <span class="ev-when">${escHtml(e.when)}</span>
          <span class="ev-title">${escHtml(e.title)}</span>
        </li>`).join('')}</ul>`
    : `<p class="cal-none">У ${escHtml(ACTIVE_YEAR)} навчальному році подій ще не внесено.</p>`;

  box.innerHTML = h;
}

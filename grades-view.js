// ═══════════════════════════════════════════════════════════════
// grades-view.js — оцінки в кабінеті родини: тиждень і предмет.
//
// НАВІЩО. Оцінки показувалися лише за ОДИН обраний день. Щоб побачити
// тиждень, батько мусив сім разів клацнути дату, і жодного разу не бачив
// картини цілком: чи це одна невдала контрольна, чи так увесь місяць.
// Домашні завдання цю проблему вже пройшли — там є тижневий показ
// (homework.js), і зроблено це тут так само, щоб дві вкладки поводилися
// однаково.
//
// ── ДВА ПОГЛЯДИ НА ТІ САМІ ДАНІ ────────────────────────────────
//
// ЗА ТИЖДЕНЬ — «що сталося останнім часом»: по днях, разом із
// коментарями вчителя, реакціями й кнопкою «Перездати».
// ЗА ПРЕДМЕТОМ — «як справи з математикою взагалі»: усі оцінки за рік
// і середній бал.
//
// ── ПРО СЕРЕДНІЙ БАЛ ───────────────────────────────────────────
//
// Рахується НАЯВНОЮ формулою порталу — Σ(оцінка × коефіцієнт) /
// Σ(коефіцієнт), тією самою, яку вже показує довідка над списком
// (renderGradeFormulaInfo) і якою користується вчитель. Своєї
// арифметики тут немає свідомо: два різні способи порахувати середнє
// дали б батькові й учителю різні числа, і суперечку, у якої немає
// правильної сторони.
//
// І окремо, великими літерами в інтерфейсі: середній бал — НЕ підсумкова
// оцінка й не прогноз. У порталі є тверде правило не показувати родині
// розрахунків, яких учитель не підтвердив (див. renderFinalGrades), і
// підпис під числом існує саме для того, щоб це правило не обійшли
// мовчки.
//
// ── ЗВІДКИ ДАНІ ────────────────────────────────────────────────
//
//   student_grades/{клас}/{учень}/{місяць}/{предмет}/{дата} = {v, t}
//     — дзеркало СВОЄЇ дитини: клас цілком родині читати не можна.
//     v — оцінка, t — тип роботи (від нього залежить коефіцієнт).
//   comments/{клас}/{дата}/{предмет}/{учень}
//   reactions/{клас}/{дата}/{предмет}/{учень}
//
// Вузол дзеркала читаємо ЦІЛКОМ, за рік: це дані однієї дитини, вони
// маленькі, і з них одразу виходять обидва погляди. Паралельні читання
// об'єднуємо, але після відкриття вкладки читаємо знову: оцінка могла
// змінитися на іншому пристрої, поки кабінет був відкритий.
// ═══════════════════════════════════════════════════════════════
import { renderWorkPhotos } from './grade-work.js';
import { trendChartSVG, monthlySeries, trendInfo, trendBadge, monthLabel } from './grade-trend.js';
import { ref, get, child, query, orderByKey, startAt, endAt, onValue }
  from "https://www.gstatic.com/firebasejs/10.8.1/firebase-database.js";
import { db, currentUserData, getActiveClass, getClassNum, LEVEL_MAX_CLASS, escHtml, escJs, mondayOf,
         localDateString, displayGrade, gradeClass6, levelNum, getGradeWeight,
         calculateStudentWeightedAvg, renderGradeFormulaInfo, THEMATIC, topicBreakdown, dayNamesUA, dayKeys, journalBaseDate, journalSlot,
         stuId, hasStudentDir, getStudentDir, fetchSubjectTeachers, subjKey, COMMENT_REACTS }
  from './common.js';

// Кабінети батьків і учня лежать у розмітці ОДНОЧАСНО, тож «взяти той
// елемент, що існує» тут не працює — питаємо роль (як у games.js).
const isPupil = () => currentUserData?.role === 'student';
// Профіль може ще містити старий studentId після повторного заведення учня.
// Довідник класу (завантажений до відкриття кабінету) — джерело чинного ключа.
const mySid   = cls => stuId(cls,currentUserData?.studentName)
  || currentUserData?.studentId || currentUserData?.studentName || '';
const boxWeek = () => isPupil() ? 's-grades-week' : 'p-grades-week';
const boxSubj = () => isPupil() ? 's-grades-subject' : 'p-grades-subject';
const boxJournal = () => isPupil() ? 's-grades-journal' : 'p-grades-journal';

// ═══════════════════════════════════════════════════════════════
//  ЧОМУ ТУТ ПІДПИСКА, А НЕ ЧИТАННЯ
//
// Спершу оцінки читалися один раз — get() на вході в кабінет. Потім, щоб
// бачити щойно виставлену оцінку, читання додали ще й на кожне відкриття
// вкладки. Обидва рази блок лишався порожнім, і обидва рази з тієї самої
// причини: get() при старті сторінки встигає відповісти ПОРОЖНЬО, поки
// зʼєднання з базою ще піднімається. Відповідь формально успішна —
// помилки немає, показувати нічого. А другого разу читати нікому, бо
// перший «вдався». Батько бачив «Цього тижня оцінок і коментарів немає»
// над днем, у якому вчитель залишив коментар.
//
// Лікувати це повторами означало гадати, скільки чекати. Тому замість
// разового питання — постійна підписка: база сама надсилає дані, коли
// вони є, і надсилає ще раз, коли вчитель щось змінив. Звідси три
// наслідки, заради яких усе й переписано:
//   • при вході блок заповнюється сам, щойно дані доїхали;
//   • повернення на вкладку нічого не перечитує — дані вже тут, малюємо
//     миттєво, без спінера й без походу в мережу;
//   • нова оцінка зʼявляється у відкритому кабінеті сама, без кнопки.
// Кнопку «Оновити» прибрано: оновлювати вручну більше нічого.
//
// ПІДПИСКИ ТРЕБА ЗНІМАТИ. Їх три, і живуть вони, доки людина в кабінеті.
// При перемиканні дитини їх перевстановлює resetGradesCache, при виході —
// stopGradesListeners через загальний реєстр stopAllListeners у common.js.
// Без цього після виходу база сипле permission_denied у консоль.
// ═══════════════════════════════════════════════════════════════
let gvWeek = null;        // понеділок показаного тижня
let gvSubject = '';       // обраний предмет

// Дані, які приносять підписки. null означає «ще не приходило» — це не те
// саме, що порожньо, і плутати їх не можна: саме на цій різниці й
// трималася помилка з порожнім блоком.
let gvMirror=null, gvComments=null, gvReactions=null, gvScales=null;
let gvError='';
// Хто зараз у кабінеті — потрібно для пошуку своїх записів у спільних вузлах
let gvCls='', gvSid='', gvName='', gvProfileSid='';
// Остання намальована розмітка: при зміні тижня показуємо її, поки їдуть
// нові дані, замість того щоб гасити екран.
let gvLastWeekHtml='', gvLastSubjHtml='';

let offMirror=null, offComments=null, offReactions=null, offScales=null;
let subKeyMirror='', subKeyWeek='', subKeyScales='';

function drop(fn){ if(fn){ try{ fn(); }catch(e){} } return null; }

export function stopGradesListeners(){
  offMirror=drop(offMirror); offComments=drop(offComments);
  offReactions=drop(offReactions); offScales=drop(offScales);
  subKeyMirror=subKeyWeek=subKeyScales='';
  gvMirror=gvComments=gvReactions=gvScales=null;
}
window.stopGradesListeners = stopGradesListeners;

function subscribeMirror(cls,sid){
  const key=`${cls}/${sid}`;
  if(subKeyMirror===key && offMirror) return;
  offMirror=drop(offMirror); subKeyMirror=key; gvMirror=null;
  offMirror=onValue(ref(db,`student_grades/${cls}/${sid}`),
    snap=>{ gvMirror=snap.exists()?(snap.val()||{}):{}; gvError=''; paintWeek(); paintSubject(); paintJournal(); },
    err=>{
      // Відмова від підписки, яку вже замінили (перемкнули дитину), — не
      // наша: показувати її над оцінками нової дитини не можна
      if(subKeyMirror!==key) return;
      gvError=err&&err.message||'база відмовила'; paintWeek(); paintSubject(); paintJournal(); });
}

// КОМЕНТАРІ — З ДЗЕРКАЛА ДИТИНИ (09.10.2026).
// Раніше родина читала comments/{клас} і reactions/{клас} за тиждень — тобто
// коментарі всіх однокласників. Тепер ці вузли їй закриті, а своє лежить у
// student_comments/{клас}/{дитина}/{дата}/{предмет} = {t, r}.
// Тут дзеркало розкладається в ту саму форму {дата: {предмет: {ключ: …}}},
// яку чекає решта коду, — тож малювання не змінилось.
export function commentsFromMirror(mirror, key){
  const cm = {}, rx = {};
  for(const d in (mirror || {})) for(const s in (mirror[d] || {})){
    const c = mirror[d][s] || {};
    if(typeof c.t === 'string' && c.t){ ((cm[d] ||= {})[s] ||= {})[key] = c.t; }
    if(c.r){ ((rx[d] ||= {})[s] ||= {})[key] = c.r; }
  }
  return { cm, rx };
}
function subscribeWeek(cls,days){
  const key=`${cls}|${gvSid}|${days[0]}`;
  if(subKeyWeek===key && offComments) return;
  offComments=drop(offComments); offReactions=drop(offReactions);
  subKeyWeek=key; gvComments=null; gvReactions=null;
  const sid=gvSid;
  offComments=onValue(query(child(ref(db),`student_comments/${cls}/${sid}`), orderByKey(), startAt(days[0]), endAt(days[4])),
    snap=>{ const v=commentsFromMirror(snap.exists()?(snap.val()||{}):{}, sid); gvComments=v.cm; gvReactions=v.rx; paintWeek(); },
    ()=>{ gvComments={}; gvReactions={}; paintWeek(); });
}

function subscribeScales(cls){
  if(subKeyScales===cls && offScales) return;
  offScales=drop(offScales); subKeyScales=cls; gvScales=null;
  const junior=getClassNum(cls)<=LEVEL_MAX_CLASS;
  offScales=onValue(ref(db,`grade_scales/${cls}`),
    snap=>{ gvScales=junior?{}:(snap.exists()?(snap.val()||{}):{}); paintWeek(); paintSubject(); paintJournal(); },
    ()=>{ gvScales={}; paintWeek(); paintSubject(); paintJournal(); });
}

// ПРОФІЛЬ ГОТОВИЙ НЕ ОДРАЗУ. При вході кабінет малює все підряд, а клас і
// ключ дитини в цю мить ще дочитуються. Підписуватися нема на що — тому
// чекаємо на дитину й пробуємо знову. Недовго: якщо її справді немає,
// чесне «не визначено» краще за вічний спінер.
let gvRetry=null;
const RETRY_LIMIT=14;

// ЧОМУ МАЛО ЗНАТИ КЛАС І ДИТИНУ.
//
// Коментарі й реакції лежать у вузлах класу під КЛЮЧЕМ учня зі списку
// класу (-P-K75Gb…), а не під іменем. Цей ключ дає stuId() — із довідника
// класу, який кабінет дочитує окремо й пізніше, ніж малює екран.
//
// Поки довідника немає, stuId() повертає null, і mySid() відкочується на
// ідентифікатор із профілю або взагалі на імʼя. Дані при цьому приходять
// правильні — просто свій рядок у них шукається під чужим ключем, і
// батько бачить «Цього тижня оцінок і коментарів немає» над днем, у
// якому вчитель залишив коментар. Саме це й було видно при перезавантаженні
// сторінки на вкладці «Оцінки»: заходиш на вкладку — все на місці (довідник
// уже дочитано), перезавантажуєш — порожньо.
//
// Тому не малюємо, доки довідник не приїхав. getStudentDir() або віддасть
// уже прочитане, або дочитає — і тоді малюємо один раз, з правильним ключем.
function waitForDir(cls, attempt, again){
  if(hasStudentDir(cls)) return true;
  if(attempt>=RETRY_LIMIT) return true;   // довше не чекаємо: краще показати з тим, що є
  getStudentDir(cls).then(()=>again(attempt+1)).catch(()=>{ planRetry(attempt, again); });
  return false;
}

function planRetry(attempt, run){
  if(attempt>=RETRY_LIMIT) return false;
  clearTimeout(gvRetry);
  gvRetry=setTimeout(()=>run(attempt+1), attempt<4?250:600);
  return true;
}
function stopRetry(){ clearTimeout(gvRetry); gvRetry=null; }

// ── ЧИСТА ЧАСТИНА ───────────────────────────────────────────────
// Усе нижче — без бази й без DOM, щоб перевірялося тестами.

// Дзеркало: {місяць: {предмет: {дата: {v,t}}}} → пласкі записи.
export function flatGrades(mirror){
  const out = [];
  for(const ym in (mirror || {})){
    for(const subj in (mirror[ym] || {})){
      for(const date in (mirror[ym][subj] || {})){
        const cell = mirror[ym][subj][date] || {};
        // Порожня клітинка лишається в дзеркалі після видалення оцінки.
        // Якщо її не відсіяти, у тижні з'являться рядки-привиди: предмет
        // є, оцінки немає.
        if(cell.v === undefined || cell.v === null || cell.v === '') continue;
        out.push({ date, day:journalBaseDate(date), slot:journalSlot(date),
          subj, v: cell.v, t: cell.t || '', workPhotos:cell.workPhotos||[] });
      }
    }
  }
  return out;
}

// Оцінки за тиждень, згруповані по днях. Дні подаються списком, щоб
// функція не знала нічого про календар і вихідні.
export function gradesByDay(mirror, days){
  const want = new Set(days || []);
  const byDay = {};
  flatGrades(mirror).forEach(g => {
    if(!want.has(g.day)) return;
    (byDay[g.day] ||= []).push(g);
  });
  for(const d in byDay) byDay[d].sort((a,b) => a.subj.localeCompare(b.subj,'uk'));
  return byDay;
}

// Перелік предметів, де взагалі є оцінки. Порожній селектор кращий за
// селектор із предметами, у яких нічого немає.
export function subjectsWithGrades(mirror){
  return [...new Set(flatGrades(mirror).map(g => g.subj))].sort((a,b)=>a.localeCompare(b,'uk'));
}

// Усі оцінки з предмета + середній бал.
//
// Середнє рахує calculateStudentWeightedAvg із common.js — та сама
// функція, якою користується вчитель. Їй потрібні дві мапи «ключ →
// значення», тож складаємо їх із дат.
export function subjectStats(mirror, subj, cls){
  const rows = flatGrades(mirror).filter(g => g.subj === subj)
                 .sort((a,b) => a.date.localeCompare(b.date));
  const vals = {}, types = {};
  const junior=cls&&getClassNum(cls)<=LEVEL_MAX_CLASS;
  rows.forEach(r => {
    if(junior&&Number(r.v)>6)return;
    vals[r.date] = r.v; types[r.date] = r.t || 'П';
  });
  // Середній — поточної теми: після тематичної рахунок починається заново.
  const topics = topicBreakdown(vals, types);
  const avg = topics.current.avg;
  // Скільки оцінок реально лягло в розрахунок: літера без числового
  // відповідника (щось нестандартне) у середнє не потрапляє, і мовчати
  // про це не можна — інакше «3 оцінки, середній 5.0» виглядає як помилка.
  const counted = topics.current.count;
  const thematic = topics.thematic;
  const thN = thematic.map(x => x.n).filter(n => n !== null);
  const thematicMean = thN.length ? thN.reduce((a,b)=>a+b,0)/thN.length : null;
  return { rows, avg, counted, since: topics.current.from, thematic, thematicMean };
}

// ── ПОКАЗ ───────────────────────────────────────────────────────

const p2 = n => String(n).padStart(2,'0');
function weekDays(monday){
  const [y,m,d] = String(monday).split('-').map(Number);
  const dt = new Date(y, m-1, d), out = [];
  // Пн–Пт: у вихідні уроків немає, а порожні заголовки лише розтягують екран.
  for(let i=0;i<5;i++){
    out.push(`${dt.getFullYear()}-${p2(dt.getMonth()+1)}-${p2(dt.getDate())}`);
    dt.setDate(dt.getDate()+1);
  }
  return out;
}
const human = ds => { const [,m,d] = ds.split('-'); return `${d}.${m}`; };
// dayNamesUA — мапа за англійською назвою, а не масив за номером: індекс
// із getDay() треба спершу перекласти через dayKeys. Так само це робить
// homework.js — другого способу в проєкті бути не повинно.
const dayName = ds => {
  const [y,m,d] = ds.split('-').map(Number);
  return dayNamesUA[dayKeys[new Date(y, m-1, d).getDay()]] || '';
};

// Своє значення з вузла «{учень: значення}»: запис міг лягти і під
// ідентифікатором, і під імʼям — так само, як у решті кабінету.
// Під яким саме ключем лежить свій запис — для відмітки «переглянуто»
function keyOf(map,sid,name,profileSid){
  if(!map) return '';
  sid=sid??gvSid; name=name??gvName; profileSid=profileSid??gvProfileSid;
  for(const k of [sid,profileSid,name]) if(k && map[k] !== undefined) return k;
  return '';
}
function mineOf(map,sid,name,profileSid){
  if(!map) return undefined;
  sid=sid??gvSid; name=name??gvName; profileSid=profileSid??gvProfileSid;
  if(sid && map[sid] !== undefined) return map[sid];
  if(profileSid && map[profileSid] !== undefined) return map[profileSid];
  return (name && map[name] !== undefined) ? map[name] : undefined;
}

function gradeChip(v, t, cls, numericScale){
  return `<span class="g-cell ${numericScale?'g-scale':gradeClass6(v)}" style="display:inline-flex;padding:4px 9px;border-radius:8px;gap:5px;">`
    + `<span class="g-val">${escHtml(displayGrade(v, cls, numericScale))}</span>`
    + (t ? `<span class="g-type">${escHtml(t)}</span>` : '') + `</span>`;
}

// ПЕРЕЗДАЧА — ЛИШЕ СЕМЕСТРОВОЇ ОЦІНКИ (рішення школи, 31.10.2026).
// Кнопка «↻ Перездати» тепер біля підсумкових («Огляд» → parent-student.js
// renderFinalGrades). Біля поточних оцінок кнопки немає; лишається тільки
// порожнє місце для СТАНУ заявки, якщо її подали раніше (до цього рішення),
// — hydrateRetakes підставить «⏳ подано» / «✓ перездача 24.10».
export const RETAKE_SEM_NOTE = 'Перездати можна лише семестрову оцінку — кнопка «↻ Перездати» біля неї в «Огляді».';
function retakeBtn(cls, subj, date, v, numericScale){
  if(v == null || String(v).trim() === '') return '';
  const who = currentUserData?.studentId || currentUserData?.studentName || '';
  return `<span class="rt-slot" data-c="${escHtml(cls)}" data-s="${escHtml(subj)}" data-d="${escHtml(date)}" data-w="${escHtml(who)}"></span>`;
}
export function retakeSemBtn(cls, subj, key, v, sid){
  if(v == null || String(v).trim() === '') return '';
  const who = sid || currentUserData?.studentId || currentUserData?.studentName || '';
  // Обгортка: після показу hydrateRetakes підмінить кнопку станом заявки,
  // якщо її вже подавали («⏳ подано», «✓ перездача 24.10», «не дозволено»)
  return `<span class="rt-slot" data-c="${escHtml(cls)}" data-s="${escHtml(subj)}" data-d="${escHtml(key)}" data-w="${escHtml(who)}"><button type="button" class="retake-btn" title="Попросити вчителя про перездачу семестрової оцінки"
     onclick="sendRetakeRequest('${escJs(cls)}','${escJs(subj)}','${escJs(key)}','${escJs(who)}','${escJs(String(v).trim().slice(0, 4))}')"><span class="rt-pill"><span class="rt-ic" aria-hidden="true">↻</span>Перездати</span></button></span>`;
}
// Стан своєї заявки на перездачу — замість кнопки. Читаємо ЛИСТКИ (лише
// свої заявки: увесь вузол класу родині закритий) і лише для оцінок із
// кнопкою — це одиниці на тиждень.
export function retakeChip(req){
  if(!req || typeof req !== 'object') return '';
  if(req.status === 'approved'){
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(req.retakeDate || '')) ? req.retakeDate.split('-').reverse().slice(0, 2).join('.') : '';
    const when = d ? d + (req.retakeTime ? ` о ${req.retakeTime}` : '') + (req.retakeNote ? ` (${req.retakeNote})` : '') : '';
    // Місце (примітку вчителя) — у підказці: мітка має лишатися короткою
    const dt = d + (req.retakeTime ? ` о ${req.retakeTime}` : '');
    return when ? `<span class="rt-chip ok" title="${escHtml('Перездача ' + when)}">✓ Перездача ${escHtml(dt)}</span>`
      : '<span class="rt-chip ok" title="Дату перездачі повідомить учитель">✓ Перездачу дозволено</span>';
  }
  if(req.status === 'rejected') return '<span class="rt-chip no">Перездачу не дозволено</span>';
  return '<span class="rt-chip wait" title="Заявка чекає рішення вчителя">⏳ Заявку подано</span>';
}
export async function hydrateRetakes(box){
  const slots = [...((box && box.querySelectorAll) ? box.querySelectorAll('.rt-slot') : [])];
  await Promise.all(slots.map(async el => {
    const { c, s, d, w } = el.dataset;
    if(!c || !s || !d || !w) return;
    try{
      const snap = await get(child(ref(db), `retake_requests/${c}/${s}/${d}/${w}`));
      if(snap.exists()) el.innerHTML = retakeChip(snap.val());
    }catch(e){ /* немає доступу чи мережі — лишаємо кнопку */ }
  }));
}
window.hydrateRetakes = hydrateRetakes;
window.retakeSemBtn = retakeSemBtn;

// Реакція на коментар: одна, повторне натискання знімає. Обрана — з
// підписом, щоб учитель і батьки однаково розуміли, що вона означає.
export function reactionRow(date, subj, mine, key){
  const btn = r => `<button type="button" class="cr-btn${mine===r.e?' on':''}" aria-pressed="${mine===r.e}" aria-label="${r.t}" data-tip="${r.t}"`
    + ` onclick="sendReaction('${escJs(date)}','${escJs(subj)}','${r.e}','${escJs(mine||'')}','${escJs(key||'')}')">${r.e}</button>`;
  const cur = COMMENT_REACTS.find(r => r.e === mine);
  return `<div class="cr-row">${COMMENT_REACTS.map(btn).join('')}${cur ? `<span class="cr-cur">${escHtml(cur.t)}</span>` : ''}</div>`;
}

// Вхідна точка: прив'язати підписки до поточної дитини й намалювати те,
// що вже прийшло. Викликається дашбордом, перемиканням вкладки та
// стрілками тижнів — усі три випадки тепер дешеві, бо мережі тут немає.
let gvTeachers = {};
function subscribeTeachers(cls){
  fetchSubjectTeachers(cls).then(map => {
    gvTeachers = map || {};
    paintWeek();
    paintSubject();
  }).catch(()=>{});
}

export function renderGradesWeek(weekStart, attempt=0){
  const box = document.getElementById(boxWeek());
  if(!box) return;
  const cls = getActiveClass();
  const sid = cls ? mySid(cls) : '';
  if(!cls || !sid){
    if(planRetry(attempt, n=>renderGradesWeek(weekStart,n))){
      if(!(box.innerHTML||'').trim()) box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
      return;
    }
    box.innerHTML = '<p class="empty-msg">Дитину не визначено.</p>'; return;
  }
  if(!waitForDir(cls, attempt, n=>renderGradesWeek(weekStart,n))){
    if(!(box.innerHTML||'').trim()) box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
    return;
  }
  stopRetry();
  gvCls=cls; gvSid=mySid(cls); gvName=currentUserData?.studentName||'';
  gvProfileSid=currentUserData?.studentId||'';
  gvWeek = weekStart || gvWeek || mondayOf(localDateString);
  subscribeScales(cls);
  subscribeMirror(cls,gvSid);
  subscribeWeek(cls,weekDays(gvWeek));
  subscribeTeachers(cls);
  paintWeek();
}

function paintWeek(){
  const box = document.getElementById(boxWeek());
  if(!box || !gvWeek || !gvCls) return;
  if(gvError){
    box.innerHTML = `<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити оцінки: ${escHtml(gvError)}</p>`;
    return;
  }
  // Ще не все приїхало. Малювати половину не можна: батько побачить
  // «коментарів немає» там, де вони просто ще в дорозі.
  if(gvMirror===null || gvComments===null || gvReactions===null){
    box.innerHTML = gvLastWeekHtml || '<p class="empty-msg is-loading">Завантаження...</p>';
    hydrateRetakes(box);
    return;
  }
  const days = weekDays(gvWeek), cls = gvCls;
  const byDay = gradesByDay(gvMirror, days);
  const total = days.reduce((n,d) => n + (byDay[d] ? byDay[d].length : 0), 0);

  const nav = `<div class="hw-nav">
      <button type="button" aria-label="Попередній тиждень" onclick="gvShiftWeek(-1)">←</button>
      <div class="hw-nav-mid"><b>${escHtml(human(days[0]))} – ${escHtml(human(days[4]))}</b>
        <span>${total ? `оцінок: ${total}` : 'оцінок немає'}</span></div>
      <button type="button" aria-label="Наступний тиждень" onclick="gvShiftWeek(1)">→</button>
    </div>
    ${gvWeek !== mondayOf(localDateString)
      ? `<button type="button" class="hw-today" onclick="gvShiftWeek(0)">Повернутися до поточного тижня</button>` : ''}`;

  const blocks = days.map(ds => {
    const items = byDay[ds] || [];
    const cmDay = (gvComments||{})[ds] || {};
    // Предмети дня: ті, де є оцінка, плюс ті, де є лише коментар —
    // коментар без оцінки теж адресований батькам.
    const subjs = [...new Set([...items.map(i=>i.subj),
      ...Object.keys(cmDay).filter(s => mineOf(cmDay[s]))])].sort((a,b)=>a.localeCompare(b,'uk'));
    if(!subjs.length) return '';
    const rows = subjs.map(s => {
      const grades=items.filter(i => i.subj === s);
      const cm = mineOf(cmDay[s]) || '';
      const cmKey = keyOf(cmDay[s]);
      const rx = mineOf(((gvReactions||{})[ds]||{})[s]) || null;
      const tName = gvTeachers[subjKey(s)] || gvTeachers[s.trim()];
      const tHtml = tName ? ` <span style="font-size:0.8rem;color:var(--brand-deep);font-weight:normal;">👩‍🏫 ${escHtml(tName)}</span>` : '';
      return `<li style="margin-bottom:9px;"><button type="button" class="gv-subj-link" data-subj="${escHtml(s)}" onclick="gvOpenSubject(this.dataset.subj)" title="Усі оцінки й графік з предмета">${escHtml(s)}</button>${tHtml}<br>`
        // Оцінка й її «Перездати» — одна група: інакше при кількох оцінках
        // за день кнопка переносилась на рядок нижче, під чужу оцінку
        + grades.map(g=>`<span class="g-pair">${gradeChip(g.v,g.t,cls,gvScales?.[s]?.max)
          +retakeBtn(cls,s,g.date,g.v,gvScales?.[s]?.max)}</span>`+renderWorkPhotos(g.workPhotos)).join(' ')
        + (cm ? `<div data-cm-cls="${escHtml(cls)}" data-cm-date="${escHtml(ds)}" data-cm-subj="${escHtml(s)}" data-cm-sid="${escHtml(cmKey)}" style="background:var(--surface-2);padding:5px 9px;border-radius:6px;font-style:italic;font-size:.88rem;margin-top:4px;">${escHtml(cm)}</div>`
                + reactionRow(ds, s, rx, cmKey) : '')
        + `</li>`;
    }).join('');
    return `<div class="gv-day"><div class="gv-day-head">${escHtml(dayName(ds))}, ${escHtml(human(ds))}</div>
      <ul class="list-dash" style="margin:0;">${rows}</ul></div>`;
  }).join('');

  gvLastWeekHtml = nav + (blocks || `<div class="ui-empty"><b>Цього тижня оцінок і коментарів немає</b>Щойно вчитель поставить оцінку чи напише коментар — вони зʼявляться тут.<br><button type="button" class="ui-btn ui-btn-q" onclick="gvShiftWeek(-1)">← Попередній тиждень</button></div>`);
  gvLastWeekHtml += `<p class="rt-sem-note">ℹ️ ${escHtml(RETAKE_SEM_NOTE)}</p>`;
  box.innerHTML = gvLastWeekHtml;
  hydrateRetakes(box);
  // Коментар, що побув на екрані, — «переглянуто» для вчителя (comments-view.js)
  window.observeCommentsSeen?.(box);
}
window.renderGradesWeek = renderGradesWeek;

window.gvShiftWeek = function(delta){
  const base = delta === 0 ? mondayOf(localDateString) : (gvWeek || mondayOf(localDateString));
  if(delta === 0) { gvWeek = base; }
  else {
    const [y,m,d] = base.split('-').map(Number);
    const dt = new Date(y, m-1, d); dt.setDate(dt.getDate() + delta*7);
    gvWeek = `${dt.getFullYear()}-${p2(dt.getMonth()+1)}-${p2(dt.getDate())}`;
  }
  renderGradesWeek(gvWeek);
};

// ── ЗА ПРЕДМЕТОМ ────────────────────────────────────────────────
export function renderGradesSubject(subj, attempt=0){
  const box = document.getElementById(boxSubj());
  if(!box) return;
  const cls = getActiveClass();
  const sid = cls ? mySid(cls) : '';
  if(!cls || !sid){
    if(planRetry(attempt, n=>renderGradesSubject(subj,n))){
      if(!(box.innerHTML||'').trim()) box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
      return;
    }
    box.innerHTML = '<p class="empty-msg">Дитину не визначено.</p>'; return;
  }
  if(!waitForDir(cls, attempt, n=>renderGradesSubject(subj,n))){
    if(!(box.innerHTML||'').trim()) box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
    return;
  }
  stopRetry();
  gvCls=cls; gvSid=mySid(cls); gvName=currentUserData?.studentName||'';
  gvProfileSid=currentUserData?.studentId||'';
  if(subj) gvSubject = subj;
  subscribeScales(cls);
  subscribeMirror(cls,gvSid);
  paintSubject();
}

function paintSubject(){
  const box = document.getElementById(boxSubj());
  if(!box || !gvCls) return;
  if(gvError){
    box.innerHTML = `<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити: ${escHtml(gvError)}</p>`;
    return;
  }
  if(gvMirror===null){
    box.innerHTML = gvLastSubjHtml || '<p class="empty-msg is-loading">Завантаження...</p>';
    hydrateRetakes(box);
    return;
  }
  // 📊 Підсумок (class-stats.js): пропуски, запізнення, предмети з низьким балом
  window.renderFamilyStats?.(isPupil()?'s':'p', gvCls, gvSid, gvName, gvMirror, gvScales || {});
  // 🏅 Шлях до похвального листа (honor-path.js) — лише батькам. Без шкал
  // 10 із 12 виглядало б як 10 із 6, тож чекаємо на них
  if(!isPupil() && gvScales) window.renderHonorPath?.(gvCls, gvSid, gvName, gvMirror, gvScales);
  const cls = gvCls, scales = gvScales || {};
  const subjects = subjectsWithGrades(gvMirror);
  if(!subjects.length){ gvLastSubjHtml=''; box.innerHTML = '<p class="empty-msg">Оцінок ще немає.</p>'; return; }
  gvSubject = gvSubject || subjects[0];
  if(!subjects.includes(gvSubject)) gvSubject = subjects[0];

  const tName = gvTeachers[subjKey(gvSubject)] || gvTeachers[gvSubject.trim()];
  const tHtml = tName ? `<div style="font-size:.82rem;color:var(--brand-deep);font-weight:600;margin:-3px 0 9px 0;">👩‍🏫 Вчитель: ${escHtml(tName)}</div>` : '';

  const sel = `<select onchange="renderGradesSubject(this.value)" style="width:100%;margin-bottom:9px;">`
    + subjects.map(s => `<option value="${escHtml(s)}"${s===gvSubject?' selected':''}>${escHtml(s)}</option>`).join('')
    + `</select>` + tHtml;

  const { rows, avg, counted, since, thematic, thematicMean } = subjectStats(gvMirror, gvSubject, cls);
  const scaleMax=scales?.[gvSubject]?.max||null;
  const avgTxt = avg === null ? '—' : avg.toFixed(2);
  // Підпис під числом обовʼязковий. Батьки читають будь-яке середнє як
  // «яка буде оцінка в табелі», а підсумкову ставить учитель — і має
  // ставити її сам, а не підтверджувати пораховане порталом.
  const head = `<div style="background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:12px;margin-bottom:11px;text-align:center;">
      <div style="font-size:1.9rem;font-weight:800;color:var(--purple,var(--brand-deep));line-height:1.1;">${escHtml(avgTxt)}</div>
      <div style="font-size:.78rem;color:var(--ink-2);margin-top:3px;">${since?`середній бал поточної теми (після тематичної ${escHtml(human(journalBaseDate(since)))})`:'середній бал'} з предмета «${escHtml(gvSubject)}»
        · оцінок у розрахунку: ${counted} · ${getClassNum(cls)<=LEVEL_MAX_CLASS?'рівні П/С/Д/В':`шкала: 1–${scaleMax||6}`}</div>
      ${thematic.length?`<div style="font-size:.8rem;color:var(--brand-deep);margin-top:6px;">📘 Тематичні: ${thematic.map(x=>escHtml(String(displayGrade(x.v, cls, scaleMax)))).join(', ')}${thematicMean!==null?` · середнє <b>${thematicMean.toFixed(2)}</b>`:''}</div>`:''}
      <div style="font-size:.75rem;color:var(--ink-3);margin-top:5px;">Це не підсумкова оцінка й не прогноз:
        підсумкову виставляє вчитель.</div>
    </div>`;

  const list = rows.length
    ? `<ul class="list-dash" style="margin:0;">` + rows.slice().reverse().map(r =>
        `<li style="display:flex;align-items:center;gap:9px;padding:5px 0;flex-wrap:wrap;">
           <span style="color:var(--ink-3);font-size:.82rem;min-width:52px;">${escHtml(human(r.day))}${r.slot>1?` · ${r.slot}`:''}</span>
           ${gradeChip(r.v, r.t, cls, scaleMax)}${retakeBtn(cls, gvSubject, r.date, r.v, scaleMax)}${renderWorkPhotos(r.workPhotos)}
           <span style="font-size:.75rem;color:var(--ink-3);">${r.t===THEMATIC ? '📘 тематична' : r.t ? `вага ×${escHtml(String(getGradeWeight(r.t)))}` : ''}</span>
         </li>`).join('') + `</ul>`
    : '<p class="empty-msg">З цього предмета оцінок ще немає.</p>';

  // 📈 Графік: середній по місяцях + усі оцінки + поріг (grade-trend.js)
  const junior=getClassNum(cls)<=LEVEL_MAX_CLASS, mx=junior?6:Number(scaleMax)||6;
  const thr=junior||mx===6?3:mx===12?4:mx/3;
  const chart=trendChartSVG(rows.map(r=>({date:r.date,v:r.v,t:r.t})),{max:junior?5:mx,min:junior?2:1,thr,levels:junior});
  const gm={},tm={};rows.forEach(r=>{gm[r.date]=r.v;tm[r.date]=r.t||'П';});
  const tinfo=trendInfo(monthlySeries(gm,tm),mx);
  const chartHtml=chart?`<div class="gt-card"><div class="gt-head"><b>📈 Як змінюється середній бал</b>${trendBadge(tinfo,mx)}</div>${chart}
      <div class="gt-legend"><span><i class="gt-k-line"></i>середній за місяць</span><span><i class="gt-k-dot"></i>оцінка</span><span><i class="gt-k-th"></i>тематична</span><span><i class="gt-k-thr"></i>поріг низького балу</span></div></div>`:'';
  gvLastSubjHtml = sel + head + chartHtml + `<ul class="list-dash" style="margin:0 0 9px 0;">${renderGradeFormulaInfo()}</ul>` + list;
  gvLastSubjHtml += `<p class="rt-sem-note">ℹ️ ${escHtml(RETAKE_SEM_NOTE)}</p>`;
  box.innerHTML = gvLastSubjHtml;
  hydrateRetakes(box);
}
window.renderGradesSubject = renderGradesSubject;

// ── ЖУРНАЛ: ЯК У ВЧИТЕЛЯ ───────────────────────────────────────
// Таблиця за місяць: рядки — предмети, стовпці — дні, у клітинці оцінка з
// типом роботи (тематична — в рамці). Праворуч — середній за місяць тією
// самою формулою, що й усюди (calculateStudentWeightedAvg).
//
// СТОВПЦІ — ЛИШЕ ДНІ З ОЦІНКАМИ. У вчителя стовпець — кожен урок, бо він
// ставить оцінки. Батькові 22 робочі дні, з яких 15 порожні, на телефоні
// означали б горизонтальну прокрутку заради пустоти.
//
// Дані — те саме дзеркало дитини, що й для «Тижня» і «Предмета»: нових
// читань і нових правил немає.
let gvJMonth = '', gvJScrolled = '', gvJScrollX = 0;
const DAY_SHORT = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const hasGrades = (mirror, ym) => flatGrades({ [ym]: (mirror || {})[ym] || {} }).length > 0;
// Місяці з оцінками + поточний, по порядку
export function journalMonths(mirror, today){
  const set = new Set(Object.keys(mirror || {}).filter(ym => hasGrades(mirror, ym)));
  set.add(String(today).slice(0, 7));
  return [...set].filter(ym => /^\d{4}-\d{2}$/.test(ym)).sort();
}
// {subjects, days, cells: {предмет: {день: [оцінки]}}, avg: {предмет: число|null}}
export function journalGrid(mirror, ym, cls){
  const junior = cls && getClassNum(cls) <= LEVEL_MAX_CLASS;
  const rows = flatGrades({ [ym]: (mirror || {})[ym] || {} });
  const cells = {}, vals = {}, types = {};
  rows.forEach(g => {
    ((cells[g.subj] ||= {})[g.day] ||= []).push(g);
    if(junior && Number(g.v) > 6) return;
    (vals[g.subj] ||= {})[g.date] = g.v; (types[g.subj] ||= {})[g.date] = g.t || 'П';
  });
  for(const subj in cells) for(const d in cells[subj]) cells[subj][d].sort((a, b) => a.slot - b.slot);
  const subjects = Object.keys(cells).sort((a, b) => a.localeCompare(b, 'uk'));
  const days = [...new Set(rows.map(g => g.day))].sort();
  const avg = {};
  subjects.forEach(subj => {
    avg[subj] = vals[subj] ? calculateStudentWeightedAvg(vals[subj], types[subj]) : null;
    // За місяць лише тематична: поточних немає, і «—» поруч із оцінкою
    // виглядало б як помилка. Показуємо саму тематичну (середнє, якщо їх кілька).
    if(avg[subj] === null && vals[subj]){
      const th = Object.keys(vals[subj]).filter(k => types[subj][k] === THEMATIC).map(k => levelNum(vals[subj][k])).filter(n => n !== null);
      if(th.length) avg[subj] = th.reduce((a, b) => a + b, 0) / th.length;
    }
  });
  return { subjects, days, cells, avg };
}
export function renderGradesJournal(attempt=0){
  const box = document.getElementById(boxJournal());
  if(!box) return;
  const cls = getActiveClass();
  const sid = cls ? mySid(cls) : '';
  if(!cls || !sid){
    if(planRetry(attempt, n=>renderGradesJournal(n))){
      if(!(box.innerHTML||'').trim()) box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
      return;
    }
    box.innerHTML = '<p class="empty-msg">Дитину не визначено.</p>'; return;
  }
  if(!waitForDir(cls, attempt, n=>renderGradesJournal(n))){
    if(!(box.innerHTML||'').trim()) box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
    return;
  }
  stopRetry();
  gvCls=cls; gvSid=mySid(cls); gvName=currentUserData?.studentName||'';
  gvProfileSid=currentUserData?.studentId||'';
  subscribeScales(cls);
  subscribeMirror(cls,gvSid);
  paintJournal();
}
function paintJournal(){
  const box = document.getElementById(boxJournal());
  if(!box || !gvCls) return;
  if(gvError){ box.innerHTML = `<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити оцінки: ${escHtml(gvError)}</p>`; return; }
  if(gvMirror === null){ if(!(box.innerHTML||'').trim()) box.innerHTML = '<p class="empty-msg is-loading">Завантаження...</p>'; return; }
  const cls = gvCls, months = journalMonths(gvMirror, localDateString);
  if(!gvJMonth || !months.includes(gvJMonth)){
    // Поточний місяць; якщо в ньому ще порожньо (1-ше число) — останній з оцінками
    const cur = String(localDateString).slice(0, 7);
    const withGrades = months.filter(ym => hasGrades(gvMirror, ym));
    gvJMonth = withGrades.includes(cur) || !withGrades.length ? cur : withGrades[withGrades.length - 1];
  }
  const i = months.indexOf(gvJMonth);
  const { subjects, days, cells, avg } = journalGrid(gvMirror, gvJMonth, cls);
  const nav = `<div class="hw-nav">
      <button type="button" aria-label="Попередній місяць" onclick="gvShiftJournal(-1)" ${i <= 0 ? 'disabled' : ''}>←</button>
      <div class="hw-nav-mid"><b>${escHtml(monthLabel(gvJMonth))} ${escHtml(gvJMonth.slice(0, 4))}</b><span>${days.length ? `днів з оцінками: ${days.length}` : 'оцінок немає'}</span></div>
      <button type="button" aria-label="Наступний місяць" onclick="gvShiftJournal(1)" ${i >= months.length - 1 ? 'disabled' : ''}>→</button>
    </div>`;
  if(!subjects.length){
    box.innerHTML = nav + '<div class="ui-empty"><b>Цього місяця оцінок ще немає</b>Щойно вчитель поставить оцінку, вона з’явиться в журналі.</div>';
    return;
  }
  const junior = getClassNum(cls) <= LEVEL_MAX_CLASS;
  const head = `<tr><th class="sn">Предмет</th>${days.map(d =>
      `<th title="${escHtml(dayName(d))}, ${escHtml(human(d))}">${escHtml(d.slice(8))}<br><small>${DAY_SHORT[new Date(d + 'T12:00:00').getDay()]}</small></th>`
    ).join('')}<th class="avg-col" title="Середній за місяць: Σ(оцінка × коефіцієнт) / Σ(коефіцієнт)">Сер.</th></tr>`;
  const body = subjects.map(subj => {
    const scale = gvScales?.[subj]?.max;
    const a = avg[subj];
    const aTxt = a === null ? '—' : junior ? displayGrade(String(Math.max(2, Math.round(a))), cls) : a.toFixed(1);
    return `<tr><td class="sn"><button type="button" class="gv-subj-link" data-subj="${escHtml(subj)}" onclick="gvOpenSubject(this.dataset.subj)" title="Усі оцінки й графік з предмета">${escHtml(subj)}</button></td>${
      days.map(d => `<td>${((cells[subj] || {})[d] || []).map(g => {
        const shown = displayGrade(g.v, cls, scale);
        return `<span class="g-cell ${scale ? 'g-scale' : gradeClass6(g.v)}${g.t === THEMATIC ? ' g-thematic' : ''}" title="${escHtml(human(d))} · ${escHtml(shown)}${g.t ? ` · ${escHtml(g.t)}` : ''}${g.workPhotos?.length ? ' · є фото роботи' : ''}"><span class="g-val">${escHtml(shown)}</span>${g.t ? `<span class="g-type">${escHtml(g.t)}</span>` : ''}</span>`;
      }).join('')}</td>`).join('')}<td class="avg-col">${escHtml(aTxt)}</td></tr>`;
  }).join('');
  box.innerHTML = nav + `<div class="journal-wrap pj-wrap"><table class="journal-table pj-table" lang="uk"><thead>${head}</thead><tbody>${body}</tbody></table></div>
    <p class="cst-note"><span>Під оцінкою — тип роботи; у рамці — тематична.</span> <span>Натисніть на предмет — усі оцінки, фото робіт і графік.</span></p>`;
  // Свіжі дні — праворуч: на телефоні одразу показуємо кінець місяця.
  // Лише при першому показі місяця: таблиця перемальовується на кожну
  // нову оцінку, і людину, що гортає назад, не можна відкидати в кінець.
  const wrap = box.querySelector('.pj-wrap');
  // Прихована вкладка має нульову ширину — прокрутка там нічого не дасть.
  // Тоді не позначаємо місяць прокрученим: grPane перемалює журнал, щойно
  // вкладку відкриють (ui-today.js).
  if(wrap && gvJScrolled !== gvJMonth && wrap.clientWidth){ wrap.scrollLeft = wrap.scrollWidth; gvJScrolled = gvJMonth; }
  else if(wrap) wrap.scrollLeft = gvJScrollX;
  if(wrap) wrap.addEventListener('scroll', () => { gvJScrollX = wrap.scrollLeft; }, { passive: true });
}
window.renderGradesJournal = renderGradesJournal;
window.gvShiftJournal = function(delta){
  if(!gvMirror) return;
  const months = journalMonths(gvMirror, localDateString);
  const i = months.indexOf(gvJMonth) + delta;
  if(i < 0 || i >= months.length) return;
  gvJMonth = months[i]; paintJournal();
};

// Завершення старих запитів після перемикання дитини не має перемалювати
// екран нової дитини, навіть якщо відповідь із бази прийшла пізніше.
// Перемкнули дитину — підписки вели до попередньої. Знімаємо всі, чистимо
// показане й малюємо заново вже під нову.
export function resetGradesCache(){
  stopRetry();
  stopGradesListeners();
  gvSubject=''; gvWeek=null; gvError=''; gvJMonth=''; gvJScrolled=''; gvJScrollX=0;
  gvLastWeekHtml=''; gvLastSubjHtml='';
  gvCls=gvSid=gvName=gvProfileSid='';
}
window.resetGradesCache = resetGradesCache;

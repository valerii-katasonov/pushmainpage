// ═══════════════════════════════════════════════════════════
// usage.js — «📊 Використання порталу»: чим учителі користуються, а чим ні.
//
// НАВІЩО. Функцій у кабінеті вчителя десятки, і без цифр не видно, що
// прижилося, що варто пояснити на нараді, а що — спростити чи прибрати.
//
// ЩО РАХУЄМО (лише факт «користувався функцією цього дня», без змісту):
//   usage/{РРРР-ММ}/{uid}/{функція} = кількість днів, коли нею користувалися.
//   Один запис на функцію на день на пристрої — не кожен клік: так і база
//   не росте, і цифра чесна («днів користування»), а не «скільки разів
//   натискав». Рахуємо лише ролі вчителів.
//
// ЯК ЛОВИМО. Один слухач кліків на документі: беремо назву функції з
// onclick кнопки (openQuickJournal(...) → «Швидкий журнал»). Нічого не
// обгортаємо — модулі можуть перевизначати window.* коли завгодно, а
// атрибут onclick лишається тим самим. Плюс розгортання карток (ontoggle)
// і рядки списку класу (вони без onclick).
//
// ІСТОРІЯ ДО ЗАПУСКУ. Дії, що вже пишуться в audit_log (оцінки, ДЗ,
// відвідуваність, коментарі…), звіт підтягує й за минулі місяці.
// Відкриття екранів рахуються з 15.11.2026.
//
// БАЧИТЬ лише адміністрація (правила: usage → ADMIN). Учитель пише тільки
// у свою гілку. Зберігається 1 рік — старіші місяці стирає звіт директора.
// Учителів повідомлено через privacy.pdf (Доповнення від 16.11.2026).
// ═══════════════════════════════════════════════════════════
import { ref, get, child, update, increment, query, orderByKey, endBefore } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-database.js";
import { db, auth, currentUserData, isTeacherRole, getUserRoles, TEACHER_ROLES, localDateString,
         getUsersSnap, escHtml, showToast } from './common.js';

export const USAGE_SINCE = '2026-11-15';

// Каталог функцій учителя. fn — назви з onclick; tab — вкладка;
// au — дії з audit_log, що теж означають «користувався».
export const FEATURES = [
  { k:'qj',        l:'⚡ Швидкий журнал',          fn:['openQuickJournal','saveQuickJournal'], au:['quick_journal'] },
  { k:'work',      l:'📝 Оцінки за роботу',        fn:['openGroupGrades'],           au:['group_grades'] },
  { k:'journal',   l:'📖 Журнал',                   fn:['openJournalModal','openJournalForGrading','openSemesterGrades','saveSemesterGrades','openSemesterCell','openClassReport'], au:['grade_set','grade_del','semester_grade'] },
  { k:'att',       l:'🚨 Відвідуваність',           fn:['teacherMarkAbsent','setAttDate'],       au:['attendance','attendance_clear'] },
  { k:'topic',     l:'✏️ Тема уроку',               fn:['saveLessonTopic'],                      au:[] },
  { k:'hw',        l:'📚 Домашнє завдання',         fn:['saveHomework','hwdSave','doHwCopy','openHwCopy'], au:['homework'] },
  { k:'ai_hw',     l:'✨ ДЗ із ШІ',                 fn:['generateHomeworkAI'],                   au:[] },
  { k:'hw_done',   l:'📥 Здані роботи',             fn:['openHwDoneView'],                       au:[] },
  { k:'comment',   l:'💬 Коментарі учням',          fn:['saveComment','openCommentsView'],       au:['comment'] },
  { k:'sticker',   l:'🌟 Наліпки',                  fn:['giveStickerToStudent','openStickerBatch','openStickerStatsModal'], au:['sticker_remove'] },
  { k:'behavior',  l:'🤝 Поведінка',                fn:['saveBehaviorGrade'],                    au:[] },
  { k:'student',   l:'👤 Картка учня',              fn:['openStudentSheet','tsOpen360','openStudent360','openClassCards'], au:['card_edit'], auPartial:true },
  { k:'stats',     l:'📈 Статистика класу',         fn:['openClassStats'],                       au:[], ct:true },
  { k:'exams',     l:'📅 Контрольні',               fn:['openExamsCalendar'],                    au:[] },
  { k:'plan',      l:'📋 Календарне планування',    fn:['saveCurriculumToDb'],                   au:['curriculum','curriculum_alias','curriculum_bind','curriculum_drop'] },
  { k:'alt',       l:'🔁 Чергування уроків',        fn:['openAltCard','setAltGroup','goAltCard'], au:[] },
  { k:'chour',     l:'🕘 Класна година',            fn:['openClassHourCard','saveClassHour'],    au:[], ct:true },
  { k:'broadcast', l:'✉️ Повідомлення класу',       fn:['openClassBroadcast','sendClassBroadcast'], au:['broadcast'] },
  { k:'chat',      l:'💬 Чат',                      fn:['openChatModal','openChatPicker','sendInboxMessage'], au:['chat'], auPartial:true },
  { k:'retake',    l:'🔄 Перездачі',                fn:['openRetakeRequestsModal'],              au:[] },
  { k:'consult',   l:'🗓 Консультації',             fn:['openConsultTeacher'],                   au:[] },
  { k:'trainers',  l:'🎯 Тренажери',                fn:['openTrainers'],                         au:[] },
  { k:'textbook',  l:'📗 Підручники',               fn:['saveTextbook'],                         au:[] },
  { k:'news',      l:'📰 Новини',      tab:'news',  fn:['openNewsComposer'],                     au:['announcement'] },
  { k:'sched',     l:'🗓️ Розклад',     tab:'sched', fn:['printClassSchedule','openVisualMatrixModal'], au:[] },
  { k:'meals',     l:'🍽️ Їжа',         tab:'meals', fn:['renderStaffMeals'],                     au:['staff_meal'], auPartial:true },
  { k:'search',    l:'🔎 Пошук',                    fn:['openSearch'],                           au:[] },
];
// Що рахуємо з самих даних (хто автор) — див. factsFromData
export const DATA_FEATURES = ['hw', 'comment', 'sticker', 'exams', 'textbook', 'consult'];
// Наскільки можна вірити цифрі: 'data' — з того, що вчитель створив;
// 'audit' — із журналу дій; 'view' — лише з відкриттів кнопок
// auPartial — журнал бачить лише рідкісну дію (чат: створення розмови, а не
// листування; картка: лише зміну), а звичайне користування — тільки відкриття
export const sourceOf = f => DATA_FEATURES.includes(f.k) ? 'data' : (f.au && f.au.length && !f.auPartial ? 'audit' : 'view');
// Функції, які відкривають НЕ лише кнопкою з onclick: зі сповіщення, з
// банера «Нове повідомлення», з меню «Ще», з іншого вікна. Їх рахуємо в
// момент самого відкриття — інакше чат, відкритий із push, був би «ніхто».
// Лише ті, що їх викликає людина; автоматичні (перемальовки) — не тут.
export const WRAP_FNS = ['openChatModal', 'openChatPicker', 'sendInboxMessage', 'openRetakeRequestsModal', 'openConsultTeacher',
  'openExamsCalendar', 'openQuickJournal', 'openJournalModal', 'openClassBroadcast', 'openTrainers', 'openHwDoneView',
  'openCommentsView', 'openStickerBatch', 'openStickerStatsModal', 'openClassStats', 'openClassCards', 'openNewsComposer',
  'generateHomeworkAI', 'openHwCopy', 'openVisualMatrixModal', 'printClassSchedule', 'openSearch', 'openGroupGrades'];
const BY_FN = {}, BY_TAB = {}, BY_AU = {};
FEATURES.forEach(f => {
  (f.fn || []).forEach(n => { BY_FN[n] = f.k; });
  if(f.tab) BY_TAB[f.tab] = f.k;
  (f.au || []).forEach(a => { BY_AU[a] = f.k; });
});

// onclick="switchTab('teacher-screen','news',this);renderStaffMeals()" → ['news'-функція, 'meals'…]
export function featuresFromHandler(code){
  const out = new Set();
  String(code || '').split(';').forEach(part => {
    const m = /^\s*(?:window\.)?([A-Za-z_$][\w$]*)\s*\(([^)]*)/.exec(part);
    if(!m) return;
    // Перемикач «Урок / Робота» у швидкому журналі: «Робота» — це оцінки за
    // роботу, а повернення в «Урок» нічого нового не відкриває
    if(m[1] === 'qjSwitch'){ if(/'work'|"work"/.test(m[2])) out.add('work'); return; }
    if(m[1] === 'switchTab' || m[1] === 'openTabByKey'){
      const args = [...m[2].matchAll(/'([^']*)'|"([^"]*)"/g)].map(a => a[1] ?? a[2]);
      if(args[0] === 'teacher-screen' && BY_TAB[args[1]]) out.add(BY_TAB[args[1]]);
      return;
    }
    if(BY_FN[m[1]]) out.add(BY_FN[m[1]]);
  });
  return [...out];
}

// ── Запис ───────────────────────────────────────────────────────
const SEEN_KEY = 'push_use_seen';
// Пам'ять сесії — основна (працює й там, де localStorage закритий:
// приватне вікно), localStorage — щоб не рахувати двічі після перезаходу.
let memSeen = null;
// Окремо для кожного акаунта: на спільному компʼютері у вчительській
// функцію, яку вже відкрив один учитель, інакше не зараховувало б іншому.
function seenToday(uid){
  if(memSeen && memSeen.d === localDateString && memSeen.u === uid) return memSeen;
  let v = null;
  try{ v = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null'); }catch(e){}
  memSeen = (v && v.d === localDateString && v.u === uid && Array.isArray(v.k)) ? v : { d: localDateString, u: uid, k: [] };
  return memSeen;
}
// Учитель — за БУДЬ-ЯКОЮ своєю роллю (roles), а не лише активною (role):
// учителька-мама з role 'parent' у профілі інакше не рахувалась би ніколи
export const isTeacherAcc = u => !!u && (isTeacherRole(u.role) || getUserRoles(u).some(r => isTeacherRole(r)));
// Стан для перевірки в консолі браузера: usageDebug()
const dbg = { calls: 0, skipped: '', writes: 0, lastError: '', lastKey: '' };
export function trackUse(k){
  dbg.calls++; dbg.lastKey = k || '';
  const u = currentUserData, uid = auth && auth.currentUser && auth.currentUser.uid;
  if(!k){ dbg.skipped = 'немає функції'; return false; }
  if(!u || !uid){ dbg.skipped = 'не увійшли'; return false; }
  if(!isTeacherAcc(u)){ dbg.skipped = 'не вчитель: ' + (u.role || '—'); return false; }
  const seen = seenToday(uid);
  if(seen.k.includes(k)){ dbg.skipped = 'уже враховано сьогодні'; return false; }
  seen.k.push(k);
  const save = () => { try{ localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); }catch(e){} };
  save();
  update(ref(db), { [`usage/${localDateString.slice(0, 7)}/${uid}/${k}`]: increment(1) })
    .then(() => { dbg.writes++; dbg.lastError = ''; })
    .catch(e => {
      // Не записалось — не вважаємо врахованим: спробуємо при наступному відкритті
      dbg.lastError = (e && e.message) || String(e);
      seen.k = seen.k.filter(x => x !== k); save();
      console.warn('[usage] не записано:', k, dbg.lastError);
    });
  return true;
}
window.usageDebug = () => {
  const u = currentUserData || {};
  return { ...dbg, uid: auth && auth.currentUser && auth.currentUser.uid, role: u.role, roles: getUserRoles(u), teacher: isTeacherAcc(u),
    today: seenToday(auth && auth.currentUser && auth.currentUser.uid).k };
};
window.trackUse = trackUse;

// Обгортка самої функції: рахує, хоч би звідки її викликали. Модулі можуть
// перевизначити window.* пізніше — тому перевіряємо ще кілька разів.
export function wrapTracked(win = (typeof window !== 'undefined' ? window : null)){
  if(!win) return 0;
  let n = 0;
  for(const name of WRAP_FNS){
    const fn = win[name], k = BY_FN[name];
    if(typeof fn !== 'function' || fn.__usage || !k) continue;
    const w = function(...a){ try{ trackUse(k); }catch(e){} return fn.apply(this, a); };
    w.__usage = true;
    win[name] = w; n++;
  }
  return n;
}
function boot(){
  if(typeof document === 'undefined') return;
  [0, 1500, 5000, 15000].forEach(ms => setTimeout(() => wrapTracked(), ms));
  document.addEventListener('click', e => {
    const t = e.target && e.target.closest ? e.target : null;
    if(!t) return;
    if(t.closest('#ts-list .ts-row')) trackUse('student');
    const el = t.closest('[onclick]');
    if(el) featuresFromHandler(el.getAttribute('onclick')).forEach(trackUse);
  }, true);
  // <details ontoggle="if(this.open)openAltCard()"> — toggle не спливає, але
  // фаза перехоплення на документі його бачить
  document.addEventListener('toggle', e => {
    const d = e.target;
    if(d && d.open && d.getAttribute) featuresFromHandler((d.getAttribute('ontoggle') || '').replace(/^if\s*\(this\.open\)\s*/, '')).forEach(trackUse);
  }, true);
}
boot();

// ── Звіт для директора ─────────────────────────────────────────
export function isTeacherUser(u){
  if(!u) return false;
  const roles = getUserRoles(u);
  return roles.some(r => TEACHER_ROLES.includes(r));
}
// usage: {uid:{k:днів}}, audit: [{uid, action}] → {uid: {k: днів/дій}}
export function mergeUse(usage, audit){
  const out = {};
  Object.entries(usage || {}).forEach(([uid, fs]) => {
    Object.entries(fs || {}).forEach(([k, n]) => {
      if(!(Number(n) > 0)) return;
      (out[uid] = out[uid] || {})[k] = (out[uid][k] || 0) + Number(n);
    });
  });
  (audit || []).forEach(r => {
    const k = BY_AU[r && r.action];
    if(!k || !r.uid) return;
    const m = out[r.uid] = out[r.uid] || {};
    m['_au_' + k] = (m['_au_' + k] || 0) + 1;      // окремо: дії журналу
  });
  return out;
}
export function usedSet(row){
  const s = new Set();
  Object.entries(row || {}).forEach(([k, n]) => { if(n > 0) s.add(k.replace(/^_(au|dt)_/, '')); });
  return s;
}
// ФАКТИ З САМИХ ДАНИХ. Відкриття кнопок рахуються лише з браузера, а
// журнал дій пише не все (збереження ДЗ, наприклад, туди не йде). Тому
// дивимось і на те, що вчитель фактично створив за місяць — хто автор:
//   authors/{клас}/{дата}/{предмет} = uid           → 📚 ДЗ
//   comment_meta/{клас}/{дата}/{предмет}/{учень}.by  → 💬 коментарі
//   stickers/{клас}/{учень}/{ключ}.by + date         → 🌟 наліпки
// Рахуємо ДНІ (як і решту): {uid: {_dt_hw: днів, …}}.
// Дата з ключа push() Firebase: перші 8 символів — мілісекунди створення
const PUSH_CHARS = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';
export function pushKeyDate(key){
  const s = String(key || '');
  if(s.length < 8) return '';
  let t = 0;
  for(let i = 0; i < 8; i++){ const v = PUSH_CHARS.indexOf(s[i]); if(v < 0) return ''; t = t * 64 + v; }
  const d = new Date(t);
  return t > 1.5e12 && t < 4e12 ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '';
}
//   exams/{клас}/{РРРР-ММ}/{дата}/{предмет} = uid    → 📅 контрольні (за датою контрольної)
//   textbooks/{клас}/{предмет}/{ключ}.addedBy          → 📗 підручники (дата — з ключа)
//   consult_slots/{пошта}/{ключ}.ts                    → 🗓 консультації (пошта → uid через seToUid)
export function factsFromData({ authors, commentMeta, stickers, exams, textbooks, consultSlots, seToUid }, ym){
  const days = {};
  const add = (uid, k, date) => {
    if(typeof uid !== 'string' || !uid || !String(date || '').startsWith(ym)) return;
    ((days[uid] = days[uid] || {})[k] = days[uid][k] || new Set()).add(String(date).slice(0, 10));
  };
  for(const byDate of Object.values(authors || {})) for(const [date, subj] of Object.entries(byDate || {}))
    for(const uid of Object.values(subj || {})) add(uid, 'hw', date);
  for(const byDate of Object.values(commentMeta || {})) for(const [date, subj] of Object.entries(byDate || {}))
    for(const kids of Object.values(subj || {})) for(const m of Object.values(kids || {})) add(m && m.by, 'comment', date);
  for(const kids of Object.values(stickers || {})) for(const recs of Object.values(kids || {})) for(const r of Object.values(recs || {}))
    if(r && typeof r === 'object') add(r.by, 'sticker', r.date || (r.ts ? new Date(r.ts).toISOString().slice(0, 10) : ''));
  for(const byYm of Object.values(exams || {})) for(const byDate of Object.values(byYm || {})) for(const [date, subj] of Object.entries(byDate || {}))
    for(const uid of Object.values(subj || {})) add(uid, 'exams', date);
  for(const bySubj of Object.values(textbooks || {})) for(const list of Object.values(bySubj || {})) for(const [key, b] of Object.entries(list || {}))
    if(b && typeof b === 'object') add(b.addedBy, 'textbook', pushKeyDate(key));
  for(const [se, slots] of Object.entries(consultSlots || {})) for(const sl of Object.values(slots || {}))
    if(sl && sl.ts) add((seToUid || {})[se], 'consult', new Date(sl.ts).toISOString().slice(0, 10));
  const out = {};
  for(const [uid, fs] of Object.entries(days)) for(const [k, set] of Object.entries(fs)) (out[uid] = out[uid] || {})['_dt_' + k] = set.size;
  return out;
}
export function addFacts(merged, facts){
  for(const [uid, fs] of Object.entries(facts || {})) Object.assign(merged[uid] = merged[uid] || {}, fs);
  return merged;
}
// teachers: [{uid, name, head}] → зведення по функціях і по людях.
// Функції з ct:true (статистика класу, класна година) є лише в класного
// керівника: решті вчителів їх не зараховуємо в «не користується», і в
// цих функцій свій знаменник — скільки класних керівників.
const fitFor = (f, t) => !f.ct || t.head;
export function buildUsageReport(teachers, merged){
  const N = teachers.length;
  const byFeature = FEATURES.map(f => {
    const pool = teachers.filter(t => fitFor(f, t));
    const users = pool.filter(t => usedSet(merged[t.uid]).has(f.k));
    const days = pool.reduce((s, t) => s + ((merged[t.uid] || {})[f.k] || 0), 0);
    const acts = pool.reduce((s, t) => s + ((merged[t.uid] || {})['_au_' + f.k] || 0), 0);
    const made = pool.reduce((s, t) => s + ((merged[t.uid] || {})['_dt_' + f.k] || 0), 0);
    // Хто саме: для розгортання рядка функції в звіті
    const row = t => { const m = merged[t.uid] || {}; return { name: t.name, d: Math.max(m[f.k] || 0, m['_dt_' + f.k] || 0), a: m['_au_' + f.k] || 0 }; };
    const who = users.map(row).sort((x, y) => (y.d + y.a) - (x.d + x.a) || x.name.localeCompare(y.name, 'uk'));
    const nobody = pool.filter(t => !users.includes(t)).map(t => t.name).sort((x, y) => x.localeCompare(y, 'uk'));
    return { ...f, users: users.length, N: pool.length, days, acts, made, src: sourceOf(f), who, nobody };
  }).sort((a, b) => (a.N ? a.users / a.N : 1) - (b.N ? b.users / b.N : 1) || a.l.localeCompare(b.l, 'uk'));
  const byTeacher = teachers.map(t => {
    const used = usedSet(merged[t.uid]);
    const mine = FEATURES.filter(f => fitFor(f, t));
    return { ...t, total: mine.length, used: mine.filter(f => used.has(f.k)), unused: mine.filter(f => !used.has(f.k)) };
  }).sort((a, b) => a.used.length / a.total - b.used.length / b.total || a.name.localeCompare(b.name, 'uk'));
  return { N, active: byTeacher.filter(t => t.used.length).length, byFeature, byTeacher };
}

// СТРОК ЗБЕРІГАННЯ — 1 рік (так записано в privacy.pdf). Місяці, старші за
// 12 повних місяців, стирає сам звіт директора — раз за сесію, мовчки.
export function usageCutoff(today = localDateString){
  const [y, m] = String(today).split('-').map(Number);
  const d = new Date(y, m - 1 - 12, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
let pruned = false;
export async function pruneUsage(){
  if(pruned) return 0;
  pruned = true;
  try{
    const snap = await get(query(child(ref(db), 'usage'), orderByKey(), endBefore(usageCutoff())));
    // Фільтруємо й самі: якщо запит раптом поверне більше, ніж треба,
    // поточні місяці не зітремо
    const cut = usageCutoff();
    const old = (snap && snap.exists() ? Object.keys(snap.val() || {}) : []).filter(ym => /^\d{4}-\d{2}$/.test(ym) && ym < cut);
    if(!old.length) return 0;
    await update(ref(db), Object.fromEntries(old.map(ym => [`usage/${ym}`, null])));
    return old.length;
  }catch(e){ pruned = false; return 0; }   // спробуємо наступного разу
}

function ymList(){
  const [y, m] = localDateString.split('-').map(Number);
  return [0, 1, 2].map(i => { const d = new Date(y, m - 1 - i, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; });
}
const MON = ['січень','лютий','березень','квітень','травень','червень','липень','серпень','вересень','жовтень','листопад','грудень'];
const ymLabel = ym => `${MON[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`;

window.openUsageReport = async function(ymArg){
  const box = document.getElementById('usage-body');
  const sel = document.getElementById('usage-month');
  if(!box) return;
  if(sel && !sel.options.length) sel.innerHTML = ymList().map(ym => `<option value="${ym}">${ymLabel(ym)}</option>`).join('');
  const ym = (typeof ymArg === 'string' && ymArg) || (sel && sel.value) || localDateString.slice(0, 7);
  box.innerHTML = '<p class="empty-msg is-loading">Рахуємо...</p>';
  pruneUsage();
  try{
    const val = p => get(child(ref(db), p)).then(x => x && x.exists() ? x.val() : null).catch(() => null);
    const [usersSnap, useSnap, auSnap, ctSnap, authors, commentMeta, stickers, exams, textbooks, consultSlots] = await Promise.all([
      getUsersSnap(),
      get(child(ref(db), `usage/${ym}`)).catch(() => null),
      get(child(ref(db), `audit_log/${ym}`)).catch(() => null),
      get(child(ref(db), 'class_teachers')).catch(() => null),
      val('authors'), val('comment_meta'), val('stickers'), val('exams'), val('textbooks'), val('consult_slots')
    ]);
    // Класні керівники — за поштою з class_teachers/{клас}.teacherEmail
    const heads = new Set(Object.values(ctSnap && ctSnap.exists() ? ctSnap.val() || {} : {})
      .map(v => String((v && v.teacherEmail) || '').toLowerCase()).filter(Boolean));
    const users = usersSnap && usersSnap.exists() ? usersSnap.val() : {};
    const teachers = Object.entries(users).filter(([, u]) => isTeacherUser(u)).map(([uid, u]) => ({
      uid, name: [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email || uid,
      head: heads.has(String(u.email || '').toLowerCase()) }));
    const audit = auSnap && auSnap.exists() ? Object.values(auSnap.val() || {}) : [];
    const views = useSnap && useSnap.exists() ? useSnap.val() || {} : {};
    const seToUid = Object.fromEntries(Object.entries(users).filter(([, u]) => u && u.email).map(([uid, u]) => [String(u.email).toLowerCase().replace(/\./g, '_'), uid]));
    const merged = addFacts(mergeUse(views, audit), factsFromData({ authors, commentMeta, stickers, exams, textbooks, consultSlots, seToUid }, ym));
    const rep = buildUsageReport(teachers, merged);
    // Скількох учителів облік відкриттів узагалі «бачив» цього місяця —
    // якщо нуль, сам облік не пише (правила бази чи стара версія порталу)
    rep.viewed = teachers.filter(t => views[t.uid] && Object.keys(views[t.uid]).length).length;
    if(!rep.viewed && ym === localDateString.slice(0, 7)) rep.probe = await probeWrite(ym);
    box.innerHTML = renderUsage(rep, ym);
  }catch(e){
    box.innerHTML = `<p class="empty-msg" style="color:var(--danger);">Не вдалося зібрати звіт: ${escHtml(e.message)}</p>`;
  }
};

// Чи приймає база записи обліку взагалі. Пробний лічильник у СВОЇЙ гілці
// (правила дозволяють кожному писати лише свою) — і одразу прибираємо.
// Так видно причину, а не гадаємо: правила чи стара сторінка в учителів.
export async function probeWrite(ym){
  const uid = auth && auth.currentUser && auth.currentUser.uid;
  if(!uid) return '';
  const p = `usage/${ym}/${uid}/probe`;
  try{ await update(ref(db), { [p]: increment(1) }); }
  catch(e){ return 'denied:' + (e && e.message || ''); }
  try{ await update(ref(db), { [p]: null }); }catch(e){}
  return 'ok';
}
function renderUsage(rep, ym){
  if(!rep.N) return '<p class="empty-msg">Учителів у порталі не знайдено.</p>';
  const early = ym <= USAGE_SINCE.slice(0, 7);
  let h = `<p class="us-sum"><b>${rep.active}</b> з ${rep.N} учителів користувалися порталом за ${escHtml(ymLabel(ym))}.</p>`;
  if(early) h += `<p class="us-note">ℹ️ Відкриття функцій рахуються з ${USAGE_SINCE.split('-').reverse().join('.')}. Раніше видно лише дії з журналу дій (оцінки, ДЗ, відвідуваність, коментарі, планування) — тож решта функцій за цей період може показувати нуль.</p>`;
  if(!early){
    h += rep.viewed
      ? `<p class="us-note">👁 Відкриття кнопок і вкладок цього місяця записані для <b>${rep.viewed}</b> з ${rep.N} учителів. ✍️ Дії й створене (ДЗ, коментарі, наліпки, оцінки) — з самих даних і журналу дій.</p>`
      : `<p class="us-note us-warn">⚠️ Цього місяця не записано жодного відкриття кнопок чи вкладок — облік відкриттів, схоже, не працює. Цифри нижче — лише з даних і журналу дій.${
          String(rep.probe || '').startsWith('denied') ? '<br><b>Причина знайдена: база відхиляє записи обліку.</b> Опублікуйте правила (database.rules.json) у Firebase Console → Realtime Database → Rules — у них має бути розділ «usage».'
          : rep.probe === 'ok' ? '<br><b>База записи приймає</b> — отже, учителі ще працюють зі старою версією сторінки або не заходили після оновлення. Перевірте, що опубліковано свіжий usage.js, і попросіть оновити сторінку.' : ''}</p>`;
  }
  h += '<h4 class="us-h">Функції — від найменш уживаних</h4><ul class="us-feat">';
  h += `<p class="us-note us-legend"><span class="us-src data">дані</span> — з того, що вчитель створив (найточніше) · <span class="us-src audit">журнал</span> — із журналу дій · <span class="us-src view">відкриття</span> — лише з відкриттів кнопок${rep.viewed ? '' : ': зараз не пишуться, тож тут «немає даних», а не «ніхто»'}.</p>`;
  rep.byFeature.forEach(f => {
    const pct = f.N ? Math.round(f.users / f.N * 100) : 0;
    // Відкриття не пишуться взагалі — для функцій, які видно лише з них,
    // «ніхто» було б неправдою: ми просто не знаємо
    const unknown = !f.users && f.src === 'view' && !rep.viewed && !early;
    const extra = [f.ct ? 'лише класні керівники' : '', f.days ? `відкривали днів: ${f.days}` : '', f.made ? `днів зі створеним: ${f.made}` : '', f.acts ? `дій: ${f.acts}` : ''].filter(Boolean).join(' · ');
    // Натиснули на рядок — видно, ХТО користується (і хто ні)
    const sum = `<span class="us-l">${escHtml(f.l)} <span class="us-src ${f.src}">${{ data: 'дані', audit: 'журнал', view: 'відкриття' }[f.src]}</span></span>`
      + `<span class="us-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>`
      + `<span class="us-n">${!f.N ? '—' : f.users ? `${f.users} з ${f.N}` : unknown ? 'немає даних' : 'ніхто'}</span>`
      + (extra ? `<small class="us-x">${escHtml(extra)}</small>` : '');
    const body = !f.N ? '' : `<div class="us-who">`
      + (f.who.length ? `<p class="us-chips-h">Користуються (${f.who.length}):</p><div class="us-chips">${f.who.map(w => `<span data-no-i18n>${escHtml(w.name)}${w.d ? ` <small>${w.d} дн</small>` : w.a ? ` <small>${w.a} дій</small>` : ''}</span>`).join('')}</div>` : '')
      + (f.nobody.length && !unknown ? `<p class="us-chips-h">Не користувались (${f.nobody.length}):</p><div class="us-chips off">${f.nobody.map(n => `<span data-no-i18n>${escHtml(n)}</span>`).join('')}</div>` : '')
      + (unknown ? '<p class="us-chips-h">Відкриття цієї функції поки не записуються — хто нею користується, не видно.</p>' : '')
      + `</div>`;
    h += `<li class="${f.users || !f.N ? '' : unknown ? 'us-unk' : 'us-zero'}">${f.N ? `<details><summary>${sum}</summary>${body}</details>` : `<div class="us-row">${sum}</div>`}</li>`;
  });
  h += '</ul><h4 class="us-h">Учителі — чим не користуються</h4><ul class="us-tch">';
  rep.byTeacher.forEach(t => {
    h += `<li><details><summary><span class="us-l">${escHtml(t.name)}</span><span class="us-n">${t.used.length} з ${t.total}</span></summary>`
      + (t.used.length
        ? `<p class="us-chips-h">Не користується${rep.viewed || early ? '' : ' (за даними й журналом; відкриття не пишуться)'}:</p><div class="us-chips">${t.unused.filter(f => rep.viewed || early || sourceOf(f) !== 'view').map(f => `<span>${escHtml(f.l)}</span>`).join('')}</div>`
        : `<p class="us-chips-h">Цього місяця жодної функції не відкривав(-ла).</p>`)
      + '</details></li>';
  });
  return h + '</ul>';
}

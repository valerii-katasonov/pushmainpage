// ═══════════════════════════════════════════════════════════════
// common.js — Firebase init, constants, auth, shared grade/date
// utilities, Profile modal, unified Chat/Inbox, Admin dashboard,
// and date/class-change orchestration (dispatches to role dashboards
// defined in the other modules).
//
// NOTE on shared mutable state across modules:
// A few variables are written to from more than one file (e.g. the
// list of teachers, or teacher access rules loaded while building the
// visual schedule matrix). For those we keep the existing window.*
// pattern the app already used (window.schedule, window.clubSchedule,
// window.myDetailedReactions) instead of fighting ES-module live
// bindings. Everything else uses normal export/import.
// ═══════════════════════════════════════════════════════════════
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, updatePassword, sendPasswordResetEmail, verifyPasswordResetCode, confirmPasswordReset, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-auth.js";
import { getMessaging, getToken, onMessage, isSupported as messagingSupported } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-messaging.js";
import { getDatabase, ref, set, get, child, push, onValue, remove, update, query, orderByKey, startAt, endAt } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-database.js";

import { loadTeacherDashboard, loadCurrentTopicAndHW, listenTeacherAttendance, teacherAttendanceListener } from './teacher.js';
import { loadDirectorDashboard, loadTeachersListForDirector, loadDirectorTeacherSkillsList, loadDrafts } from './director.js';
import { loadParentDashboard, loadStudentDashboard, loadTextbooksForParent, renderPaymentsMockup, parentLessonInterval } from './parent-student.js';
import { globalTeacherAccess } from './journal.js';
import { checkCurriculumUploadAccess } from './curriculum.js';
import { pickedDate, setPickedDate, onDatePick, mountDatePicks } from './date-pick.js';

// ══════════════════════════════════════════════════════════════════
//  ХТО ЗРОБИВ ПОРТАЛ
// ══════════════════════════════════════════════════════════════════
//
// Одне місце на весь проєкт. Підпис показується внизу екрана входу —
// його бачать щодня, але він не заважає входити.
//
// ЧОМУ НЕ В РОЗМІТЦІ. Портал розрахований на кілька шкіл: назва школи
// зміниться, підпис розробника — ні. Тримати його в HTML означало б
// правити розмітку кожної установки.
//
// Порожній name або url — блок не показується взагалі. Це не заглушка
// «поки що», а робочий стан: школа, яка веде портал сама, підпису не
// має мати.
// ВЕРСІЯ ПОРТАЛА — ОДНА НА ВЕСЬ ПРОЄКТ.
//
// Раніше кожен модуль ніс власну мітку, і вони світилися просто в
// інтерфейсі: «версія модуля: 2026-09-05 · alt v3» під чергуваннями,
// під перервами, у чаті, в імпорті. Чотирнадцять місць, з яких людині
// не потрібне жодне, а в харчуванні поруч ще й показувався внутрішній
// ключ учня.
//
// Мітки писалися не просто так: коли вчитель каже «не полагодилося»,
// перше питання — чи виїхав новий код узагалі. Тому можливість лишаємо,
// але одну й тиху: рядок унизу «Профілю» та біля кнопки виходу.
//
// Дату ставимо руками при випуску. Автоматично її взяти нізвідки:
// збірки як такої немає, файли викладаються як є.
export const APP_VERSION = '2026-09-10';

export const VENDOR = {
  product: 'Push School',        // ← робоча назва порталу; змінюється тут
  name:    'Valerii Katasonov',  // ← імʼя або назва розробника
  url:     'https://www.linkedin.com/in/valeriikatasonov/',
  // Підпис бачать батьки на екрані входу — щодня, дорогою до розкладу
  // чи обіду. Тому він не про технології: жодному батькові не цікаво, на
  // чому це написано. Він про те, як портал зростав — на прохання тих,
  // хто ним користується.
  note:    'Кожна кнопка тут зʼявилася тому, що комусь — учителю, батькам '
         + 'чи дитині — вона була потрібна.'
};

// Тільки http(s) і тільки на дозволені домени: підпис — це посилання, яке
// бачить кожен, хто відкриває портал, і воно не має вести кудись іще.
const VENDOR_HOSTS = ['linkedin.com','www.linkedin.com','github.com','www.github.com'];
export function vendorLinkOk(url){
  try{
    const u = new URL(String(url||''));
    if(u.protocol !== 'https:') return false;
    return VENDOR_HOSTS.includes(u.hostname) || u.hostname.endsWith('.linkedin.com');
  }catch(e){ return false; }
}

// Сам підпис — однією функцією на обидві точки показу: блок на екрані
// входу й рядок унизу кабінету. Двох копій бути не повинно: колись
// розійдуться, і в одному місці лишиться старе посилання.
export function vendorCreditHtml(){
  if(!VENDOR.name) return '';
  const link = vendorLinkOk(VENDOR.url)
    ? ` · <a href="${escHtml(VENDOR.url)}" target="_blank" rel="noopener noreferrer">LinkedIn</a>`
    : '';
  return `Розробка — <span class="vc-name">${escHtml(VENDOR.name)}</span>${link}`;
}

export function renderVendorCredit(){
  const box = document.getElementById('vendor-credit');
  if(!box) return;
  if(!VENDOR.name){ box.style.display = 'none'; return; }
  box.style.display = 'block';
  box.innerHTML = `${escHtml(VENDOR.note || '')}<br>` + vendorCreditHtml();
}

// Рядок унизу кабінету. Раніше тут стояла лише версія, і підпис бачив
// тільки той, хто НЕ увійшов: після входу екран із ним зникав назавжди.
// Тобто саме вчителі й батьки — ті, хто користується порталом щодня, —
// не бачили його жодного разу.
//
// Девіз сюди не дублюємо свідомо: рядок є на шести екранах, і фраза про
// кнопки, повторена шість разів, із підпису перетворюється на рекламу.
// Там, де людина заходить уперше, для неї є цілий блок; тут досить імені.
export function renderAppVersion(){
  const txt = `Портал ${escHtml(VENDOR.product)} · версія ${escHtml(APP_VERSION)}`;
  const credit = vendorCreditHtml();
  document.querySelectorAll('.app-version').forEach(el => {
    el.innerHTML = credit ? `${txt}<br>${credit}` : txt;
  });
}
window.renderAppVersion = renderAppVersion;
window.renderVendorCredit = renderVendorCredit;

// ══════════════════════════════════════════════════════════════════
//  ПОШТА → КЛЮЧ У БАЗІ
// ══════════════════════════════════════════════════════════════════
//
// РЕГІСТР ОБОВʼЯЗКОВО ВНИЗ. Firebase Auth зберігає пошту малими літерами,
// тож при вході ключ завжди виходить малим. А школа вносить адреси
// руками й файлами — і Excel сам робить першу літеру великою:
// «Kateryna.Norkina@gmail.com». Якщо записати такий ключ як є, вийде
// Kateryna_Norkina@gmail_com, а при вході шукатиметься
// kateryna_norkina@gmail_com. Різні комірки. Людина створює пароль,
// заходить — і чує «цей email ще не додано школою», хоча в списку
// персоналу вона є і директор її там бачить.
//
// Ключ будувався в тридцяти місцях, і половина з них регістр не чіпала.
// Тепер спосіб один.
export function emailKey(e){
  return String(e||'').trim().toLowerCase().replace(/\./g,'_');
}
window.emailKey = emailKey;

export const CLOUD_NAME='duy1qwsqv'; export const UPLOAD_PRESET='ml_default';
// /auto/ замість /image/: до ДЗ тепер можна додати не лише фото, а й документ
// чи таблицю. Cloudinary сам визначає тип — картинка лишається картинкою,
// решта лягає як raw. З /image/ будь-який .docx відхилявся ще на завантаженні.
// УВАГА: у налаштуваннях пресета ml_default має бути дозволено raw-завантаження.
export const CLOUDINARY_URL=`https://api.cloudinary.com/v1_1/${CLOUD_NAME}/auto/upload`;
// Що вчитель може прикріпити до ДЗ. Список один на весь портал: його бачить
// вчитель у підказці під кнопкою і він же перевіряється перед відправкою.
export const HW_FILE_EXT=['jpg','jpeg','png','gif','webp','heic','heif',
                          'doc','docx','xls','xlsx','csv',
                          'mp3','m4a','wav','ogg','oga','aac','flac','webm','opus'];
export const HW_FILE_MAX_MB=10;

// ── ЗАВАНТАЖЕННЯ ФАЙЛУ В CLOUDINARY — ОДНЕ МІСЦЕ НА ВЕСЬ ПОРТАЛ ──
//
// ЧОМУ. Фото з сучасного iPhone — 24–48 Мп і 5–12 МБ. Безкоштовний тариф
// Cloudinary приймає зображення до 25 Мп і 10 МБ: такий знімок відхилявся,
// а вчитель бачив лише «❌ Не вдалося зберегти» (жовтень 2026). До того ж
// 10 МБ через мобільний інтернет — це хвилина очікування.
//
// Тому фото перед відправкою зменшуємо до UPLOAD_MAX_SIDE по довшій
// стороні (для ДЗ і робіт цього з запасом вистачає) і стискаємо в JPEG.
// Невеликі фото, GIF і не-зображення йдуть як є. Не вийшло прочитати
// зображення (HEIC не в Safari) — теж як є: хай вирішує сервер.
export const UPLOAD_MAX_SIDE = 2560;
const UPLOAD_SHRINK_BYTES = 3 * 1024 * 1024, UPLOAD_SHRINK_PIXELS = 12e6, UPLOAD_TIMEOUT_MS = 120000;
export function shrinkTarget(w, h, max = UPLOAD_MAX_SIDE){
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}
export function needsShrink(file, w, h){
  return !!file && /^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type || '')
    && (file.size > UPLOAD_SHRINK_BYTES || w * h > UPLOAD_SHRINK_PIXELS || Math.max(w, h) > UPLOAD_MAX_SIDE);
}
async function shrinkForUpload(file){
  if(!file || !/^image\//i.test(file.type || '') || /gif|svg/i.test(file.type)) return file;
  try{
    const url = URL.createObjectURL(file);
    const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = url; });
    URL.revokeObjectURL(url);
    const w = img.naturalWidth, h = img.naturalHeight;
    if(!needsShrink(file, w, h)) return file;
    const t = shrinkTarget(w, h);
    const cv = document.createElement('canvas'); cv.width = t.w; cv.height = t.h;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, t.w, t.h);      // прозорий PNG не має стати чорним
    ctx.drawImage(img, 0, 0, t.w, t.h);
    const blob = await new Promise(ok => cv.toBlob(ok, 'image/jpeg', 0.85));
    if(!blob || blob.size >= file.size) return file;
    return new File([blob], String(file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
  }catch(e){ return file; }
}
// Пояснення людською мовою для відмови сервера чи мережі
export function uploadErrorText(msg, name, net = false){
  const m = String(msg || '');
  const f = name ? `«${name}»: ` : '';
  if(/exceed|too large|maximum|megapixel|file size/i.test(m)) return f + 'файл завеликий для сервера. Зменшіть фото або надішліть інший файл.';
  if(/format|not allowed|invalid image|unsupported/i.test(m)) return f + 'такий формат файлу сервер не приймає.';
  // Мережеві причини — лише для винятку fetch (net): текст сервера «Upload failed»
  // містить «load failed» і інакше вдавав би обрив звʼязку.
  if(net && /abort|timeout|timed out/i.test(m)) return f + 'повільний інтернет — файл не встиг завантажитися. Спробуйте ще раз або з Wi-Fi.';
  if(net) return f + 'немає звʼязку з сервером файлів. Перевірте інтернет і спробуйте ще раз.';
  return f + 'файл не завантажився (' + (m || 'невідома причина') + ')';
}
export async function uploadToCloudinary(file){
  const ready = await shrinkForUpload(file);
  const fd = new FormData(); fd.append('file', ready); fd.append('upload_preset', UPLOAD_PRESET);
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), UPLOAD_TIMEOUT_MS) : null;
  let r, d;
  try{
    r = await fetch(CLOUDINARY_URL, { method: 'POST', body: fd, ...(ctl ? { signal: ctl.signal } : {}) });
    d = await r.json().catch(() => ({}));
  }catch(e){ throw new Error(uploadErrorText(e && (e.name === 'AbortError' ? 'timeout' : e.message), file && file.name, true)); }
  finally{ if(timer) clearTimeout(timer); }
  if(!r.ok || !d.secure_url) throw new Error(uploadErrorText(d && d.error && d.error.message, file && file.name));
  return d.secure_url;
}
window.uploadToCloudinary = uploadToCloudinary;
const IMG_EXT=['jpg','jpeg','png','gif','webp','heic','heif'];
const AUDIO_EXT=['mp3','m4a','wav','ogg','oga','aac','flac','webm','opus'];

// HEIC — формат, у якому знімає айфон. Учителька фотографує вправу, файл
// лягає в базу як .heic, і в браузері не показується НІЧОГО: HEIC уміє
// лише Safari. Батько бачить порожню рамку замість завдання.
//
// Лагодиться не завантаженням, а адресою. Cloudinary перетворює картинку
// на льоту: досить дописати f_auto — і він віддасть той формат, який
// розуміє браузер (webp, jpg). Працює і для вже збережених посилань, тож
// нічого перезавантажувати не треба.
//
// tr — додаткові перетворення. Для мініатюри просимо ще й обрізку до
// потрібного розміру: возити чотиримегабайтне фото, щоб показати його
// квадратиком 90×90, немає сенсу.
export function cldImage(url, tr){
  const u=safeHttpUrl(url);
  if(!u) return '';
  // Чіпаємо лише картинки Cloudinary. Raw-файли (docx, xlsx) лежать за
  // /raw/upload/ — їх перетворювати не можна й не треба.
  if(!/^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//.test(u)) return u;
  if(/\/image\/upload\/[^/]*f_auto/.test(u)) return u;      // вже оброблено
  return u.replace('/image/upload/', `/image/upload/${tr?tr+',':''}f_auto,q_auto/`);
}
export function fileExt(name){
  const m=/\.([a-z0-9]+)(?:[?#].*)?$/i.exec(String(name||''));
  return m?m[1].toLowerCase():'';
}
export function isImageUrl(u){ return IMG_EXT.includes(fileExt(u)); }
export function isAudioUrl(u){ return AUDIO_EXT.includes(fileExt(u)); }
const firebaseConfig={apiKey:"AIzaSyA3OA9pcR1zscUtEPWD8LEKTKonAN5Y90c",authDomain:"test-4eb3e.firebaseapp.com",databaseURL:"https://test-4eb3e-default-rtdb.europe-west1.firebasedatabase.app",projectId:"test-4eb3e",storageBucket:"test-4eb3e.firebasestorage.app",messagingSenderId:"933339787450",appId:"1:933339787450:web:cc87b850ed3b4903f41283"};
// Ідентифікатор проєкту — назовні. Потрібен рівно для одного питання,
// яке виникає щоразу: «а до якої бази взагалі звертається сайт?»
// Без відповіді на нього можна годину шукати людину в Authentication
// іншого проєкту й бути впевненим, що її немає.
export const PROJECT_ID = firebaseConfig.projectId;
window.PROJECT_ID = PROJECT_ID;
export const app=initializeApp(firebaseConfig); export const auth=getAuth(app); export const db=getDatabase(app);

// ══════════ ЧИТАННЯ ДІАПАЗОНУ ДАТ ══════════
// Ключі дат мають вигляд YYYY-MM-DD, тому лексикографічний порядок збігається
// з хронологічним. Це дозволяє попросити Firebase віддати лише потрібний
// відрізок замість усього вузла. Раніше дашборди тягнули ВСЮ відвідуваність
// школи за весь рік, щоб показати один день.
export async function getDateRange(path, from, to, strict=false){
  try{
    const snap = await get(query(ref(db, path), orderByKey(), startAt(from), endAt(to)));
    return snap.exists() ? snap.val() : {};
  }catch(e){
    if(strict) throw e;
    console.warn('getDateRange', path, e.message); return {};
  }
}
// ВІДВІДУВАНІСТЬ ОДНІЄЇ ДИТИНИ за дні — у формі діапазону {дата: {ключ: {...}}}.
// Родині клас цілком не видно (правила: лише гілка своєї дитини), тож
// читаємо поденно саму гілку — за ключем і, для старих записів, за імʼям.
// Персонал читає одним запитом діапазону, як і раніше.
export async function childAttendanceRange(cls, keys, dates, strict=false){
  const ks = [...new Set((keys || []).filter(Boolean))];
  const role = currentUserData && currentUserData.role;
  if(!dates.length || !ks.length) return {};
  if(role !== 'parent' && role !== 'student'){
    const all = await getDateRange(`attendance/${cls}`, dates[0], dates[dates.length - 1], strict);
    const out = {};
    for(const d of dates){ const day = all[d]; if(!day) continue; for(const k of ks) if(day[k]){ (out[d] ||= {})[k] = day[k]; } }
    return out;
  }
  const out = {};
  // Пачками: сотня дрібних запитів за раз — нормально, тисяча — ні
  for(let i = 0; i < dates.length; i += 40){
    const part = dates.slice(i, i + 40);
    const got = await Promise.all(part.flatMap(d => ks.map(k =>
      get(child(ref(db), `attendance/${cls}/${d}/${k}`))
        .then(s => s.exists() ? [d, k, s.val()] : null)
        // Строго — лише для основного ключа. Запасний (імʼя для старих
        // записів) правила можуть і не пустити, якщо написання в списку
        // класу розійшлося з профілем: це не привід валити всю статистику.
        .catch(e => { if(strict && k === ks[0]) throw e; return null; }))));
    for(const g of got) if(g) (out[g[0]] ||= {})[g[1]] = g[2];
  }
  return out;
}
// Той самий діапазон, але одразу по всіх класах: {class_1:{дата:{...}}, ...}
export async function getSchoolRange(node, from, to, strict=false){
  const classes = [];
  for(let i=1;i<=11;i++) classes.push(`class_${i}`);
  const parts = await Promise.all(classes.map(c=>getDateRange(`${node}/${c}`, from, to, strict)));
  const out = {};
  classes.forEach((c,i)=>{ if(parts[i] && Object.keys(parts[i]).length) out[c]=parts[i]; });
  return out;
}

// ══════════ КЕШ КОРИСТУВАЧІВ ══════════
// users читався 15 разів за сеанс. Вузол невеликий і майже не змінюється,
// тож тримаємо копію. Після будь-якого запису список скидається явно —
// інакше директор додасть учителя і не побачить його у списках.
let _usersCache = null, _usersCacheAt = 0;
const USERS_TTL = 30000;
export async function getAllUsers(force){
  const now = Date.now();
  if(!force && _usersCache && now - _usersCacheAt < USERS_TTL) return _usersCache;
  const s = await get(ref(db,'users'));
  _usersCache = s.exists() ? s.val() : {};
  _usersCacheAt = now;
  return _usersCache;
}
// Обгортка з інтерфейсом snapshot: підміняє get(ref(db,'users')) без
// переписування місць виклику.
export async function getUsersSnap(){
  const v = await getAllUsers();
  return { exists: () => !!v && Object.keys(v).length > 0, val: () => v };
}
export function invalidateUsersCache(){ _usersCache = null; }

// ══════════ ДОВІДНИК УЧНІВ: ІДЕНТИФІКАТОР ↔ ІМʼЯ ══════════
// Історично оцінки, відвідуваність і коментарі ключуються ІМЕНЕМ учня.
// Це крихко: двоє тезок зливаються в один запис, а перейменування вимагає
// переносу всієї історії. Постійний ідентифікатор у нас уже є — це ключ
// запису в students_list. Довідник нижче дає переклад в обидва боки й
// готує ґрунт для переходу на ідентифікатори.
const _stuDir = {};            // cls -> {byId:{sid:name}, byName:{nameLower:sid}}
export async function getStudentDir(cls, force){
  if(!force && _stuDir[cls]) return _stuDir[cls];
  const snap = await get(child(ref(db), `students_list/${cls}`));
  const byId = {}, byName = {}, byLoose = {};
  if(snap.exists()){
    const v = snap.val();
    for(const sid in v){
      const nm = String(v[sid]);
      byId[sid] = nm;
      byName[nameKey(nm)] = sid;
      const lk = nameKeyLoose(nm);
      byLoose[lk] = (lk in byLoose) ? '__ambiguous__' : sid;
    }
  }
  // ВИБУЛІ. Учня прибрали зі списку класу (перейшов до іншої школи чи
  // переведений) — а його відмітки, оцінки й коментарі в історії лишаються,
  // і там замість імені стояв технічний ключ «-P-OCC9…». Імʼя беремо зі
  // students_left/{клас} (пише removeStudent / transferStudent), а для тих,
  // кого прибрали раніше, — з прив'язок батьків, де ключ і імʼя ще лежать
  // поруч. Ні те, ні те не обовʼязкове: родині ці вузли закриті.
  const [lsnap, links] = await Promise.all([
    get(child(ref(db), `students_left/${cls}`)).catch(() => null),
    isFamilyRole() ? null : getParentLinks().catch(() => null)
  ]);
  const left = leftOf(cls, byId, lsnap && lsnap.exists() ? lsnap.val() : null, links);
  _stuDir[cls] = { byId, byName, byLoose, left };
  return _stuDir[cls];
}
const isFamilyRole = () => !currentUserData || currentUserData.role === 'parent' || currentUserData.role === 'student';
// Вибулі класу: students_left/{клас} + (для давніших) прив'язки батьків
export function leftOf(cls, byId, leftNode, links){
  const left = {};
  for(const k of Object.values(links || {}))
    for(const kid of normalizeChildren(k))
      if(kid && kid.class === cls && kid.studentId && !(kid.studentId in byId) && kid.studentName)
        left[kid.studentId] = { name: String(kid.studentName) };
  for(const [sid, r] of Object.entries(leftNode || {}))
    if(r && r.name && !(sid in byId)) left[sid] = { name: String(r.name), to: r.to || '' };
  return left;
}
// «Імʼя (вибув)» / «Імʼя (переведено в 5 кл.)» для учня, якого вже немає в класі
export function leftLabel(rec){
  if(!rec || !rec.name) return '';
  const to = /^class_\d{1,2}$/.test(rec.to || '') ? `переведено в ${rec.to.replace('class_', '')} кл.` : 'вибув';
  return `${rec.name} (${to})`;
}
export function invalidateStudentDir(cls){ if(cls) delete _stuDir[cls]; else Object.keys(_stuDir).forEach(k=>delete _stuDir[k]); }
// Чи вже прочитано список класу. Питання не пусте: половина кабінету
// будує шляхи в базі з ключа учня, а ключ бере звідси. Поки довідника
// немає, stuId() чесно повертає null — і той, хто цього не перевірив,
// іде в базу за іменем або за застарілим ідентифікатором із профілю,
// нічого не знаходить і показує «нічого немає».
export function hasStudentDir(cls){ return !!(cls && _stuDir[cls]); }
window.hasStudentDir = hasStudentDir;
window.invalidateStudentDir = invalidateStudentDir;

// ── КЛЮЧ ПРЕДМЕТА В БАЗІ ────────────────────────────────────────
//
// Назва предмета стає ключем у Firebase, а там заборонені . # $ [ ] і — 
// найпідступніше — «/», бо це роздільник шляху. Назва «Українська
// мова/Читання» без очищення розривала запис на два рівні, і дані ставали
// невидимими (див. РЕВІЗІЯ-4).
//
// Функція жила в curriculum.js як window.subjKey, а половина коду мала
// власні копії регулярки — і половина копій була НЕПОВНОЮ, без «/».
// Тепер джерело одне.
// ── ІМʼЯ ДИТИНИ ДЛЯ ПОКАЗУ ──────────────────────────────────────
//
// У списках класу учні записані як «Прізвище Імʼя» — так зручно
// сортувати й шукати, і так само їх вносить школа. Але коли батько
// перемикає власних дітей, прізвище попереду лише заважає: воно в усіх
// однакове, і обидва рядки починаються з того самого слова
// («KOVALOV MAKAR», «KOVALOV YEHOR»). Око чіпляється за друге слово.
//
// Тому в ПОКАЗІ (і тільки в показі) переставляємо: перше слово — це
// прізвище, усе інше — імʼя. У базі, у ключах і в сортуванні порядок
// лишається старим: варто переставити там — і зламається звірка зі
// списком класу, на якій тримається половина порталу.
export function childDisplayName(name){
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if(parts.length < 2) return String(name || '').trim();
  const [surname, ...rest] = parts;
  return rest.join(' ') + ' ' + surname;
}
window.childDisplayName = childDisplayName;

export function subjKey(s){ return String(s||'').replace(/[.#$[\]/]/g,'_').trim(); }
window.subjKey = subjKey;

// ── КЛЮЧ КАЛЕНДАРНОГО ПЛАНУ ─────────────────────────────────────
//
// Той самий курс буває в розкладі двічі — «Математика» і «Matematyka», —
// і план у них один: curriculum_aliases каже, під якою назвою його
// шукати. Ключ плану тому не дорівнює ключу предмета.
//
// ЧОМУ КАРТА ПСЕВДОНІМІВ ПРИХОДИТЬ АРГУМЕНТОМ. Читають план із двох
// дуже різних місць. У кабінеті вчителя карта лежить у кеші
// curriculum.js. А в кабінеті батьків того кеша немає й бути не може:
// картка завантаження плану там не відкривається ніколи, тож і читати
// псевдоніми нікому. Зате там усе одно тягнуть увесь вузол планів
// одним запитом — і карту дістають тим самим запитом поруч.
//
// Функція чиста саме через це: одна логіка на обидва випадки, і не
// доводиться вдруге писати те саме там, де кеша немає. Дві копії цієї
// підстановки — рівно те, чим уже закінчилося з subjKey вище.
//
// Крок один, ланцюжки не розгортаємо: А→Б→В неможливий, бо звʼязати
// предмет із тим, у кого план сам чужий, інтерфейс не дає.
export function planKeyWith(aliases, subj){
  if(!subj) return subjKey(subj);
  const t = aliases && aliases[subjKey(subj)];
  return subjKey((t && String(t).trim()) ? String(t).trim() : subj);
}

// ── КЕШ parent_links ────────────────────────────────────────────
//
// Вузол читався ЦІЛКОМ у дев'яти місцях: кабінет учителя, чотири екрани
// директора, чат, імпорт списків. Це контакти всіх батьків школи —
// кілька сотень записів щоразу, і найчастіше в межах одного відкриття
// сторінки поспіль. З телефона це помітно.
//
// Тримаємо один знімок на сеанс, як для students_list. Скидається
// примусово там, де прив'язки міняються (див. invalidateParentLinks).
let _parentLinks = null;
export async function getParentLinks(force){
  if(!force && _parentLinks) return _parentLinks;
  const snap = await get(child(ref(db), 'parent_links'));
  _parentLinks = snap.exists() ? (snap.val() || {}) : {};
  return _parentLinks;
}
export function invalidateParentLinks(){ _parentLinks = null; }
window.invalidateParentLinks = invalidateParentLinks;


// Довідник усіх класів одним читанням на сеанс. students_list маленький
// (кілька сотень рядків), тож тримати його цілком дешевше, ніж ходити
// в базу з кожного місця відображення.
// Як зводимо імʼя до ключа пошуку.
//
// НАВІЩО ЦІЛА ФУНКЦІЯ ПІД ЦЕ. Імʼя дитини лежить у двох місцях: у списку
// класу (students_list) і в прив'язці батьків (parent_links), причому в
// прив'язці — копія, зроблена в момент прив'язки. Далі вони живуть окремо:
// класний керівник виправляє список, а копія в батька лишається старою.
//
// Якщо звести їх не вдається, портал мовчки починає писати харчування під
// ІМʼЯМ замість ідентифікатора. Наслідок не косметичний: кухня перебирає
// список класу за ідентифікаторами, тому такої дитини в підрахунку немає
// зовсім — вона просто лишиться без обіду. Тому нормалізація тут щедра:
// краще звести два записи, ніж не звести.
//
// Що вирівнюємо: регістр, повторні пробіли, різні апострофи (Мар'я, Марʼя,
// Мар´я — те саме імʼя) і дефіси.
export function nameKey(s){
  return String(s == null ? '' : s)
    .replace(/[ʼ’‘`´']/g, "'")   // усі апострофи → один
    .replace(/[‐-―]/g, '-')                      // усі тире → дефіс
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}
// Той самий ключ, але зі словами в алфавітному порядку: «Іван Петренко»
// і «Петренко Іван» дають однакове значення. Використовуємо ЛИШЕ як
// запасний варіант і лише коли збіг єдиний — інакше двоє дітей з іменами
// на кшталт «Іван Петренко» й «Петренко Іван» злилися б в одну.
export function nameKeyLoose(s){
  return nameKey(s).split(' ').filter(Boolean).sort().join(' ');
}
export async function preloadStudentDirs(){
  // Разом зі списками — і вибулі (див. getStudentDir): довідник, складений
  // тут, інакше «не знав» би їх, і в історії знову стояв би ключ.
  const [snap, lsnap, links] = await Promise.all([
    get(child(ref(db), 'students_list')),
    isFamilyRole() ? null : get(child(ref(db), 'students_left')).catch(() => null),
    isFamilyRole() ? null : getParentLinks().catch(() => null)
  ]);
  const all = snap.exists() ? snap.val() : {};
  const leftAll = lsnap && lsnap.exists() ? (lsnap.val() || {}) : {};
  for(const cls in all){
    const byId = {}, byName = {}, byLoose = {};
    for(const sid in all[cls]){
      const nm = String(all[cls][sid]);
      byId[sid] = nm;
      byName[nameKey(nm)] = sid;
      const lk = nameKeyLoose(nm);
      // Неоднозначні збіги позначаємо і далі не використовуємо
      byLoose[lk] = (lk in byLoose) ? '__ambiguous__' : sid;
    }
    _stuDir[cls] = { byId, byName, byLoose, left: leftOf(cls, byId, leftAll[cls], links) };
  }
  // Клас, з якого вибули всі (або порожній у списку), теж має знати вибулих
  for(const cls of new Set([...Object.keys(leftAll), ...Object.values(links || {}).flatMap(k => normalizeChildren(k).map(x => x && x.class))]))
    if(cls && /^class_\d{1,2}$/.test(cls) && !_stuDir[cls]) _stuDir[cls] = { byId: {}, byName: {}, byLoose: {}, left: leftOf(cls, {}, leftAll[cls], links) };
  return _stuDir;
}
// Який ключ учня використовувати: з профілю чи знайдений заново.
//
// ЦЕ СЕРЦЕ ВСІЄЇ ІСТОРІЇ З ХАРЧУВАННЯМ. Ідентифікатор учня лежить у трьох
// місцях: у списку класу (джерело правди) і копіями — у профілі
// користувача та у прив'язці батьків. Копії робилися колись і живуть далі
// самі по собі.
//
// Найгірший випадок — застаріла копія. Правила бази звіряють ключ саме з
// профілем, тож помилки не буде: портал спокійно читає й пише за ключем,
// якого в списку класу вже немає. Ніхто нічого не бачить, і виглядає це як
// «у чоловіка вибір є, у дружини на тій самій дитині немає».
//
// Правило просте: копії вірити, лише поки вона збігається зі списком класу.
export function resolveStudentKey(dir, profileId, name){
  if(profileId && dir && dir.byId && dir.byId[profileId])
    return { key: profileId, stale: false, byName: false };
  const found = matchSid(dir, name);
  if(found) return { key: found, stale: !!profileId, byName: true };
  // Не знайшли зовсім: лишається імʼя. Кухня рахує за ідентифікаторами,
  // тож про це треба сказати вголос — див. mealKeyIsName().
  return { key: null, stale: !!profileId, byName: false };
}

// Пошук ідентифікатора за імʼям: точно, потім із переставленими словами.
export function matchSid(dir, name){
  if(!dir || !name) return null;
  const exact = dir.byName[nameKey(name)];
  if(exact) return exact;
  const loose = dir.byLoose && dir.byLoose[nameKeyLoose(name)];
  return (loose && loose !== '__ambiguous__') ? loose : null;
}
// Синхронний переклад ідентифікатора в імʼя для відображення.
// Якщо ключ невідомий — повертаємо як є: це або старий запис за іменем,
// або учень, якого вже немає в списку. Краще показати, ніж приховати.
window.preloadStudentDirs = preloadStudentDirs;
export function stuName(cls, key){
  const d = _stuDir[cls];
  return (d && (d.byId[key] || (d.left && leftLabel(d.left[key])))) || key;
}
// Синхронний зворотний переклад — для побудови шляхів
// Ключ учня в записі → ідентифікатор зі списку класу. Старі записи
// лежать за іменем («KATASONOV DANIIL»), нові — за ідентифікатором; одна
// дитина не повинна рахуватися двічі. Невідомий ключ повертаємо як є.
export function canonSid(dir, key){
  if(!dir || !key) return key;
  if(dir.byId && dir.byId[key] != null) return key;
  return matchSid(dir, key) || key;
}
window.canonSid = canonSid;
export function stuId(cls, name){
  return matchSid(_stuDir[cls], name);
}
window.stuName = stuName;
window.stuId = stuId;

export async function sidOf(cls, name){
  if(!cls || !name) return null;
  return matchSid(await getStudentDir(cls), name);
}
export async function nameOf(cls, sid){
  if(!cls || !sid) return null;
  const d = await getStudentDir(cls);
  return d.byId[sid] || null;
}
// Ключ може бути як ідентифікатором, так і старим іменем — під час переходу
// в базі трапляється і те, й інше. Повертає завжди відображуване імʼя.
export async function displayStudentKey(cls, key){
  const d = await getStudentDir(cls);
  return d.byId[key] || key;
}

// Дописуємо постійний ідентифікатор у запис користувача. Імʼя лишається
// на місці: код і правила доступу поки спираються на нього.
export async function backfillStudentId(){
  try{
    const u = currentUserData;
    if(!u || !u.class || !u.studentName) return;
    // ПЕРЕВІРЯЄМО, А НЕ ПРОСТО «ЧИ Є».
    //
    // Раніше тут стояло `if(u.studentId) return;` — наявного ідентифікатора
    // було досить. Але він міг застаріти: учня перезавели в списку класу, і
    // ключ став іншим. Тоді кабінет далі спокійно ходив за неіснуючим
    // ключем — без помилок, просто нічого не знаходив. Один із батьків
    // бачив відповіді, другий ні.
    const dir = await getStudentDir(u.class);
    const res = resolveStudentKey(dir, u.studentId, u.studentName);
    const sid = res.key;
    if(!sid || sid === u.studentId) return;
    u.studentId = sid;
    await update(ref(db, `users/${auth.currentUser.uid}`), { studentId: sid });
  }catch(e){ /* не критично: це підготовка, а не робочий шлях */ }
}

window.invalidateUsersCache = invalidateUsersCache;


// ══════════ CONSTANTS ══════════
// Phase 5: GRADE_WEIGHTS stays as the fallback/default and as the one-time
// migration seed source — the actual source of truth is now Firebase
// (grade_type_defs/{code}={label,shortLabel,weight}), cached in gradeTypesCache
// below. NOTE: deliberately NOT called "grade_types" — that name is already used
// by a separate, pre-existing collection (per-cell grade type values,
// grade_types/{cls}/{yMonth}/{subj}/{date}/{student}) written by journal.js's
// confirmGrade()/deleteGrade(). Naming them the same caused real data to
// collide (see loadGradeTypesCache below for the incident this fixed).
// Реакції родини на коментар учителя: reactions/{клас}/{дата}/{предмет}/{учень} = емодзі.
// Одна на коментар; повторне натискання знімає. Список той самий у правилах
// бази (database.rules.gen.py) — міняти парою. Перші три — давні (уже є в базі).
// Є й «незадоволення», але ввічливе: на зауваження вчителя батько може
// відповісти «Засмучені» або «Поговоримо вдома», а не лише «👍».
export const COMMENT_REACTS=[
  {e:'👍',t:'Дякуємо'},{e:'❤️',t:'Приємно'},{e:'🔥',t:'Супер'},
  {e:'👌',t:'Взяли до уваги'},{e:'🤝',t:'Поговоримо вдома'},
  {e:'😔',t:'Засмучені'},{e:'🤔',t:'Є питання'}];
export const commentReactLabel=e=>(COMMENT_REACTS.find(r=>r.e===e)||{}).t||'';
export const GRADE_WEIGHTS={'П':1.0,'У':1.0,'ДЗ':0.5,'СР':1.5,'ДК':1.5,'ПР':1.5,'ПЗ':1.5,'К':2.0};
// Best-guess full Ukrainian labels used only to seed grade_type_defs on first run —
// director can rename via delete+recreate in the new "🎯 Типи оцінок" panel if wrong.
const GRADE_TYPE_LABELS={'П':'Поточна','У':'Усна відповідь','ДЗ':'Домашнє завдання','СР':'Самостійна робота','ДК':'Диктант','ПР':'Практична робота','ПЗ':'Проектне завдання','К':'Контрольна робота'};
// Скільки наліпок до призу. 30 — лише запасне значення: справжню мету
// задає класний керівник для свого класу у вузлі sticker_goal/{клас}.
// Клас класу різниця: у першому й у дев'ятому «багато» — це різні числа.
export const STICKER_GOAL=30;
export let stickerGoals={};                 // {class_3: 20}
export function stickerGoal(cls){
  const v = parseInt(stickerGoals && stickerGoals[cls], 10);
  return (Number.isFinite(v) && v > 0) ? v : STICKER_GOAL;
}
window.stickerGoal = stickerGoal;
// СТРІЧКИ-АЧИВКИ. Кожні goal наліпок — одна зібрана стрічка, і відлік
// починається заново: 30 із 30 — це «🎗️ 1 · 0/30 до 2-ї», а не вічні
// 100% на смужці. Рахуємо з загальної кількості, нічого окремо не
// зберігаючи: наліпку скасували — стрічка так само чесно «розпалася».
// Якщо класний керівник змінить мету, стрічки перерахуються за новою.
export function ribbonState(cnt, goal){
  const g = goal > 0 ? goal : STICKER_GOAL;
  const n = Math.max(0, Math.floor(Number(cnt) || 0));
  const rem = n % g;
  return { ribbons: Math.floor(n / g), rem, goal: g, pct: rem / g * 100, total: n };
}
// 🎗️🎗️🎗️ — до п'яти штук значками, далі «🎗️ ×7», щоб не розлазилося
export function ribbonsHtml(k){
  if(!k) return '';
  const icons = k <= 5 ? '🎗️'.repeat(k) : `🎗️ ×${k}`;
  return `<span class="rb-badges" title="Зібрано стрічок: ${k}" aria-label="Зібрано стрічок: ${k}">${icons}</span>`;
}
window.ribbonState = ribbonState;
window.ribbonsHtml = ribbonsHtml;
// Читають усі: батькам і учням треба показати ту саму мету, що й учителю
//
// ПІДПИСКУ ТРЕБА ВМІТИ ЗНІМАТИ. Функція викликається з initUserSession, а
// та відпрацьовує не лише при вході: ще й на кожному перемиканні дитини
// та ролі. Сторінка при цьому не перезавантажується. Поки результат
// onValue нікуди не записували, кожне перемикання додавало ще одного
// слухача на той самий вузол: мама з двома дітьми клацнула перемикач
// десять разів — і кожна зміна мети наліпок перемальовувала екран
// десять разів поспіль.
let stickerUnsub = null;
export function listenStickerGoals(){
  stopStickerGoals();
  try{
    stickerUnsub = onValue(ref(db, 'sticker_goal'), snap => {
      stickerGoals = snap.exists() ? (snap.val() || {}) : {};
      try{ if(window.refreshStickerViews) window.refreshStickerViews(); }catch(e){}
    }, err => console.warn('sticker_goal:', err.message));
  }catch(e){ console.warn('sticker_goal:', e.message); }
}
export function stopStickerGoals(){
  if(stickerUnsub){ try{ stickerUnsub(); }catch(e){} stickerUnsub = null; }
  stickerGoals = {};
}
window.stopStickerGoals = stopStickerGoals;
export const dayKeys=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
export const dayNamesUA={Monday:"Понеділок",Tuesday:"Вівторок",Wednesday:"Середа",Thursday:"Четвер",Friday:"П'ятниця"};
// ══════════ MULTI-ROLE SUPPORT ══════════
// Історично роль була одним рядком: users/{uid}/role = "teacher".
// Тепер одна особа може мати кілька ролей (напр. вчитель + адміністратор):
//   users/{uid}/roles = ["teacher","administrator"]   ← повний список
//   users/{uid}/role  = "teacher"                     ← АКТИВНА роль (та, в якій
//                                                        людина працює зараз)
// Поле role залишається, щоб уся наявна логіка (getActiveClass, initUserSession,
// підписи в чаті тощо) працювала без змін. pre_approved_roles/{email} тепер може
// містити або рядок (як раніше), або масив ролей — normalizeRoles() розбирає обидва.
export const ROLE_LABELS={
  director:'👔 Директор', administrator:'🛡️ Секретар (Адміністратор)',
  teacher:'👨‍🏫 Вчитель', class_teacher:'🎓 Класний керівник',
  art_school_teacher:'🎨 Вчитель школи мистецтв', music_teacher:'🎵 Вчитель музики',
  master_class_teacher:'🔧 Майстер-класний керівник (налагодження)',
  parent:'👪 Батьки', student:'🎒 Учень', kitchen:'🍽️ Кухня', kitchen_admin:'🧑‍🍳 Адміністратор кухні',
  organizer:'🎭 Педагог-організатор'
};
// ══════════ КОНСТРУКТОР РОЛЕЙ ══════════
// custom_roles/{id} = {name, icon, perms:{news,calendar,schedule,chat,meals}}
// Директор збирає роль галочками (director.js → «🧩 Конструктор ролей»).
// Кожне право відкриває конкретний блок кабінету і конкретні вузли бази
// (database.rules.gen.py → PERM). 'organizer' — шаблон, решта — 'cr_…'.
export const ROLE_PERMS = {
  news:     { icon: '📣', label: 'Оголошення', hint: 'писати оголошення школі й будь-якому класу, нагадувати про них' },
  calendar: { icon: '🗓️', label: 'Календар подій', hint: 'додавати й видаляти свята та культурно-виховні заходи' },
  schedule: { icon: '📅', label: 'Розклад усіх класів', hint: 'переглядати й друкувати розклад будь-якого класу' },
  chat:     { icon: '💬', label: 'Контакт у чаті', hint: 'зʼявлятися в списку контактів, щоб батьки й учителі могли написати' },
  meals:    { icon: '🍽', label: 'Замовлення їжі', hint: 'замовляти собі обід і їжу на винос, як персонал (меню видно там само)' },
  // група 2 — довідкове: ці дані й так бачить кожен, хто увійшов
  bells:    { icon: '🔔', label: 'Розклад дзвінків', hint: 'перегляд за класами', group: 'info' },
  menu:     { icon: '🥗', label: 'Меню їдальні', hint: 'лише перегляд меню на тиждень, без замовлення', group: 'info' },
  clubs:    { icon: '🎨', label: 'Гуртки', hint: 'каталог гуртків цього року і хто їх веде', group: 'info' },
  // група 3 — дані дітей, ЛИШЕ ПЕРЕГЛЯД (role-blocks.js, PERM_READS у правилах)
  birthdays:  { icon: '🎂', label: 'Дні народження школи', hint: 'імена учнів і день/місяць народження на місяць уперед', group: 'kids' },
  activities: { icon: '🏊', label: 'Басейн і автобус', hint: 'хто цього тижня йде на басейн і їде автобусом', group: 'kids' },
  attendance: { icon: '📋', label: 'Відвідуваність', hint: 'хто відсутній чи запізнюється по всій школі, з причинами', group: 'kids' },
  consents:   { icon: '✍️', label: 'Згоди батьків', hint: 'хто погодився на екскурсію, фото тощо', group: 'kids' },
  meals_view: { icon: '🍲', label: 'Зведення харчування', hint: 'скільки порцій по класах на день (без імен)', group: 'kids' },
  workload:   { icon: '⚖️', label: 'Навантаження вчителів', hint: 'заняття й години вчителів за тиждень', group: 'kids' }
};
export const PERM_GROUPS = {
  base: 'Основне',
  info: 'Довідкове — ці дані й так відкриті всім, хто увійшов',
  kids: 'Дані дітей і персоналу — лише перегляд, давайте тільки тим, кому справді потрібно'
};
export const ORGANIZER_DEFAULT = { name: 'Педагог-організатор', icon: '🎭', perms: { news: true, calendar: true, schedule: true, chat: true } };
export let customRoles = {};
export function isCustomRole(r){ return r === 'organizer' || /^cr_[a-z0-9]{3,24}$/.test(String(r || '')); }
export function roleDef(r){
  if(customRoles[r]) return customRoles[r];
  return r === 'organizer' ? ORGANIZER_DEFAULT : null;
}
export function hasPerm(p, r){
  const d = roleDef(r === undefined ? currentUserData?.role : r);
  return !!(d && d.perms && d.perms[p] === true);
}
export async function loadCustomRoles(){
  try{
    const snap = await get(child(ref(db), 'custom_roles'));
    customRoles = snap.exists() ? (snap.val() || {}) : {};
  }catch(e){ customRoles = {}; }
  for(const [id, d] of Object.entries({ organizer: ORGANIZER_DEFAULT, ...customRoles }))
    if(d && d.name) ROLE_LABELS[id] = `${d.icon || '🧩'} ${d.name}`;
  return customRoles;
}
window.hasPerm = hasPerm; window.isCustomRole = isCustomRole; window.loadCustomRoles = loadCustomRoles;
window.roleDef = roleDef;
// ═══════════════════════════════════════════════════════════════
//  РОЛЬ ДЛЯ НАЛАГОДЖЕННЯ: master_class_teacher
//
// ЩО ЦЕ. Тимчасова роль на час доведення порталу: права класного
// керівника в БУДЬ-ЯКОМУ класі, щоб розробник міг відтворити те, що
// бачить і робить класний керівник, не просячи в нього пароль.
//
// ЧОГО ВОНА НЕ МОЖЕ. Читати чужі переписки. Доступ до чатів у цій базі
// дається лише учасникам розмови, і цю роль там свідомо не згадано —
// щоб «подивитися очима вчителя» ніколи не означало «прочитати його
// листування».
//
// ЯК ПРИБРАТИ ПЕРЕД ПЕРЕДАЧЕЮ ШКОЛІ. Досить прибрати роль у людини:
// users/{uid}/role і pre_approved_roles/{email}. Код і правила можна
// лишити — без жодного носія роль ні на що не впливає. Але надійніше
// прибрати й згадки MASTER у database.rules.gen.py, перегенерувати
// правила й опублікувати.
// ═══════════════════════════════════════════════════════════════
export const MASTER_ROLE='master_class_teacher';
export function isMasterTeacher(r){return r===MASTER_ROLE;}

// Адміністрація школи. Була окремою копією у breaks.js і subjects.js —
// однакова в обох, тож рано чи пізно хтось поправив би одну з двох.
export const DIR_ROLES=['director','administrator'];
export function isDirectorRole(r){ return DIR_ROLES.includes(r); }

// Ролі, для яких потрібна матриця доступу до класів (teacherAccessMatrix)
export const TEACHER_ROLES=['teacher','class_teacher','art_school_teacher','music_teacher',MASTER_ROLE];
export function isTeacherRole(r){return TEACHER_ROLES.includes(r);}
// Приводить будь-яке представлення (рядок / масив / об'єкт з Firebase) до масиву
export function normalizeRoles(raw){
  if(!raw)return[];
  if(typeof raw==='string')return[raw];
  if(Array.isArray(raw))return raw.filter(Boolean);
  return Object.values(raw).filter(v=>typeof v==='string');
}
// Усі ролі користувача (roles, а якщо його ще немає — одиночний role)
export function getUserRoles(u){
  if(!u)return[];
  const list=normalizeRoles(u.roles);
  if(list.length>0)return list;
  return u.role?[u.role]:[];
}
// Службові ролі призначає директор, а роль батьків дає сама наявність
// хоча б однієї дитини в parent_links. Обидва джерела треба ОБ'ЄДНУВАТИ:
// інакше чергова синхронізація входу перетирає «parent» роллю «teacher».
export function mergeAccountRoles(staffRaw,parentRaw){
  const roles=[];
  normalizeRoles(staffRaw).forEach(r=>{
    if(r&&r!=='parent'&&r!=='student'&&!roles.includes(r))roles.push(r);
  });
  if(normalizeChildren(parentRaw).length&&!roles.includes('parent'))roles.push('parent');
  return roles;
}

// Поля активної дитини потрібні правилам Firebase саме в момент переходу
// до батьківського кабінету. Тримаємо їх у спільному профілі навіть тоді,
// коли зараз відкрито кабінет учителя.
export function parentAccountPatch(parentRaw,current={}){
  const kids=normalizeChildren(parentRaw);
  if(!kids.length)return {children:[],studentName:null,studentId:null,class:null,parentRole:null};
  const still=kids.find(k=>(k.studentId&&k.studentId===current.studentId)
    ||(k.studentName===current.studentName&&k.class===current.class));
  const active=still||kids[0];
  return {children:kids,studentName:active.studentName,studentId:active.studentId||null,
    class:active.class,parentRole:active.role||'guardian'};
}
// ══════════ КІЛЬКА ДІТЕЙ В ОДНИХ БАТЬКІВ ══════════
// Історично parent_links/{email} = {studentName, class, role} — один запис,
// тож прив'язка другої дитини мовчки затирала першу. Тепер запис може бути:
//   {children:[{studentName,class,role}, ...]}   ← нова форма
//   {studentName, class, role}                   ← стара (одна дитина)
//   "Прізвище Ім'я"                              ← найдавніша (рядок)
// normalizeChildren() зводить будь-яку з них до масиву, тому старі записи
// продовжують працювати без міграції.
// ══════════ ДЗЕРКАЛО ОЦІНОК ПО УЧНЯХ ══════════
// НАВІЩО. Оцінки лежать як grades/{клас}/{місяць}/{предмет}/{дата}/{учень} —
// учень останнім сегментом. Прочитати «лише свою дитину» за такої форми
// неможливо: доводиться тягнути весь клас і фільтрувати вже в браузері.
// На екрані видно одну дитину, але в пам'яті вкладки лежить увесь клас, і
// будь-хто з консоллю бачить оцінки однокласників.
//
// РІШЕННЯ. Поруч ведемо дзеркало, де учень стоїть ДРУГИМ сегментом:
//   student_grades/{клас}/{учень}/{місяць}/{предмет}/{дата} = {v, t}
// Батько читає лише свою гілку, і заборона стає властивістю бази, а не
// ввічливістю інтерфейсу.
//
// ЧОМУ ДЗЕРКАЛО, А НЕ ПЕРЕВЕРТАННЯ ОСНОВНОГО ВУЗЛА. Журнал учителя —
// сітка «клас × предмет × дата». За основної форми це вузьке читання
// одного дня; якби учень став другим сегментом, довелося б тягнути весь
// клас за рік. Ми цього тижня саме прибирали такі читання.
//
// ЧОМУ ОДИН update ВІД КОРЕНЯ. Багатошляховий запис у Firebase атомарний:
// або лягають обидва шляхи, або жоден. Розійтися основі й дзеркалу нема як.
export function gradeWritePaths(cls, ym, subj, date, sid, value, type){
  const out = {};
  const del = (value === null || value === undefined || value === '');
  out[`grades/${cls}/${ym}/${subj}/${date}/${sid}`]      = del ? null : value;
  out[`grade_types/${cls}/${ym}/${subj}/${date}/${sid}`] = del ? null : (type || null);
  const mirror=`student_grades/${cls}/${sid}/${ym}/${subj}/${date}`;
  // Оновлення оцінки не стирає фото роботи, збережені в цій клітинці.
  if(del)out[mirror]=null;
  // ts — коли оцінку поставили (ключ дати — це день уроку, а не день
  // запису). За ним центр сповіщень родини (notif-center.js) показує нове.
  else{out[`${mirror}/v`]=value;out[`${mirror}/t`]=type||'';out[`${mirror}/ts`]=Date.now();}
  return out;
}
// Перший стовпець дня лишається у старому ключі YYYY-MM-DD. Наступні
// мають суфікс, тому старі оцінки й дзеркало родини не потребують міграції.
export function journalGradeKey(day,slot){return slot>1?`${day}__${slot}`:day;}
export function journalBaseDate(key){return String(key||'').slice(0,10);}
export function journalSlot(key){
  const m=/^\d{4}-\d{2}-\d{2}__(\d+)$/.exec(String(key||''));
  return m?Number(m[1]):1;
}

// Дзеркало → форма, яку очікує наявний код відображення: gr[предмет][дата][імʼя].
// Так кабінет читає вузько, а малювання лишається недоторканим.
export function gradesFromMirror(mirror, name){
  const gr = {}, gt = {};
  for(const subj in (mirror || {})){
    for(const date in mirror[subj]){
      const cell = mirror[subj][date] || {};
      if(!gr[subj]) gr[subj] = {};
      if(!gt[subj]) gt[subj] = {};
      gr[subj][date] = { [name]: cell.v };
      gt[subj][date] = { [name]: cell.t || '' };
    }
  }
  return { gr, gt };
}

export function normalizeChildren(raw){
  if(!raw)return[];
  if(typeof raw==='string')return[{studentName:raw,class:'class_2',role:'guardian'}];
  if(Array.isArray(raw.children))return raw.children.filter(c=>c&&c.studentName);
  if(raw.children&&typeof raw.children==='object')
    return Object.values(raw.children).filter(c=>c&&c.studentName);
  if(raw.studentName)return[{studentName:raw.studentName,studentId:raw.studentId||null,class:raw.class||'class_2',role:raw.role||'guardian'}];
  return[];
}
// ══════════ КОНТАКТНІ ДАНІ БАТЬКІВ ══════════
// Зберігаються поруч із дітьми: parent_links/{email} = {children:[...], profile:{...}}
// normalizeChildren дивиться лише на children, тож додаткове поле profile
// нічого не ламає і старі записи читаються як раніше.
export const PARENT_FIELDS=[
  {k:'lastName',   label:'Прізвище',        ph:'Іваненко'},
  {k:'firstName',  label:"Ім'я",            ph:'Оксана'},
  {k:'middleName', label:'По батькові',     ph:'Петрівна'},
  {k:'phonePL',    label:'📞 Телефон (PL)', ph:'+48 600 000 000', type:'tel'},
  {k:'phoneUA',    label:'📞 Телефон (UA)', ph:'+380 67 000 00 00', type:'tel'},
  {k:'telegram',   label:'✈️ Telegram',      ph:'@nickname'},
  {k:'address',    label:'🏠 Адреса',        ph:'вул. Маршалковська 1/2, Варшава'}
];
export function getParentProfile(raw){
  const p=(raw&&typeof raw==='object'&&raw.profile)||{};
  const out={};PARENT_FIELDS.forEach(f=>out[f.k]=p[f.k]||'');
  return out;
}
// ПІБ одним рядком; якщо не заповнено — показуємо email як запасний варіант
export function parentFullName(profile,fallback){
  const s=[profile.lastName,profile.firstName,profile.middleName].filter(Boolean).join(' ').trim();
  return s||fallback||'—';
}
// Telegram зберігаємо як завгодно, а показуємо однаково: @nick + посилання
export function telegramHandle(v){
  const s=String(v||'').trim().replace(/^https?:\/\/(t\.me|telegram\.me)\//i,'').replace(/^@/,'');
  return s?{handle:'@'+s,url:'https://t.me/'+encodeURIComponent(s)}:null;
}
export function telHref(v){
  const s=String(v||'').replace(/[^\d+]/g,'');
  return s?'tel:'+s:'';
}
// Діти, прив'язані до профілю (children, інакше — активна дитина)
export function getUserChildren(u){
  if(!u)return[];
  const list=normalizeChildren(u);
  if(list.length>0)return list;
  return u.studentName?[{studentName:u.studentName,class:u.class,role:u.parentRole}]:[];
}

// ══════════ STATE ══════════
// currentUserData is reassigned only here (onAuthStateChanged); every
// other module imports it read-only (they may still mutate its
// properties, e.g. saveProfile() below, which is fine with live bindings).
export let currentUserData=null;
export function setCurrentUserData(u){ currentUserData = u; window.currentUserData = u; }
window.setCurrentUserData = setCurrentUserData;

// ══════════════════════════════════════════════════════════════════
//  ВІДКЛАДЕНИЙ ВИКЛИК ФУНКЦІЇ З ІНШОГО МОДУЛЯ
// ══════════════════════════════════════════════════════════════════
// Модулі виконуються в порядку тегів у HTML, а кабінет відкривається за
// подією входу — вона може статися будь-коли, зокрема раніше, ніж встиг
// виконатися останній модуль. Стара перевірка «if(window.щось) виклик»
// у такому разі мовчки не робила нічого, і розділ лишався порожнім або з
// написом «Завантаження...» назавжди, без жодного сліду в консолі.
//
// Тут навпаки: чекаємо, поки функція зʼявиться, і якщо не дочекалися —
// говоримо про це вголос. Мовчазних пропусків більше немає.
// onFail викликається, якщо функція так і не зʼявилася. Це не дрібниця:
// найчастіша причина — файл модуля не викладений на сайт, і без onFail
// користувач бачить порожній розділ, а не причину.
// ══════════════════════════════════════════════════════════════════
//  ФОТО ПРОФІЛЮ
// ══════════════════════════════════════════════════════════════════
// Знімок зменшується просто в браузері й зберігається рядком у базі.
//
// ЧОМУ НЕ ЗОВНІШНІЙ СЕРВІС. Раніше фото вантажилися в Cloudinary. Це
// третій обробник персональних даних поза Google і Netlify — його
// довелося б вписати в документ для батьків і укласти з ним договір.
// Заради аватарки на 128 пікселів це надмірно.
//
// ЧОМУ НЕ FIREBASE STORAGE. З лютого 2026 Google вимагає тарифу Blaze з
// привʼязаною картою навіть для порожнього сховища.
//
// ЧОМУ ЦЕ НЕ РОЗДМУХАЄ БАЗУ. 128×128 у JPEG — близько 8–12 КБ, з
// кодуванням base64 до 16 КБ. На двадцять співробітників це третина
// мегабайта. Стеля MAX_PHOTO_BYTES не дає завантажити щось більше:
// якість знижується, доки знімок не вміститься.
export const PHOTO_SIZE = 128;
export const MAX_PHOTO_BYTES = 40000;

// Обрізаємо по центру до квадрата — інакше портрет 3:4 стиснувся б
// у ширину, і обличчя виглядало б розплющеним.
export function coverCrop(w, h){
  const side = Math.min(w, h);
  return { sx: Math.round((w - side) / 2), sy: Math.round((h - side) / 2), side };
}

export function shrinkImage(file, size = PHOTO_SIZE, maxBytes = MAX_PHOTO_BYTES){
  return new Promise((resolve, reject) => {
    if(!file) return reject(new Error('Файл не обрано'));
    if(!/^image\//.test(file.type)) return reject(new Error('Це не зображення. Оберіть JPG або PNG.'));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      try{
        const { sx, sy, side } = coverCrop(img.naturalWidth, img.naturalHeight);
        const cv = document.createElement('canvas');
        cv.width = cv.height = size;
        const ctx = cv.getContext('2d');
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        // Знижуємо якість, доки не вміститься. Крок дрібний, щоб не
        // псувати картинку сильніше, ніж потрібно.
        let q = 0.8, out = cv.toDataURL('image/jpeg', q);
        while(out.length > maxBytes && q > 0.3){
          q -= 0.1;
          out = cv.toDataURL('image/jpeg', q);
        }
        if(out.length > maxBytes) return reject(new Error('Не вдалося стиснути фото. Спробуйте інший знімок.'));
        resolve(out);
      }catch(e){ reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Не вдалося прочитати зображення.')); };
    img.src = url;
  });
}

// Знімок людини: спершу з її облікового запису, інакше лишаємо той, що
// вже стоїть у довіднику. Директор читає users, тож знайде; для решти
// випадків старе фото краще за порожнє місце.
async function photoOf(se, prev){
  try{
    const us = await getUsersSnap();
    const users = us.exists() ? us.val() : {};
    for(const uid in users){
      const u = users[uid] || {};
      if(emailKey(u.email || '') === se)
        return u.photoURL && String(u.photoURL).length <= 60000 ? u.photoURL : '';
    }
  }catch(e){ /* немає доступу до users — не біда */ }
  return (prev && prev.exists() && prev.val().photo) || '';
}

// Оновлює картку однієї людини в довіднику контактів.
//
// НАВІЩО. Кожен публікує картку про себе при вході (publishContactCard).
// Але коли директор змінює чужі дані — призначає предмет, посаду, додає
// співробітника — сам той співробітник у цю мить у порталі не сидить, і
// його рядок лишається старим, доки він не зайде. Через це в чаті
// з'являлися то посада «вчитель» замість керівника, то класи без назв
// предметів. Тому після кожної такої дії директор оновлює картку одразу.
//
// Пише set, а не update: якщо в людини забрали клас, при update старий
// ключ лишився б назавжди.
//
// Повертає true, якщо картку записано.
export async function syncStaffCard(se){
  if(!se) return false;
  try{
    const [pr, ta, prev] = await Promise.all([
      get(child(ref(db), `pre_approved_roles/${se}`)),
      get(child(ref(db), `teacher_access/${se}`)).catch(() => null),
      get(child(ref(db), `staff_directory/${se}`)).catch(() => null)
    ]);
    // Правило вимагає, щоб людина була у списку персоналу. Якщо її там
    // немає — запис усе одно відхилили б, тому виходимо мовчки.
    if(!pr.exists()) return false;
    const role = normalizeRoles(pr.val()).find(r=>r!=='parent'&&r!=='student');
    if(!role) return false;

    let name = (prev && prev.exists() && prev.val().name) || '';
    if(!name){
      const us = await getUsersSnap();
      const users = us.exists() ? us.val() : {};
      for(const uid in users){
        const u = users[uid] || {};
        if(emailKey(u.email || '') === se){
          name = [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email;
          break;
        }
      }
    }
    const rec = { name: String(name || se).slice(0, 120), role: String(role), ts: Date.now() };
    // Фото — з профілю людини, якщо воно там є. Довідник читають усі, тому
    // сюди потрапляє лише мініатюра, і лише для персоналу.
    const ph = await photoOf(se, prev);
    if(ph) rec.photo = ph;
    if(ta && ta.exists()){
      const classes = {};
      const v = ta.val() || {};
      Object.keys(v).forEach(c => { classes[c] = subjectsLabel(v[c]); });
      if(Object.keys(classes).length) rec.classes = classes;
    }
    await set(ref(db, `staff_directory/${se}`), rec);
    if(window.invalidateContactDir) window.invalidateContactDir();
    return true;
  }catch(e){
    console.warn('syncStaffCard', se, e.message);
    return false;
  }
}

// Змінює викладацьку посаду, не чіпаючи решту ролей людини.
//
// Одна людина може бути одночасно, скажімо, вчителем і адміністратором —
// pre_approved_roles тримає масив. Проста заміна всього вузла рядком
// «class_teacher» стирала б адміністратора разом із посадою вчителя.
// Тому замінюємо лише викладацьку роль, а інші лишаємо як були.
//
// Правило users/$uid звіряє роль із дітьми 0..3 цього вузла, тож масив
// довший за чотири елементи не спрацює — обрізаємо.
export function withTeachingRole(existing, primary){
  const rest = normalizeRoles(existing).filter(r => r !== 'teacher' && r !== 'class_teacher');
  return [primary, ...rest].slice(0, 4);
}

// teacher_access зберігає предмети масивом: ['Математика','Фізика'] або
// ['Всі предмети'] у класного керівника. Для довідника потрібен короткий
// рядок. «Всі предмети» не пишемо — це не назва предмета, і в списку
// контактів вона лише збиває з пантелику; там достатньо посади.
// Порожній рядок правило теж прийме, але сенсу в ньому немає — повертаємо
// true, щоб зберігся хоча б факт «веде в цьому класі».
export function subjectsLabel(raw){
  const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.values(raw) : []);
  const clean = list
    .map(s => typeof s === 'string' ? s.trim() : '')
    .filter(s => s && s !== 'Всі предмети');
  if(!clean.length) return true;
  return clean.join(', ').slice(0, 120);
}

export function callWhenReady(name, delay = 0, args = [], onFail = null, tries = 40){
  const attempt = (left) => {
    const fn = window[name];
    if(typeof fn === 'function'){
      try{ fn(...args); }catch(e){ console.warn(name + ' впав:', e); }
      return;
    }
    if(left > 0) setTimeout(() => attempt(left - 1), 150);
    else{
      console.warn(name + ': функція так і не зʼявилася — модуль не завантажився або впав при виконанні');
      if(onFail) try{ onFail(); }catch(e){ console.warn('onFail:', e); }
    }
  };
  setTimeout(() => attempt(tries), delay);
}
// teacherAccessMatrix is reassigned only here (fetchTeacherAccess) and
// read here + in director.js (findSubstitute) — plain export/import.
export let teacherAccessMatrix={};
// Phase 5: gradeTypesCache is reassigned only here (loadGradeTypesCache) and
// read from director.js (types management panel) + journal.js (dynamic grade-
// type buttons/legend) + parent-student.js (formula info block) — same
// single-owner export/import pattern as teacherAccessMatrix above.
export let gradeTypesCache={};
let mySkillsTemp=[]; // for profile modal
// Chat/Inbox local state
let currentChatId = null;

// ── СЬОГОДНІШНЯ ДАТА, ЯКА НЕ ЗАСТРЯГАЄ ──────────────────────────
//
// Значення обчислювалося РАЗ при завантаженні модуля. А портал тримають
// відкритим добами: учитель лишає вкладку на ніч, батько — застосунок на
// телефоні. Опівночі рядок лишався вчорашнім, і разом із ним «застрягало»
// все, що на нього спирається (а таких місць 67): підсвітка «сьогодні»,
// тижневий ключ басейну, заголовок відвідуваності, вкладка ДЗ.
// Помилка тиха — портал упевнено показує вчорашній день як сьогоднішній.
//
// Тому `let`, а не `const`: у модулях це «живе» звʼязування, і всі, хто
// імпортував значення, побачать нове без жодних правок у себе.
function todayString(){
  const d=new Date();
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')
        +'-'+String(d.getDate()).padStart(2,'0');
}
export let localDateString=todayString();

// Перевіряємо раз на хвилину й щоразу, коли вкладку повертають на екран
// (телефон із засинанням таймерів інакше пропустив би зміну доби).
function refreshToday(){
  const now=todayString();
  if(now===localDateString) return;
  localDateString=now;
  // Загального поля дати більше немає. Кожне місце має свою дату
  // (date-pick.js): не чіпали — вона сама вже показує нову добу, обрали
  // свій день — він лишається. Тож просто перемальовуємо кабінет.
  mountDatePicks();   // підписи «Сьогодні / Вчора» на всіх смужках
  if(window.handleDateChange) window.handleDateChange();
}
setInterval(refreshToday, 60000);
document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) refreshToday(); });

// ══════════ GRADE SYSTEM ══════════
// 6-бальна шкала. Рівні для 1–4 класів, предметні шкали з 5-го.
export function getClassNum(clsId){return parseInt((clsId||'class_1').replace('class_',''));}
// Рівні для 1–4 класів. Літера — це і є оцінка, а не «маска цифри»:
// саме так учитель її й ставить.
export const LEVEL_LETTERS = ['П','С','Д','В'];
// До якого класу включно оцінюють рівнями. Пʼятий уже ні — так у школі.
export const LEVEL_MAX_CLASS = 4;
// Літера → число, щоб рахувати середнє. Смуги такі самі, як нижче в
// displayGrade: П = 1–2, С = 3, Д = 4, В = 5–6.
export const LEVEL_TO_NUM = { 'П':2, 'С':3, 'Д':4, 'В':5 };
export function levelNum(val){
  const s = String(val == null ? '' : val).trim().toUpperCase();
  if(LEVEL_TO_NUM[s] !== undefined) return LEVEL_TO_NUM[s];
  if(!s)return null;
  const marked=/^([1-9]\d*)([+\-−])$/.exec(s);
  if(marked)return Number(marked[1])+(marked[2]==='+'?0.5:-0.25);
  const n=Number(s);
  return Number.isFinite(n)?n:null;
}
// Знаки дозволені лише для поточних оцінок за шестибальною шкалою.
// Підсумкові/семестрові перевіряються окремо й лишаються цілими.
export function validDailyGrade(val,max){
  const s=String(val==null?'':val).trim();
  const m=/^([1-9]\d*)([+\-−])?$/.exec(s);
  return !!m&&Number(m[1])<=max&&(!m[2]||max===6);
}

export function displayGrade(val,clsId,numericScale){
  if(!val&&val!==0) return '';
  // ЛІТЕРУ ПОВЕРТАЄМО ЯК Є.
  //
  // Раніше тут стояв лише parseInt. Учитель молодших класів ставить оцінку
  // ЛІТЕРОЮ — П, С, Д, В, — і parseInt на ній дає NaN. Жодна з умов нижче
  // не спрацьовувала, і функція повертала 'П' для будь-якого рівня. Тобто
  // «В» перетворювалося на «П»: і в журналі вчителя, і в кабінеті батьків.
  // Дитина з високим рівнем виглядала як дитина з початковим.
  const s = String(val).trim().toUpperCase();
  if(LEVEL_LETTERS.includes(s)) return s;
  if(/^\d+[+\-−]$/.test(s))return s;
  const n=parseInt(val);
  const cn=getClassNum(clsId||getActiveClass());
  // РІВНІ — ЛИШЕ 1–4 КЛАСИ. У пʼятому вже звичайні оцінки; тут довго стояло
  // «<=5», і цифри пʼятого класу показувалися літерами.
  if(cn<=LEVEL_MAX_CLASS){
    // цифру показуємо тією ж літерою, що й рівень
    if(isNaN(n)) return String(val);
    // Значення понад стару шкалу 1–6 може належати новій предметній
    // шкалі, навіть якщо її довідник тимчасово не вдалося прочитати.
    if(n>6) return String(val);
    if(n>=5) return 'В';
    if(n===4) return 'Д';
    if(n===3) return 'С';
    return 'П';
  }
  return String(val);
}
export function gradeClass6(val){
  // Літера-рівень має отримати той самий колір, що й відповідна цифра,
  // інакше «В» і «5» виглядають у журналі по-різному
  const n=/^\d+[+\-−]$/.test(String(val).trim())?parseInt(val,10):levelNum(val);
  if(n===null) return 'g-letter';
  if(n>=6) return 'g6';
  if(n===5) return 'g5';
  if(n===4) return 'g4';
  if(n===3) return 'g3';
  if(n===2) return 'g2';
  return 'g1';
}
export function gradeColorInline(val){
  const n=/^\d+[+\-−]$/.test(String(val).trim())?parseInt(val,10):levelNum(val);
  // Ті самі шість ступенів, що й --g1…--g6 у cabinet.html. Повертаємо
  // токени, а не hex: інакше шкала має два джерела правди й одне з них
  // неминуче відстає.
  if(n===null) return 'var(--brand-deep)';
  if(n>=5) return 'var(--g5)';
  if(n===4) return 'var(--g4)';
  if(n===3) return 'var(--g3)';
  return 'var(--g1)';
}
// Phase 5: weight now comes from the Firebase-backed grade_types cache
// (getGradeWeight below), with GRADE_WEIGHTS only as a fallback default for
// codes missing from — or before — that cache loads.
export function getGradeWeight(code){
  if(gradeTypesCache&&gradeTypesCache[code]&&typeof gradeTypesCache[code].weight==='number')return gradeTypesCache[code].weight;
  return GRADE_WEIGHTS[code]||1.0;
}
// One-time load (+ one-time migration seed) of grade type CONFIG from Firebase
// into gradeTypesCache. Called during auth/session init (see onAuthStateChanged
// below) for every role, since parent/student also need it (formula info
// block) and teacher/director need it for calculations + the type buttons.
//
// IMPORTANT: this lives at `grade_type_defs/{code}` (config: {label,shortLabel,
// weight}) — NOT at `grade_types`. `grade_types/{cls}/{yMonth}/{subj}/{date}/
// {student}` is a *different*, pre-existing collection (the actual per-cell
// grade-type VALUE a teacher picks for one student's one grade, written by
// confirmGrade()/deleteGrade() in journal.js — this predates Phase 5 entirely).
// An earlier version of this function read/wrote the config at `grade_types`
// directly, which collided with that collection: e.g. grading any student in
// class_2 creates `grade_types/class_2/...`, which then got misread as a bogus
// "class_2" grade-type code (label "class_2", weight defaulting to 1) by every
// function that iterates Object.keys(gradeTypesCache) — that's the "class_2 —
// class_2 (×1)" line that showed up in the journal legend. Renamed to a
// separate root to make the two collections structurally impossible to collide.
export async function loadGradeTypesCache(){
  const snap=await get(ref(db,'grade_type_defs'));
  if(snap.exists()){gradeTypesCache=snap.val();return;}
  gradeTypesCache={};
  // Only the director performs the one-time seed write, so concurrently
  // logging-in teachers/parents/students don't race to create the node —
  // they just fall back to GRADE_WEIGHTS via getGradeWeight() until the
  // director's next login seeds grade_type_defs for everyone.
  if(currentUserData?.role==='director'){
    const seed={};
    for(let code in GRADE_WEIGHTS)seed[code]={label:GRADE_TYPE_LABELS[code]||code,shortLabel:code,weight:GRADE_WEIGHTS[code]};
    await set(ref(db,'grade_type_defs'),seed);
    gradeTypesCache=seed;
  }
}
export function calculateWeightedAverage(grades,types){
  // grades: {date: {student: val}}, types: {date: {student: type}}
  let totalWeight=0; let totalScore=0;
  for(let date in grades){
    for(let student in grades[date]){
      // levelNum, а не parseFloat: у 1–5 класах оцінка — літера, і
      // parseFloat пропускав її повз розрахунок. Середнє в цих класах
      // рахувалося з порожнечі.
      const val=levelNum(grades[date][student]);
      if(val===null) continue;
      const type=(types&&types[date]&&types[date][student])||'П';
      if(type===THEMATIC) continue;   // тематична — підсумок теми, а не ще одна поточна
      const weight=getGradeWeight(type);
      totalScore+=val*weight; totalWeight+=weight;
    }
  }
  if(totalWeight===0) return null;
  return totalScore/totalWeight;
}
export function calculateStudentWeightedAvg(studentGrades,studentTypes){
  let totalW=0; let totalS=0;
  for(let key in studentGrades){
    const val=levelNum(studentGrades[key]); if(val===null) continue;
    const type=studentTypes?.[key]||'П'; if(type===THEMATIC) continue;
    const w=getGradeWeight(type);
    totalS+=val*w; totalW+=w;
  }
  return totalW>0?totalS/totalW:null;
}

// ══════════ ТЕМАТИЧНІ ОЦІНКИ ══════════
// Тематична — оцінка за вивчену тему. Лежить окремим стовпцем журналу
// (тип стовпця «ТО») і в оцінки той самий тип «ТО» — тож її видно всюди,
// де видно тип оцінки, включно з дзеркалом родини.
//
// ПРАВИЛА
//  • У середньозважений поточних вона НЕ входить (calculate* вище її
//    пропускають) — інакше тема рахувалася б двічі.
//  • Після тематичної середній бал рахується заново: «поточна тема» —
//    це оцінки ПІСЛЯ останньої тематичної цього учня. Межа саме своя, а
//    не стовпця класу: хто тематичну ще не отримав (хворів), у того тема
//    ще не закрита, і середнє в нього не обнуляється.
//  • Семестрова = середнє арифметичне тематичних за семестр.
//
// Код «ТО», а не «Т»: «Т» у школі вже зайнято — «Тест».
export const THEMATIC='ТО';
export const THEMATIC_LABEL='Тематична';
export const isThematic=t=>t===THEMATIC;
// Хронологія ключів журналу: «YYYY-MM-DD» і «YYYY-MM-DD__N». Рядкове
// порівняння тут бреше: «__10» < «__2».
export function gradeKeyCmp(a,b){
  const da=journalBaseDate(a), dbb=journalBaseDate(b);
  if(da!==dbb) return da<dbb?-1:1;
  return journalSlot(a)-journalSlot(b);
}
// Розкладає оцінки учня на теми.
//   grades {ключ: значення}, types {ключ: тип}
// → { thematic:[{key,v,n,from,avg,count}], current:{from, avg, count} }
//   from — ключ попередньої тематичної (null — з початку), avg — середньозважений
//   поточних оцінок цієї теми (для тематичної — те, що їй передувало).
export function topicBreakdown(grades,types){
  const keys=Object.keys(grades||{}).filter(k=>grades[k]!==''&&grades[k]!=null).sort(gradeKeyCmp);
  const thematic=[]; let seg={}, segT={}, from=null;
  const close=()=>({avg:calculateStudentWeightedAvg(seg,segT),count:Object.keys(seg).filter(k=>levelNum(seg[k])!==null).length});
  for(const k of keys){
    const t=(types&&types[k])||'П';
    if(isThematic(t)){
      const c=close();
      thematic.push({key:k,v:grades[k],n:levelNum(grades[k]),from,avg:c.avg,count:c.count});
      seg={}; segT={}; from=k;
    }else{ seg[k]=grades[k]; segT[k]=t; }
  }
  const c=close();
  return { thematic, current:{from, avg:c.avg, count:c.count} };
}
// Середнє поточної теми (після останньої тематичної).
export function currentTopicAvg(grades,types){ return topicBreakdown(grades,types).current.avg; }
// Середнє арифметичне тематичних (без ваг — так вимагає правило семестрової).
export function thematicMean(grades,types){
  const ns=topicBreakdown(grades,types).thematic.map(x=>x.n).filter(n=>n!==null);
  return ns.length?ns.reduce((a,b)=>a+b,0)/ns.length:null;
}
// Що запропонувати в клітинку тематичної: середньозважений поточних від
// попередньої тематичної учня до цього стовпця включно.
export function topicAvgBefore(grades,types,key){
  const g={}, t={};
  for(const k in (grades||{})){
    if(k===key||gradeKeyCmp(k,key)>0) continue;
    g[k]=grades[k]; t[k]=(types&&types[k])||'П';
  }
  const cur=topicBreakdown(g,t).current;
  return cur;
}
// Phase 5: compact "how the average is calculated" info block for parent/student
// grade cards (#p-daily-comments-list / #s-daily-comments-list). Returned as a
// <li style="list-style:none"> so it's valid to prepend inside those <ul> lists.
export function renderGradeFormulaInfo(){
  const codes=Object.keys(gradeTypesCache).length>0?Object.keys(gradeTypesCache):Object.keys(GRADE_WEIGHTS);
  const items=codes.map(code=>{
    const w=getGradeWeight(code);
    const label=(gradeTypesCache[code]&&gradeTypesCache[code].label)||code;
    return `<span style="display:inline-block;background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:2px 7px;margin:2px 3px 2px 0;font-size:.75rem;"><b>${code}</b> ${label} ×${w}</span>`;
  }).join('');
  return `<li style="list-style:none;background:var(--brand-soft);border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin-bottom:9px;font-size:.78rem;color:var(--ink-2);">
    <b style="color:var(--brand-deep);">ℹ️ Як рахується середній бал:</b> Σ(оцінка × коефіцієнт) / Σ(коефіцієнт)
    <div style="margin-top:5px;">${items}</div>
    <div style="margin-top:5px;"><b>📘 ${THEMATIC}</b> — тематична: оцінка за тему. Після неї середній бал рахується заново, а семестрова — середнє арифметичне тематичних.</div>
  </li>`;
}
// ══════════ UTILITIES ══════════
// Toast messages routinely embed user-sourced values (student names, subjects),
// so the whole message is escaped — no caller passes intentional HTML.
// onTap — необовʼязковий: тост стає клікабельним і веде туди ж, куди
// повело б саме сповіщення. Без цього людина з відкритим порталом бачить
// «нова оцінка» й не може на неї натиснути — на відміну від тих, у кого
// портал закритий. Дивна несправедливість, яку ніхто не помічав, бо
// перевіряють сповіщення завжди при закритому порталі.
export function showToast(msg, onTap){
  const c=document.getElementById('toast-container');
  const t=document.createElement('div');
  t.className='toast'+(onTap?' toast-tap':'');
  t.innerHTML=`<span>🔔 ${escHtml(msg)}</span>`+(onTap?'<b class="toast-go">Відкрити →</b>':'');
  if(onTap){
    t.addEventListener('click',()=>{ t.remove(); try{ onTap(); }catch(e){ console.warn(e.message); } });
  }
  c.appendChild(t);
  // Клікабельний тримаємо довше: на нього ще треба встигнути натиснути.
  setTimeout(()=>{t.style.opacity='0';setTimeout(()=>t.remove(),300);},onTap?9000:4000);
}
// Для вбудованих onclick і модулів, що не імпортують common.js напряму
// (undo.js, класна година в журналі). Без цього рядка «↩️ Повернуто»
// мовчки губилося.
window.showToast = showToast;
// Escapes a value for interpolation into a single-quoted JS string inside an
// inline onclick="fn('...')" attribute. Ukrainian names and subjects routinely
// contain apostrophes (Дем'яненко, Комп'ютерні науки, Мар'яна) — unescaped,
// one of those breaks the inline handler's string literal and the whole
// onclick dies with a SyntaxError. Backslashes escaped first, then quotes.
//
// ЧОМУ НЕ ЛИШЕ ЛАПКИ. Браузер спершу розкодовує HTML-сутності в атрибуті,
// і тільки потім віддає текст рушію JS. Тож «&#39;» у значенні ставав
// справжньою лапкою вже ПІСЛЯ нашого екранування — і закривав рядок:
// ключ чату «x&#39;);…//» виконував чужий код у кабінеті співрозмовника.
// Тому & < > " кодуємо JS-послідовностями \xNN (у них немає «&»), а
// переноси рядка — \n: сирий перенос у рядковому літералі — SyntaxError,
// через який мовчки не працювала кнопка «Як допомогти» під багаторядковим ДЗ.
export function escJs(s){
  return String(s).replace(/\\/g,'\\\\').replace(/'/g,"\\'")
    .replace(/"/g,'\\x22').replace(/&/g,'\\x26').replace(/</g,'\\x3C').replace(/>/g,'\\x3E')
    .replace(/\r/g,'\\r').replace(/\n/g,'\\n').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
}
// Escapes a value for interpolation into HTML BODY content (innerHTML template
// strings). Complements — does not replace — escJs above: escJs protects a JS
// string literal inside an onclick attribute, escHtml protects the HTML text
// itself. User/Firebase-sourced text (chat messages, comments, names, topics,
// HW text...) rendered via innerHTML without this is an XSS hole: a message like
// <img src=x onerror=alert(document.cookie)> would execute for everyone.
// Безпечне посилання: escHtml сам по собі НЕ рятує від href="javascript:...",
// бо там немає символів < > " '. Тому окремо перевіряємо протокол і повертаємо
// '#' для всього, що не http(s). Використовувати скрізь, де url від користувача.
export function safeUrl(u){
  const s=String(u??'').trim();
  return /^https?:\/\//i.test(s)?escHtml(s):'#';
}
export function escHtml(s){
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
// ══════════ ЗОВНІШНІ ПОСИЛАННЯ: клікабельні, але з попередженням ══════════
// У чаті посилання були простим текстом. Тепер вони клікабельні, але перед
// переходом на сторонній сайт портал питає: «Ви переходите на …». Чат — улюблене
// місце шахраїв («оплатіть тут», «увійдіть, щоб побачити оцінки»), тож у
// вікні — домен великими літерами й прохання не вводити там пароль від порталу.
// Посилання на сам портал (push.school) відкриваються одразу.
//
// linkifyExternal приймає ВЖЕ ЕКРАНОВАНИЙ текст (escHtml) і лише обгортає
// адреси в <a class="ext-link">: жодної розмітки з тексту не пропускає.
export const OWN_HOSTS = ['push.school', 'www.push.school'];
const TRAIL = /(?:[.,;:!?)\]»”…]|&quot;|&#39;|&gt;)+$/;
export function linkifyExternal(escaped){
  return String(escaped || '').replace(/(^|[\s(«“])((?:https?:\/\/|www\.)[^\s<]+)/gi, (m, pre, raw) => {
    const tail = (raw.match(TRAIL) || [''])[0];
    const url = tail ? raw.slice(0, -tail.length) : raw;
    if(!url || /^(https?:\/\/|www\.)$/i.test(url)) return m;
    const href = /^www\./i.test(url) ? 'https://' + url : url;
    return `${pre}<a href="${href}" class="ext-link" target="_blank" rel="noopener noreferrer nofollow">${url}</a>${tail}`;
  });
}
// Що показати у вікні: домен, чи це наш портал, тривожні ознаки
export function extLinkInfo(url, here = (typeof location !== 'undefined' ? location.hostname : '')){
  let u; try{ u = new URL(url); }catch(e){ return null; }
  if(!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  const own = OWN_HOSTS.includes(host) || (!!here && host === here);
  const warns = [];
  if(!own && /push.?school|pushschool/i.test(host)) warns.push('Адреса схожа на портал школи, але це ІНШИЙ сайт.');
  if(/(^|\.)xn--/.test(host)) warns.push('В адресі незвичні символи — так часто маскують підробні сайти.');
  if(u.username || u.password) warns.push('Посилання містить прихований логін — це ознака обману.');
  if(/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) warns.push('Замість назви сайту — цифрова адреса.');
  if(u.protocol === 'http:') warns.push('Зʼєднання не захищене (http).');
  return { href: u.href, host, own, warns };
}
function extLinkPrompt(url){
  const info = extLinkInfo(url);
  if(!info) return;
  if(info.own){ location.href = info.href; return; }
  document.querySelectorAll('.xl-ov').forEach(x => x.remove());
  const ov = document.createElement('div');
  ov.className = 'modal-overlay xl-ov'; ov.style.display = 'flex'; ov.style.zIndex = '1100';
  ov.innerHTML = `<div class="modal-content xl" role="alertdialog" aria-modal="true" aria-labelledby="xl-t">
    <h3 id="xl-t">↗️ Перехід на сторонній сайт</h3>
    <p class="xl-host" data-no-i18n>${escHtml(info.host)}</p>
    <p class="xl-url" data-no-i18n>${escHtml(info.href)}</p>
    ${info.warns.map(w => `<p class="xl-warn">⚠️ ${escHtml(w)}</p>`).join('')}
    <p class="xl-note">Ви залишаєте Push School. Школа не відповідає за вміст цього сайту.
      <b>Не вводьте там пароль від порталу</b>, дані банківської картки чи коди з SMS, якщо не впевнені, що сайт справжній.</p>
    <div class="xl-btns"><button type="button" class="ui-btn ui-btn-2" data-xl="no">Скасувати</button>
      <button type="button" class="ui-btn ui-btn-1" data-xl="go">Перейти ↗</button></div></div>`;
  document.body.appendChild(ov);
  const close = () => ov.remove();
  ov.addEventListener('click', e => {
    if(e.target === ov || e.target.closest('[data-xl="no"]')) return close();
    if(e.target.closest('[data-xl="go"]')){ close(); window.open(info.href, '_blank', 'noopener,noreferrer'); }
  });
  ov.addEventListener('keydown', e => { if(e.key === 'Escape') close(); });
  ov.querySelector('[data-xl="no"]').focus();
}
window.extLinkPrompt = extLinkPrompt;
// Перехоплюємо клік ДО обробників чату (реакції тощо): фаза захоплення
if(typeof document !== 'undefined') document.addEventListener('click', e => {
  const a = e.target && e.target.closest && e.target.closest('a.ext-link');
  if(!a) return;
  e.preventDefault(); e.stopPropagation();
  extLinkPrompt(a.getAttribute('href'));
}, true);
// Only http(s) URLs are allowed to be rendered as href targets — same principle
// as the save-side check in saveTextbook(), applied at RENDER time too so a
// javascript:-URL already sitting in Firebase can't become a live link.
export function safeHttpUrl(u){
  const s=String(u ?? '').trim();
  return /^https?:\/\//i.test(s)?s:'';
}
export function getActiveClass(){if(currentUserData&&isTeacherRole(currentUserData.role)){const el=document.getElementById('t-class-selector');if(el)return el.value;}return currentUserData?currentUserData.class:'class_2';}
window.getTodayLessonsFlattened=function(dayName){if(!window.schedule||!window.schedule[dayName])return[];let flat=[];window.schedule[dayName].forEach(slot=>{if(Array.isArray(slot))flat.push(...slot);else if(slot&&Object.keys(slot).length>0)flat.push(slot);});return flat;};
// Чи цей запис розкладу — перерва, а не урок.
//
// ЧОМУ ОКРЕМА ФУНКЦІЯ. Раніше кожне місце вирішувало це по-своєму:
// getValidSubjectName звіряло назву рівно з «Перерва», конструктор шукав
// у назві «перерва» або «обід», а вибір предмета для плану — ще інакше.
// Через це перерва з назвою «Обід 1-3 класи» проходила як предмет і
// потрапляла в «Дозволені предмети» матриці доступу та в список предметів
// журналу. Учителю можна було призначити обід.
//
// Головна ознака — поле type, яке ставить конструктор. Назва і порожній
// номер лишаються запасними ознаками: у старих файлах розкладу type немає.
export function isBreakItem(item){
  if(!item) return true;
  if(item.type === 'break') return true;
  if(item.number === ' ') return true;
  const raw = item.subject && item.subject.ua ? item.subject.ua : item.subject;
  const n = (typeof raw === 'string' ? raw : '').trim().toLowerCase();
  if(!n) return true;
  return n.includes('перерва') || n.includes('обід') || n.includes('обед');
}
window.isBreakItem=isBreakItem;

window.getValidSubjectName=function(item){
  if(!item || isBreakItem(item)) return null;
  const raw = item.subject && item.subject.ua ? item.subject.ua : item.subject;
  return (typeof raw === 'string' && raw.trim()) ? raw.trim() : null;
};
window.isSubjectAllowed=function(cls,subjectName){if(!subjectName)return false;
  // Майстер-роль веде всі предмети в усіх класах — інакше журнал у чужому
  // класі відкрився б порожнім, і сенс ролі зникає
  if(isMasterTeacher(currentUserData&&currentUserData.role))return true;
  let raw=teacherAccessMatrix[cls]||[];let allowed=Array.isArray(raw)?raw:Object.values(raw);let normAllowed=allowed.map(s=>typeof s==='string'?s.trim():'');if(normAllowed.includes("Всі предмети"))return true;return normAllowed.includes(subjectName.trim());};
// Каталог предметів класу як джерело вчителя за замовчуванням.
//
// НАВІЩО ДРУГЕ ДЖЕРЕЛО. Основне — матриця доступу teacher_access, але її
// читає лише директор: це документ про всю школу. Тому в кабінеті вчителя
// половина розкладу виглядала як уроки без учителів. Каталог предметів
// (subjects_catalog) зберігає вчителя поруч із предметом і відкритий усім
// авторизованим — там та сама відповідь, і по неї не потрібні особливі права.
window.catalogTeachers = {};        // {class_3: {'Математика': {email, name}}}
window.getCatalogTeacher = function(clsId, subjName){
  const byCls = window.catalogTeachers && window.catalogTeachers[clsId];
  if(!byCls || !subjName) return null;
  const n = String(subjName).trim().toLowerCase();
  for(const k in byCls){
    if(String(k).trim().toLowerCase() === n && byCls[k] && byCls[k].name) return byCls[k];
  }
  return null;
};

window.getDefaultTeacher=function(clsId,subjName){
  // Спершу матриця доступу, якщо вона взагалі прочиталася
  const fromCatalog=window.getCatalogTeacher(clsId,subjName);
  if(!globalTeacherAccess||!Object.keys(globalTeacherAccess).length) return fromCatalog;
  const viaMatrix=(function(){let nt=subjName.trim().toLowerCase();for(let se in globalTeacherAccess){if(globalTeacherAccess[se][clsId]){let a=globalTeacherAccess[se][clsId];let ok=false;if(Array.isArray(a))ok=a.some(s=>s.trim().toLowerCase()==="всі предмети"||s.trim().toLowerCase()===nt);else ok=Object.values(a).some(s=>s.trim().toLowerCase()==="всі предмети"||s.trim().toLowerCase()===nt);if(ok){let t=window.globalTeachersList.find(t=>t.safeEmail===se);if(t)return{email:t.email,name:t.name};}}}return null;})();
  return viaMatrix || fromCatalog;
};

window.subjectTeachersCache = window.subjectTeachersCache || {};
export async function fetchSubjectTeachers(cls) {
  if (!cls) return {};
  if (window.subjectTeachersCache[cls]) return window.subjectTeachersCache[cls];
  try {
    const year = (typeof window !== 'undefined' && window.ACTIVE_YEAR) || (typeof ACADEMIC_YEAR_ID_LOCAL !== 'undefined' ? ACADEMIC_YEAR_ID_LOCAL : '2026-2027');
    const snap = await get(child(ref(db), `subjects_catalog/${year}/${cls}`));
    const data = snap.exists() ? snap.val() : {};
    const map = {};
    for (const key in data) {
      const entry = data[key];
      const name = typeof entry === 'object' ? entry.name : entry;
      if (name && typeof entry === 'object' && entry.teacherName) {
        map[subjKey(name)] = entry.teacherName;
        map[String(name).trim()] = entry.teacherName;
      }
    }
    window.subjectTeachersCache[cls] = map;
    return map;
  } catch (e) {
    console.warn('fetchSubjectTeachers:', e.message);
    return {};
  }
}
window.fetchSubjectTeachers = fetchSubjectTeachers;

// Учитель для уроку-чергування.
//
// ЧОМУ ОКРЕМО. У клітинці стоїть пара — «Музичне мистецтво / Фізичне
// виховання». Такого предмета немає ні в каталозі, ні в матриці доступу,
// бо це не предмет, а два предмети в одному слоті. Тому пошук за повною
// назвою нічого не знаходив, і саме ці уроки лишалися без учителя, коли
// решта вже мала імена.
//
// ЩО ПОКАЗУЄМО. Обох, у тому ж порядку, що й предмети: «Іваненко /
// Петренко». Так видно, хто веде котрий тиждень, а не просто «є вчитель».
// Якщо для одного предмета вчителя не знайшли — на його місці риска, щоб
// прогалину було видно, а не приховано чужим прізвищем.
window.altTeachers = function(clsId, item){
  const opts = altOptions(item);
  if(!opts) return null;
  const found = opts.map(s => window.getDefaultTeacher(clsId, s));
  if(!found.some(Boolean)) return null;
  return opts.map((s, i) => ({ subject: s, teacher: found[i] }));
};
window.altTeacherLabel = function(clsId, item){
  const pairs = window.altTeachers(clsId, item);
  if(!pairs) return null;
  const names = pairs.map(p => p.teacher ? p.teacher.name : null);
  // Один учитель на обидва предмети — не дублюємо його прізвище двічі
  const uniq = [...new Set(names.filter(Boolean))];
  if(uniq.length === 1 && names.every(Boolean)) return uniq[0];
  return names.map(n => n || '—').join(' / ');
};
window.loadScheduleScript=function(classId,callback){if(!classId)return;listenAltChoices(classId,()=>{try{if(window.refreshScheduleViews)window.refreshScheduleViews();}catch(e){}});listenClassHour(classId,()=>{try{if(window.refreshScheduleViews)window.refreshScheduleViews();}catch(e){}});get(child(ref(db),`schedules/${classId}`)).then(snap=>{if(snap.exists()){window.schedule=snap.val().lessons||{};window.clubSchedule=snap.val().clubs||{};}else{window.schedule={};window.clubSchedule={};}if(callback)callback();}).catch(()=>{window.schedule={};window.clubSchedule={};if(callback)callback();});};

// ═══════════════════════════════════════════════════════════════
//  ЧЕРГУВАННЯ УРОКІВ (один тиждень музика, другий фізкультура)
//
// У розкладі такий урок — ОДИН запис із полем alt:['А','Б'], а не два
// уроки поспіль. Що саме буде цього тижня, вирішує людина: вчитель
// предмета, класний керівник або директор. Вибір лежить у
//     schedule_alt/{клас}/{понеділок}/{День}/{номер слота} = 'Назва'
// Зберігаємо НАЗВУ, а не номер варіанта: якщо школа потім перескладе
// розклад, назва лишається зрозумілою, а номер став би вказувати кудись не туди.
//
// Автоматичного чергування свідомо немає. Канікули, заміни й перенесення
// збивають будь-яку арифметику по парності тижнів, і тоді портал
// упевнено показував би неправду. Краще чесне «уточнюється».
// ═══════════════════════════════════════════════════════════════

// Понеділок того тижня, у який потрапляє дата → 'YYYY-MM-DD'
export function mondayOf(d){
  const dt = (d instanceof Date) ? new Date(d.getTime())
           : new Date(String(d).split('-')[0], String(d).split('-')[1]-1, String(d).split('-')[2]);
  if(isNaN(dt.getTime())) return '';
  const dow = dt.getDay() || 7;                 // неділя = 7, а не 0
  dt.setDate(dt.getDate() - dow + 1);
  const p2 = n => String(n).padStart(2,'0');
  return `${dt.getFullYear()}-${p2(dt.getMonth()+1)}-${p2(dt.getDate())}`;
}

// Варіанти уроку, що чергується, або null для звичайного уроку
export function altOptions(item){
  if(!item) return null;
  // Поле alt перевіряємо ПЕРШИМ: запис із ним — гарантовано урок, і
  // питати isBreakItem тут не можна. Той вважає перервою все без назви,
  // а урок із alt цілком може не мати окремого поля subject.
  const raw = item.alt;
  if(raw){
    const list = (Array.isArray(raw) ? raw : Object.values(raw))
      .map(x => typeof x === 'string' ? x.trim() : (x && x.ua ? String(x.ua).trim() : ''))
      .filter(Boolean);
    if(list.length > 1) return list;
  }
  // ЗАПАСНИЙ І НАЙЧАСТІШИЙ ВИПАДОК: чергування записане просто в назві —
  // «Музичне мистецтво / Фізичне виховання». Поле alt ставить лише імпорт
  // із Word, а руками в конструкторі й у старих розкладах пишуть косу
  // риску. Поки ми дивилися тільки на alt, картка чергування була порожня
  // навіть там, де чергування очевидно є.
  //
  // Вимагаємо пробіли навколо риски: «1/2 групи» чи «в/о» — не чергування.
  if(isBreakItem(item)) return null;
  const raw2 = typeof item.subject === 'object' ? (item.subject && item.subject.ua) : item.subject;
  return splitAltName(typeof raw2 === 'string' ? raw2 : '');
}

// «Музика / Фізкультура» → ['Музика','Фізкультура'], інакше null.
//
// Винесено окремо, бо ту саму пару треба вміти розібрати і там, де уроку
// немає — наприклад, коли каталог предметів збирається з розкладу. Поки
// правило жило тільки всередині altOptions, каталог заводив пару як ОДИН
// предмет, і жоден із двох справжніх до нього не потрапляв.
export function splitAltName(raw){
  const name = typeof raw === 'string' ? raw.trim() : '';
  if(!name.includes('/')) return null;
  const parts = name.split(/\s+\/\s+/).map(x => x.trim()).filter(Boolean);
  if(parts.length < 2) return null;
  // Обидві частини мають бути схожі на назву предмета, а не на дріб
  if(parts.some(x => x.length < 3)) return null;
  return parts;
}

// Урок + обрана назва → урок, готовий до показу.
// _altPending = вибору ще немає, показуємо обидві назви.
export function resolveAlt(item, chosen){
  const opts = altOptions(item);
  if(!opts) return item;
  const pick = opts.find(o => o === chosen)
            || opts.find(o => o.toLowerCase() === String(chosen||'').trim().toLowerCase());
  if(!pick) return { ...item, _altOptions: opts, _altPending: true,
                     subject: { ua: opts.join(' / '), pl: opts.join(' / ') } };
  return { ...item, _altOptions: opts, _altPending: false,
           _altOther: opts.filter(o => o !== pick).join(', '),
           subject: { ua: pick, pl: pick } };
}

// ── Ключ вибору: ПАРА ПРЕДМЕТІВ, а не номер слота ───────────────
//
// ЩО БУЛО НЕ ТАК. Вибір зберігався за номером слота в дні:
// schedule_alt/{клас}/{тиждень}/{День}/{слот}. Номер слота — це просто
// позиція в масиві дня, і вона змінюється від будь-якої правки розкладу.
// Найгірше — вставка перерв: кожна перерва зсуває всі наступні уроки на
// одиницю. Учитель позначав «цього тижня музика», директор того ж дня
// розставляв перерви — і збережений вибір починав вказувати на сусідній
// урок або в порожнечу. Батьки й далі бачили обидві назви через косу,
// хоча вибір у базі був. Саме на це й скаржилися.
//
// ЩО ТЕПЕР. Ключ — сама пара: schedule_alt/{клас}/{тиждень}/pairs/{пара}.
// Це збігається зі змістом дії: у межах тижня пара завжди одна й та сама
// в усіх днях (картка й раніше писала однакове значення в усі слоти).
// Розклад можна переставляти як завгодно — вибір лишається прив'язаним
// до предметів, а не до позиції.
//
// СТАРІ ЗАПИСИ читаються далі, як запасний варіант: у школи вже є
// позначені тижні, і втрачати їх не можна. Новий формат має пріоритет.
//
// «pairs» не може зіткнутися з назвою дня — дні тут Monday…Saturday.
export function altPairKey(options){
  return (options || []).map(s => String(s).trim()).join(' / ')
    .replace(/[.#$[\]/]/g, '_');
}
// window.altChoices[понеділок].pairs[пара] = 'Назва'   (новий формат)
// window.altChoices[понеділок][День][слот] = 'Назва'   (старий)
window.altChoices = {};
export function altChoiceFor(weekMonday, dayName, slotIdx, item){
  const w = window.altChoices && window.altChoices[weekMonday];
  if(!w) return '';
  const opts = item ? altOptions(item) : null;
  if(opts && w.pairs){
    const v = w.pairs[altPairKey(opts)];
    if(v) return v;
  }
  const d = w[dayName];
  return d ? (d[slotIdx] || d[String(slotIdx)] || '') : '';
}

// ══════════════════════════════════════════════════════════════════
//  КЛАСНА ГОДИНА
// ══════════════════════════════════════════════════════════════════
// Класний керівник ставить її сам: день + вільний час у своєму класі.
//     class_hour/{клас} = { day:'Tuesday', number:5, time:'13:00 - 13:45' }
//
// ЧОМУ ОКРЕМИЙ ВУЗОЛ, А НЕ УРОК У РОЗКЛАДІ. Розклад — документ директора,
// і його цілком перезаписує імпорт із Word. Класна година, дописана в
// розклад, зникла б при першому ж імпорті, причому мовчки. Окремий вузол
// переживає будь-яке перескладання розкладу.
//
// ЧОМУ ЛИШЕ ОДНА НА КЛАС. Класна година в тижні одна; список із кількох
// дав би змогу випадково поставити дві й довго шукати, звідки друга.
//
// ЧОМУ ЧАС БЕРЕТЬСЯ З ДЗВІНКІВ. Щоб класна година не наклалася на урок і
// не стояла в неможливий час. Вибір — тільки з тих номерів дзвінків, які
// цього дня нічим не зайняті.

// Вільні номери уроків цього дня: усі номери з дзвінків мінус ті, що вже
// зайняті уроком. Перерви не рахуються — вони не займають номер.
export function freeBellSlots(bells, dayList){
  const busy = new Set();
  (dayList || []).forEach((slot, i) => {
    const items = Array.isArray(slot) ? slot : (slot && slot.subject ? [slot] : []);
    items.forEach(l => {
      if(!l || isBreakItem(l)) return;
      const n = parseInt(l.number, 10);
      // Номер у розкладі буває порожнім — тоді орієнтуємось на позицію.
      // Так само робить розстановка перерв, і це має лишатися однаковим.
      busy.add(Number.isFinite(n) ? n : i + 1);
    });
  });
  return Object.values(bells || {})
    .map(sl => ({ number: parseInt(sl && sl.number, 10),
                  start: (sl && sl.start) || '', end: (sl && sl.end) || '' }))
    .filter(sl => Number.isFinite(sl.number) && sl.start && sl.end)
    .filter(sl => !busy.has(sl.number))
    .sort((a, b) => a.number - b.number);
}

// Урок-заглушка класної години — щоб її можна було просто підмішати
// в день і не вчити кожен екран окремого типу запису.
export function classHourItem(hour){
  if(!hour || !hour.time) return null;
  return { subject:{ ua:'Класна година', pl:'Godzina wychowawcza' },
           time: hour.time, number: hour.number, type:'class_hour', _classHour:true };
}

// Вставити запис у список на місце за часом початку.
//
// ЧОМУ ОКРЕМА СПІЛЬНА ФУНКЦІЯ. Класну годину доводиться домішувати у два
// різні списки: у плаский список для показу батькам і в масив дня для
// друку. Написані окремо, ці дві вставки неминуче розійшлися б — і класна
// година стояла б у розкладі на екрані після математики, а на роздруківці
// перед нею. Правило місця має бути одне.
//
// timeOf — як дістати час із запису конкретного списку: у плоскому це сам
// урок, у масиві дня — перший елемент слота.
export function insertAtTime(list, item, timeOf){
  const mins = (t) => {
    const m = /(\d{1,2}):(\d{2})/.exec(String(t || ''));
    return m ? +m[1] * 60 + +m[2] : null;
  };
  const at = mins(timeOf(item));
  const src = list || [];
  if(at == null) return [...src, item];
  const i = src.findIndex(x => { const t = mins(timeOf(x)); return t != null && t > at; });
  return i === -1 ? [...src, item] : [...src.slice(0, i), item, ...src.slice(i)];
}

window.classHour = {};                     // {class_3: {day, number, time}}
let chUnsub = null;
export function listenClassHour(classId, onChange){
  if(chUnsub){ try{ chUnsub(); }catch(e){} chUnsub = null; }
  window.classHour = {};
  if(!classId) return;
  try{
    chUnsub = onValue(ref(db, `class_hour/${classId}`),
      snap => { window.classHour = snap.val() || {}; if(onChange) onChange(); },
      err => console.warn('class_hour:', err.message));
  }catch(e){ console.warn('class_hour:', e.message); }
}
window.listenClassHour = listenClassHour;

// Слухаємо лише тижні від поточного понеділка й далі — минуле нікому
// не потрібне, а вузол інакше ріс би весь рік.
let altUnsub = null;
export function listenAltChoices(classId, onChange){
  if(altUnsub){ try{ altUnsub(); }catch(e){} altUnsub = null; }
  window.altChoices = {};
  if(!classId) return;
  const from = mondayOf(new Date());
  try{
    altUnsub = onValue(query(ref(db, `schedule_alt/${classId}`), orderByKey(), startAt(from)),
      snap => { window.altChoices = snap.val() || {}; if(onChange) onChange(); },
      err => console.warn('schedule_alt:', err.message));
  }catch(e){ console.warn('schedule_alt:', e.message); }
}
window.listenAltChoices = listenAltChoices;


// ═══════════════════════════════════════════════════════════════
//  РЯДКИ РОЗКЛАДУ: вставити, прибрати, розставити перерви
//
// День у базі — це масив слотів, а слот — масив уроків (паралельних).
// Номер слота ніде не зберігається окремо: він і є позицією в масиві.
// Саме тому «вставити перерву між другим і третім уроком» неможливо
// зробити правкою однієї клітинки — усе, що нижче, має з'їхати вниз.
// ═══════════════════════════════════════════════════════════════

export function hhmmFromMins(m){
  const h = Math.floor(m / 60), mm = m % 60;
  return `${String(h).padStart(2,'0')}:${String(mm).padStart(2,'0')}`;
}
export function minsOf(t){
  const [h, m] = String(t || '').split(':').map(Number);
  return (isNaN(h) || isNaN(m)) ? null : h * 60 + m;
}
// ══════════════════════════════════════════════════════════════════
//  ЧАС УРОКУ: «13:55-14:40», «13:55 - 14:40», «9:00 — 9:45»
// ══════════════════════════════════════════════════════════════════
//
// ЩО СТАЛОСЯ. Час у розкладі заповнюють руками, і в одній таблиці
// співіснують «12:40 - 13:00» і «13:55-14:40» — з пробілами навколо
// дефіса і без. А ввесь портал різав рядок рівно по ' - ', тобто по
// «пробіл-дефіс-пробіл».
//
// Для запису без пробілів split(' - ') повертав один шматок: кінця
// уроку не існувало. Наслідки, які довго виглядали загадкою:
//   • смужка поточного уроку не малювалася зовсім — межі невідомі;
//   • день «закінчувався» за останнім записом, який вдалося розібрати.
//     У 5 класі такими виявилися ПЕРЕРВИ (їх заповнили з пробілами), і
//     о 13:55 портал вирішував, що все скінчилося, хоча урок ішов до
//     14:40. Кабінет перемикався на завтра.
// Третій клас працював лише тому, що там час набрали з пробілами.
//
// Просити школу переписати години марно: наступний рядок наберуть так
// само. Тому розбираємо терпимо — беремо два часи з рядка, чим би вони
// не були розділені: дефіс, тире, довге тире, з пробілами чи без.
// Години й хвилини ділять двокрапкою АБО крапкою: «09:00-09.40» (так
// набрали перший урок 1–3 класів у жовтні 2026) не розбирався зовсім, і в
// «Сьогодні» стояло «час не вказано».
const TIME_RANGE = /(\d{1,2})\s*[:.]\s*(\d{2})\s*[^\d]{1,3}\s*(\d{1,2})\s*[:.]\s*(\d{2})/;
export function parseTimeRange(t){
  const m = TIME_RANGE.exec(String(t || ''));
  if(!m) return { start:null, end:null, text:'' };
  const start = (+m[1]) * 60 + (+m[2]);
  const end   = (+m[3]) * 60 + (+m[4]);
  if(start > 24*60 || end > 24*60) return { start:null, end:null, text:'' };
  const p2 = n => String(n).padStart(2, '0');
  return { start, end,
           text: `${p2(m[1])}:${m[2]} – ${p2(m[3])}:${m[4]}` };
}
window.parseTimeRange = parseTimeRange;

// Показувати час теж треба однаково: інакше в одному стовпчику стоять
// «09:00 - 09:45» і «13:55-14:40», і виглядає це як недогляд.
export function fmtTimeRange(t){
  const r = parseTimeRange(t);
  return r.text || String(t || '');
}
window.fmtTimeRange = fmtTimeRange;

// Вигляд, у якому час ЛЯГАЄ В БАЗУ. Читання тепер терпиме, але писати
// вроздріб однаково не варто: старі сторінки класів (class-5.html і
// сусідні) розбирають час по «пробіл-дефіс-пробіл» і про наш терпимий
// розбір не знають. Тому зберігаємо саме в цьому вигляді.
//
// Не розібрали — повертаємо як є. Затирати те, що людина набрала, гірше:
// хай краще видно дивний рядок, ніж порожньо.
export function normalizeTimeRange(t){
  const r = parseTimeRange(t);
  return r.start == null ? String(t || '').trim() : r.text.replace(' – ', ' - ');
}
window.normalizeTimeRange = normalizeTimeRange;

// Початок і кінець слота за часом першого уроку в ньому
export function slotBounds(slot){
  const items = Array.isArray(slot) ? slot : (slot && slot.subject ? [slot] : []);
  const withTime = items.filter(i => i && i.time);
  if(!withTime.length) return null;
  const { start, end } = parseTimeRange(withTime[0].time);
  return (start == null || end == null) ? null : { start, end };
}

export function makeBreak(time, label){
  return { number:'', time: time || '', type:'break',
           subject:{ ua: label, pl: label }, teacherEmail:'', teacherName:'' };
}

// Вставити порожній рядок (або готовий слот) на позицію at
export function insertSlot(day, at, slot){
  const out = (day || []).slice();
  const pos = Math.max(0, Math.min(at, out.length));
  out.splice(pos, 0, slot === undefined ? {} : slot);
  return out;
}

// Прибрати рядок цілком — те, що нижче, підіймається вгору
export function removeSlot(day, at){
  const out = (day || []).slice();
  if(at < 0 || at >= out.length) return out;
  out.splice(at, 1);
  return out;
}

// Розставити перерви за проміжками між уроками.
// Перерва народжується тільки там, де між кінцем одного уроку й початком
// наступного справді є вікно — вигадувати час ми не маємо права.
export function withBreaks(day, minMinutes = 5){
  const src = day || [];
  const out = [];
  src.forEach((slot, i) => {
    out.push(slot);
    const a = slotBounds(slot), b = slotBounds(src[i + 1]);
    if(!a || !b) return;
    // Наступний рядок уже перерва — другої не треба
    const nextItems = Array.isArray(src[i+1]) ? src[i+1] : [src[i+1]];
    if(nextItems.some(x => x && x.type === 'break')) return;
    const gap = b.start - a.end;
    if(gap < minMinutes) return;
    out.push([ makeBreak(`${hhmmFromMins(a.end)} - ${hhmmFromMins(b.start)}`, `Перерва ${gap} хв`) ]);
  });
  return out;
}

// Pure helper shared by director stats/dashboard and parent/student weekly behavior view
// ── Тижнева статистика відвідуваності: рахуємо «учнедні», а не уроки ──
//
// attendance/{клас}/{дата}/{учень}/{урок} — відмітка ставиться на КОЖЕН
// урок. Раніше тиждень у кабінетах директора й адміністрації складав усі
// відмітки поспіль: учень, відсутній на двох уроках, давав «2 відсутніх»,
// хоча це одна людина одного дня. Місячна статистика (renderAttendanceStats
// у director.js) з самого початку рахує інакше — день учня один раз, — тож
// і тиждень тепер рахує так само, і числа між ними сходяться.
//
// Запізнення й відсутність того самого дня рахуються кожне окремо: учень,
// що запізнився на перший урок і пропустив останній, дає по одиниці в обидва.
export function countAttendanceDays(att, dates){
  let late=0, absent=0;
  for(const c in (att||{})){
    const byDate=att[c];
    if(!byDate||typeof byDate!=='object')continue;
    for(const d of dates){
      const day=byDate[d];
      if(!day||typeof day!=='object')continue;
      for(const st in day){
        const slots=day[st];
        if(!slots||typeof slots!=='object')continue;
        let a=false,l=false;
        for(const k in slots){const s=slots[k]&&slots[k].status;if(s==='absent')a=true;else if(s==='late')l=true;}
        if(a)absent++;
        if(l)late++;
      }
    }
  }
  return {late, absent};
}
export function getWeekDates(ds){if(!ds)return[];let[y,m,d]=ds.split('-');let dt=new Date(y,m-1,d);let day=dt.getDay()||7;dt.setDate(dt.getDate()-day+1);let dates=[];for(let i=0;i<7;i++){const yy=dt.getFullYear(),mm=String(dt.getMonth()+1).padStart(2,'0'),dd=String(dt.getDate()).padStart(2,'0');dates.push(`${yy}-${mm}-${dd}`);dt.setDate(dt.getDate()+1);}return dates;}
// ── «ЗАДАНО … — ЗРОБИТИ ДО …» ───────────────────────────────────
//
// У базі в ключа завдання лежить дата УРОКУ, на якому його задали.
// Батькові цього мало: він питає не «коли задали», а «на коли зробити».
// Відповідь — наступний урок того самого предмета за розкладом.
//
// Чиста функція, без бази: розклад і перелік невчальних днів приходять
// ззовні. Так її можна перевірити тестами, і так вона однаково працює
// в кабінеті батьків, учня й учителя.
//
//   schedule  — window.schedule: { Monday:[{subject,...}], ... }
//   subject   — назва предмета так, як вона в розкладі
//   from      — дата уроку, на якому задали («2026-09-08»)
//   skipDates — Set дат, коли школа не працює (свята, канікули).
//               Не обов'язковий: без нього рахуємо лише за розкладом.
//   horizon   — скільки днів уперед шукати; далі здаємося й повертаємо ''
export function nextLessonDate(schedule, subject, from, skipDates, horizon){
  if(!schedule || !subject || !from) return '';
  const want = String(subject).trim().toLowerCase();
  const skip = skipDates instanceof Set ? skipDates : new Set(skipDates || []);
  const [y,m,d] = String(from).split('-').map(Number);
  if(!y || !m || !d) return '';
  const dt = new Date(y, m-1, d);
  const p2 = n => String(n).padStart(2,'0');
  const max = horizon || 21;          // три тижні: довше шукати немає сенсу
  for(let i=1; i<=max; i++){
    dt.setDate(dt.getDate()+1);
    const ds = `${dt.getFullYear()}-${p2(dt.getMonth()+1)}-${p2(dt.getDate())}`;
    if(skip.has(ds)) continue;                       // свято чи канікули
    const dayName = dayKeys[dt.getDay()];
    const slots = schedule[dayName];
    if(!slots) continue;
    // Слот може містити кілька уроків (підгрупи) — розгортаємо.
    const flat = [];
    slots.forEach(s => Array.isArray(s) ? flat.push(...s) : (s && flat.push(s)));
    const hit = flat.some(l => {
      if(!l || isBreakItem(l)) return false;
      const raw = (l.subject && l.subject.ua) ? l.subject.ua : l.subject;
      return typeof raw === 'string' && raw.trim().toLowerCase() === want;
    });
    if(hit) return ds;
  }
  return '';
}

// Pure helper shared by teacher daily HW list and parent/student daily HW lists
// Вкладення ДЗ. Раніше КОЖНЕ посилання малювалося як <img> — відколи до
// завдання можна додати документ, так уже не можна: браузер показав би
// «зламану картинку» замість файлу. Тому дивимося на розширення: фото
// лишається мініатюрою, документ стає посиланням із назвою й іконкою.
const HW_DOC_ICON={doc:'📄',docx:'📄',xls:'📊',xlsx:'📊',csv:'📊'};

// Ключ предмета в textbooks/{клас} — через спільну subjKey. Раніше тут
// була власна копія регулярки БЕЗ «/», тож підручники предметів на кшталт
// «Українська мова/Читання» лягали на рівень глибше й не знаходилися.
export function booksForSubject(allBooks,subject){
  const k=subjKey(subject);
  const node=(allBooks||{})[k];
  return node?Object.values(node).filter(b=>b&&b.url&&b.title):[];
}

// РОБИМО НАЗВУ ПІДРУЧНИКА В ТЕКСТІ ЗАВДАННЯ ПОСИЛАННЯМ.
// У розділі «Підручники» посилання є, а в самому ДЗ учитель пише назву
// руками — і батько бачив мертвий текст «Українська мова частина 2, с.4-5».
// Тому звіряємо текст зі списком підручників класу: збіг назви стає
// посиланням. Це працює і для завдань, збережених давно, без пересохранення.
// Приймаємо ВЖЕ екранований текст — інакше вставлений тег знову екранувався б.
function linkifyBooks(escapedText,books){
  if(!escapedText||!books||!books.length)return escapedText;
  // Довші назви перевіряємо першими: «Математика 2 частина 2» має виграти
  // в «Математика 2», інакше посилання сяде на шматок назви.
  const sorted=[...books].sort((a,b)=>String(b.title).length-String(a.title).length);
  for(const b of sorted){
    const t=escHtml(String(b.title).trim());
    const u=safeHttpUrl(b.url);
    if(!t||!u)continue;
    const i=escapedText.toLowerCase().indexOf(t.toLowerCase());
    if(i<0)continue;
    return escapedText.slice(0,i)
      + `<a class="hw-book-link" href="${escHtml(u)}" target="_blank" rel="noopener noreferrer">📘 ${escapedText.slice(i,i+t.length)}</a>`
      + escapedText.slice(i+t.length);
  }
  return escapedText;
}

function linkifyUrls(text) {
  if (!text) return '';
  const urlRegex = /(https?:\/\/[^\s<]+)/g;
  return text.replace(urlRegex, url => {
    // Довге посилання без пробілів не переноситься саме й розпирає картку
    // ДЗ за край екрана телефона — дозволяємо рвати його будь-де.
    return `<a href="${url}" class="hw-link" target="_blank" rel="noopener noreferrer" style="color:var(--brand-deep);text-decoration:underline;overflow-wrap:anywhere;word-break:break-all;">${url}</a>`;
  });
}

export function renderHwItem(subject,data,books){
  let text=typeof data==='string'?data:data.text;
  let att='';
  if(typeof data==='object'){
    att+='<div style="display:flex;gap:7px;flex-wrap:wrap;margin-top:7px;align-items:center;">';
    // Підручник, обраний учителем: клікабельне посилання, а не просто назва.
    if(data.book&&data.book.url){
      const bu=safeHttpUrl(data.book.url);
      if(bu)att+=`<a class="hw-doc" href="${escHtml(bu)}" target="_blank" rel="noopener noreferrer">`
               + `📘 <span>${escHtml(data.book.title||bu)}</span></a>`;
    }
    const add=u=>{
      const su=safeHttpUrl(u);
      if(!su)return;
      const ext=fileExt(su);
      if(isImageUrl(su)){
        // Мініатюра — обрізана й полегшена, посилання — повний знімок.
        // Обидва через cldImage, інакше HEIC не покажеться ні там, ні там.
        const thumb=cldImage(su,'c_fill,w_180,h_180');
        const full=cldImage(su);
        // onerror — остання лінія. Якщо перетворення чомусь не спрацювало
        // (фото не з Cloudinary, старе посилання), батько побачить не
        // порожню рамку, а клікабельний рядок: відкрити фото він зможе
        // однаково, просто в окремій вкладці.
        att+=`<a class="hw-photo" href="${escHtml(full)}" target="_blank" rel="noopener noreferrer">`
           + `<img src="${escHtml(thumb)}" loading="lazy" alt="Фото до завдання"`
           + ` style="width:90px;height:90px;object-fit:cover;border-radius:7px;"`
           + ` onerror="this.parentNode.classList.add('hw-doc');this.replaceWith(document.createTextNode('📷 Відкрити фото'))"></a>`;
      }else if(isAudioUrl(su)){
        const nm=decodeURIComponent(String(su).split('/').pop().split(/[?#]/)[0])||('аудіо.'+ext);
        // Нативний плеєр працює на телефоні й комп'ютері, не запускає
        // запис сам і не вантажить його повністю до натискання Play.
        att+=`<div class="hw-audio"><span>🎧 ${escHtml(nm)}</span>`
           + `<audio controls preload="metadata" src="${escHtml(su)}">`
           + `<a href="${escHtml(su)}" target="_blank" rel="noopener noreferrer">Відкрити аудіо</a>`
           + `</audio></div>`;
      }else{
        // Ім'я файлу з кінця адреси: учителю зрозуміліше «vprava-3.docx»,
        // ніж безлике «Завантажити файл».
        const nm=decodeURIComponent(String(su).split('/').pop().split(/[?#]/)[0])||('файл.'+ext);
        att+=`<a class="hw-doc" href="${escHtml(su)}" target="_blank" rel="noopener noreferrer" download>`
           + `${HW_DOC_ICON[ext]||'📎'} <span>${escHtml(nm)}</span></a>`;
      }
    };
    if(data.image)add(data.image);
    if(data.images&&Array.isArray(data.images))data.images.forEach(add);
    // 🎯 Тренажери з бази вчителів — копія назви й посилання в самому ДЗ
    if(Array.isArray(data.trainers))data.trainers.forEach(t=>{
      const tu=safeHttpUrl(t&&t.url);
      if(tu)att+=`<a class="hw-doc hw-trainer" href="${escHtml(tu)}" target="_blank" rel="noopener noreferrer">`
               + `🎯 <span>${escHtml(t.title||tu)}</span></a>`;
    });
    att+='</div>';
  }
  // Якщо підручник збережено окремим полем — він уже показаний кнопкою вище,
  // і вдруге підсвічувати його в тексті не треба.
  const hasBookChip=typeof data==='object'&&data.book&&data.book.url;
  const pages=(typeof data==='object'&&data.pages)?String(data.pages).trim():'';
  // Текст порожній — сторінки стають текстом.
  if(!text&&pages) text=pages;
  const escaped = escHtml(text);
  const linkified = linkifyUrls(escaped);
  const body = hasBookChip ? linkified : linkifyBooks(linkified, books);

  // СТОРІНКИ ПОКАЗУЄМО ЗАВЖДИ, а не лише коли поле ДЗ порожнє.
  //
  // Учитель пише в ДЗ «додаткова картка, пишемо в тоненький зошит», а в
  // сторінках — «с.24 номер 5». Це не одне й те саме й не заміна одне
  // одному: перше пояснює, друге каже, що робити. Раніше сторінки
  // враховувалися ЛИШЕ при порожньому полі ДЗ, тож у цьому — звичайному —
  // випадку батько їх не бачив узагалі.
  const pagesLine=(pages && !String(text||'').includes(pages))
    ? `<div class="hw-pages">📄 ${escHtml(pages)}</div>` : '';

  return `<li><b>${escHtml(subject)}:</b> ${body}${pagesLine}${att}</li>`;
}

// Один список ДЗ на всі три кабінети — учителя, батьків і учня. Раніше цей
// самий рядок був скопійований у трьох місцях, і будь-яка правка (як оця,
// з підручниками) вимагала не забути жодного з них.
export async function renderHwList(cls,date,listId){
  const hl=document.getElementById(listId);
  if(!hl)return;
  const isTeacher = String(listId).startsWith('t-');
  const [hwSnap,tbSnap,subSnap]=await Promise.all([
    get(child(ref(db),`homeworks/${cls}/${date}`)),
    // Підручники не критичні: без них просто не буде посилань.
    get(child(ref(db),`textbooks/${cls}`)).catch(()=>null),
    isTeacher ? get(child(ref(db),`homework_submissions/${cls}/${date}`)).catch(()=>null) : null
  ]);
  hl.innerHTML='';
  if(!hwSnap.exists()){hl.innerHTML='<li class="empty-msg">ДЗ не задано.</li>';return;}
  const allBooks=(tbSnap&&tbSnap.exists())?tbSnap.val():{};
  const d=hwSnap.val();
  const subsData = (subSnap&&subSnap.exists()) ? (subSnap.val()||{}) : {};

  for(const s in d){
    let itemHtml = renderHwItem(s,d[s],booksForSubject(allBooks,s));
    if(isTeacher){
      const sk = subjKey(s);
      const studentMap = subsData[sk] || subsData[s.trim()] || {};
      const students = Object.values(studentMap);
      if(students.length > 0){
        students.sort((a,b) => (a.studentName||'').localeCompare(b.studentName||'', 'uk'));
        const subsHtml = `
          <div style="margin-top:6px;">
            <details style="background:var(--surface);border:1px solid var(--line-soft);border-radius:8px;padding:6px 10px;">
              <summary style="font-weight:700;font-size:0.82rem;color:var(--brand-deep);cursor:pointer;">
                📥 Здані роботи (${students.length})
              </summary>
              <div style="margin-top:6px;">
                ${students.map(st => {
                  const photos = (st.images||[]).map(url => `
                    <a href="${escHtml(url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;border:1px solid var(--line);border-radius:6px;overflow:hidden;width:50px;height:50px;background:#000;">
                      <img src="${escHtml(cldImage(url, 'c_fill,w_100,h_100'))}" style="width:100%;height:100%;object-fit:cover;" alt="Робота">
                    </a>
                  `).join('');
                  const timeStr = st.ts ? new Date(st.ts).toLocaleTimeString('uk-UA', {hour:'2-digit', minute:'2-digit'}) : '';
                  return `
                    <details style="margin-bottom:4px;background:var(--surface);border:1px solid var(--line-soft);border-radius:6px;padding:6px;">
                      <summary style="font-weight:600;font-size:0.8rem;cursor:pointer;display:flex;justify-content:space-between;align-items:center;">
                        <span>👤 ${escHtml(st.studentName || 'Учень')} (${(st.images||[]).length} фото)</span>
                        <small style="color:var(--ink-3);font-weight:normal;">⏰ ${timeStr}</small>
                      </summary>
                      <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">
                        ${photos || '<i style="color:var(--ink-3);font-size:0.75rem;">Немає фото</i>'}
                      </div>
                    </details>
                  `;
                }).join('')}
              </div>
            </details>
          </div>`;
        const cut = itemHtml.lastIndexOf('</li>');
        itemHtml = cut < 0 ? itemHtml + subsHtml : itemHtml.slice(0, cut) + subsHtml + itemHtml.slice(cut);
      }
    }
    hl.innerHTML += itemHtml;
  }
}
// ══════════ ATTENDANCE (per-lesson schema) ══════════
// Since attendance/{cls}/{date}/{student} is now {slotKey:{status,reason,markedBy}}
// instead of a single flat {status,reason} record, these two helpers are shared
// by every screen that reads attendance (journal, admin/director dashboards,
// teacher live list, parent/student dashboards).
// "all" is the reserved slotKey parent/student self-reports are written under
// (submitAttendance() in parent-student.js) — it represents "the whole day".
// status потрібен для «all»: батьки повідомляють про запізнення теж під
// ключем усього дня, але «Увесь день · на 20 хвилин» читається як «не
// буде весь день». Запізнення за весь день — це запізнення зранку.
export function formatAttendanceSlotLabel(slotKey,status){
  if(slotKey==='all')return status==='late'?'Зранку':'Увесь день';
  if(/^\d+$/.test(String(slotKey)))return `Урок ${slotKey}`;
  return slotKey;
}
// Collapses a student's slot-map for one day into a single {status,reason}
// summary (absent takes priority over late) — used where UI space only
// allows one badge per day (e.g. the journal table cell).
// ВІДМІТКА ДЛЯ КОНКРЕТНОГО СТОВПЦЯ ЖУРНАЛУ.
//
// У журналі «Н» показувалося ЛИШЕ в першому стовпці дня, і це була
// зведена відмітка за весь день. Наслідків два, і обидва бачили вчителі:
//   • відсутність на ВЕСЬ день у дні з двома уроками того самого предмета
//     зʼявлялася тільки на першому — на другому порожньо, ніби дитина
//     прийшла;
//   • відмітка на конкретному уроці не зʼявлялася взагалі, якщо цей урок
//     не був першим стовпцем.
//
// Правило просте: «весь день» стосується кожного уроку; відмітка за
// номером уроку — лише свого стовпця. Чужий урок у цьому журналі не
// показуємо взагалі: це журнал предмета, а не табель відвідуваності.
//
// ЗАПІЗНЕННЯ «ЗРАНКУ» — НЕ ВСІМ УРОКАМ (09.12.2026). Запізнення на весь день
// (слот 'all': «запізнюється на 10 хвилин» від родини або «зранку» від
// учителя) показувалось «З» у КОЖНОМУ уроці дня — і на 3-му, і на 5-му,
// хоча дитина спізнилась лише на перший. Тепер:
//   • «на N хвилин» / без уточнення — лише ПЕРШИЙ урок дня;
//   • «до N-го уроку» — уроки до N-го (на них дитини ще немає);
//   • відсутність на весь день — як і раніше, кожен урок.
// opts.firstKey — номер першого уроку дня (firstLessonKey); opts.isFirstCol —
// запасне правило, коли номера уроку немає (стовпець без розкладу).
export function allLateApplies(rec, lessonKey, firstKey, isFirstCol = true){
  if(!rec || rec.status !== 'late') return true;
  const lk = String(lessonKey ?? '').trim(), fk = String(firstKey ?? '').trim();
  const upTo = String(rec.reason || '').match(/до\s*(\d+)/);
  // Рядком, а не числом: урок «0» (нульовий) — теж урок, а не «немає номера»
  if(upTo) return /^\d+$/.test(lk) ? Number(lk) < Number(upTo[1]) : !!isFirstCol;
  if(lk && fk) return lk === fk;
  return !!isFirstCol;
}
// Номер першого уроку дня в розкладі класу (перерви не рахуються) — той
// самий ключ, що й у відмітках відвідуваності: number або позиція з 1
export function firstLessonKey(daySlots){
  const flat = [];
  (Array.isArray(daySlots) ? daySlots : Object.values(daySlots || {})).forEach(slot => {
    if(Array.isArray(slot)) flat.push(...slot); else if(slot && typeof slot === 'object' && Object.keys(slot).length) flat.push(slot);
  });
  for(let i = 0; i < flat.length; i++){
    const l = flat[i];
    const sn = l && (typeof l.subject === 'object' ? l.subject && l.subject.ua : l.subject);
    if(l && !isBreakItem(l) && String(sn || '').trim()) return String(l.number || (i + 1)).trim();
  }
  return '';
}
export function attendanceForLesson(slotsObj, lessonKey, opts = {}){
  if(!slotsObj) return null;
  const pick = [];
  for(const sk in slotsObj){
    const r = slotsObj[sk];
    if(!r || !r.status) continue;
    if(sk === 'all' && !allLateApplies(r, lessonKey, opts.firstKey, opts.isFirstCol !== false)) continue;
    if(sk === 'all' || (lessonKey && String(sk) === String(lessonKey))) pick.push(r);
  }
  if(!pick.length) return null;
  // Відсутність важливіша за запізнення: якщо є обидві, показуємо гіршу.
  const chosen = pick.find(r => r.status === 'absent') || pick[0];
  const reasons = [...new Set(pick.map(r => r.reason).filter(Boolean))];
  return { status: chosen.status, reason: reasons.join('; ') };
}

export function summarizeAttendanceSlots(slotsObj){
  if(!slotsObj)return null;
  const entries=Object.values(slotsObj).filter(r=>r&&r.status);
  if(entries.length===0)return null;
  const chosen=entries.find(r=>r.status==='absent')||entries[0];
  const reasons=[...new Set(entries.map(r=>r.reason).filter(Boolean))];
  return {status:chosen.status,reason:reasons.join('; ')};
}
// ══════════ PROFILE ══════════
function updateProfileBar(){
  if(!currentUserData)return;document.getElementById('profile-bar').style.display='flex';
  const src=currentUserData.photoURL||"https://cdn-icons-png.flaticon.com/512/149/149071.png";
  document.getElementById('pb-avatar').src=src;document.getElementById('modal-avatar-preview').src=src;
  let n="Користувач";if(currentUserData.role==='student'&&currentUserData.studentName)n=childDisplayName(currentUserData.studentName);else if(currentUserData.firstName||currentUserData.lastName)n=`${currentUserData.firstName||''} ${currentUserData.lastName||''}`.trim();else if(currentUserData.studentName)n=`Батьки (${childDisplayName(currentUserData.studentName)})`;else if(currentUserData.email)n=currentUserData.email;
  let r="";if(currentUserData.role==='teacher')r="Вчитель";if(currentUserData.role==='class_teacher')r="🎓 Класний керівник";if(currentUserData.role==='art_school_teacher'||currentUserData.role==='music_teacher')r="Вчитель школи мистецтв";if(currentUserData.role==='director')r="Директор";if(currentUserData.role==='administrator')r="🛡️ Секретар (Адміністратор)";if(currentUserData.role==='student')r="🎒 Учень";if(!r&&currentUserData.role!=='parent')r=ROLE_LABELS[currentUserData.role]||'';if(currentUserData.role==='parent'){if(currentUserData.parentRole==='mother')r="Мати";else if(currentUserData.parentRole==='father')r="Батько";else r="Опекун";}
  document.getElementById('pb-name').innerText=n;document.getElementById('pb-role').innerText=r;
  renderRoleSwitcher();
  renderChildSwitcher();
}
// Перемикач дітей — показується батькам, у яких у школі більше однієї дитини.
function renderChildSwitcher(){
  const box=document.getElementById('pb-child-switcher');
  if(!box)return;
  const kids=currentUserData?.role==='parent'?getUserChildren(currentUserData):[];
  if(kids.length<2){box.style.display='none';box.innerHTML='';return;}
  box.style.display='flex';
  // Вкладки з іменем, а не випадайка: обидві дитини видно одразу, вибрана —
  // підсвічена, перемикання — один дотик. Імʼя — лише власне (без прізвища,
  // воно в родини спільне); «KATASONOV DANIIL» → «Daniil».
  const first=n=>{const p=String(n||'').trim().split(/\s+/);const w=p.length>1?p.slice(1).join(' '):p[0]||'';
    return w===w.toUpperCase()?w.toLowerCase().replace(/(^|[\s-])(\S)/g,(m,a,b)=>a+b.toUpperCase()):w;};
  box.innerHTML=kids.map((k,i)=>{
    const on=k.studentName===currentUserData.studentName&&k.class===currentUserData.class;
    const nm=first(k.studentName);
    return `<button type="button" class="pb-kid" role="tab" aria-selected="${on}" data-i="${i}" data-cls="${escHtml(k.class||'')}" data-name="${escHtml(k.studentName||'')}" data-sid="${escHtml(k.studentId||'')}" title="${escHtml(childDisplayName(k.studentName))}">`
      +`<span class="pb-kid-av" aria-hidden="true">${escHtml((nm[0]||'?').toUpperCase())}</span>${escHtml(nm)}`
      +`<small>${escHtml(String(k.class||'').replace('class_',''))} кл.</small></button>`;}).join('');
  box.querySelectorAll('.pb-kid').forEach(b=>b.addEventListener('click',()=>{
    if(b.getAttribute('aria-selected')==='true')return;
    box.querySelectorAll('.pb-kid').forEach(x=>x.setAttribute('aria-selected',String(x===b)));
    window.switchChild(parseInt(b.dataset.i,10));
  }));
}
// Активна дитина зберігається в users/{uid}, тож після перезаходу батьки
// потрапляють до тієї самої дитини, яку дивилися востаннє.
window.switchChild=async function(idx){
  if(!currentUserData)return;
  const kids=getUserChildren(currentUserData);
  const k=kids[idx];
  if(!k)return;
  if(k.studentName===currentUserData.studentName&&k.class===currentUserData.class)return;
  // Знімаємо таймер розкладу попередньої дитини
  if(parentLessonInterval)clearInterval(parentLessonInterval);
  // ПІДПИСКИ НА ОЦІНКИ ЗНІМАЄМО ДО ЗМІНИ ПРОФІЛЮ. Правила пускають до
  // student_grades/{клас}/{дитина} лише за поточною дитиною в users/{uid}.
  // Щойно профіль перемикається, база відкликає відкриту підписку на
  // попередню дитину — і та встигала показати червоне «permission_denied»
  // на пів секунди, поки не приїжджали оцінки нової.
  if(window.resetGradesCache) window.resetGradesCache();
  currentUserData.studentName=k.studentName;
  // Ідентифікатор із прив'язки — теж копія, і теж застаріває, коли учня
  // перезаводять у списку класу. Список класу тут головніший: беремо з
  // нього, а копію лишаємо запасним варіантом.
  currentUserData.studentId=stuId(k.class,k.studentName)||k.studentId||null;
  currentUserData.class=k.class;
  currentUserData.parentRole=k.role||currentUserData.parentRole||'guardian';
  // ПРОФІЛЬ МУСИТЬ ВСТИГНУТИ ЗМІНИТИСЯ, і мовчати про невдачу не можна.
  //
  // Правила бази звіряють, за яку дитину людина пише, саме з users/{uid}.
  // Якщо цей запис не пройшов, кабінет уже показує другу дитину, а база
  // приймає тільки першу — і будь-яке збереження тихо відмовляється.
  try{
    await update(ref(db,`users/${auth.currentUser.uid}`),
      {studentName:k.studentName,studentId:currentUserData.studentId,class:k.class,parentRole:currentUserData.parentRole});
  }catch(e){
    console.error(e);
    alert('Не вдалося перемкнути дитину в профілі: ' + e.message
      + '\n\nЗміни для цієї дитини можуть не зберігатися. Оновіть сторінку.');
  }
  // Кеш ключа харчування памʼятає попередню дитину — інакше відповіді
  // лягли б не на ту, особливо коли обидві діти в одному класі
  if(window.invalidateMealKey) window.invalidateMealKey();
  // З тієї ж причини — дзеркало оцінок: воно прочитане за рік і лежить у
  // модулі, тож без скидання мама побачила б оцінки першої дитини під
  // імʼям другої.
  if(window.resetGradesCache) window.resetGradesCache();
  // Розклад прив'язаний до класу — перечитуємо під нову дитину
  loadScheduleScript(k.class,()=>{
    initUserSession();
    // Вкладка ДЗ живе окремо від дашборда й сама не оновиться. Раніше
    // після перемикання дитини на ній висіла домашка попередньої.
    if(window.refreshHwTabIfOpen) window.refreshHwTabIfOpen();
    // Те саме з іграми: каталог фільтрується за класом, а прогрес
    // читається під конкретну дитину. Без цього рядка батько з двома
    // дітьми бачив би на вкладці ігри й результати попередньої.
    if(window.refreshGamesTabIfOpen) window.refreshGamesTabIfOpen();
  });
  showToast(`👶 Дитина: ${childDisplayName(k.studentName)}`);
  // Інша дитина / інший кабінет: пошук і дзвіночок мають перечитати своє
  window.dispatchEvent(new Event('push:context'));
};
// Перемикач кабінетів — показується лише тим, у кого призначено >1 ролі.
function renderRoleSwitcher(){
  const box=document.getElementById('pb-role-switcher');
  if(!box)return;
  const roles=getUserRoles(currentUserData);
  if(roles.length<2){box.style.display='none';box.innerHTML='';return;}
  box.style.display='block';
  box.innerHTML=`<select id="pb-role-select" data-tip="Переключити кабінет">
    ${roles.map(r=>`<option value="${escHtml(r)}" ${r===currentUserData.role?'selected':''}>${escHtml(ROLE_LABELS[r]||r)}</option>`).join('')}
  </select>`;
  document.getElementById('pb-role-select').addEventListener('change',e=>window.switchRole(e.target.value));
}
window.renderRoleSwitcher = renderRoleSwitcher;

// ══════════ ПЕРЕКЛЮЧЕННЯ РОЛІ ══════════
// Активна роль зберігається в users/{uid}/role, тому після перезаходу людина
// опиняється в тому ж кабінеті, де працювала останній раз.
window.switchRole=async function(newRole){
  if(!currentUserData)return;
  const roles=getUserRoles(currentUserData);
  if(!roles.includes(newRole)){showToast('⚠️ Ця роль вам не призначена');return;}
  if(newRole===currentUserData.role)return;
  // Знімаємо слухачі/таймери попереднього кабінету, щоб вони не продовжували
  // писати у DOM, якого вже немає на екрані.
  if(teacherAttendanceListener)teacherAttendanceListener();
  if(parentLessonInterval)clearInterval(parentLessonInterval);
  // ЗАПИС МУСИТЬ ПРОЙТИ, І МОВЧАТИ ПРО НЕВДАЧУ НЕ МОЖНА.
  //
  // Правила бази звіряють роль саме з users/{uid}. Раніше роль мінялася
  // спершу локально, а помилку запису ковтав console.error — і виходило
  // найгірше поєднання: на екрані вже кабінет батьків, а база вважає
  // людину вчителем, тож будь-яке збереження тихо відхиляється.
  //
  // Найчастіша причина відмови — перехід у роль «parent» в акаунта, де в
  // профілі немає дитини: правило вимагає, щоб імʼя й клас збігалися з
  // привʼязкою. Тому при невдачі повертаємо роль назад.
  //
  // Та сама вада вже ловилася в перемикачі дітей; тут вона лишалася.
  const prevRole = currentUserData.role;
  currentUserData.role = newRole;
  try{
    await update(ref(db,`users/${auth.currentUser.uid}`),{role:newRole});
  }catch(e){
    currentUserData.role = prevRole;
    console.error('switchRole:', e);
    alert('Не вдалося перемкнути кабінет: ' + (e.message || e)
      + '\n\nЯкщо ви переходите в кабінет батьків — можливо, до вашої пошти '
      + 'не привʼязано дитину. Зверніться до класного керівника.');
    if(window.renderRoleSwitcher) window.renderRoleSwitcher();
    return;
  }
  if(isTeacherRole(newRole))await fetchTeacherAccess(emailKey(currentUserData.email));
  initUserSession();
  showToast(`🔄 Кабінет: ${ROLE_LABELS[newRole]||newRole}`);
  // Інша дитина / інший кабінет: пошук і дзвіночок мають перечитати своє
  window.dispatchEvent(new Event('push:context'));
};
window.openProfileModal=async function(){
  document.getElementById('profile-modal').style.display='flex';
  // Учню імʼя й прізвище веде школа (список класу) — показуємо, але не даємо міняти
  const isStudentAcc=currentUserData.role==='student';
  const fnEl=document.getElementById('profile-first-name'), lnEl=document.getElementById('profile-last-name');
  if(isStudentAcc){
    const parts=childDisplayName(currentUserData.studentName||'').split(/\s+/).filter(Boolean);
    fnEl.value=parts[0]||''; lnEl.value=parts.slice(1).join(' ');
  }else{ fnEl.value=currentUserData.firstName||''; lnEl.value=currentUserData.lastName||''; }
  [fnEl,lnEl].forEach(el=>{ el.readOnly=isStudentAcc; el.setAttribute('aria-readonly',String(isStudentAcc)); el.style.opacity=isStudentAcc?'.7':''; });
  let nmHint=document.getElementById('profile-name-hint');
  if(!nmHint&&lnEl.parentNode){ nmHint=document.createElement('p'); nmHint.id='profile-name-hint'; nmHint.style.cssText='margin:0 0 10px;font-size:.8rem;color:var(--ink-3);'; lnEl.parentNode.insertBefore(nmHint,lnEl.nextSibling); }
  if(nmHint){ nmHint.textContent=isStudentAcc?'Імʼя та прізвище змінює школа — якщо є помилка, скажіть класному керівнику.':''; nmHint.hidden=!isStudentAcc; }
  document.getElementById('profile-photo').value='';document.getElementById('profile-new-pass').value='';
  const isTeacher=currentUserData.role==='teacher'||currentUserData.role==='art_school_teacher';
  document.getElementById('t-skills-section').style.display=isTeacher?'block':'none';
  if(isTeacher){
    const se=emailKey(currentUserData.email);
    const snap=await get(ref(db,`teacher_skills/${se}/subjects`));
    mySkillsTemp=snap.exists()?Object.values(snap.val()):[];renderMySkillsTags();
  }
  renderInstallBlock();renderPushButton();
  const childBlock=document.getElementById('child-block');
  if(childBlock){
    const isP=currentUserData?.role==='parent';
    childBlock.style.display=isP?'block':'none';
    // Старий блок «Вхід дитини» замінив розділ «Доступ дитини»
    //  у кабінеті батьків (parent-student.js).
  }
  // Батьки заповнюють свої контакти самі — школі менше ручної роботи,
  // а дані свіжіші. Прізвище/ім'я показуємо тут же, щоб усе було в одному
  // місці, тому окремі поля зверху для батьків ховаємо.
  const isParent=currentUserData.role==='parent';
  const box=document.getElementById('p-contacts-section');
  if(box){
    box.style.display=isParent?'block':'none';
    const nameBlock=document.getElementById('profile-name-block');
    if(nameBlock)nameBlock.style.display=isParent?'none':'block';
    if(isParent){
      const se=emailKey(currentUserData.email);
      const snap=await get(child(ref(db),`parent_links/${se}`));
      const profile=getParentProfile(snap.exists()?snap.val():{});
      // Якщо контактів ще немає — підставляємо ім'я з профілю порталу
      if(!profile.firstName)profile.firstName=currentUserData.firstName||'';
      if(!profile.lastName)profile.lastName=currentUserData.lastName||'';
      document.getElementById('p-contacts-fields').innerHTML=PARENT_FIELDS.map(f=>`
        <label for="pc-${f.k}" style="margin-top:9px;">${f.label}</label>
        <input type="${f.type||'text'}" id="pc-${f.k}" value="${escHtml(profile[f.k])}" placeholder="${escHtml(f.ph)}">
      `).join('');
    }
  }
};
window.closeProfileModal=function(){document.getElementById('profile-modal').style.display='none';};
document.getElementById('profile-photo').addEventListener('change',function(e){if(e.target.files&&e.target.files[0]){const r=new FileReader();r.onload=function(e){document.getElementById('modal-avatar-preview').src=e.target.result;};r.readAsDataURL(e.target.files[0]);}});
window.saveProfile=async function(){
  const fName=document.getElementById('profile-first-name').value.trim();const lName=document.getElementById('profile-last-name').value.trim();
  const fileInput=document.getElementById('profile-photo');const newPass=document.getElementById('profile-new-pass').value.trim();
  const btn=document.getElementById('btn-save-profile');btn.disabled=true;btn.innerText="⏳ Збереження...";
  if(newPass){if(newPass.length<6){alert("Пароль мінімум 6 символів!");btn.disabled=false;btn.innerText="💾 Зберегти";return;}try{await updatePassword(auth.currentUser,newPass);document.getElementById('profile-new-pass').value='';logAction('password_change',{target:auth.currentUser.email||''});}catch(e){if(e.code==='auth/requires-recent-login')alert("Для зміни пароля потрібно переввійти.");else alert("Помилка: "+e.message);btn.disabled=false;btn.innerText="💾 Зберегти";return;}}
  let photoURL=currentUserData.photoURL||"https://cdn-icons-png.flaticon.com/512/149/149071.png";
  if(fileInput.files.length>0){
    btn.innerText='⏳ Обробляю фото...';
    try{
      // Стискаємо тут, у браузері. Нічого нікуди не відправляється.
      photoURL=await shrinkImage(fileInput.files[0]);
    }catch(e){
      alert('Фото: '+e.message+'\n\nІмʼя та прізвище можна зберегти без фото.');
      btn.disabled=false;btn.innerText="💾 Зберегти";
      return;
    }
  }
  // Підстраховка: у базу ніколи не має піти undefined — саме на цьому
  // раніше падало збереження цілком, разом з імʼям і прізвищем.
  if(!photoURL) photoURL="https://cdn-icons-png.flaticon.com/512/149/149071.png";
  try{
    // Батьки редагують ПІБ у блоці контактів, тому беремо звідти
    let finalFirst=fName, finalLast=lName;
    const isParent=currentUserData.role==='parent';
    if(isParent&&document.getElementById('pc-firstName')){
      const profile={};
      PARENT_FIELDS.forEach(f=>{
        const el=document.getElementById('pc-'+f.k);
        profile[f.k]=el?el.value.trim():'';
      });
      const se=emailKey(currentUserData.email);
      // update, а не set: у цьому ж вузлі лежать children
      await update(ref(db,`parent_links/${se}`),{profile});
      finalFirst=profile.firstName;finalLast=profile.lastName;
    }
    // Учень імʼя не міняє (правила бази теж не дадуть) — зберігаємо лише фото
    if(currentUserData.role==='student'){
      await update(ref(db,`users/${auth.currentUser.uid}`),{photoURL});
      currentUserData.photoURL=photoURL;
    }else{
      await update(ref(db,`users/${auth.currentUser.uid}`),{firstName:finalFirst,lastName:finalLast,photoURL});
      currentUserData.firstName=finalFirst;currentUserData.lastName=finalLast;currentUserData.photoURL=photoURL;
    }
    // Save skills
    const isTeacher=currentUserData.role==='teacher'||currentUserData.role==='art_school_teacher';
    if(isTeacher){const se=emailKey(currentUserData.email);await set(ref(db,`teacher_skills/${se}/subjects`),mySkillsTemp);}
    // Довідник чату оновлюємо тут-таки. Раніше картка публікувалася лише
    // при вході, тому щойно завантажене фото зʼявлялося в чаті аж після
    // наступного входу — виглядало так, ніби воно взагалі не збереглося.
    const pub = await publishContactCard();
    updateProfileBar();closeProfileModal();
    showToast(pub === true ? "✅ Профіль оновлено!"
      : "✅ Збережено, але в чаті фото зʼявиться пізніше: " + pub);
  }catch(e){alert("Помилка: "+e.message);}
  btn.disabled=false;btn.innerText="💾 Зберегти";
};
// My skills in profile
window.addMySkill=function(){const v=document.getElementById('t-skill-add-input').value.trim();if(!v)return;if(!mySkillsTemp.includes(v))mySkillsTemp.push(v);document.getElementById('t-skill-add-input').value='';renderMySkillsTags();};
function renderMySkillsTags(){const c=document.getElementById('t-my-skills-tags');c.innerHTML='';mySkillsTemp.forEach((s,i)=>c.innerHTML+=`<span class="skill-tag remove" role="button" tabindex="0" aria-label="Видалити навичку ${escHtml(s)}" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();this.click()}" onclick="removeMySkill(${i})">✖ ${escHtml(s)}</span>`);if(mySkillsTemp.length===0)c.innerHTML='<p class="empty-msg" style="font-size:.8rem;">Скілів немає.</p>';}
window.removeMySkill=function(i){
  const restore=document.activeElement?.matches?.('#t-my-skills-tags .skill-tag.remove');
  mySkillsTemp.splice(i,1);renderMySkillsTags();
  if(restore){
    const tags=document.querySelectorAll('#t-my-skills-tags .skill-tag.remove');
    (tags[Math.min(i,tags.length-1)]||document.getElementById('t-skill-add-input'))?.focus();
  }
};
// ══════════ DATE / CLASS CHANGE ══════════
window.handleDateChange=function(){
  if(!currentUserData)return;
  // Вкладка «ДЗ на день» і вкладка ДЗ у батьків живуть окремо від
  // дашборда й самі не оновлюються. Оновлюємо їх лише коли вони відкриті:
  // інакше кожна зміна дати тягла б зайве читання у фоні.
  if(window.refreshHwDayIfOpen) window.refreshHwDayIfOpen();
  // Вкладку ДЗ родини тут більше не чіпаємо: у неї власна навігація
  // тижнями, від дати не залежить — перемальовування було зайвим читанням.
  if(isTeacherRole(currentUserData.role)){updateSubjectList();loadTeacherDashboard();loadCurrentTopicAndHW();listenTeacherAttendance();}
  else if(currentUserData.role==='director'){loadDirectorDashboard();document.getElementById('d-detail-hw-class')&&(document.getElementById('d-detail-hw-class').value='');}
  else if(currentUserData.role==='kitchen'||currentUserData.role==='kitchen_admin'){/* кухня працює тижнями — має власну навігацію */}
  else if(isCustomRole(currentUserData.role)){/* роль із конструктора: без журналу й дашборда дня */}
  else if(currentUserData.role==='administrator'){loadAdminDashboard();}
  else if(currentUserData.role==='student'){loadStudentDashboard();}
  else{loadParentDashboard();}
};
// Огляд школи (директор, адміністратор) — свій день, сфера 'school'
onDatePick('school', () => {
  const r = currentUserData && currentUserData.role;
  if(r === 'director'){
    // Розгорнуті зведення були за попередній день — згортаємо
    ['d-hw-breakdown','d-com-breakdown','d-week-breakdown'].forEach(id => { const b = document.getElementById(id); if(b) b.style.display = 'none'; });
    document.querySelectorAll('.st-tile.is-on').forEach(t => { t.classList.remove('is-on'); t.setAttribute('aria-pressed', 'false'); });
    const dc = document.getElementById('d-detail-hw-class'); if(dc) dc.value = '';
    loadDirectorDashboard();
  }else if(r === 'administrator') loadAdminDashboard();
});
window.handleClassChange=function(){
  const ac=getActiveClass();if(!ac)return;
  // Запам'ятовуємо саме тут, а не в обробнику select: клас міняється і
  // програмно (відновлення при вході), і руками, а сюди сходяться обидва.
  try{ localStorage.setItem('push_school_class', ac); }catch(e){}
  const sel=document.getElementById('t-class-selector');const label=sel.options[sel.selectedIndex].text;
  document.getElementById('teacher-dashboard-title').innerText=`👨‍🏫 Журнал: ${label}`;
  // Кожен перехід майстер-ролі між класами лишає слід. Роль тимчасова й
  // сильна, тож школа має бачити, куди саме заходили.
  if(isMasterTeacher(currentUserData&&currentUserData.role))
    logAction('settings',{value:`налагодження: перехід у ${ac}`});
  loadStudentsList();loadScheduleScript(ac,()=>handleDateChange());
  checkCurriculumUploadAccess(); /* CURRICULUM v3 */
  // Картка чергування читає розклад обраного класу, тож після зміни класу
  // її треба перемалювати. Сама вона про зміну не дізнається: ontoggle
  // спрацьовує лише коли людина розгортає картку.
  const altBox=document.getElementById('alt-slot-teacher');
  if(altBox&&altBox.offsetParent!==null&&window.openAltCard)window.openAltCard();
  // Поля вкладки «Клас» теж залежать від класу
  if(window.refreshClassTabPickers)window.refreshClassTabPickers();
};

// Червона смуга вгорі: щоб режим налагодження неможливо було переплутати
// зі звичайною роботою і щоб про нього не забули перед передачею школі.
export function renderMasterBanner(){
  const on = isMasterTeacher(currentUserData && currentUserData.role);
  let el = document.getElementById('master-mode-banner');
  document.body.classList.toggle('master-mode', on);
  if(!on){ if(el) el.remove(); document.body.style.paddingTop = ''; return; }
  if(!el){
    el = document.createElement('div');
    el.id = 'master-mode-banner';
    document.body.insertBefore(el, document.body.firstChild);
  }
  el.innerHTML = '🔧 РЕЖИМ НАЛАГОДЖЕННЯ · права класного керівника в усіх класах'
    + '<span>Тимчасова роль. Перед передачею школі її треба зняти.</span>';
  // Відступ під смугу МІРЯЄМО, а не задаємо числом. На вузькому екрані
  // текст переноситься на два рядки, смуга стає вищою — і будь-яке
  // вгадане значення почне різати верх сторінки.
  const fit = () => { document.body.style.paddingTop = el.offsetHeight + 'px'; };
  fit();
  if(!el.dataset.fitBound){
    el.dataset.fitBound = '1';
    window.addEventListener('resize', fit);
  }
}
window.renderMasterBanner = renderMasterBanner;

// ══════════ ПЕРЕЇЗД НА ВЛАСНИЙ ДОМЕН ══════════
//
// Стара адреса веде на нову 301-м редиректом, тож посилання й закладки
// працюють самі. А от ІКОНКА НА ТЕЛЕФОНІ — ні.
//
// Встановлений застосунок памʼятає адресу, з якої його додали, і межі
// («scope») теж старі. Перехід на інший домен виходить за ці межі, і
// телефон відкриває його вже не як застосунок: Android показує вкладку
// з адресним рядком, iPhone просто кидає в Safari. Працювати буде, але
// виглядатиме як «зламалося».
//
// Сповіщення прив'язані до тієї ж старої адреси. Поки людина не зайшла
// на нову — вони ще приходять; щойно зайшла й увімкнула тут, токен у
// базі перезаписується, і до старої іконки більше нічого не прилітає.
//
// Тому просимо перевстановити. Показуємо один раз: сховище на новому
// домені порожнє в усіх, тож смужку побачить кожен, хто заходить сюди
// вперше, і більше ніколи — якщо закриє.
//
// ДО ЯКОЇ ДАТИ. Смужка потрібна лише на час переїзду; після неї нові
// родини побачили б повідомлення про подію, якої для них не було.
const MOVED_NOTICE_UNTIL = '2027-01-01';
const MOVED_SEEN_KEY = 'push_school_moved_seen';
export function renderMovedNotice(){
  const box = document.getElementById('moved-notice');
  if(!box) return;
  try{
    if(localDateString >= MOVED_NOTICE_UNTIL) return;
    if(localStorage.getItem(MOVED_SEEN_KEY)) return;
  }catch(e){ /* приватний режим — просто покажемо */ }
  // Три окремі абзаци, а не один рядок із переносами: у смужці три різні
  // думки — що сталося, що робити нічого не треба, і що таки треба. Злиті
  // в суцільний текст, вони читаються як службове попередження, і людина
  // закриває смужку не дочитавши саме той рядок, заради якого вона є.
  box.innerHTML = '<b>📦 Портал переїхав на <code>push.school</code></b>'
    + '<p>Стара адреса працює й веде сюди — посилання, закладки та листи '
    + 'відкриються як завжди.</p>'
    + '<p>А от <b>іконку порталу на телефоні</b> треба додати заново: стара '
    + 'відкривається у браузері замість застосунку, і сповіщення на неї '
    + 'більше не приходять. Як це зробити — у «Профіль» → «Встановити застосунок».</p>'
    + '<button type="button" onclick="dismissMovedNotice()">Зрозуміло</button>';
  box.style.display = 'block';
}
window.renderMovedNotice = renderMovedNotice;
window.dismissMovedNotice = function(){
  try{ localStorage.setItem(MOVED_SEEN_KEY, '1'); }catch(e){}
  const el = document.getElementById('moved-notice');
  if(el) el.style.display = 'none';
};
// Предмети НЕ зберігаються окремим списком — вони беруться з РОЗКЛАДУ класу
// (schedules/{clas}/lessons/{день}) і додатково фільтруються матрицею доступу
// вчителя. Тому «порожньо» означає одне з трьох, і раніше всі три випадки
// показувались однаковим текстом «Немає предметів на цей день», через що
// незрозуміло, що робити. Тепер розрізняємо.
// РОЗГОРТАЄМО ЧЕРГУВАННЯ В ОКРЕМІ ПРЕДМЕТИ.
//
// У розкладі є клітинки «Plastyka / Technika», «Українська мова/Читання» —
// це один урок, який тиждень одне, тиждень інше (див. altOptions).
// Для показу розкладу так і треба. Але назва предмета йде В КЛЮЧ БАЗИ, а
// в Firebase «/» — роздільник шляху. Тобто запис
//
//     homeworks/class_3/2026-09-08/Українська мова/Читання
//
// лягав НЕ в один ключ, а на рівень глибше. Читання дня потім повертало
// {«Українська мова»: {«Читання»: {...}}}, і показ бачив завдання без
// тексту. Те саме стосувалося оцінок, коментарів і наліпок.
//
// Тому там, де вчитель ОБИРАЄ предмет, показуємо обидві половинки
// окремо: він і так знає, який у нього урок, а в базу піде чиста назва.
export function expandAltSubjects(item){
  const opts = altOptions(item);
  if(opts && opts.length > 1) return opts;
  const n = window.getValidSubjectName(item);
  return n ? [n] : [];
}
window.expandAltSubjects = expandAltSubjects;

function updateSubjectList(){
  // День — вкладки «Урок» (сфера 'lesson', teacher.js), не поле в шапці
  const cls=getActiveClass();const dateStr=(window.lessonDate&&window.lessonDate())||localDateString;
  const [y,m,d]=dateStr.split('-');const dv=new Date(y,m-1,d);const dn=dayKeys[dv.getDay()];
  const flat=window.getTodayLessonsFlattened(dn);
  const allSubjs=[...new Set(flat.flatMap(expandAltSubjects))];
  const subjs=allSubjs.filter(s=>window.isSubjectAllowed(cls,s));
  const sel=document.getElementById('t-subject');sel.innerHTML='';
  // Поле коментаря більше НЕ наповнюємо звідси: воно не про урок дня, а про
  // предмет узагалі, і має свій список із каталогу класу (fillCommentSubjects).
  subjs.forEach(s=>{const o=document.createElement('option');o.value=s;o.innerText=s;sel.appendChild(o);});
  if(subjs.length===0){
    // Чи є взагалі розклад у цього класу (хоч на якийсь день тижня)?
    const hasAnySchedule=window.schedule&&Object.keys(window.schedule).length>0&&
      dayKeys.some(k=>(window.getTodayLessonsFlattened(k)||[]).some(i=>window.getValidSubjectName(i)));
    let msg;
    if(!hasAnySchedule)msg='⚠️ Розклад класу не заповнено — додайте уроки в «🗓️ Розклад»';
    else if(allSubjs.length===0)msg='На цей день у розкладі уроків немає';
    else msg='⛔ Вам не надано доступ до предметів цього дня';
    sel.innerHTML=`<option value="" disabled>${msg}</option>`;
  }
}
window.updateSubjectList = updateSubjectList;

// Предмети класу за ВЕСЬ тиждень, дозволені цьому вчителю.
//
// НАВІЩО ОКРЕМО ВІД #t-subject. Той список будується з уроків ОБРАНОГО
// ДНЯ — так і має бути в журналі, бо тему й оцінки ставлять за конкретний
// урок. Але «Без оцінок» і копіювання ДЗ — це про предмет у класі взагалі.
// Коли вчитель відкривав їх у суботу, список був порожній, і портал казав
// «немає доступних предметів», хоча предмети є — просто не сьогодні.
export function subjectsForClassWeek(cls){
  const out = new Set();
  dayKeys.forEach(dn => {
    (window.getTodayLessonsFlattened(dn) || []).forEach(item => {
      expandAltSubjects(item).forEach(n => {
        if(window.isSubjectAllowed(cls, n)) out.add(n);
      });
    });
  });
  return [...out].sort((a, b) => a.localeCompare(b, 'uk'));
}
window.subjectsForClassWeek = subjectsForClassWeek;

// ══════════ AUTH ══════════

// ЗАПОБІЖНИК: якщо Firebase не відповів.
//
// Форма входу тепер прихована до перевірки сеансу — щоб той, хто вже
// увійшов, не бачив її спалаху перед своїм кабінетом. Але якщо скрипт
// Firebase не завантажився (немає мережі, заблокований домен), відповіді
// не буде ніколи, і людина лишиться перед порожнім темним екраном.
//
// Тому через дві з половиною секунди показуємо форму входу самі. Якщо
// сеанс усе ж знайдеться пізніше, onAuthStateChanged сховає її разом з
// рештою панелей — зайвого кроку це не створює.
// ── ЗАСТАВКА ЗАПУСКУ ──
//
// Прибираємо її тоді, коли на екрані вже є що показати: кабінет або
// форма входу. Не раніше — інакше між заставкою і кабінетом мигне
// порожній фон.
//
// НИЖНЯ МЕЖА ЧАСУ. Якщо сеанс знайдеться за двісті мілісекунд, ролик не
// встигне навіть початися, і заставка перетвориться на спалах. Тому
// чекаємо, поки ролик дограє, але не довше BOOT_SPLASH_MAX_MS: відео
// може не завантажитися, автозапуск може бути заборонений, і жодна
// подія тоді не прийде взагалі.
//
// На практиці межа майже не спрацьовує: відкриття кабінету — це кілька
// читань бази поспіль, і вони довші за три секунди рідко, але бувають.
const BOOT_SPLASH_MIN_MS = 1100;   // менше — ролик не встигає прочитатися
// Трохи більше за сам ролик: звичайний 3,33 с, зимовий (season.js) — 6 с
const BOOT_SPLASH_MAX_MS = document.documentElement.classList.contains('season-winter') ? 6400 : 3700;
const BOOT_EXIT_MS = 950;          // два такти виходу з перекриттям (див. CSS)
const bootSplashAt = Date.now();
let bootSplashDone = false, bootAppReady = false, bootVideoDone = false, bootTimer = null;

function bootSplashGo(){
  if(bootSplashDone) return;
  bootSplashDone = true;
  if(bootTimer) clearTimeout(bootTimer);
  const el = document.getElementById('boot-splash');
  if(!el) return;
  // Кабінет підіймається назустріч, поки тло ще гасне. Саме це
  // перетворює перехід зі зміни двох картинок на зняття шару.
  document.body.classList.add('boot-in');
  el.classList.add('bs-off');
  el.style.pointerEvents = 'none';
  // Прибираємо з розмітки, а не лишаємо прозорою плівкою поверх
  // кабінету: невидимий блок на весь екран перехоплював би дотики, а
  // відео за ним так і крутилося б у фоні.
  setTimeout(() => { if(el.parentNode) el.remove(); }, BOOT_EXIT_MS);
}

// Чекаємо на двох: кабінет має бути готовий, а ролик — дограти. Хто
// прийде другим, той і запускає вихід.
function bootMaybeGo(){
  if(!bootAppReady) return;
  const waited = Date.now() - bootSplashAt;
  if(bootVideoDone && waited >= BOOT_SPLASH_MIN_MS) return bootSplashGo();
  const left = (bootVideoDone ? BOOT_SPLASH_MIN_MS : BOOT_SPLASH_MAX_MS) - waited;
  if(left <= 0) return bootSplashGo();
  if(bootTimer) clearTimeout(bootTimer);
  bootTimer = setTimeout(bootSplashGo, left);
}

// Дотик до заставки (слухає вбудований скрипт у cabinet.html, щоб не
// пропустити ранній дотик): кабінет готовий — зникаємо одразу; ще ні —
// зникнемо, щойно буде готовий (window.__bootSkip).
window.__bootSkipNow = function(){ if(bootAppReady) bootSplashGo(); };

export function hideBootSplash(){
  if(bootSplashDone) return;
  bootAppReady = true;
  const el = document.getElementById('boot-splash');
  if(!el || window.__bootSkip) return bootSplashGo();
  const vid = document.getElementById('bs-video');
  // Сховане відео — це режим «зменшити рух»: чекати на його кінець
  // немає сенсу, воно й не починалося.
  if(vid && !vid.hidden && !bootVideoDone){
    vid.addEventListener('ended', () => { bootVideoDone = true; bootMaybeGo(); }, { once:true });
    // Помилка завантаження — не привід тримати екран: далі все одно
    // лишиться постер, а людина чекатиме на порожньому місці.
    vid.addEventListener('error', () => { bootVideoDone = true; bootMaybeGo(); }, { once:true });
    if(vid.ended) bootVideoDone = true;
  } else bootVideoDone = true;
  // ДОТИК ПРОПУСКАЄ ОЧІКУВАННЯ. Хто відкриває портал десять разів на
  // день, не має щоразу досиджувати ролик. Але тільки після того, як
  // кабінет готовий: інакше під заставкою порожньо, і «пропуск» показав
  // би темний екран замість застосунку.
  el.addEventListener('click', bootSplashGo, { once:true });
  bootMaybeGo();
}
window.hideBootSplash = hideBootSplash;
// Запобіжник: якщо щось пішло геть не так і жодна гілка входу не
// відпрацювала, заставка не має лишитися назавжди.
setTimeout(bootSplashGo, 8000);

let authAnswered = false;
setTimeout(() => {
  if(authAnswered) return;
  const scr = document.getElementById('login-screen');
  if(scr && scr.style.display === 'none'){
    scr.style.display = 'block';
    renderVendorCredit();
  }
  hideBootSplash();
}, 2500);

onAuthStateChanged(auth,async user=>{
  authAnswered = true;
  // Темна тема лише для екранів входу: після входу портал світлий, як і був.
  document.body.classList.toggle('auth-mode',!user);
  // Людина перейшла за посиланням із листа відновлення пароля — показуємо
  // сторінку встановлення нового пароля і не чіпаємо звичайний вхід.
  if(hasPendingAuthAction()){document.body.classList.add('auth-mode');initPasswordResetScreen();return;}
  // ВЕСЬ РОЗБІР ВХОДУ — ПІД ОДНИМ try.
  //
  // Тут шість читань бази поспіль, і жодне не було захищене. Якщо
  // будь-яке впаде — немає мережі, правила не опубліковані, вузол
  // недоступний — обробник обривався мовчки. А панелі до цього вже
  // сховано, тож людина лишалася перед порожнім темним екраном: ні
  // кабінету, ні форми входу, ні пояснення.
  //
  // Запобіжник на 2.5 секунди тут не рятує: authAnswered піднімається
  // найпершим рядком, тобто ще до першого читання. Раніше це хоч якось
  // прикривала форма входу, видима з першого кадру, — але тепер вона
  // прихована до відповіді Firebase, і збій став видно на повний зріст.
  try{
  document.querySelectorAll('.panel').forEach(p=>p.style.display='none');document.getElementById('calendar-block').style.display='none';document.getElementById('profile-bar').style.display='none';
  if(user){
    const se=emailKey(user.email);
    const snap=await get(child(ref(db),`users/${user.uid}`));
    if(snap.exists()){
      currentUserData=snap.val();
      // Доступ відкликано директором — не пускаємо, навіть якщо акаунт існує.
      // (Видалити сам акаунт Firebase Auth з браузера неможливо — лише через
      //  Admin SDK, тому "видалення співробітника" = відкликання доступу.)
      if(currentUserData.disabled){alert("Ваш доступ до системи закрито. Зверніться до адміністрації.");signOut(auth);return;}
      if(!currentUserData.email){currentUserData.email=user.email;update(ref(db,`users/${user.uid}`),{email:user.email});}
      // ЄДИНА СИНХРОНІЗАЦІЯ ДОСТУПУ. Службові ролі живуть у
      // pre_approved_roles, батьківська — у parent_links. Раніше два
      // незалежні блоки по черзі перезаписували roles, через що вчителька-
      // мама втрачала батьківський кабінет при кожному вході.
      try{
        const [prs,pls]=await Promise.all([
          get(child(ref(db),`pre_approved_roles/${se}`)),
          get(child(ref(db),`parent_links/${se}`))
        ]);
        const staff=prs.exists()?prs.val():getUserRoles(currentUserData);
        const parentLink=pls.exists()?pls.val():null;
        const roles=mergeAccountRoles(staff,parentLink);
        // Для чистого учнівського акаунта джерелом лишається student_links.
        if(currentUserData.role==='student'&&!prs.exists()&&!pls.exists())roles.push('student');
        if(roles.length){
          const patch={roles};
          if(!roles.includes(currentUserData.role))patch.role=roles[0];
          if(normalizeChildren(parentLink).length)Object.assign(patch,parentAccountPatch(parentLink,currentUserData));
          else if(getUserRoles(currentUserData).includes('parent')&&roles.some(r=>r!=='parent'))
            Object.assign(patch,parentAccountPatch(null,currentUserData));
          await update(ref(db,`users/${user.uid}`),patch);
          Object.assign(currentUserData,patch);
        }
      }catch(e){console.warn('Синхронізація доступу пропущена:',e.message);}
      if(isTeacherRole(currentUserData.role))await fetchTeacherAccess(se);
      await loadGradeTypesCache();initUserSession();
    }
    else{
      const [rs,ls,sls]=await Promise.all([
        get(child(ref(db),`pre_approved_roles/${se}`)),
        get(child(ref(db),`parent_links/${se}`)),
        get(child(ref(db),`student_links/${se}`))
      ]);
      if(rs.exists()){
        const parentLink=ls.exists()?ls.val():null;
        const roles=mergeAccountRoles(rs.val(),parentLink);
        const primary=roles[0];
        const nd={role:primary,roles,email:user.email};
        if(normalizeChildren(parentLink).length)Object.assign(nd,parentAccountPatch(parentLink));
        if(isTeacherRole(primary))await fetchTeacherAccess(se);
        await set(ref(db,`users/${user.uid}`),nd);currentUserData=nd;
        await loadGradeTypesCache();initUserSession();
      }else if(ls.exists()){
        const kids=normalizeChildren(ls.val());
        if(!kids.length){
          await signOut(auth);
          if(window.showLoginScreen)window.showLoginScreen(user.email,
            'Вашу пошту школа знає, але дитину до неї ще не привʼязано. '
            + 'Зверніться до класного керівника — він додасть її за хвилину.');
          else alert('Вашу пошту школа знає, але дитину до неї ще не привʼязано.');
          return;
        }
        const nd={role:'parent',roles:['parent'],email:user.email,...parentAccountPatch(ls.val())};
        await set(ref(db,`users/${user.uid}`),nd);currentUserData=nd;
        await loadGradeTypesCache();initUserSession();
      }else if(sls.exists()){
        const sd=sls.val();
        const nd={role:'student',studentName:sd.studentName,studentId:sd.studentId||null,class:sd.class,email:user.email};
        await set(ref(db,`users/${user.uid}`),nd);currentUserData=nd;
        await loadGradeTypesCache();initUserSession();
      }else{
      // ПОШТИ НЕМАЄ В ЖОДНОМУ СПИСКУ ШКОЛИ.
      //
      // Якщо акаунт щойно створила форма «Перший вхід» — прибираємо його.
      // Інакше людина застрягає намертво: акаунт у Firebase уже існує,
      // тож «Перший вхід» відповідає «такий email вже є», вхід паролем
      // щоразу викидає сюди ж, і єдине, що лишається натиснути, —
      // «Забули пароль?». Лист приходить, пароль міняється, результат той
      // самий. Збоку це й виглядало як «встановлюю пароль, а мене кидає
      // на відновлення й шле листа».
      //
      // Давній акаунт не чіпаємо: доступ могли відкликати тимчасово, і
      // видаляти його за людину ми не маємо права.
      // АКАУНТ НЕ ВИДАЛЯЄМО. Спершу я зробив навпаки — прибирав щойно
      // створений акаунт, щоб людина не застрягла між «такий email вже
      // існує» і «цей email ще не додано школою». Виявилося, що ліки
      // гірші за хворобу, і от чому.
      //
      // Видалення знищує єдиний слід того, що сталося. Збоку виходить
      // нерозв'язна картина: портал каже «акаунт уже існує», в
      // Authentication порожньо, лист для відновлення не приходить —
      // бо приходити нема на що. Людина й адміністратор гадають, а
      // насправді акаунт створюється й зникає при кожній спробі.
      // (Якщо натиснути двічі поспіль, друга спроба ще й потрапляє у
      //  вікно між створенням і видаленням — звідси «вже існує».)
      //
      // Застрягання, заради якого це робилося, тепер розв'язане інакше:
      // при «вже існує» портал сам пробує увійти введеним паролем, а
      // «Забули пароль?» працює, бо акаунт на місці.
      await signOut(auth);
      if(window.showFirstLoginScreen){
        window.showFirstLoginScreen();
        setMsg('fl-error','Цей email ще не додано школою. Зверніться до класного керівника або директора.','login-err');
      } else alert('Цей email ще не додано школою. Зверніться до класного керівника або директора.');
      }
    }
  }else{
    document.getElementById('login-screen').style.display='block';
    hideBootSplash();
    // Підпис малюємо разом з екраном входу, а не при завантаженні
    // сторінки: до перевірки сеансу екран прихований, і рядок під ним
    // ніхто б не побачив.
    renderVendorCredit();
  }
  }catch(e){
    // Показуємо форму входу й кажемо правду: сталося не те, що очікували.
    // Мовчки лишити темний екран — найгірше з можливого: людина не знає
    // навіть, чи варто чекати.
    console.error('[Push School] Вхід:', e);
    const scr = document.getElementById('login-screen');
    if(scr) scr.style.display = 'block';
    document.body.classList.add('auth-mode');
    hideBootSplash();
    renderVendorCredit();
    setMsg('login-error', /permission[_ ]denied/i.test(e && e.message || '')
      ? 'Портал не отримав доступу до бази. Зверніться до адміністрації школи.'
      : 'Не вдалося завершити вхід: ' + ((e && e.message) || 'немає звʼязку')
        + '. Перевірте інтернет і спробуйте ще раз.', 'login-err');
  }
});
async function fetchTeacherAccess(se){
  const [s,t]=await Promise.all([get(child(ref(db),`teacher_access/${se}`)),
    // Тимчасовий доступ на дні заміни (temp_access). Не критичний: якщо
    // правила ще старі, просто не буде класу заміни.
    get(child(ref(db),`temp_access/${se}`)).catch(()=>null)]);
  teacherAccessMatrix=mergeTempMatrix(s.exists()?s.val():{},t&&t.exists()?t.val():{});
}
// Те саме, що mergeTempAccess в access.js (тут без імпорту — щоб не робити
// кільця модулів): постійні предмети + тимчасові, чий термін не минув.
export function mergeTempMatrix(matrix,temp,now=Date.now()){
  const out={...(matrix||{})};
  const list=v=>(Array.isArray(v)?v:Object.values(v||{})).filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim());
  for(const [cls,t] of Object.entries(temp||{})){
    if(!t||!(Number(t.until)>now))continue;
    out[cls]=[...new Set([...list(out[cls]),...list(t.subj)])];
  }
  return out;
}

// ══════════ САМОВІДНОВЛЕННЯ ЗАПИСУ В pre_approved_roles ══════════
// Акаунти, створені до появи правил доступу, є в users, але їх немає у
// списку персоналу. Правила ж звіряються саме зі списком — і така людина
// не може ані створити розмову, ані підтвердити свою роль при перезаписі.
// Директор і секретар мають право писати в цей вузол, тож дописуємо тихо.
// Нових прав це не дає: роль береться з наявного запису, а не вигадується.
async function healStaffRegistry(){
  try{
    const u = currentUserData;
    if(!u || !u.email) return;
    // parent/student — похідні ролі, їм не місце у службовому реєстрі.
    const roles = getUserRoles(u).filter(r=>r!=='parent'&&r!=='student');
    if(!roles.length) return;
    const isAdmin = roles.includes('director') || roles.includes('administrator');
    if(!isAdmin) return;                       // тільки адміністрація має право запису
    const se = emailKey(u.email);
    const snap = await get(child(ref(db), `pre_approved_roles/${se}`));
    if(snap.exists()) return;
    await set(ref(db, `pre_approved_roles/${se}`), roles.length > 1 ? roles : roles[0]);
    console.info('Запис у списку персоналу відновлено:', se);
  }catch(e){ /* не критично: підкаже перевірка при створенні розмови */ }
}

// ── Довідник контактів ──
// Кожен пише сам про себе рівно те, що потрібно для вибору співрозмовника
// в чаті. Без цього батько не бачив би, кому писати: `users`,
// `parent_links` і `teacher_access` для нього закриті — і правильно,
// там медичні дані й контакти всіх родин.
// Повертає true, якщо картку записано, або текст помилки — щоб виклик
// із збереження профілю міг сказати людині правду, а не мовчати.
export async function publishContactCard(){
  try{
    const u = currentUserData;
    if(!u || !u.email) return 'немає даних користувача';
    const se = emailKey(u.email);
    // Учень — імʼя зі списку класу (його веде школа), не самовписане
    const name = (u.role === 'student' && u.studentName) ? childDisplayName(u.studentName)
      : ([u.firstName, u.lastName].filter(Boolean).join(' ') || u.email);
    const roles = getUserRoles(u);
    const staffRole=roles.find(r=>r!=='parent'&&r!=='student')||'';
    let written=false;

    // Для подвійного акаунта roles[0] зазвичай «teacher», але коли зараз
    // відкрито батьківський кабінет, картка матері теж має оновитися.
    // Правила дозволяють цей запис саме при активній сімейній ролі.
    if((u.role==='parent'||u.role==='student')&&u.class){
      const kids=getUserChildren(u).filter(k=>k.class===u.class)
        .map(k=>k.studentName).filter(Boolean).join(', ')||u.studentName||'';
      await update(ref(db, `class_parents/${u.class}/${se}`),
                   {name:String(name).slice(0,120),children:String(kids).slice(0,200),ts:Date.now()});
      written=true;
    }
    if(!staffRole)return written?true:'роль не визначено';
    // Роль із конструктора без галочки «Контакт у чаті» в довіднику не
    // показуємо — і прибираємо стару картку, якщо право зняли.
    if(isCustomRole(staffRole)&&!hasPerm('chat',staffRole)){
      await remove(ref(db,`staff_directory/${se}`)).catch(()=>{});
      return written?true:'роль без контакту в чаті';
    }
    // Класи та предмети вчителя беремо з його власного рядка teacher_access.
    // Записуємо саме ПЕРЕЛІК ПРЕДМЕТІВ на клас, а не просто «має цей клас»:
    // батькові номер класу нічого не каже, йому треба знати, що це вчитель
    // інформатики його дитини.
    let classes = null;
    try{
      const ts = await get(child(ref(db), `teacher_access/${se}`));
      if(ts.exists()){
        classes = {};
        const v = ts.val() || {};
        Object.keys(v).forEach(c => { classes[c] = subjectsLabel(v[c]); });
        if(!Object.keys(classes).length) classes = null;
      }
    }catch(e){ /* не всі ролі мають доступ — не біда */ }
    const rec = { name: String(name).slice(0,120), role: String(staffRole), ts: Date.now() };
    // Своє фото публікуємо разом із карткою — щоб у чаті була мініатюра.
    const myPhoto = currentUserData?.photoURL || '';
    if(myPhoto && String(myPhoto).length <= 60000 && !/flaticon/.test(myPhoto)) rec.photo = myPhoto;
    if(classes) rec.classes = classes;
    await update(ref(db, `staff_directory/${se}`), rec);
    if(window.invalidateContactDir) window.invalidateContactDir();
    return true;
  }catch(e){
    console.warn('publishContactCard', e.message);
    return e.message;
  }
}

// ══════════════════════════════════════════════════════════════════
//  ПЕРЕХІД ЗІ СПОВІЩЕННЯ
// ══════════════════════════════════════════════════════════════════
// Сповіщення веде на /cabinet?open=<вкладка>. Без цієї обробки портал
// відкривався на вкладці за замовчуванням: людина натискала «Оголошення
// школи» й бачила «Сьогодні», не розуміючи, куди дивитися.
//
// Підказку прибираємо з адреси одразу після переходу — інакше вона
// спрацьовувала б знову при кожному оновленні сторінки.
export function tabFromUrl(search){
  const m = /(?:^|[?&])open=([a-z]+)/i.exec(String(search || ''));
  const v = m ? m[1].toLowerCase() : '';
  // Вкладки всіх кабінетів в одному переліку. Назви між кабінетами не
  // конфліктують: «day» і в батьків, і у вчителя — це «Сьогодні», «news»
  // і там, і там — новини. Якщо такої вкладки в цьому кабінеті немає,
  // openFromNotification просто нічого не зробить.
  // att — «Сьогодні» і прокрутка до відвідуваності (сповіщення вчителю
  // про відсутність чи запізнення учня)
  // talk — «Сьогодні» і прокрутка до запитів «💬 Хочу обговорити»
  // retake — учителю: список заявок на перездачу (клас — у &cls=)
  return ['att','talk','retake','day','hw','meals','games','grades','school','pay','profile','chat','gradebook','sched',
          'lesson','class','news',
          'ogl','uchni','study','rozklad','staff','stat','nalash'].includes(v) ? v : null;
}

// ══════════════════════════════════════════════════════════════════
//  ПЕРЕХІД ІЗ СПОВІЩЕННЯ НА ПОТРІБНУ ВКЛАДКУ
// ══════════════════════════════════════════════════════════════════
//
// Сповіщення без цього — половина роботи: людина отримує «нова оцінка»,
// натискає, і бачить «Сьогодні». Далі вона мусить сама здогадатися, куди
// йти, а на телефоні це ще й кілька дотиків.
//
// Підказка їде в адресі (?open=grades) — її ставить netlify/functions/
// notify.js, а Service Worker веде вкладку саме туди.
//
// ДВА ВИДИ ВКЛАДОК. У батьків, учня й учителя — switchTab за смугою
// {екран}-tabs. У директора й адміністрації — switchDirTab за спільною
// смугою #dtab-bar. Тому тут одна функція на обидва випадки: інакше
// довелося б тримати дві копії правила «куди вести».
export function screenIdForRole(role){
  if(role==='parent') return 'parent-screen';
  if(role==='student') return 'student-screen';
  if(role==='director'||role==='administrator') return 'director-screen';
  if(role) return 'teacher-screen';
  return '';
}
window.screenIdForRole = screenIdForRole;

const TAB_OPEN_HOOKS = { hw:'openHwTab', games:'openGamesTab', gradebook:'renderTeacherHwDay' };
// Прокрутити до блоку відвідуваності й коротко підсвітити його. Чекаємо,
// поки список дочитається: інакше блок поїде вниз, коли зʼявляться рядки.
function scrollToAttendance(screenId, attempt = 0){
  // Блок у директора міг бути згорнутий — розгортаємо, інакше нічого не видно
  if(attempt === 0 && window.expandDirAtt) try{ window.expandDirAtt(); }catch(e){}
  const id = { 'teacher-screen':'t-att-header', 'director-screen':'d-att-header', 'admin-screen':'a-att-header' }[screenId]
          || 't-att-header';
  const head = document.getElementById(id);
  const card = head && head.closest ? (head.closest('.data-card') || head) : head;
  const list = document.getElementById({ 't-att-header':'t-attendance-list', 'd-att-header':'d-unified-att-list',
                                         'a-att-header':'a-unified-att-list' }[id]);
  const loading = list && /Завантаження|Ładowanie|Loading/.test(list.textContent || '');
  if((!card || loading) && attempt < 15) return setTimeout(() => scrollToAttendance(screenId, attempt + 1), 200);
  if(!card) return;
  try{ card.scrollIntoView({ behavior:'smooth', block:'start' }); }catch(e){ card.scrollIntoView(); }
  card.classList.add('flash-target');
  setTimeout(() => card.classList.remove('flash-target'), 2400);
}
window.scrollToAttendance = scrollToAttendance;
// Прокрутити до блоку, який малюється асинхронно (запити батьків)
function scrollToBox(id, attempt = 0){
  const el = document.getElementById(id);
  if((!el || el.style.display === 'none' || !el.innerHTML) && attempt < 15) return setTimeout(() => scrollToBox(id, attempt + 1), 250);
  if(!el) return;
  try{ el.scrollIntoView({ behavior:'smooth', block:'start' }); }catch(e){ el.scrollIntoView(); }
  el.classList.add('flash-target');
  setTimeout(() => el.classList.remove('flash-target'), 2400);
}

export function openTabByKey(screenId, want){
  if(!want) return false;
  if(want === 'att'){
    // Вкладка «Сьогодні» є не в усіх кабінетах під цим імʼям; у директора й
    // адміністрації блок відвідуваності на головній — тоді лише прокрутка.
    const dir = screenId === 'director-screen' || screenId === 'admin-screen';
    if(!dir && !openTabByKey(screenId, 'day')) return false;
    scrollToAttendance(screenId);
    return true;
  }
  if(want === 'talk'){
    const dir = screenId === 'director-screen' || screenId === 'admin-screen';
    // Батьки — вкладка «Школа», учитель — «Сьогодні»
    if(dir || !openTabByKey(screenId, screenId === 'parent-screen' ? 'school' : 'day')) return false;
    scrollToBox(screenId === 'parent-screen' ? 'p-talk' : 't-talk');
    return true;
  }
  if(want === 'retake'){
    // Лише вчителю (у директора такого списку немає). Клас уже вибрано
    // з адреси (applyNotificationContext) — відкриваємо список заявок
    if(screenId !== 'teacher-screen' || !window.openRetakeRequestsModal) return false;
    openTabByKey(screenId, 'day');
    const qcls = new URLSearchParams(String(location.search || '').replace(/^\?/, '')).get('cls');
    setTimeout(() => window.openRetakeFor ? window.openRetakeFor(qcls || '') : window.openRetakeRequestsModal(), 300);
    return true;
  }
  if(want === 'chat'){
    if(window.openChatModal){ window.openChatModal(); return true; }
    return false;
  }
  const dir = screenId === 'director-screen' || screenId === 'admin-screen';
  const bar = document.getElementById(dir ? 'dtab-bar' : screenId + '-tabs');
  const btn = bar && bar.querySelector(`.dtab[data-t="${want}"]`);
  if(!btn) return false;
  if(dir){ if(window.switchDirTab) window.switchDirTab(want, btn); }
  else if(window.switchTab) window.switchTab(screenId, want, btn);
  else return false;
  // Вкладки, які самі себе не малюють (ДЗ, ігри), наповнює функція з
  // onclick кнопки. Натискання тут не відбувається, тож викликаємо самі —
  // інакше людина зі сповіщення про ДЗ побачить «Завантаження...».
  const hook = TAB_OPEN_HOOKS[want];
  if(hook && window[hook]){ try{ window[hook](); }catch(e){ console.warn(hook, e.message); } }
  return true;
}
window.openTabByKey = openTabByKey;

// Клас і дата зі сповіщення про відвідуваність (&cls=class_3&date=…).
// Ставимо їх ДО переходу на вкладку: відмітка може бути в іншому класі
// вчителя або на завтра, а список показує вибраний клас і день.
function applyNotificationContext(search){
  const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  const date = q.get('date'), cls = q.get('cls');
  let changed = false;
  const cs = document.getElementById('t-class-selector');
  if(cls && /^class_\d{1,2}$/.test(cls) && cs && cs.value !== cls
     && Array.from(cs.options || []).some(o => o.value === cls)){
    cs.value = cls;
    try{ localStorage.setItem('push_school_class', cls); }catch(e){}
    changed = 'class';
  }
  // Родина: дата живе на екрані «Сьогодні» (date-pick.js), не в шапці
  if(date && /^\d{4}-\d{2}-\d{2}$/.test(date) && isFamilyRole()){
    if(pickedDate('day') !== date){ setPickedDate('day', date, {silent:true}); changed = changed || 'date'; }
  }
  // Персонал: сповіщення відкриває блок відміток (сфера 'att') і огляд
  // школи (сфера 'school') на дні події
  if(date && /^\d{4}-\d{2}-\d{2}$/.test(date) && !isFamilyRole()){
    for(const sc of ['att','school']) if(pickedDate(sc) !== date){ setPickedDate(sc, date, {silent:true}); changed = changed || 'date'; }
  }
  if(changed === 'class' && window.handleClassChange) window.handleClassChange();
  else if(changed && window.handleDateChange) window.handleDateChange();
}
window.applyNotificationContext = applyNotificationContext;

// Сервіс-воркер просить перейти за адресою сповіщення, коли сам цього
// зробити не може (див. firebase-messaging-sw.js). Перехід = перезавантаження
// з потрібною вкладкою, тож дані на екрані свіжі.
try{
  navigator.serviceWorker && navigator.serviceWorker.addEventListener('message', e => {
    const d = e && e.data;
    if(!d || d.type !== 'push-open' || !d.url) return;
    // Беремо лише шлях і параметри й лишаємося на СВОЄМУ домені: іконка
    // на телефоні може ще жити на старій адресі, а сповіщення веде на
    // push.school. Повідомлення приходить лише від нашого ж worker'а.
    try{
      const u = new URL(d.url, location.href);
      if(!/^\/cabinet(\.html)?$/.test(u.pathname)) return;
      location.assign(u.pathname + u.search);
    }catch(err){}
  });
}catch(e){}

window.openFromNotification = function(screenId, attempt = 0){
  const want = tabFromUrl(location.search);
  if(!want) return;
  if(attempt === 0) applyNotificationContext(location.search);
  // Кнопки вкладок можуть ще не існувати: кабінет малюється не миттєво.
  // Кілька коротких спроб краще за мовчазну відмову — саме через неї
  // перехід «іноді працює, іноді ні».
  if(!openTabByKey(screenId, want)){
    if(attempt < 10) return setTimeout(()=>window.openFromNotification(screenId, attempt+1), 300);
    return;
  }
  // Адресу чистимо ЛИШЕ після вдалого переходу, інакше повторна спроба
  // вже не знала б, куди вести.
  try{ history.replaceState(null, '', location.pathname); }catch(e){}
};

async function initUserSession(){
  // 🔐 Журнал входів службових акаунтів (IP, пристрій) — security-log.js
  setTimeout(()=>window.pingSecurityLog?.(),2500);
  // 🔔 Адміністрація попросила ввімкнути сповіщення — показуємо вікно
  setTimeout(()=>checkPushNudge().catch(()=>{}),3500);
  initModalScrollLock();   // фон під вікнами не прокручується (важливо для iPhone)
  renderMasterBanner();    // червона смуга, якщо ввімкнено режим налагодження
  renderAppVersion();      // один рядок версії під кнопкою виходу
  // Смужка про переїзд на push.school — один раз на пристрій, поки
  // триває перехідний період (див. MOVED_NOTICE_UNTIL)
  setTimeout(renderMovedNotice, 400);
  listenStickerGoals();    // мета наліпок задається класним керівником
  // Чинний навчальний рік читаємо ПЕРШИМ. Календар, семестри й табелі
  // залежать від нього, і якщо взяти його пізніше, вони встигнуть
  // прочитати не той вузол — саме так календар і став порожнім 1 вересня.
  try{
    if(window.resolveAcademicYear){
      const y = await window.resolveAcademicYear();
      if(window.setActiveYearLocal) window.setActiveYearLocal(y);
    }
  }catch(e){ console.warn('навчальний рік:', e.message); }
  healStaffRegistry();
  publishContactCard();
  // тихо відновлюємо запис у списку персоналу, якщо його немає
  // Клас і дитина в підписці на сповіщення застигали в мить вмикання —
  // після переходу в наступний клас пуші йшли за старою адресою
  refreshPushReg();
  // Чи відкрито як встановлений застосунок — для звіту «📱 Хто зі
  // сповіщеннями» (директор, учитель). Раз на день або коли щось змінилось.
  reportAppSeen();
  // ❄️ Зимове оформлення — галочка директора в базі (season.js)
  if(window.watchSeason) window.watchSeason();
  // Власне харчування співробітника — блок є в кабінетах учителя,
  // директора й адміністрації; модуль сам вирішує, чи показувати.
  if(window.renderStaffMeals) window.renderStaffMeals();
  // Реквізити для оплати — у батьків і учня
  if(window.renderPaymentBlock) window.renderPaymentBlock();
  setTimeout(()=>{ if(window.watchUnread) window.watchUnread(); }, 300);
  try{
    let dirs = await preloadStudentDirs();
    // Порожній довідник = усі імена на екрані перетворяться на ключі.
    // Одна повторна спроба дешевша за незрозумілий інтерфейс.
    if(!Object.keys(dirs||{}).length){
      await new Promise(r=>setTimeout(r,700));
      dirs = await preloadStudentDirs();
      if(!Object.keys(dirs||{}).length)
        console.error('Довідник учнів порожній — імена показуватимуться як ключі');
    }
    // Дочекатися обовʼязково: кабінет одразу читає дані за цим ключем
    if(currentUserData && (currentUserData.role==='parent'||currentUserData.role==='student'))
      await backfillStudentId();
  }catch(e){ console.warn('Довідник учнів не завантажено:', e.message); }
  // Приховуємо всі кабінети перед відкриттям потрібного — обов'язково для
  // switchRole(), інакше попередній кабінет залишиться на екрані поверх нового.
  document.querySelectorAll('.panel').forEach(p=>p.style.display='none');
  // У шапці лишився тільки вибір класу вчителя — блок показує лише маршрут учителя
  document.getElementById('calendar-block').style.display='none';updateProfileBar();
  // Ролі з конструктора — до маршруту: від них залежать підписи й кабінет
  await loadCustomRoles();
  hideBootSplash();
  const r=currentUserData.role;
  if(r==='director'){document.getElementById('director-screen').style.display='block';callWhenReady('initDirTabs');callWhenReady('openFromNotification', 600, ['director-screen']);document.getElementById('teacher-class-selector-box').style.display='none';loadTeachersListForDirector();loadDirectorTeacherSkillsList();handleDateChange();loadDrafts();callWhenReady('loadBellCoverage');
    // Календарне планування. Раніше цю перевірку викликав лише
    // handleClassChange() — обробник селектора класу з кабінету вчителя.
    // У директора такого селектора немає (він прихований), тож функція не
    // запускалася жодного разу, і картка не переїжджала до його кабінету.
    checkCurriculumUploadAccess();}
  // Адміністратор кухні — той самий екран кухні, але без фінансової частини
  // (ціни, суми, баланси). Клас k-no-money ховає ці блоки, kitchen.js не
  // рахує гроші, а правила бази не пускають роль до журналу списань.
  else if(r==='kitchen'||r==='kitchen_admin'){callWhenReady('renderPushInvite', 600, ['k-push-invite']);const ks=document.getElementById('kitchen-screen');ks.style.display='block';ks.classList.toggle('k-no-money',r==='kitchen_admin');document.getElementById('teacher-class-selector-box').style.display='none';callWhenReady('refreshKitchen');}
  // Педагог-організатор — не вчитель: розклад, календар подій, оголошення.
  // Гілка стоїть до isTeacherRole і до загального else, який відкрив би
  // людині кабінет батьків.
  else if(isCustomRole(r)){document.getElementById('organizer-screen').style.display='block';document.getElementById('teacher-class-selector-box').style.display='none';callWhenReady('initOrganizerScreen');callWhenReady('renderPushInvite', 600, ['o-push-invite']);}
  else if(r==='administrator'){document.getElementById('admin-screen').style.display='block';document.getElementById('teacher-class-selector-box').style.display='none';handleDateChange();}
  else if(isTeacherRole(r)){
    document.getElementById('teacher-screen').style.display='block';document.getElementById('teacher-class-selector-box').style.display='block';
    // Шапка вчителя — лише клас; дні — у своїх місцях (date-pick.js)
    document.getElementById('calendar-block').style.display='block';
    const isArt=r==='art_school_teacher';
    // Майстер-ролі показуємо матрицю розкладу — вона потрібна для налагодження
    document.getElementById('t-matrix-btn-wrapper').style.display=(isArt||isMasterTeacher(r))?'':'none';
    document.getElementById('t-mark-absent-block').style.display=isArt?'none':'flex';
    document.getElementById('t-exams-journal-btns').style.display=isArt?'none':'grid';
    document.getElementById('t-wrapped-btn').style.display=isArt?'none':'';
    {const tp=document.getElementById('t-primary');if(tp)tp.style.display=isArt?'none':'';}
    document.getElementById('t-hw-list-wrapper').style.display=isArt?'none':'block';
    document.getElementById('t-hw-input-wrapper').style.display=isArt?'none':'block';
    document.getElementById('t-topic-card').style.display=isArt?'none':'block';
    const cs=document.getElementById('t-class-selector');cs.innerHTML='';
    // КЛАСИ СОРТУЄМО ЧИСЛОМ, А НЕ РЯДКОМ.
    //
    // Тут стояв голий Object.keys(teacherAccessMatrix) без жодного
    // сортування. Firebase віддає ключі за абеткою, а за абеткою
    // «class_10» стоїть одразу після «class_1» — тож у списку було
    // 1, 10, 11, 2, 3… Схоже на різницю між системами, але річ не в них:
    // порядку не було взагалі, і на будь-якій машині виходило те саме.
    //
    // localeCompare тут теж не підійшов би: він порівнює текст, а «10»
    // як текст менше за «2». Тому лише число, через getClassNum.
    const classList = isMasterTeacher(r)
      // Роль для налагодження допущена до всіх класів окремим правилом бази,
      // записів у teacher_access у неї немає — тож список будуємо самі.
      ? Array.from({length:11},(_,i)=>`class_${i+1}`)
      : Object.keys(teacherAccessMatrix||{});
    classList.sort((a,b)=>getClassNum(a)-getClassNum(b));
    classList.forEach(c=>{
      cs.innerHTML+=`<option value="${escHtml(c)}">${escHtml(String(getClassNum(c)))} Клас</option>`;
    });
    if(cs.options.length===0){
      if(isArt)cs.innerHTML='<option value="class_1">1 Клас</option>';
      else{
        // No teacher_access entries at all. Previously this fired a bare
        // "Класи не призначено." alert and returned, leaving a blank screen with
        // no explanation of what to do. Now the screen itself explains it.
        cs.innerHTML='<option value="" disabled>Класи не призначено</option>';
        const banner=document.createElement('div');
        banner.className='data-card';
        banner.style.cssText='border-left-color:var(--warn);background:var(--warn-soft);';
        banner.innerHTML='<h4 style="margin-top:0;color:var(--warn);">⚠️ Класи ще не призначено</h4><p style="font-size:.85rem;color:var(--ink-2);margin:0;">Директор має надати вам доступ до класу (Кабінет директора → «Матриця доступу вчителів»). Якщо ви класний керівник — доступ призначається автоматично при призначенні на клас.</p>';
        const screen=document.getElementById('teacher-screen');
        screen.insertBefore(banner,screen.querySelector('.screen-section'));
        return;
      }
    }
    // ОСТАННІЙ ОБРАНИЙ КЛАС.
    //
    // Учитель, у якого класів кілька, щоразу починав із першого за
    // номером і першим ділом перемикався на свій. Пам'ятаємо вибір —
    // але лише якщо такий клас у списку ще є: доступ могли й забрати,
    // і тоді збережене значення тихо вибрало б порожній пункт.
    try{
      const last=localStorage.getItem('push_school_class');
      if(last && Array.from(cs.options).some(o=>o.value===last)) cs.value=last;
    }catch(e){}
    window.handleClassChange();
    callWhenReady('initTabs', 0, ['teacher-screen']);
    callWhenReady('renderPushInvite', 600, ['t-push-invite']);
    // Перехід зі сповіщення: ?open=class відкриває вкладку «Клас», де
    // й лежать дні народження. Без цього нагадування вело просто в кабінет.
    callWhenReady('openFromNotification', 500, ['teacher-screen']);
  }
  else if(r==='student'){
    // Дата в родини — своя, на екрані «Сьогодні» (date-pick.js)
    document.getElementById('calendar-block').style.display='none';
    callWhenReady('initTabs', 0, ['student-screen']);
    callWhenReady('renderPushInvite', 600, ['s-push-invite']);
    callWhenReady('openFromNotification', 500, ['student-screen']);
    document.getElementById('student-screen').style.display='block';
    
    loadScheduleScript(currentUserData.class,()=>handleDateChange());
    loadTextbooksForParent('student');
    renderInstallBlock();
  }
  else{
    callWhenReady('initTabs', 0, ['parent-screen']);
    // Дата в родини — своя, на екрані «Сьогодні» (date-pick.js)
    document.getElementById('calendar-block').style.display='none';
    callWhenReady('renderPushInvite', 600, ['p-push-invite']);
    document.getElementById('parent-screen').style.display='block';
    
    loadScheduleScript(currentUserData.class,()=>handleDateChange());
    renderPaymentsMockup();loadTextbooksForParent();
    callWhenReady('caInit');
    // Другий із батьків міняє харчування — у цього кабінету воно оновиться
    // саме, без перезаходу
    callWhenReady('listenMyMeals');
    renderInstallBlock();
    // Згода — після того, як кабінет відкрився: екран накриває його зверху
    // Перехід зі сповіщення: ?open=school|grades|day|chat
    callWhenReady('openFromNotification', 500, ['parent-screen']);
    callWhenReady('startConsent', 400, [], ()=>{
      const box = document.getElementById('p-my-consents');
      if(box) box.innerHTML = '<p class="empty-msg">Розділ згод не завантажився: файл '
        + '<code>consent.js</code> недоступний на сайті. Перевірте, чи він викладений разом '
        + 'з рештою файлів.</p>';
    });
  }
  // Пушик вітається — після того, як кабінет уже на екрані. Модуль сам
  // вирішує, кому й чи показувати, і мовчки не робить нічого, якщо
  // картинок персонажа на сайті ще немає.
  callWhenReady('showPushykGreeting', 900, [], ()=>{});
}
// ══════════════════════════════════════════════════════════════════
//  ЖУРНАЛ ДІЙ (аудит)
// ══════════════════════════════════════════════════════════════════
// Хто, що і коли змінив. Найважливіше — правки оцінок: без такого журналу
// неможливо розібрати спірну ситуацію «оцінка була інша».
//
// Розбивка по місяцях (audit_log/{РРРР-ММ}) навмисна: записів з часом
// стануть десятки тисяч, і читати одну спільну гілку було б повільно.
// Читаємо завжди лише потрібний місяць і лише останні N записів.
export const AUDIT_LABELS={
  curriculum_bind:'🔗 План прив’язано до предмета',
  curriculum_drop:'🗑️ Календарний план видалено',
  grade_set:'📊 Оцінку виставлено', grade_del:'📊 Оцінку видалено', sticker_remove:'🌟 Наліпку прибрано',
  attendance:'🚨 Відмітка відсутності', attendance_clear:'✅ Відмітку за день знято', comment:'💬 Коментар учню',
  homework:'📚 Домашнє завдання', behavior:'🤝 Оцінка поведінки',
  student_add:'👨‍🎓 Учня додано', student_rename:'✏️ Учня перейменовано',
  student_del:'🗑 Учня прибрано', student_transfer:'↔️ Учня переведено',
  card_edit:'📋 Картку учня змінено', data_export:'📦 Вивантаження даних дитини', staff_absent:'🧑‍🏫 Відсутність вчителя', consent_create:'✍️ Запит на згоду', quick_journal:'⚡ Швидкий журнал', group_grades:'📝 Оцінки за роботу', payment_details:'💳 Реквізити оплати', grades_mirror:'📒 Оцінки для батьків відновлено', menu:'🍽️ Меню оновлено', announcement:'📣 Оголошення', meal_plan:'🥪 Харчування учня', migration:'🆔 Перехід на ідентифікатори', broadcast:'✉️ Повідомлення класу', substitute:'🔄 Призначено заміну', semester_grade:'🎓 Підсумкові оцінки',
  student_login:'🔑 Вхід учня створено', student_email:'✉️ Email учня змінено',
  student_login_del:'🔒 Вхід учня прибрано',
  parent_link:'🔗 Батьків прив\'язано', parent_unlink:'🔓 Батьків відв\'язано',
  parent_edit:'👪 Контакти батьків', parent_email:'✉️ Email батьків змінено',
  staff_grant:'🛡️ Доступ співробітнику', staff_remove:'🗑 Доступ відкликано',
  pass_reset:'🔑 Скидання пароля', schedule_publish:'🗓️ Розклад опубліковано',
  bell_apply:'🔔 Розклад дзвінків', curriculum:'📅 Календарний план',
  grade_type:'🎯 Типи оцінок', year_rollover:'🎓 Перехід на новий рік',
  student_names_clean:'🧹 Самовписані імена учнів прибрано',
  substitute_clear:'❌ Заміну скасовано',
  staff_absent_clear:'↩️ Відсутність учителя знято', password_change:'🔑 Пароль змінено в профілі',
  meal_bank_import:'🏦 Оплати з банківської виписки', pay_codes:'🔑 Коди для оплати видано'
};
// Виклик навмисно «тихий» і без await: запис у журнал не має ані
// сповільнювати основну дію, ані зривати її, якщо не вдався.
// Мітка пристрою (браузера) — випадкова, живе в цьому браузері. Нею журнал
// дій звʼязується з журналом входів (security-log.js): видно, з якого
// пристрою зроблено дію. Не персональні дані, а лише «той самий браузер».
let devCache='';
export function deviceId(){
  if(devCache)return devCache;
  try{devCache=localStorage.getItem('ps_dev')||'';}catch(e){}
  if(!/^[a-z0-9]{6,16}$/.test(devCache)){
    devCache=Math.random().toString(36).slice(2,10).padEnd(8,'0');
    try{localStorage.setItem('ps_dev',devCache);}catch(e){}
  }
  return devCache;
}
window.deviceId=deviceId;
export function logAction(action,details={}){
  try{
    const u=currentUserData||{};
    const name=(u.firstName||u.lastName)
      ? `${u.firstName||''} ${u.lastName||''}`.trim()
      : (u.email||'—');
    push(ref(db,`audit_log/${localDateString.slice(0,7)}`),{
      ts:Date.now(),
      uid:auth.currentUser?.uid||'',
      actor:name,
      role:u.role||'',
      dev:deviceId(),
      action,
      ...details
    }).catch(()=>{});
  }catch(e){/* журнал не має ламати основну дію */}
}
window.logAction=logAction;
// ══════════════════════════════════════════════════════════════════
//  СПОВІЩЕННЯ (Push / Firebase Cloud Messaging)
// ══════════════════════════════════════════════════════════════════
// Портал був пасивним: оцінку виставили, дитину відмітили відсутньою —
// батьки дізнавалися, лише якщо самі зайшли. Push це закриває.
//
// НАЛАШТУВАННЯ (один раз, у Firebase Console):
//   Project settings → Cloud Messaging → Web Push certificates →
//   Generate key pair → скопіювати ключ у VAPID_KEY нижче.
// Ключ живе в push-config.js — файлі, який оновлення коду не чіпають.
// Раніше він лежав тут, і кожне оновлення common.js стирало вставлене.
const VAPID_KEY = (typeof window !== 'undefined' && window.PUSH_VAPID_KEY)
  || 'ЗАМІНИТИ_НА_КЛЮЧ_З_FIREBASE_CONSOLE';
// Без цього ключа ніхто не може підписатися, тож і слати нема кому.
// Виносимо назовні, щоб екрани могли чесно попередити, а не мовчати.
export const pushConfigured = !VAPID_KEY.startsWith('ЗАМІНИТИ');
let swRegistration=null;
// Реєструємо Service Worker одразу: без нього не працюють ані push,
// ані встановлення застосунку на телефон. Раніше він не реєструвався
// взагалі, тож PWA фактично не працював.
if('serviceWorker' in navigator){
  window.addEventListener('load',async ()=>{
    // ПРИБИРАЄМО СТАРІ ВОРКЕРИ. Колись портал реєстрував sw.js, а той
    // працює за принципом «спершу кеш»:
    //     caches.match(request) || fetch(request)
    // Тобто один раз завантажений файл віддається з кешу НАЗАВЖДИ. У
    // браузерах, які встигли його зареєструвати, він живий досі — і люди
    // бачать стару версію порталу, скільки б ми не деплоїли. Симптом
    // підступний: нові файли підтягуються (їх у кеші немає), а змінені —
    // ні, тож портал виглядає наполовину оновленим.
    //
    // Лишаємо тільки firebase-messaging-sw.js: він потрібен для push і
    // нічого не кешує.
    try{
      const regs=await navigator.serviceWorker.getRegistrations();
      for(const r of regs){
        const url=(r.active&&r.active.scriptURL)||(r.installing&&r.installing.scriptURL)||'';
        if(url&&!/firebase-messaging-sw\.js/.test(url)){
          await r.unregister();
          console.warn('[Push School] Прибрано застарілий Service Worker:',url);
        }
      }
      // Разом із воркером прибираємо і його кеш — інакше файли лишаться
      // лежати, а наступний воркер міг би їх підхопити.
      if(window.caches){
        for(const k of await caches.keys()){
          if(/^push-school/.test(k)){ await caches.delete(k);
            console.warn('[Push School] Очищено застарілий кеш:',k); }
        }
      }
    }catch(e){ console.warn('Прибирання Service Worker:',e.message); }

    navigator.serviceWorker.register('firebase-messaging-sw.js')
      .then(r=>{swRegistration=r;})
      .catch(e=>console.warn('SW не зареєстровано:',e.message));
  });
}
// ── Встановлення застосунку (PWA) ──
// Більшість батьків не знає, що сайт можна «встановити», а на iPhone без
// установки сповіщення взагалі не працюють. Тому показуємо кнопку в порталі.
let deferredInstall=null;
export const isStandalone=()=>window.matchMedia('(display-mode: standalone)').matches||window.navigator.standalone===true;
// iPad з iPadOS 13+ представляється як Macintosh, тому самої лише перевірки
// назви пристрою мало — дивимося ще й на дотики.
export const isIOS=()=>/iphone|ipad|ipod/i.test(navigator.userAgent)
  || (/macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
// Chrome/Edge/Android дають цю подію — перехоплюємо, щоб показати свою кнопку
window.addEventListener('beforeinstallprompt',(e)=>{
  e.preventDefault();deferredInstall=e;renderInstallBlock();
});
window.addEventListener('appinstalled',()=>{deferredInstall=null;renderInstallBlock();renderPushButton();});
window.installApp=async function(){
  if(!deferredInstall)return;
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall=null;renderInstallBlock();
};

// ЧОМУ ЧОТИРИ СТАНИ, А НЕ ДВА. Раніше блок ховався скрізь, крім Android
// і iPhone: на решті браузерів людина бачила порожнє місце й не знала, що
// застосунок узагалі можна поставити. Тепер мовчазного стану немає —
// у найгіршому разі показуємо, де шукати пункт у меню браузера.
function installMarkup(){
  if(isStandalone()){
    return `<div class="inst ok">
      <b>Застосунок уже встановлено</b>
      <p>Ви відкрили портал з іконки на екрані — усе гаразд.</p>
    </div>`;
  }
  if(deferredInstall){
    return `<div class="inst">
      <b>📲 Встановити застосунок</b>
      <p>Портал відкриватиметься з іконки на екрані, без адресного рядка.</p>
      <button type="button" class="inst-btn" onclick="installApp()">Встановити</button>
    </div>`;
  }
  if(isIOS()){
    return `<div class="inst">
      <b>📲 Встановити на iPhone або iPad</b>
      <p>Apple не дозволяє встановлювати з кнопки — але це три дотики:</p>
      <ol class="inst-steps">
        <li>Відкрийте портал у <b>Safari</b> (у Chrome цього пункту немає).</li>
        <li>Внизу екрана натисніть <b>Поділитися</b> — квадрат зі стрілкою вгору.</li>
        <li>Прогорніть список і оберіть <b>«На Початковий екран»</b>, потім <b>Додати</b>.<br><small>Якщо телефон іншою мовою: <span data-no-i18n>«На экран «Домой»» · «Add to Home Screen»</span></small></li>
      </ol>
      <p class="inst-note">На iPhone це обовʼязково: сповіщення від порталу
         працюють лише після додавання на Початковий екран.</p>
    </div>`;
  }
  return `<div class="inst">
    <b>📲 Встановити застосунок</b>
    <p>У вашому браузері це робиться через меню:</p>
    <ol class="inst-steps">
      <li>Відкрийте меню браузера — три крапки або три смужки.</li>
      <li>Оберіть <b>«Встановити застосунок»</b> або <b>«Додати на головний екран»</b>.</li>
    </ol>
    <p class="inst-note">Якщо такого пункту немає, спробуйте Chrome на Android
       або Safari на iPhone.</p>
  </div>`;
}

export function renderInstallBlock(){
  const html = installMarkup();
  // Блоків може бути кілька: старий у профілі та розділи в кабінетах
  document.querySelectorAll('#install-block, .install-box').forEach(box=>{
    // Старий блок у профілі ховаємо, коли застосунок уже встановлено:
    // він там технічний. Окремі розділи лишаємо — вони мають заголовок.
    if(box.id === 'install-block' && isStandalone()){ box.style.display='none'; return; }
    box.style.display='block';
    box.innerHTML = html;
  });
}
window.renderInstallBlock=renderInstallBlock;
export async function pushSupported(){
  try{
    return 'Notification' in window && 'serviceWorker' in navigator && await messagingSupported();
  }catch(e){return false;}
}
// ══════════ КІЛЬКА ПРИСТРОЇВ НА ОДИН АКАУНТ ══════════
//
// push_tokens/{uid} тримав ОДИН токен. Учитель увімкнув сповіщення на
// телефоні, потім зайшов зі шкільного компʼютера — при вході (refreshPushReg)
// токен компʼютера затирав телефонний, і на телефон більше нічого не
// приходило. А вихід на будь-якому пристрої видаляв запис цілком, разом
// із телефоном.
//
// Тепер кожен пристрій — окремий рядок devices/{ключ} = {token, at}.
// Ключ пристрою памʼятаємо в localStorage, щоб при виході прибрати САМЕ
// його, а при зміні токена (переустановка, чистка даних) — старий рядок.
// Поле token нагорі лишається (останній пристрій) — для сумісності.
const PUSH_DEV_KEY = 'push_school_push_device';
const PUSH_OFF_KEY = 'push_school_push_off';      // на цьому пристрої вимкнули вручну
export function pushDeviceKey(token){
  let h = 5381;
  for(let i = 0; i < token.length; i++) h = ((h * 33) ^ token.charCodeAt(i)) >>> 0;
  return 'd' + h.toString(36) + token.length.toString(36);
}
const lsGet = k => { try{ return localStorage.getItem(k); }catch(e){ return null; } };
const lsSet = (k, v) => { try{ v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); }catch(e){} };
async function savePushDevice(uid, token, prev){
  const k = pushDeviceKey(token), now = Date.now();
  const upd = { token, ...pushIdentityFields(currentUserData), updatedAt: now,
                [`devices/${k}`]: { token, at: now } };
  const oldK = lsGet(PUSH_DEV_KEY);
  if(oldK && oldK !== k) upd[`devices/${oldK}`] = null;      // токен цього пристрою змінився
  // Перехід зі старого формату: той єдиний токен належав іншому пристрою
  // (зазвичай телефону) — переносимо його в devices, а не губимо.
  if(prev && prev.token && prev.token !== token && !(prev.devices && Object.keys(prev.devices).length)){
    upd[`devices/${pushDeviceKey(prev.token)}`] = { token: prev.token, at: prev.updatedAt || now };
  }
  await update(ref(db, `push_tokens/${uid}`), upd);
  lsSet(PUSH_DEV_KEY, k);
}
// Прибрати лише ЦЕЙ пристрій. Якщо інших не лишилось — увесь запис.
export async function removePushDevice(uid){
  if(!uid) return;
  const snap = await get(child(ref(db), `push_tokens/${uid}`));
  if(!snap.exists()){ lsSet(PUSH_DEV_KEY, null); return; }
  const rec = snap.val() || {};
  let k = lsGet(PUSH_DEV_KEY);
  const devs = (rec.devices && typeof rec.devices === 'object') ? { ...rec.devices } : {};
  // Старий формат або ключ загубився: визначаємо пристрій за його токеном
  if(!k || !devs[k]){
    try{
      if(typeof Notification !== 'undefined' && Notification.permission === 'granted' && await pushSupported()){
        const reg = swRegistration || await navigator.serviceWorker.ready;
        const t = await getToken(getMessaging(app), { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
        if(t) k = pushDeviceKey(t);
        if(t && !Object.keys(devs).length && rec.token === t){ await remove(ref(db, `push_tokens/${uid}`)); lsSet(PUSH_DEV_KEY, null); return; }
      }
    }catch(e){ /* без токена — лишаємо інші пристрої як є */ }
  }
  if(k && devs[k]){
    delete devs[k];
    const rest = Object.values(devs).filter(d => d && d.token);
    if(!rest.length) await remove(ref(db, `push_tokens/${uid}`));
    else await update(ref(db, `push_tokens/${uid}`), { [`devices/${k}`]: null, token: rest[rest.length - 1].token });
  }
  lsSet(PUSH_DEV_KEY, null);
}
// Стан для кнопки: 'unsupported' | 'denied' | 'on' | 'off'
// ══════════ «УВІМКНІТЬ СПОВІЩЕННЯ, ЩОБ НЕ ПРОПУСТИТИ ВАЖЛИВЕ» ══════════
// Увімкнути сповіщення за людину неможливо: дозвіл дає лише вона сама на
// своєму пристрої. Тому адміністрація в «📱 Хто зі сповіщеннями» тисне
// «🔔 Нагадати» (push_nudge/{пошта}), а людина при наступному вході бачить
// вікно з однією кнопкою. На iPhone без встановленого застосунку — спершу
// інструкція встановлення. Увімкнули — нагадування саме зникає з бази.
let nudgeShown = false;
export function nudgeKind(st, ios, standalone){
  if(st === 'on') return 'done';
  if(ios && !standalone) return 'install';
  if(st === 'denied') return 'denied';
  if(st === 'unsupported') return 'skip';
  return 'enable';
}
// Що саме не пропустить людина — залежно від того, хто вона:
// батькам — про дитину, учневі — від учителя, персоналу — від батьків і колег
function nudgeText(role){
  if(role === 'parent') return 'Повідомлення вчителя, заміни уроків, оголошення й новини про дитину приходитимуть одразу на телефон.';
  if(role === 'student') return 'Повідомлення вчителя, заміни уроків та оголошення школи приходитимуть одразу на телефон.';
  return 'Повідомлення від батьків і колег, заміни уроків та оголошення школи приходитимуть одразу на телефон.';
}
export async function checkPushNudge(){
  const u = auth.currentUser; if(!u || !u.email || nudgeShown) return;
  const path = `push_nudge/${emailKey(u.email)}`;
  let nudge = null;
  try{ const s = await get(child(ref(db), path)); nudge = s.exists() ? s.val() : null; }catch(e){ return; }
  if(!nudge) return;
  const kind = nudgeKind(await pushState().catch(() => 'off'), isIOS(), isStandalone());
  if(kind === 'done'){ remove(ref(db, path)).catch(() => {}); return; }
  if(kind === 'skip') return;
  nudgeShown = true;
  document.querySelectorAll('.pn-ov').forEach(x => x.remove());
  const ov = document.createElement('div');
  ov.className = 'modal-overlay pn-ov'; ov.style.display = 'flex'; ov.style.zIndex = '1090';
  ov.innerHTML = `<div class="modal-content pn" role="dialog" aria-modal="true" aria-labelledby="pn-t">
    <div class="pn-ic" aria-hidden="true">🔔</div>
    <h3 id="pn-t">Увімкніть сповіщення, щоб не пропустити важливе</h3>
    <p class="pn-p">${nudgeText(currentUserData && currentUserData.role)}</p>
    ${kind === 'install' ? `<div class="pn-inst">${installMarkup()}</div><p class="pn-note">Після встановлення відкрийте портал <b>з іконки на екрані</b> — і натисніть «Увімкнути» в цьому ж вікні.</p>`
      : kind === 'denied' ? `<p class="pn-warn">Сповіщення заблоковані в налаштуваннях телефона. Відкрийте <b>Налаштування → Сповіщення</b> (або налаштування браузера → сайти → <b>push.school</b>) і дозвольте їх, потім поверніться сюди.</p>`
      : `<button type="button" class="ui-btn ui-btn-1 pn-go" data-pn="go">🔔 Увімкнути сповіщення</button>`}
    <button type="button" class="ui-btn ui-btn-2 pn-later" data-pn="later">Пізніше</button></div>`;
  document.body.appendChild(ov);
  ov.addEventListener('click', async e => {
    if(e.target === ov || e.target.closest('[data-pn="later"]')){ ov.remove(); return; }
    const go = e.target.closest('[data-pn="go"]'); if(!go) return;
    go.disabled = true; go.textContent = '⏳ Зачекайте…';
    await window.enablePush();
    if(await pushState().catch(() => 'off') === 'on'){
      remove(ref(db, path)).catch(() => {});
      ov.remove(); showToast('🔔 Готово! Тепер сповіщення приходитимуть на цей пристрій.');
    }else{ go.disabled = false; go.textContent = '🔔 Спробувати ще раз'; }
  });
}
window.checkPushNudge = checkPushNudge;
export async function pushState(){
  if(!await pushSupported())return 'unsupported';
  if(Notification.permission==='denied')return 'denied';
  if(Notification.permission!=='granted')return 'off';
  const uid=auth.currentUser?.uid;
  if(!uid)return 'off';
  const snap=await get(child(ref(db),`push_tokens/${uid}`));
  if(!snap.exists())return 'off';
  // «Увімкнено» — саме на ЦЬОМУ пристрої, а не десь у людини взагалі
  const rec=snap.val()||{};
  const devs=rec.devices&&typeof rec.devices==='object'?rec.devices:null;
  if(!devs||!Object.keys(devs).length) return 'on';           // старий формат
  const k=lsGet(PUSH_DEV_KEY);
  return (k&&devs[k])?'on':'off';
}
// Один токен належить людині, а не відкритому зараз кабінету. Передаємо
// серверу всі ролі й усіх дітей, щоб учителька-мама отримувала обидва
// типи подій без постійного перемикання кабінету.
export function pushIdentityFields(u){
  const children=getUserChildren(u).slice(0,6).map(k=>({
    studentName:k.studentName||'',studentId:k.studentId||'',class:k.class||''
  }));
  return {role:u?.role||'',roles:getUserRoles(u),email:u?.email||'',
    studentName:u?.studentName||'',studentId:u?.studentId||'',class:u?.class||'',children};
}
window.enablePush=async function(){
  if(!await pushSupported())return showToast('⚠️ Ваш браузер не підтримує сповіщення');
  if(!pushConfigured)return showToast('⚠️ Сповіщення ще не налаштовані адміністратором');
  try{
    const perm=await Notification.requestPermission();
    if(perm!=='granted'){
      showToast(perm==='denied'
        ?'🔕 Сповіщення заблоковані у налаштуваннях браузера'
        :'🔕 Дозвіл не надано');
      return renderPushButton();
    }
    // Чекаємо реєстрації SW — на першому заході вона може ще тривати
    const reg=swRegistration||await navigator.serviceWorker.ready;
    const messaging=getMessaging(app);
    const token=await getToken(messaging,{vapidKey:VAPID_KEY,serviceWorkerRegistration:reg});
    if(!token)return showToast('⚠️ Не вдалося отримати токен сповіщень');
    const uid=auth.currentUser.uid;
    // Зберігаємо разом із роллю і дитиною — щоб сервер знав, кому що слати.
    // update, а не set: set стирав би інші пристрої людини.
    const prevSnap=await get(child(ref(db),`push_tokens/${uid}`));
    await savePushDevice(uid, token, prevSnap.exists()?prevSnap.val():null);
    lsSet(PUSH_OFF_KEY, null);
    showToast('🔔 Сповіщення увімкнено');
    renderPushButton();
  }catch(e){
    console.error(e);
    showToast('Помилка: '+(e.message||e.code));
  }
};
window.disablePush=async function(){
  const uid=auth.currentUser?.uid;
  // Вимикаємо на ЦЬОМУ пристрої; телефон чи інший компʼютер лишаються
  try{ await removePushDevice(uid); }catch(e){ console.warn('disablePush', e.message); }
  lsSet(PUSH_OFF_KEY, '1');
  // Відкликати дозвіл браузера з коду не можна — лише перестаємо слати
  showToast('🔕 Сповіщення вимкнено');
  renderPushButton();
};

// ══════════ ОСВІЖЕННЯ ПІДПИСКИ ПРИ ВХОДІ ══════════
//
// Запис push_tokens/{uid} робився РІВНО ОДИН РАЗ — у мить, коли людина
// натиснула «Увімкнути», — і більше не чіпався. Разом із токеном там
// застигали клас, імʼя та ідентифікатор дитини, а сервер адресує
// сповіщення саме за ними.
//
// Найболючіше це 1 вересня: дитина перейшла в наступний клас, а її
// батьки далі отримують сповіщення попереднього — про чужі оцінки,
// відсутності й домашні завдання. І навпаки, про свої не отримують
// нічого. Те саме, тільки тихіше, при виправленні прізвища дитини.
//
// Окремо про сам токен FCM: він може змінитися (переустановка застосунку,
// чистка даних сайту). Тоді в базі лежить мертвий рядок, FCM відповідає
// UNREGISTERED, і ніхто цього не бачить. Тому при вході перепитуємо і
// його — getToken віддає той самий рядок, якщо підписка ще жива.
//
// Нічого не вмикаємо самі: якщо запису немає, людина сповіщень не
// просила, і тиснути кнопку за неї ми не маємо права.
export async function refreshPushReg(){
  try{
    if(!pushConfigured) return;
    const uid = auth.currentUser?.uid;
    if(!uid) return;
    if(typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    // На цьому пристрої людина сама вимкнула — не вмикаємо назад при вході
    if(lsGet(PUSH_OFF_KEY)) return;
    const snap = await get(child(ref(db),`push_tokens/${uid}`));
    if(!snap.exists()) return;                 // підписки не було — не створюємо
    const prev = snap.val() || {};
    let token = prev.token || '';
    try{
      if(await pushSupported()){
        const reg = swRegistration || await navigator.serviceWorker.ready;
        const fresh = await getToken(getMessaging(app),{vapidKey:VAPID_KEY,serviceWorkerRegistration:reg});
        if(fresh) token = fresh;
      }
    }catch(e){ console.warn('Токен сповіщень не перепитано:', e.message); }
    if(!token) return;                          // без токена запис безглуздий
    // Цей пристрій додається до інших, а не заміняє їх
    await savePushDevice(uid, token, prev);
  }catch(e){ console.warn('Підписку на сповіщення не освіжено:', e.message); }
}
window.refreshPushReg = refreshPushReg;

// ══════════ «ЯК ЗАХОДИТЬ» — ДЛЯ ЗВІТУ «📱 ХТО ЗІ СПОВІЩЕННЯМИ» ══════════
// app_seen/{uid} = {lastAt, platform, notif, standaloneAt?, browserAt?}.
// Без токенів і без пошти — лише чи відкривали портал як встановлений
// застосунок і чи дав браузер дозвіл на сповіщення. Читає тільки сервер
// (netlify/functions/app-reach.js) — правила закривають вузол для всіх.
// Пишемо раз на день або коли щось змінилося (встановили, дали дозвіл).
export async function reportAppSeen(){
  try{
    const uid = auth.currentUser?.uid;
    if(!uid) return;
    const st = isStandalone();
    const notif = typeof Notification === 'undefined' ? 'na' : String(Notification.permission || 'default');
    const platform = isIOS() ? 'ios' : /android/i.test(navigator.userAgent) ? 'android' : 'desktop';
    const sig = `${localDateString}|${st ? 1 : 0}|${notif}`, key = 'push_school_seen_' + uid;
    if(lsGet(key) === sig) return;
    const now = Date.now();
    await update(ref(db, `app_seen/${uid}`), { lastAt: now, platform, notif, [st ? 'standaloneAt' : 'browserAt']: now });
    lsSet(key, sig);
  }catch(e){ /* не головне — звіт просто покаже «невідомо» */ }
}

// ══════════ ЗАПРОШЕННЯ УВІМКНУТИ СПОВІЩЕННЯ ══════════
// Кнопка вмикання жила лише всередині модалки «Профіль» — туди майже
// ніхто не заходить, тому батьки просто не підписувалися, і пуші не
// приходили нікому. Показуємо помітну смужку прямо в кабінеті, поки
// сповіщення не увімкнені. Один раз відхилили — не нагадуємо тиждень.
const PUSH_NAG_KEY = 'push_school_push_nag';
export async function renderPushInvite(containerId){
  const box = document.getElementById(containerId);
  if(!box) return;
  box.style.display = 'none';
  if(!pushConfigured) return;
  try{
    const st = await pushState();
    if(st === 'on') return;
    if(st === 'unsupported'){
      if(!(isIOS() && !isStandalone())) return;
      box.style.display = 'block';
      box.className = 'push-invite';
      box.innerHTML = `<span>🔔 Щоб отримувати сповіщення на iPhone, додайте портал на початковий екран
        — кнопка «Поділитися» → «Додати на початковий екран».</span>
        <button type="button" class="pi-x" onclick="dismissPushInvite('${containerId}')">Пізніше</button>`;
      return;
    }
    let snoozed = 0;
    try{ snoozed = Number(localStorage.getItem(PUSH_NAG_KEY)) || 0; }catch(e){}
    // ТИЖДЕНЬ ТИШІ — ЗАБАГАТО ДЛЯ ТОГО, ХТО ПРАЦЮЄ В ШКОЛІ.
    //
    // Батько, який відклав сповіщення, ризикує лише своїм спокоєм. Учитель,
    // який відклав, — не дізнається, що дитина не прийде. А відкласти легко:
    // після переїзду на новий домен дозвіл треба давати заново, і банер
    // зʼявляється в усіх одразу, у найневдаліший момент.
    const staff = isTeacherRole(currentUserData?.role)
      || ['director','administrator','kitchen','kitchen_admin'].includes(currentUserData?.role) || isCustomRole(currentUserData?.role);
    if(Date.now() - snoozed < (staff ? 24*3600*1000 : 7*24*3600*1000)) return;
    box.style.display = 'block';
    box.className = 'push-invite';
    box.innerHTML = st === 'denied'
      ? `<span>🔕 Сповіщення заблоковані у браузері. Дозвольте їх у налаштуваннях сайту, щоб не пропустити повідомлення від школи.</span>
         <button type="button" class="pi-x" onclick="dismissPushInvite('${containerId}')">Зрозуміло</button>`
      : `<span>${containerId === 'k-push-invite'
          ? '🔔 Увімкніть сповіщення на цьому телефоні — о 09:00 прийде підсумок замовлення, а далі — хто не прийшов без попередження.'
          : '🔔 Увімкніть сповіщення — і не пропустите повідомлення вчителя, оголошення та зміни в меню.'}</span>
         <button type="button" class="pi-go" onclick="enablePush().then(()=>renderPushInvite('${containerId}'))">Увімкнути</button>
         <button type="button" class="pi-x" onclick="dismissPushInvite('${containerId}')">Пізніше</button>`;
  }catch(e){ /* не критично */ }
}
window.renderPushInvite = renderPushInvite;
window.dismissPushInvite = function(containerId){
  try{ localStorage.setItem(PUSH_NAG_KEY, String(Date.now())); }catch(e){}
  const b = document.getElementById(containerId);
  if(b) b.style.display = 'none';
};


// ══════════ ДІАГНОСТИКА СПОВІЩЕНЬ ══════════
// Проходить ланцюжок по кроках і каже, де саме обрив. Раніше така
// перевірка була лише в кабінеті кухні — а не працювало здебільшого
// в батьків, які до неї не мають доступу.
window.checkPush = async function(){
  const out = [];
  const line = (ok, txt) => out.push(`${ok ? '✅' : '❌'} ${txt}`);

  line(pushConfigured, pushConfigured
    ? 'Ключ VAPID вставлено в код'
    : 'У common.js досі заглушка замість ключа VAPID');

  const sup = await pushSupported();
  line(sup, sup ? 'Браузер підтримує сповіщення'
                : (isIOS() && !isStandalone()
                   ? 'iPhone: спочатку додайте портал на початковий екран'
                   : 'Браузер не підтримує web push'));

  const perm = (typeof Notification !== 'undefined') ? Notification.permission : 'unsupported';
  line(perm === 'granted', perm === 'granted' ? 'Дозвіл на сповіщення надано'
      : perm === 'denied' ? 'Дозвіл заблоковано — зніміть блокування в налаштуваннях сайту'
      : 'Дозвіл ще не запитували — натисніть «Увімкнути»');

  let hasToken = false;
  try{
    const uid = auth.currentUser?.uid;
    if(uid){ const sn = await get(child(ref(db), `push_tokens/${uid}`)); hasToken = sn.exists(); }
  }catch(e){}
  line(hasToken, hasToken ? 'Пристрій підписано, токен збережено'
                          : 'Токена немає — підписка не відбулася');

  let server = '—';
  try{
    const r = await fetch('/.netlify/functions/notify', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ type:'menu', probe:true, idToken: await authIdToken() })
    });
    const d = await r.json();
    if(!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    server = `підписників усього: ${d.eligible ?? '?'} (проєкт ${d.project || '?'})`;
    line(true, 'Сервер сповіщень відповідає · ' + server);
  }catch(e){
    line(false, 'Сервер сповіщень: ' + (e.message || 'немає відповіді'));
  }
  alert('Стан сповіщень\n\n' + out.join('\n'));
};

export async function renderPushButton(){
  const box=document.getElementById('push-toggle');
  if(!box)return;
  const st=await pushState();
  const map={
    unsupported:['','',''],
    denied:['🔕 Сповіщення заблоковані','', 'Дозвольте сповіщення для цього сайту в налаштуваннях браузера'],
    on:['🔔 Сповіщення увімкнено','disablePush()','Вимкнути'],
    off:['🔕 Сповіщення вимкнено','enablePush()','Увімкнути']
  };
  if(st==='unsupported'){
    // На iPhone сповіщення з'являються лише після встановлення на екран
    // «Домів». Мовчки ховати кнопку не можна — людина не зрозуміє, чому в
    // неї немає того, що є в інших.
    if(isIOS()&&!isStandalone()){
      box.style.display='block';
      box.innerHTML=`<div class="push-row"><span class="push-label">🔔 Сповіщення</span></div>
        <p class="push-hint">Щоб отримувати сповіщення на iPhone, спочатку встановіть застосунок (інструкція вище).</p>`;
      return;
    }
    box.style.display='none';return;
  }
  const [label,action,btn]=map[st];
  box.style.display='block';
  box.innerHTML=`<div class="push-row">
    <span class="push-label">${label}</span>
    ${action?`<button type="button" class="push-btn" onclick="${action}">${btn}</button>`
             :`<span class="push-hint">${btn}</span>`}
  </div>`;
}
window.renderPushButton=renderPushButton;
// Надіслати сповіщення про подію. Свідомо «тихий» виклик: якщо сповіщення
// не налаштовані або впали — основна дія (оцінка, відмітка) вже збережена
// і не має зриватися через це.
// idToken для серверних функцій (notify, ai-assist): Origin підробляється,
// тож сервер питає Google, хто саме надсилає (netlify/functions/lib/auth.js).
// getIdToken сам оновлює прострочений токен. Порожній рядок — сервер
// відповість «оновіть сторінку й увійдіть знову».
export async function authIdToken(){
  try{ return (await auth.currentUser?.getIdToken()) || ''; }catch(e){ return ''; }
}
window.authIdToken=authIdToken;
export function notifyEvent(type,payload){
  // VAPID потрібен отримувачу для підписки, а не відправнику події.
  return authIdToken().then(idToken=>fetch('/.netlify/functions/notify',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({type,...payload,idToken})
  })).then(async r=>{
    let d={}; try{ d=await r.json(); }catch(e){}
    if(!r.ok) return {ok:false,error:d.error||`HTTP ${r.status}`};
    // Мертві підписки (старий телефон, почищений браузер) сервер прибирає
    // сам і помилкою не вважає — firstError тоді порожній. Раніше будь-який
    // такий пристрій робив відправку «невдалою», хоча живим пристроям
    // сповіщення дійшло.
    const partial = typeof d.total==='number' && (d.sent||0)<d.total && !!d.firstError;
    return {ok:!partial,sent:d.sent||0,total:d.total,note:d.note||'',deferred:!!d.deferred,error:partial?(d.firstError||'Частину сповіщень не доставлено'):''};
  }).catch(e=>({ok:false,error:e.message||'Немає звʼязку з сервером'}));
}
// Попередження на екрані замість мовчазної тиші, коли push не налаштований
export function renderPushWarning(containerId){
  const box=document.getElementById(containerId);
  if(!box)return;
  if(pushConfigured){box.style.display='none';return;}
  box.style.display='block';
  box.className='push-warn';
  box.textContent='⚠️ Сповіщення поки не працюють: адміністратор ще не додав ключ Firebase. Меню збережеться, але батьки повідомлення не отримають.';
}
window.renderPushWarning=renderPushWarning;
window.notifyEvent=notifyEvent;
// ЗАПРОШЕННЯ БАТЬКІВ (17.12.2026). Після привʼязки пошти до дитини сервер
// надсилає лист: тим, хто ще не входив, — «Задати пароль», тим, хто вже
// користується порталом, — «додано дитину» (netlify/functions/parent-invite.js).
// Повертає рядок для повідомлення школі. Ніколи не кидає: привʼязка вже
// збережена, і невдалий лист не робить її невдалою.
export async function inviteParent(email){
  try{
    const idToken=await authIdToken();
    const r=await fetch('/.netlify/functions/parent-invite',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({email,idToken})});
    let d={}; try{ d=await r.json(); }catch(e){}
    if(r.ok&&d.sent) return d.kind==='notice'
      ? '📧 Батьки вже користуються порталом — їм надіслано лист, що додано дитину.'
      : '📧 Батькам надіслано лист-запрошення: за посиланням вони задають пароль і входять.';
    if(r.ok&&d.code==='recent') return '📧 Лист на цю адресу вже надсилали кілька хвилин тому — повторно не шлемо.';
    if(r.ok&&d.kind==='notice') return 'ℹ️ Батьки вже користуються порталом — дитину побачать при наступному вході.';
    return '⚠️ Лист батькам не надіслано. Вони можуть увійти самі: push.school → «Перший вхід? Встановити пароль».';
  }catch(e){
    return '⚠️ Лист батькам не надіслано. Вони можуть увійти самі: push.school → «Перший вхід? Встановити пароль».';
  }
}
window.inviteParent=inviteParent;

// ══════════ СПІЛЬНА СІТКА ПІД УСІ ЗАПИСИ В БАЗУ ══════════
//
// НАВІЩО. У порталі десятки місць виду `set(ref(db,...), value)` без
// жодного .catch(). Поки база все дозволяє, це непомітно. Але варто їй
// відмовити — і обіцянка просто відхиляється в порожнечу: людина
// натиснула, нічого не сталося, і жодного натяку чому. Найгірший різновид
// поломки: портал виглядає справним.
//
// Обійти всі місця по одному — робота на день і шанс щось пропустити.
// Тому ловимо на рівні сторінки: браузер повідомляє про КОЖНУ відхилену
// обіцянку, яку ніхто не обробив. Це не замінює нормальної обробки там,
// де вона потрібна, але прибирає саме мовчання.
//
// ЩО НЕ ЛОВИМО. Скасовані запити й помилки мережі при вимкненому
// інтернеті — про них портал і так каже своїми засобами, а зайвий тост
// під час поганого зв'язку тільки дратуватиме.
window.addEventListener('unhandledrejection', (ev) => {
  const err = ev && ev.reason;
  const msg = String((err && (err.message || err.code)) || err || '');
  if(!msg) return;
  if(/aborted|cancell?ed|network error|failed to fetch/i.test(msg)) return;

  if(/permission[_ ]denied/i.test(msg)){
    showToast('⛔ Немає прав на цю дію. Зверніться до директора.');
    console.error('[Push School] Відмова прав:', err);
    return;
  }
  // Решта — показуємо коротко, щоб було з чим прийти по допомогу.
  if(/firebase|database|\bset\b|\bupdate\b/i.test(msg)){
    showToast('❌ Не збережено: ' + msg.slice(0, 90));
    console.error('[Push School] Необроблена помилка запису:', err);
  }
});
// Сповіщення, коли портал відкритий: системне вікно браузер не показує,
// тому показуємо власний тост — інакше подія просто зникне непоміченою.
(async()=>{
  if(!await pushSupported())return;
  try{
    onMessage(getMessaging(app),(payload)=>{
      const d=payload.data||{};
      // Та сама підказка, що й у самому сповіщенні: ?open=grades у d.url.
      const qs=String(d.url||'').split('?')[1]||'';
      const want=tabFromUrl(qs);
      const screen=screenIdForRole(currentUserData&&currentUserData.role);
      showToast(`${d.title||'Сповіщення'}: ${d.body||''}`,
        (want&&screen)?()=>{ applyNotificationContext(qs); openTabByKey(screen,want); }:null);
      // ПОРТАЛ ВІДКРИТИЙ, АЛЕ ЛЮДИНА НЕ НА НЬОМУ.
      //
      // Коли вкладка порталу вважається «видимою», Firebase віддає
      // сповіщення сюди, а не service worker'у — і системного сповіщення
      // немає зовсім, лише тост на 9 секунд усередині сторінки. А «видимою»
      // вкладка буває й тоді, коли вікно браузера просто сховане за іншими
      // програмами чи портал «згорнутий» не до кінця. Учитель у цей час
      // працює в іншому вікні й нічого не бачить.
      //
      // Тому, якщо сторінка не у фокусі, показуємо ще й звичайне системне
      // сповіщення — те саме, що показав би service worker. Натискання на
      // нього обробляє firebase-messaging-sw.js (перехід до потрібного блоку).
      try{
        const away = document.visibilityState !== 'visible'
          || (typeof document.hasFocus === 'function' && !document.hasFocus());
        if(away && typeof Notification !== 'undefined' && Notification.permission === 'granted'){
          (async()=>{
            const reg = swRegistration || await navigator.serviceWorker.ready;
            await reg.showNotification(d.title || 'Push School', {
              body: d.body || '', icon: 'icon-192.png', badge: 'icon-192.png',
              tag: d.tag || 'push-school', renotify: true, data: { url: d.url || '/cabinet' }, lang: 'uk'
            });
          })().catch(e => console.warn('Системне сповіщення не показано:', e.message));
        }
      }catch(e){ /* лишається тост */ }
    });
  }catch(e){/* messaging недоступний — не критично */}
})();

// ── Дрібниці оформлення чату ──
// Ініціали й колір аватара рахуємо з імені: однакова людина завжди
// того самого кольору, і список читається швидше за текст.
export function initials(name){
  const p = String(name||'').trim().split(/\s+/);
  return ((p[0]||'')[0] || '?').toUpperCase() + ((p[1]||'')[0] || '').toUpperCase();
}
// КОЛЬОРИ АВАТАРІВ.
//
// Вони розрізняють ЛЮДЕЙ, а не стани, тому набір має бути помітно
// різним — одним відтінком бірюзи вісім співрозмовників не розвести.
// Але попередній набір був просто райдугою (фіолетовий, помаранчевий,
// оливковий), і саме такі плями й просила прибрати школа.
//
// Тут вісім кольорів, зібраних із фірмової гами та статусних: усі
// достатньо різні на вигляд і всі дають із білим текстом щонайменше
// 4.5:1, бо на аватарі стоять ініціали.
const AV_COLORS = ['#01579B','#00697C','#C2185B','#1E7E4A','#075B65','#9A5B00','#46585E','#0277BD'];
export function avatarColor(name){
  let h = 0; const s = String(name||'');
  for(let i=0;i<s.length;i++) h = (h*31 + s.charCodeAt(i)) >>> 0;
  return AV_COLORS[h % AV_COLORS.length];
}
export function chatTime(ts){
  if(!ts) return '';
  const d = new Date(ts), now = new Date();
  if(d.toDateString() === now.toDateString())
    return d.toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit'});
  const y = new Date(now); y.setDate(y.getDate()-1);
  if(d.toDateString() === y.toDateString()) return 'вчора';
  return d.toLocaleDateString('uk-UA',{day:'numeric',month:'short'});
}
export function chatDayLabel(ts){
  const d = new Date(ts), now = new Date();
  if(d.toDateString() === now.toDateString()) return 'Сьогодні';
  const y = new Date(now); y.setDate(y.getDate()-1);
  if(d.toDateString() === y.toDateString()) return 'Вчора';
  return d.toLocaleDateString('uk-UA',{day:'numeric',month:'long',year:
    d.getFullYear()===now.getFullYear()?undefined:'numeric'});
}
// ══════════ БАТЬКИ КЛАСУ: спільний список + редактор ══════════
// Один код для кабінету вчителя і директора — інакше довелося б підтримувати
// дві копії. Дані лежать «навпаки» (ключ — пошта батьків), тому для показу
// перевертаємо: дитина → її батьки.
const PARENT_ROLE_LABELS={mother:'👩 Мати',father:'👨 Батько',guardian:'🛡️ Опікун'};
export async function renderParentsBlock(containerId,cls){
  const box=document.getElementById(containerId);
  if(!box)return;
  if(!cls){box.innerHTML='<p class="empty-msg">Оберіть клас.</p>';return;}
  box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
  try{
    // users і student_links читає лише директор: там персональні дані всіх
    // людей школи. Вони потрібні тільки для позначки «батьки вже заходили».
    // Раніше всі п'ять читань стояли в одному Promise.all, тож відмова в
    // правах валила весь блок — учитель бачив «Permission denied» замість
    // списку батьків свого класу, який йому цілком доступний.
    // parent_links беремо з кешу: це контакти всіх батьків школи, і в
    // межах одного відкриття кабінету вони не міняються.
    const [stSnap,plVal,cardSnap]=await Promise.all([
      get(child(ref(db),`students_list/${cls}`)),
      getParentLinks(),
      // Картки читають лише класний керівник і адміністрація. Іншим —
      // список без позначок, а не помилка на весь блок.
      get(child(ref(db),`student_cards/${cls}`)).catch(()=>null)
    ]);
    let usersSnap=null, slSnap=null, loginInfoDenied=false;
    try{
      [usersSnap,slSnap]=await Promise.all([getUsersSnap(), get(child(ref(db),'student_links'))]);
    }catch(e){ loginInfoDenied=true; }
    const cards=cardSnap&&cardSnap.exists()?cardSnap.val():{};
    const students=stSnap.exists()?Object.values(stSnap.val()).sort((a,b)=>String(a).localeCompare(String(b),'uk')):[];
    if(students.length===0){box.innerHTML='<p class="empty-msg">У цьому класі ще немає учнів.</p>';return;}
    const loggedIn=new Set();
    if(usersSnap&&usersSnap.exists()){
      const u=usersSnap.val();
      for(const uid in u)if(u[uid].email&&u[uid].role==='parent')loggedIn.add(u[uid].email.toLowerCase());
    }
    const byChild={};
    if(plVal && Object.keys(plVal).length){
      const pl=plVal;
      for(const safeEmail in pl){
        const rec=pl[safeEmail];
        const email=safeEmail.replace(/_/g,'.');
        const profile=getParentProfile(rec);
        normalizeChildren(rec).forEach(k=>{
          if(k.class!==cls)return;
          (byChild[k.studentName]=byChild[k.studentName]||[]).push({safeEmail,email,profile,role:k.role||'guardian'});
        });
      }
    }
    const orphans=students.filter(s=>!byChild[s]||byChild[s].length===0);
    let html=orphans.length
      ? `<div class="bell-missing">⚠️ Без прив'язаних батьків: ${escHtml(orphans.join(', '))}</div>`
      : `<div class="po-ok">✓ У всіх учнів є прив'язані контакти</div>`;
    if(loginInfoDenied) html += '<p class="empty-msg" style="text-align:left;font-size:.75rem;">'
      + 'Позначка «вже заходив у портал» доступна лише директору — тут вона не показується.</p>';
    // Ключі учнів потрібні, щоб можна було перейменувати/прибрати учня
    // прямо звідси — окремий «список учнів» більше не потрібен.
    const keyByName={};
    if(stSnap.exists()){const d=stSnap.val();for(const k in d)keyByName[d[k]]=k;}
    // Власний вхід учня: student_links ключується його поштою, тож
    // перевертаємо в «ім'я → email», щоб показати, у кого вхід є, а в кого ні
    const loginByStudent={};
    if(slSnap&&slSnap.exists()){
      const sl=slSnap.val();
      for(const se in sl){
        const v=sl[se];
        if(v&&v.class===cls&&v.studentName)loginByStudent[v.studentName]=se.replace(/_/g,'.');
      }
    }
    students.forEach(st=>{
      const list=byChild[st]||[];
      const sk=keyByName[st]||'';
      html+=`<div class="po-row" id="ds-row-${escHtml(sk)}">
        <div class="po-child">
          <span class="po-child-name">${escHtml(st)}</span>
          <span class="po-login ${loginByStudent[st]?'':'none'}">🔑 ${loginByStudent[st]?escHtml(loginByStudent[st]):'входу немає'}</span>
          ${(cards[sk]&&cards[sk].allergies)
            // Позначка про алергію видна всім, хто бачить список: на уроці це
            // питання безпеки. Самі медичні деталі — лише в картці, під правами.
            ? `<span class="po-allergy" data-tip="${escHtml(cards[sk].allergies)}">⚠️ Алергія</span>`:''}
          <span class="po-child-acts">
            <button class="po-edit" aria-label="Картка учня" data-tip="Картка учня" onclick="openStudentCard('${escJs(cls)}','${escJs(sk)}','${escJs(st)}')">📋</button>
            <button class="po-edit" aria-label="Табель PDF" data-tip="Табель (PDF)" onclick="downloadReportCard('${escJs(cls)}','${escJs(st)}')">📄</button>
            <button class="po-edit" aria-label="Змінити ПІБ учня" data-tip="Змінити ПІБ учня" onclick="editStudentName('${escJs(cls)}','${escJs(sk)}','${escJs(st)}')">✏️</button>
            <button class="po-edit" aria-label="Вхід учня електронною поштою" data-tip="Вхід учня (email)" onclick="openStudentLogin('${escJs(cls)}','${escJs(st)}','${escJs(loginByStudent[st]||'')}')">🔑</button>
            <button class="po-edit po-del" aria-label="Прибрати учня зі списку" data-tip="Прибрати зі списку" onclick="removeStudent('${escJs(cls)}','${escJs(sk)}','${escJs(st)}')">🗑</button>
          </span>
        </div>
        <div class="po-parents">`;
      if(list.length===0)html+=`<span class="po-none">контактів немає</span>`;
      else list.forEach(p=>{
        const tg=telegramHandle(p.profile.telegram);
        const nm=parentFullName(p.profile,p.email);
        html+=`<div class="po-parent">
          <div class="po-line">
            <span class="po-role">${escHtml(PARENT_ROLE_LABELS[p.role]||p.role)}</span>
            <b class="po-name">${escHtml(nm)}</b>
            ${!loggedIn.has(p.email.toLowerCase())?'<span class="po-new">ще не входив</span>':''}
            <button class="po-edit" aria-label="Редагувати контакти" onclick="openParentEditor('${escJs(p.safeEmail)}')" data-tip="Редагувати контакти">✏️</button>
          </div>
          <div class="po-contacts">
            <span class="po-email">${escHtml(p.email)}</span>
            ${p.profile.phonePL?`<a href="${telHref(p.profile.phonePL)}">🇵🇱 ${escHtml(p.profile.phonePL)}</a>`:''}
            ${p.profile.phoneUA?`<a href="${telHref(p.profile.phoneUA)}">🇺🇦 ${escHtml(p.profile.phoneUA)}</a>`:''}
            ${tg?`<a href="${escHtml(tg.url)}" target="_blank" rel="noopener noreferrer">✈️ ${escHtml(tg.handle)}</a>`:''}
            ${p.profile.address?`<span class="po-addr">🏠 ${escHtml(p.profile.address)}</span>`:''}
          </div>
        </div>`;
      });
      html+=`</div></div>`;
    });
    box.innerHTML=html;
  }catch(e){box.innerHTML=`<p style="color:red;font-size:.8rem;">Помилка: ${escHtml(e.message)}</p>`;}
}
// Inline-атрибути в HTML (ontoggle/onclick) бачать лише глобальні функції,
// а не експорти модуля — тому дублюємо у window.
window.renderParentsBlock=renderParentsBlock;
window.getActiveClass=getActiveClass;
// Список показується у двох кабінетах під різними id — оновлюємо той,
// що зараз на екрані, щоб функції редагування не знали про це нічого.
export function refreshRoster(cls){
  for(const id of ['t-parents-list','po-list']){
    const el=document.getElementById(id);
    if(el&&el.offsetParent!==null){renderParentsBlock(id,cls);return;}
  }
}
window.refreshRoster=refreshRoster;
// ══════════════════════════════════════════════════════════════════
//  КАРТКА УЧНЯ
// ══════════════════════════════════════════════════════════════════
// Раніше учень у системі був лише рядком з іменем — не було куди покласти
// ні договір, ні дату народження, ні алергії.
//
// Ключ — pushKey зі students_list, а НЕ ім'я: тоді перейменування учня
// не рве картку (на відміну від оцінок, які історично ключуються ім'ям).
//
// ЗАХИСТ ДАНИХ: медичні відомості за GDPR — особлива категорія. Тому
// редагувати картку можуть лише директор, адміністратор і класний керівник
// цього класу. Решта вчителів бачить у списку тільки позначку про алергію —
// це потрібно для безпеки на уроці, але без доступу до PESEL, адреси й договору.
export const CARD_GROUPS=[
  {title:'Загальні дані',fields:[
    {k:'birthDate',label:'Дата народження',type:'date'},
    {k:'pesel',label:'PESEL',ph:'11 цифр'},
    {k:'address',label:'Адреса проживання',ph:'вул., буд., місто'}
  ]},
  {title:'Договір',fields:[
    {k:'contractNo',label:'Номер договору',ph:'напр. 2026/114'},
    {k:'enrolledAt',label:'Дата зарахування',type:'date'}
  ]},
  {title:'Медичні відомості',danger:true,fields:[
    {k:'allergies',label:'Алергії',ph:'напр. горіхи — анафілаксія',area:true},
    {k:'conditions',label:'Хронічні захворювання',area:true},
    {k:'meds',label:'Ліки, які приймає',area:true}
  ]},
  {title:'Безпека',fields:[
    {k:'pickup',label:'Хто має право забирати дитину',
     ph:'Іваненко Оксана (мати) +48 600 000 000\nІваненко Сергій (батько) +48 601 000 000',area:true},
    {k:'pickupBan',label:'Кому забирати ЗАБОРОНЕНО',ph:'якщо є судові обмеження',area:true},
    {k:'emergency',label:'Екстрений контакт',ph:"ім'я, ким доводиться, телефон",area:true}
  ]},
  {title:'Інше',fields:[{k:'notes',label:'Примітки',area:true}]}
];
// Поля, які веде ШКОЛА і батьки не редагують: номер договору й дата
// зарахування — адміністративні. Заборона забирати дитину — навмисно теж:
// це поле про судові обмеження, і саме його зацікавлена сторона могла б
// «підправити». Решту (медичне, контакти, адресу) батьки ведуть самі —
// вони знають це краще за школу, та й дані будуть свіжіші.
const SCHOOL_ONLY_FIELDS=['contractNo','enrolledAt','pickupBan'];
export function canEditCard(cls){
  const r=currentUserData?.role;
  if(r==='director'||r==='administrator')return true;
  if(r==='parent')return true; // з обмеженням по полях, див. SCHOOL_ONLY_FIELDS
  // Класний керівник саме цього класу
  return !!(classTeacherCache[cls]&&currentUserData?.email&&
            classTeacherCache[cls].toLowerCase()===currentUserData.email.toLowerCase());
}
const isFieldLocked=(k)=>currentUserData?.role==='parent'&&SCHOOL_ONLY_FIELDS.includes(k);
let classTeacherCache={};
async function loadClassTeacherCache(){
  const s=await get(child(ref(db),'class_teachers'));
  classTeacherCache={};
  if(s.exists()){const d=s.val();for(const c in d)if(d[c]?.teacherEmail)classTeacherCache[c]=d[c].teacherEmail;}
}
// ── «🗂 КАРТКИ УЧНІВ» ДЛЯ КЛАСНОГО КЕРІВНИКА ──
// Окреме місце в «Швидких діях»: увесь клас списком, біля кожного — що
// важливо з картки одразу (алергія, заборона забирати) і скільки полів
// заповнено. Натиснув — відкрилася картка (openStudentCard).
const CARD_KEYS = CARD_GROUPS.flatMap(g => g.fields.map(f => f.k));
export function cardSummary(c){
  const v = k => String((c && c[k]) || '').trim();
  const none = s => !s || /^(немає|нема|ні|-|—|no|brak)$/i.test(s);
  return { filled: CARD_KEYS.filter(k => v(k)).length, total: CARD_KEYS.length,
           allergy: !none(v('allergies')), ban: !none(v('pickupBan')), medical: !none(v('conditions')) || !none(v('meds')) };
}
export async function isHeadOf(cls){
  const r = currentUserData?.role;
  if(r === 'director' || r === 'administrator' || isMasterTeacher(r)) return true;
  await loadClassTeacherCache().catch(() => {});
  return !!(cls && classTeacherCache[cls] && currentUserData?.email && classTeacherCache[cls].toLowerCase() === currentUserData.email.toLowerCase());
}
window.refreshClassCardsBtn = async function(cls){
  const head = await isHeadOf(cls);
  // Кнопки карток і статистики тепер у блоці «🎓 Мій клас» — показуємо/
  // ховаємо блок цілком (разом із батьками класу й доступом учнів)
  const block = document.getElementById('t-head-block');
  if(block) block.hidden = !head;
  const lbl = document.getElementById('t-head-cls');
  if(lbl) lbl.textContent = cls ? `· ${String(cls).replace('class_', '')} клас` : '';
};
window.openClassCards = async function(){
  const cls = getActiveClass();
  const box = document.getElementById('ccards-list');
  document.getElementById('ccards-class').textContent = cls ? `· ${String(cls).replace('class_', '')} клас` : '';
  document.getElementById('class-cards-modal').style.display = 'flex';
  box.innerHTML = '<p class="empty-msg is-loading">Завантаження...</p>';
  try{
    const [stSnap, cardSnap] = await Promise.all([get(child(ref(db), `students_list/${cls}`)), get(child(ref(db), `student_cards/${cls}`))]);
    const list = stSnap.exists() ? Object.entries(stSnap.val()).map(([k, n]) => ({ k, n: String(n) })).sort((a, b) => a.n.localeCompare(b.n, 'uk')) : [];
    const cards = cardSnap.exists() ? cardSnap.val() : {};
    if(!list.length){ box.innerHTML = '<p class="empty-msg">У класі немає учнів.</p>'; return; }
    box.innerHTML = list.map(s => {
      const c = cardSummary(cards[s.k]);
      return `<button type="button" class="cc-row" onclick="openStudentCard('${escJs(cls)}','${escJs(s.k)}','${escJs(s.n)}')">
        <span class="cc-name">${escHtml(s.n)}</span>
        ${c.ban ? '<span class="cc-chip bad">🚫 заборона забирати</span>' : ''}
        ${c.allergy ? '<span class="cc-chip bad">⚠️ алергія</span>' : ''}
        ${c.medical ? '<span class="cc-chip warn">💊 медичне</span>' : ''}
        <span class="cc-chip ${c.filled === 0 ? 'warn' : c.filled === c.total ? 'ok' : ''}">${c.filled ? `${c.filled}/${c.total}` : 'порожня'}</span>
      </button>`;
    }).join('');
  }catch(e){
    box.innerHTML = /permission/i.test(e.message || '')
      ? '<p class="empty-msg">Картки цього класу бачить лише його класний керівник і адміністрація.</p>'
      : `<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити: ${escHtml(e.message)}</p>`;
  }
};

let cardTarget={cls:'',key:'',name:''};
window.openStudentCard=async function(cls,key,name){
  try{
  cardTarget={cls,key,name};
  await loadClassTeacherCache();
  const editable=canEditCard(cls);
  document.getElementById('sc-student').textContent=name;
  document.getElementById('sc-save').style.display=editable?'block':'none';
  document.getElementById('sc-readonly').style.display=editable?'none':'block';
  const box=document.getElementById('sc-fields');
  box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
  document.getElementById('student-card-modal').style.display='flex';
  const snap=await get(child(ref(db),`student_cards/${cls}/${key}`));
  const c=snap.exists()?snap.val():{};
  box.innerHTML=CARD_GROUPS.map(g=>`
    <div class="sc-group${g.danger?' danger':''}">
      <b>${escHtml(g.title)}</b>
      ${g.fields.map(f=>{
        const ro=!editable||isFieldLocked(f.k);
        const hint=isFieldLocked(f.k)?' <span class="sc-lock">веде школа</span>':'';
        return `
        <label for="sc-${f.k}">${escHtml(f.label)}${hint}</label>
        ${f.area
          ? `<textarea id="sc-${f.k}" rows="2" placeholder="${escHtml(f.ph||'')}" ${ro?'readonly':''}>${escHtml(c[f.k]||'')}</textarea>`
          : `<input type="${f.type||'text'}" id="sc-${f.k}" value="${escHtml(c[f.k]||'')}" placeholder="${escHtml(f.ph||'')}" ${ro?'readonly':''}>`}`;
      }).join('')}
    </div>`).join('');
  }catch(err){
    // Читання не вдалося. Без цього блоку на екрані назавжди лишався б
    // напис-заглушка, і людина не знала б, зламалося чи просто повільно.
    console.error("common.js → sc-fields", err);
    const _b=document.getElementById("sc-fields");
    if(_b)_b.innerHTML=/permission/i.test((err&&err.message)||'')
      ? '<p class="empty-msg">Картку учня бачать лише класний керівник цього класу й адміністрація.</p>'
      : '<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити: '+escHtml((err&&err.message)||'невідома помилка')+'</p>';
  }
};
window.closeStudentCard=function(){document.getElementById('student-card-modal').style.display='none';};
// Батьки відкривають картку своєї активної дитини зі свого кабінету.
// Ключ у students_list доводиться шукати за ім'ям — картка ключується
// саме ним, щоб переживати перейменування.
window.openMyChildCard=async function(){
  const cls=currentUserData?.class, name=currentUserData?.studentName;
  if(!cls||!name)return showToast('⚠️ Дитина не визначена');
  // Картку відкривають із вікна профілю. Закриваємо його, інакше воно
  // лишається поверх: у DOM профіль іде пізніше, а z-index у модалок однаковий.
  window.closeProfileModal();
  const snap=await get(child(ref(db),`students_list/${cls}`));
  let key='';
  if(snap.exists()){const d=snap.val();for(const k in d)if(d[k]===name){key=k;break;}}
  if(!key)return showToast('⚠️ Дитину не знайдено у списку класу');
  window.openStudentCard(cls,key,name);
};
// Пароль дитини змінити напряму не можна — надсилаємо лист на її пошту.
// Блок «Вхід дитини» переїхав у parent-student.js: там і показ, і
// зміна пароля, і вимкнення доступу — через серверну функцію.
window.saveStudentCard=async function(){
  const {cls,key,name}=cardTarget;
  if(!canEditCard(cls))return alert('У вас немає прав редагувати картку.');
  const btn=document.getElementById('sc-save');
  btn.disabled=true;btn.textContent='⏳ Збереження...';
  try{
    // readonly у формі — лише підказка для ока. Тому поля, які веде школа,
    // беремо з бази, а не з форми: інакше збереження від батьків їх затерло б.
    const prevSnap=await get(child(ref(db),`student_cards/${cls}/${key}`));
    const prev=prevSnap.exists()?prevSnap.val():{};
    const data={};
    CARD_GROUPS.forEach(g=>g.fields.forEach(f=>{
      if(isFieldLocked(f.k)){data[f.k]=prev[f.k]||'';return;}
      const el=document.getElementById('sc-'+f.k);
      if(el)data[f.k]=el.value.trim();
    }));
    // Картка і день народження — одним атомарним записом, щоб вузол дат
    // не розійшовся з карткою.
    const upd = {};
    upd[`student_cards/${cls}/${key}`] = {...data,updatedAt:Date.now()};
    const bd = String(data.birthDate||'');
    upd[`student_birthdays/${cls}/${key}`] = bd.length>=10 ? bd.slice(5) : null;
    await update(ref(db), upd);
    // У журнал пишемо сам факт правки, БЕЗ вмісту: там медичні дані
    logAction('card_edit',{cls,target:name});
    showToast('✅ Картку збережено');
    window.closeStudentCard();
    refreshRoster(cls);
  }catch(e){alert('Помилка: '+e.message);}
  finally{btn.disabled=false;btn.textContent='💾 Зберегти';}
};
// ══════════════════════════════════════════════════════════════════
//  ДНІ НАРОДЖЕННЯ НА ТИЖНІ
// ══════════════════════════════════════════════════════════════════
// Беремо з карток учнів (birthDate). Свідомо показуємо лише день і місяць,
// без року: однокласникам і чужим батькам вік дитини знати не потрібно.
const MONTHS_UA=['січня','лютого','березня','квітня','травня','червня',
                 'липня','серпня','вересня','жовтня','листопада','грудня'];
// ЧОМУ ОКРЕМИЙ ВУЗОЛ ПІД ДАТИ. Дні народження — це дата всіх однокласників,
// а лежать вони в картці разом з медичними даними, PESEL і телефонами.
// Відкрити картки класу батькам не можна, тож поруч тримаємо вузол
// student_birthdays/{клас}/{учень} = "MM-DD" — тільки день і місяць, без
// року й без будь-чого іншого. Пише його школа разом із карткою.
// ── Вікно «найближчі N днів» ────────────────────────────────────
//
// ЧОМУ НЕ КАЛЕНДАРНИЙ ТИЖДЕНЬ. Раніше список показував Пн–Нд того тижня,
// у який дивишся. Через це іменинник з понеділка зникав у неділю ввечері —
// рівно тоді, коли до дня народження лишався один день. А ще список
// залежав від обраної згори дати: гортаєш журнал на минулий місяць — і
// «дні народження цього тижня» теж їдуть у минуле.
//
// Тепер вікно рухоме: від сьогодні на місяць уперед. Дитина зʼявляється в
// списку заздалегідь і висить там до самого свята.
//
// ЧОМУ МІСЯЦЬ, А НЕ ТИЖДЕНЬ. Показ і нагадування — різні речі. Push за
// тиждень — це «пора щось робити»; список — це «що попереду», і за тиждень
// подарунок чи стінгазету вже не встигнути спланувати. Тому вікно показу
// ширше за вікно нагадування, і це навмисно.
//
// Рахуємо через справжні дати, а не порівнянням рядків «MM-DD»: інакше
// кінець грудня ніколи не побачив би початок січня.
export const BIRTHDAY_WINDOW_DAYS = 30;
export function upcomingWindow(todayStr,days){
  const p=String(todayStr||'').split('-');
  const base=new Date(+p[0],+p[1]-1,+p[2]);
  if(isNaN(base.getTime()))return[];
  const p2=n=>String(n).padStart(2,'0');
  const out=[];
  for(let i=0;i<=days;i++){
    const d=new Date(base.getFullYear(),base.getMonth(),base.getDate()+i);
    out.push({md:`${p2(d.getMonth()+1)}-${p2(d.getDate())}`,offset:i,
              leap:new Date(d.getFullYear(),1,29).getDate()===29});
  }
  return out;
}
// «29 лютого» у невисокосний рік: святкуємо 1 березня, щоб дитина не
// випадала зі списку раз на чотири роки.
function windowIndex(win,md){
  const i=win.findIndex(w=>w.md===md);
  if(i!==-1)return i;
  if(md!=='02-29')return -1;
  return win.findIndex(w=>w.md==='03-01'&&!w.leap);
}
// Українська відмінює «день» за останньою цифрою, крім другого десятка:
// 1 день · 2–4 дні · 5–20 днів · 21 день · 22–24 дні · 25–30 днів.
// Поки вікно було тижневим, вистачало двох форм. На місяці вилізло б
// «через 21 днів», тож рахуємо правило повністю.
export function daysWord(n){
  const last=n%10, two=n%100;
  if(two>=11&&two<=14)return'днів';
  if(last===1)return'день';
  if(last>=2&&last<=4)return'дні';
  return'днів';
}
export function birthdayWhen(offset){
  if(offset===0)return'сьогодні';
  if(offset===1)return'завтра';
  if(offset===2)return'післязавтра';
  return`через ${offset} ${daysWord(offset)}`;
}
export async function getUpcomingBirthdays(cls,todayStr,days){
  const [stSnap,bdSnap]=await Promise.all([
    get(child(ref(db),`students_list/${cls}`)),
    get(child(ref(db),`student_birthdays/${cls}`)).catch(()=>null)
  ]);
  if(!stSnap.exists()||!bdSnap||!bdSnap.exists())return[];
  const names=stSnap.val(), bdays=bdSnap.val();
  const win=upcomingWindow(todayStr,days==null?BIRTHDAY_WINDOW_DAYS:days);
  const out=[];
  for(const key in names){
    const md=bdays[key];                    // «MM-DD», без року
    if(!md||md.length!==5)continue;
    const i=windowIndex(win,md);
    if(i===-1)continue;
    const [m,d]=md.split('-');
    out.push({key,name:names[key],md,idx:i,
              label:`${parseInt(d)} ${MONTHS_UA[parseInt(m)-1]}`,
              when:birthdayWhen(i),today:i===0});
  }
  return out.sort((a,b)=>a.idx-b.idx);
}
// ЧОМУ БЛОК ЗГОРТАЄТЬСЯ. Він стоїть найпершим на вкладці «Сьогодні», а
// вікно — місяць. Якби всі іменинники показувалися одразу, зверху екрана
// щодня висіло б пів списку класу, здебільшого з датами «через 26 днів»,
// і найпотрібніше (відвідуваність, розклад) поїхало б униз.
//
// Тому розгорнуто лише найближчий тиждень — те, до чого готуватися вже.
// Коли попереду тиждень порожній, лишається один рядок про найближче свято,
// решта — під «ще N цього місяця».
const BD_NEAR_DAYS = 7;
export function birthdaysHtml(list,selfName){
  const row = (b,dim) => `<div class="bd-row${b.name===selfName?' me':''}`
    + `${b.today?' bd-today':''}${dim?' bd-dim':''}">`
    + `<span class="bd-name">${b.today?'🎉 ':''}${escHtml(b.name)}`
    + `${b.name===selfName?' — це ти!':''}</span>`
    + `<span class="bd-date">${escHtml(b.label)} `
    + `<i class="bd-when${b.idx<=BD_NEAR_DAYS?' soon':''}">${escHtml(b.when)}</i></span></div>`;

  const near = list.filter(b => b.idx <= BD_NEAR_DAYS);
  let rest = list.filter(b => b.idx > BD_NEAR_DAYS);
  let head;
  if(near.length){
    head = near.map(b => row(b,false)).join('');
  }else{
    // Найближче свято показуємо завжди — щоб блок не виглядав порожнім
    head = rest.length ? row(rest[0],true) : '';
    rest = rest.slice(1);
  }
  const more = rest.length
    ? `<details class="bd-more"><summary>ще ${rest.length} цього місяця</summary>`
      + rest.map(b => row(b,true)).join('') + '</details>'
    : '';
  return `<div class="bd-title">🎂 Дні народження</div>${head}${more}`;
}
// Один рендер для всіх кабінетів — вчителя, батьків та учня.
// Дата НЕ параметр: вікно завжди рахується від сьогодні. Раніше сюди
// приходила обрана згори дата, і список їздив разом із журналом.
export async function renderBirthdays(containerId,cls,selfName){
  const box=document.getElementById(containerId);
  if(!box)return;
  try{
    const list=await getUpcomingBirthdays(cls,localDateString,BIRTHDAY_WINDOW_DAYS);
    // Поруч може лежати блок порожнього стану — щоб на вкладці не висів
    // самотній заголовок без вмісту. Там, де його немає, нічого не робимо.
    const empty=document.getElementById(containerId+'-empty');
    if(list.length===0){
      box.style.display='none';
      if(empty) empty.style.display='block';
      return;
    }
    if(empty) empty.style.display='none';
    box.style.display='block';
    box.innerHTML=birthdaysHtml(list,selfName);
  }catch(e){
    box.style.display='none';
    const empty=document.getElementById(containerId+'-empty');
    if(empty) empty.style.display='block';
  }
}
window.renderBirthdays=renderBirthdays;

// ══════════════════════════════════════════════════════════════════
//  ЗНЯТИ ВІДМІТКУ «ВІДСУТНІЙ ВЕСЬ ДЕНЬ»
// ══════════════════════════════════════════════════════════════════
//
// Родина може скасувати лише СВОЄ повідомлення і лише того самого дня —
// вчорашній пропуск це вже факт відвідуваності. Але помилки трапляються й
// пізніше: батько відмітив не ту дитину, дитина все-таки прийшла, учитель
// поставив відсутність не тому. Тоді потрібен хтось із правом виправити
// заднім числом, і це класний керівник або директор.
//
// Знімаємо ТІЛЬКИ слот 'all'. Відмітки за окремими уроками лишаються за
// тим, хто веде урок: класний керівник не має мовчки стирати те, що
// поставив предметник на своєму занятті.
// Хто і коли поставив відмітку — одним рядком під нею.
//
// Це питання виникає першим, щойно хтось бачить у списку дитину, яка
// насправді в школі. Досі відповіді не було ніде, крім журналу дій, куди
// ще треба здогадатися зайти й знайти потрібний рядок серед півтори
// тисячі. У старих записів автора немає — тоді показуємо хоч роль.
export function attendanceAuthor(rec){
  if(!rec) return '';
  const who = rec.by || (rec.markedBy==='parent' ? 'батьки'
            : rec.markedBy==='student' ? 'учень'
            : rec.markedBy==='administrator' ? 'адміністрація'
            : rec.markedBy==='teacher' ? 'учитель' : '');
  const ts = Number(rec.ts) || 0;
  if(!ts) return who;
  const d = new Date(ts);
  const p2 = n => String(n).padStart(2,'0');
  return `${who}, ${p2(d.getDate())}.${p2(d.getMonth()+1)} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
window.attendanceAuthor = attendanceAuthor;

export function canClearDayAbsence(role){
  return ['class_teacher','director','administrator'].includes(role) || isMasterTeacher(role);
}
export async function clearDayAbsence(cls, sid, date, afterwards){
  if(!canClearDayAbsence(currentUserData?.role))
    return alert('Знімати відмітку за день може класний керівник або директор.');
  const who = stuName(cls, sid) || sid;
  // ХАРЧУВАННЯ НЕ ПОВЕРТАЄТЬСЯ САМЕ СОБОЮ.
  //
  // Зняли відмітку — у кабінеті обід знову є, бо все рахується від плану.
  // Але кухня свій підрахунок на цей день уже зробила, і порції немає.
  // Сказати про це треба ДО натискання, а не після: інакше людина
  // вирішить, що все владнала, і дитина прийде в школу без обіду.
  let rec = null;
  try{
    const snap = await get(child(ref(db), `attendance/${cls}/${date}/${sid}/all`));
    rec = snap.exists() ? snap.val() : null;
  }catch(e){ /* не читається — попередимо обережніше, без часу відмітки */ }
  const note = (window.absenceClearedMealNote && window.absenceClearedMealNote(date, rec && rec.ts)) || '';
  if(!confirm(`Зняти відмітку «відсутній весь день» — ${who}, ${String(date).split('-').reverse().join('.')}?`
      + (note ? `\n\n${note}` : '')))
    return;
  try{
    await remove(ref(db, `attendance/${cls}/${date}/${sid}/all`));
  }catch(e){
    return alert('Не вдалося зняти відмітку: ' + e.message);
  }
  logAction('attendance_clear', { cls, target: who, date, value: 'весь день' });
  if(note) alert('Відмітку знято.\n\n' + note);
  else showToast('✓ Відмітку знято — харчування на цей день повернуто');
  if(typeof afterwards === 'function') afterwards();
}
window.clearDayAbsence = clearDayAbsence;
window.canClearDayAbsence = canClearDayAbsence;

// ══════════════════════════════════════════════════════════════════
//  ТАБЕЛЬ УЧНЯ (PDF)
// ══════════════════════════════════════════════════════════════════
// Рендеримо HTML і знімаємо його через html2canvas, а не малюємо текст
// у jsPDF: вбудовані шрифти jsPDF не мають кирилиці, і текст вийшов би
// «кракозябрами». Так само вже зроблено в експорті журналу.
// ══ ДАНІ ОДНІЄЇ ДИТИНИ В «КЛАСНІЙ» ФОРМІ (09.10.2026) ══
// Родині вузли класу (grades, comments, semester_grades, …) закриті —
// читає вона лише дзеркала й листки своєї дитини. Табель, «мої дані» й
// підсумкові очікують форму вузла класу, тож тут дзеркало розкладається
// назад у неї — лише з однією дитиною. Персонал читає клас, як і раніше.
const snapOf = v => ({ exists: () => !!v && Object.keys(v).length > 0, val: () => v || {} });
// {семестр: {предмет: {ключ: {value}}}}
export async function semesterGradesOf(cls, sid, name){
  if(!isFamilyRole()){ const s = await get(child(ref(db), `semester_grades/${cls}`)); return s.exists() ? s.val() : {}; }
  const out = {};
  for(const k of [...new Set([sid, name].filter(Boolean))]){
    const s = await get(child(ref(db), `student_semester/${cls}/${k}`)).catch(() => null);
    if(!s || !s.exists()) continue;
    const v = s.val();
    for(const sem in v) for(const subj in (v[sem] || {})) ((out[sem] ||= {})[subj] ||= {})[k] = v[sem][subj];
  }
  return out;
}
window.semesterGradesOf = semesterGradesOf;
async function familyExportSnaps(cls, sid){
  const [gm, cm] = await Promise.all([
    get(child(ref(db), `student_grades/${cls}/${sid}`)).catch(() => null),
    get(child(ref(db), `student_comments/${cls}/${sid}`)).catch(() => null)]);
  const g = gm && gm.exists() ? gm.val() : {}, grades = {}, types = {}, dates = [];
  for(const m in g) for(const subj in (g[m] || {})) for(const d in (g[m][subj] || {})){
    const c = g[m][subj][d] || {}; if(c.v === undefined || c.v === '') continue;
    ((grades[m] ||= {})[subj] ||= {})[d] = { [sid]: c.v };
    ((types[m] ||= {})[subj] ||= {})[d] = { [sid]: c.t || '' };
    dates.push([subj, d]);
  }
  const c = cm && cm.exists() ? cm.val() : {}, comments = {};
  for(const d in c) for(const subj in (c[d] || {})) if(c[d][subj]?.t) ((comments[d] ||= {})[subj] ||= {})[sid] = c[d][subj].t;
  // Поведінка й заявки — листками: лише свої
  const y0 = Number(String(ACADEMIC_YEAR_ID_LOCAL).slice(0, 4)) || new Date().getFullYear();
  const days = []; for(let dt = new Date(y0, 8, 1), e = new Date(); dt <= e; dt.setDate(dt.getDate() + 1)){
    const w = dt.getDay(); if(w >= 1 && w <= 5) days.push(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`); }
  const beh = {}, ret = {};
  for(let i = 0; i < days.length; i += 40) await Promise.all(days.slice(i, i + 40).map(d =>
    get(child(ref(db), `behavior_grades/${cls}/${d.slice(0, 7)}/${d}/${sid}`)).then(x => { if(x.exists()) ((beh[d.slice(0, 7)] ||= {})[d] = { [sid]: x.val() }); }).catch(() => {})));
  for(let i = 0; i < dates.length; i += 40) await Promise.all(dates.slice(i, i + 40).map(([subj, d]) =>
    get(child(ref(db), `retake_requests/${cls}/${subj}/${d}/${sid}`)).then(x => { if(x.exists()) ((ret[subj] ||= {})[d] = { [sid]: x.val() }); }).catch(() => {})));
  return { grades: snapOf(grades), types: snapOf(types), comments: snapOf(comments), beh: snapOf(beh), ret: snapOf(ret),
           sem: snapOf(await semesterGradesOf(cls, sid, '')) };
}
window.downloadReportCard=async function(cls,studentName){
  // Дані лежать під постійним ідентифікатором; імʼя потрібне лише для шапки
  if(!window.html2canvas||!window.jspdf)return alert('Бібліотеки експорту не завантажились. Оновіть сторінку.');
  const holder=document.getElementById('report-card-render');
  holder.innerHTML='<p style="padding:20px;">Готую табель...</p>';
  try{
    const dir=await getStudentDir(cls).catch(()=>null);
    const sid=resolveStudentKey(dir,null,studentName).key||studentName;
    // ЧОМУ КОЖНЕ ЧИТАННЯ ОКРЕМО. Promise.all падає на першій відмові й не
    // каже, на якій саме — а шляхів тут чотири. Читаємо кожен зі своїм
    // перехопленням: тоді видно і що вдалося, і що ні.
    //
    // Картка потрібна рівно для одного рядка — дати народження. Правило
    // пускає батька до картки, лише якщо імʼя в students_list збігається
    // з іменем у профілі символ у символ. Розбіжність у регістрі чи
    // пробілі не привід не видати табель узагалі.
    const readOpt = async (path) => {
      try{ return { snap: await get(child(ref(db), path)) }; }
      catch(e){ return { err: `${path}: ${e.message || e.code || 'відмова'}` }; }
    };
    const [semR,gradesR,cardR,stR,scaleR] = await Promise.all([
      readOpt(`academic_year/${ACADEMIC_YEAR_ID_LOCAL}/semesters`),
      // Родині — з дзеркала своєї дитини; персоналу — вузол класу
      (async()=>{ try{ return { snap: snapOf(await semesterGradesOf(cls, sid, studentName)) }; }
                  catch(e){ return { err: `підсумкові: ${e.message || e.code || 'відмова'}` }; } })(),
      readOpt(`student_cards/${cls}/${sid}`),
      readOpt(`students_list/${cls}`),
      readOpt(`grade_scales/${cls}`)
    ]);
    // Без підсумкових оцінок табеля не буде — це єдине обовʼязкове читання
    if(gradesR.err){
      holder.innerHTML='';
      return alert('Не вдалося прочитати підсумкові оцінки.\n\n' + gradesR.err);
    }
    const semSnap=semR.snap, gradesSnap=gradesR.snap, stSnap=stR.snap;
    const cardSnap=cardR.snap;
    if(cardR.err) console.warn('Табель без картки учня —', cardR.err);
    const sems=semSnap&&semSnap.exists()?semSnap.val():{};
    const all=gradesSnap.exists()?gradesSnap.val():{};
    const scales=scaleR.snap&&scaleR.snap.exists()?scaleR.snap.val():{};
    const card = (cardSnap && cardSnap.exists()) ? cardSnap.val() : {};
    // Предмети — об'єднання по всіх семестрах, щоб таблиця була рівна
    const semIds=Object.keys(all);
    const subjects=[...new Set(semIds.flatMap(id=>Object.keys(all[id]||{})))]
      .filter(s=>semIds.some(id=>all[id][s]&&(all[id][s][sid]||all[id][s][studentName])))
      .sort((a,b)=>a.localeCompare(b,'uk'));
    if(subjects.length===0){holder.innerHTML='';return alert('Для цього учня ще немає підсумкових оцінок.');}
    const head=semIds.map(id=>`<th>${escHtml(sems[id]?.name||id)}</th>`).join('');
    const body=subjects.map(s=>`<tr><td class="rc-subj">${escHtml(s)}</td>`+
      semIds.map(id=>{
        const byStudent=all[id][s]||{};
        const rec=byStudent[sid]||byStudent[studentName];
        return `<td class="rc-val">${rec&&rec.value?escHtml(displayGrade(rec.value,cls,!!scales[s]?.max)):'—'}</td>`;
      }).join('')+'</tr>').join('');
    // Табель у стилі школи (class-report.js) — той самий, що й у пакетному
    // вивантаженні класним керівником. Без модуля — простий, як раніше.
    if(typeof window.reportCardPageHtml==='function'){
      holder.innerHTML=window.reportCardPageHtml({studentName,cls,birthDate:card.birthDate||'',year:ACADEMIC_YEAR_ID_LOCAL,
        sems:semIds.map(id=>({id,name:sems[id]?.name||id})),subjects:subjects.map(s=>({name:s,key:s})),teacher:'',
        valueOf:(id,s)=>{const b=(all[id]||{})[s]||{};const rec=b[sid]||b[studentName];return rec&&rec.value?displayGrade(rec.value,cls,!!scales[s]?.max):'';}});
      const lg=holder.querySelector&&holder.querySelector('img.tb-logo');
      if(lg&&!lg.complete)await new Promise(r=>{lg.onload=lg.onerror=r;});
    }else holder.innerHTML=`<div class="rc-page">
      <div class="rc-head">
        <div class="rc-title">Табель успішності</div>
        <div class="rc-school">Push School Warsaw · ${escHtml(ACADEMIC_YEAR_ID_LOCAL)} н.р.</div>
      </div>
      <div class="rc-meta">
        <div><b>Учень:</b> ${escHtml(studentName)}</div>
        <div><b>Клас:</b> ${escHtml(cls.replace('class_',''))}</div>
        ${card.birthDate?`<div><b>Дата народження:</b> ${escHtml(card.birthDate.split('-').reverse().join('.'))}</div>`:''}
      </div>
      <table class="rc-table"><thead><tr><th>Предмет</th>${head}</tr></thead><tbody>${body}</tbody></table>
      <div class="rc-foot">
        <div>Сформовано: ${new Date().toLocaleDateString('uk-UA')}</div>
        <div class="rc-sign">Класний керівник __________________</div>
      </div>
    </div>`;
    const canvas=await html2canvas(holder.firstElementChild,{scale:2,backgroundColor:'#fff'});
    const {jsPDF}=window.jspdf;
    const pdf=new jsPDF('p','mm','a4');
    const w=190, h=canvas.height*w/canvas.width;
    pdf.addImage(canvas.toDataURL('image/png'),'PNG',10,10,w,Math.min(h,270));
    pdf.save(`Табель_${studentName.replace(/\s+/g,'_')}_${cls.replace('class_','')}кл.pdf`);
    showToast('📄 Табель завантажено');
  }catch(e){alert('Помилка: '+e.message);}
  finally{holder.innerHTML='';}
};
// ACADEMIC_YEAR_ID живе в director.js, але common.js імпортувати його не може
// (director вже імпортує common — вийшов би цикл). Рахуємо ту саму формулу тут.
// Копія правила з director.js. Імпортувати звідти не можна — вийшов би
// цикл. Межа СЕРПЕНЬ, як і там: рік планують у серпні. Якщо школа
// вибрала рік вручну, беремо її вибір (його кладе resolveAcademicYear).
let ACADEMIC_YEAR_ID_LOCAL=(()=>{
  const now=new Date(); const y=now.getFullYear(); const m=now.getMonth()+1;
  return m>=8 ? `${y}-${y+1}` : `${y-1}-${y}`;
})();
window.setActiveYearLocal=(v)=>{ if(/^\d{4}-\d{4}$/.test(v||'')) ACADEMIC_YEAR_ID_LOCAL=v; };
export function academicYearId(){ return ACADEMIC_YEAR_ID_LOCAL; }
// ══════════════════════════════════════════════════════════════════
//  ВИВАНТАЖЕННЯ ДАНИХ ДИТИНИ
// ══════════════════════════════════════════════════════════════════
// За GDPR батьки мають право отримати всі дані про свою дитину. Без цієї
// кнопки школі довелося б збирати їх вручну через консоль Firebase.
// Формат JSON — повний і однозначний; він же годиться для перенесення
// в іншу систему (право на переносимість даних).
window.exportChildData=async function(cls,studentName){
  const sid = stuId(cls, studentName) || studentName;
  if(!cls||!studentName)return showToast('⚠️ Дитина не визначена');
  showToast('⏳ Збираю дані...');
  try{
    const ym=(o,pick)=>{const r={};for(const m in o)if(pick(m))r[m]=o[m];return r;};
    let [stSnap,cardSnap,gradesSnap,typesSnap,attSnap,behSnap,stickSnap,
           comSnap,semSnap,retSnap,plSnap,slSnap]=await Promise.all([
      get(child(ref(db),`students_list/${cls}`)),
      get(child(ref(db),`student_cards/${cls}/${sid}`)).catch(()=>snapOf(null)),
      isFamilyRole()?null:get(child(ref(db),`grades/${cls}`)),
      isFamilyRole()?null:get(child(ref(db),`grade_types/${cls}`)),
      // Відвідуваність — лише гілка цієї дитини: клас цілком родині закритий.
      // Навчальний рік: з 1 вересня до сьогодні, лише робочі дні.
      (async()=>{
        const y0=Number(String(ACADEMIC_YEAR_ID_LOCAL).slice(0,4))||new Date().getFullYear();
        const ds=[];for(let d=new Date(y0,8,1),e=new Date();d<=e;d.setDate(d.getDate()+1)){const w=d.getDay();if(w>=1&&w<=5)ds.push(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`);}
        const v=await childAttendanceRange(cls,[sid,studentName],ds);
        // Під ключ sid — щоб pick() нижче знайшов записи і старого формату (за імʼям)
        const byDate={};for(const d in v)byDate[d]={[sid]:Object.assign({},...Object.values(v[d]))};
        return {exists:()=>Object.keys(byDate).length>0,val:()=>byDate};
      })(),
      isFamilyRole()?null:get(child(ref(db),`behavior_grades/${cls}`)),
      get(child(ref(db),`stickers/${cls}/${sid}`)).catch(()=>snapOf(null)),
      isFamilyRole()?null:get(child(ref(db),`comments/${cls}`)),
      isFamilyRole()?null:get(child(ref(db),`semester_grades/${cls}`)),
      isFamilyRole()?null:get(child(ref(db),`retake_requests/${cls}`)),
      // Реєстри батьків читає лише персонал. Батькові вони закриті — і через
      // це вивантаження «моїх даних» з кабінету батька досі падало цілком.
      // Без них просто не буде розділу «батьки».
      get(child(ref(db),'parent_links')).catch(()=>({exists:()=>false,val:()=>null})),
      get(child(ref(db),'student_links')).catch(()=>({exists:()=>false,val:()=>null}))
    ]);
    // Родина: вузли класу їй закриті — беремо дзеркала своєї дитини
    // в тій самій формі (familyExportSnaps), далі код спільний.
    if(isFamilyRole()){
      const f=await familyExportSnaps(cls,sid);
      gradesSnap=f.grades;typesSnap=f.types;behSnap=f.beh;comSnap=f.comments;semSnap=f.sem;retSnap=f.ret;
    }
    // Дані інших дітей у вивантаження потрапити не повинні — усюди
    // фільтруємо строго по імені цієї дитини
    const pick=(snap,depth)=>{
      if(!snap.exists())return {};
      const walk=(node,d)=>{
        if(d===0)return node[sid]!==undefined?node[sid]:undefined;
        const out={};
        for(const k in node){const v=walk(node[k],d-1);if(v!==undefined&&(typeof v!=='object'||Object.keys(v).length))out[k]=v;}
        return out;
      };
      return walk(snap.val(),depth);
    };
    const card = cardSnap.exists() ? cardSnap.val() : {};
    // Батьки, прив'язані саме до цієї дитини
    const parents=[];
    if(plSnap.exists()){
      const pl=plSnap.val();
      for(const se in pl){
        const kids=normalizeChildren(pl[se]);
        if(kids.some(k=>k.studentName===studentName&&k.class===cls))
          parents.push({email:se.replace(/_/g,'.'),...getParentProfile(pl[se]),
                        role:kids.find(k=>k.studentName===studentName)?.role||''});
      }
    }
    let ownLogin='';
    if(slSnap.exists()){
      const sl=slSnap.val();
      for(const se in sl)if(sl[se]?.studentName===studentName&&sl[se]?.class===cls){ownLogin=se.replace(/_/g,'.');break;}
    }
    const data={
      _про_файл:'Усі дані, які портал Push School зберігає про цю дитину.',
      _сформовано:new Date().toISOString(),
      учень:{імʼя:studentName,клас:cls.replace('class_',''),власний_вхід:ownLogin||'немає'},
      картка:card,
      батьки:parents,
      оцінки:pick(gradesSnap,3),
      типи_оцінок:pick(typesSnap,3),
      підсумкові:pick(semSnap,2),
      відвідуваність:pick(attSnap,1),
      поведінка:pick(behSnap,2),
      коментарі:pick(comSnap,2),
      заявки_на_перездачу:pick(retSnap,2),
      наліпки:stickSnap.exists()?stickSnap.val():{}
    };
    const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json;charset=utf-8'});
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);
    a.download=`Дані_${studentName.replace(/\s+/g,'_')}_${new Date().toISOString().slice(0,10)}.json`;
    a.click();URL.revokeObjectURL(a.href);
    logAction('data_export',{cls,target:studentName});
    showToast('📦 Дані вивантажено');
  }catch(e){alert('Помилка: '+e.message);}
};
// ══════════════════════════════════════════════════════════════════
//  ДРУК РОЗКЛАДУ
// ══════════════════════════════════════════════════════════════════
// Розклад регулярно вішають на стіну. Матриця на екрані для цього не
// годиться, тому будуємо окрему чисту таблицю «урок × день» і друкуємо
// лише її — решту сторінки ховає правило @media print.
window.printClassSchedule=async function(cls){
  cls=cls||getActiveClass();
  if(!cls)return showToast('⚠️ Клас не визначено');
  const holder=document.getElementById('print-area');
  try{
    const [schedSnap,bellSnap,hourSnap]=await Promise.all([
      get(child(ref(db),`schedules/${cls}/lessons`)),
      get(child(ref(db),`bell_schedules/${cls}`)),
      get(child(ref(db),`class_hour/${cls}`)).catch(()=>null)
    ]);
    if(!schedSnap.exists())return showToast('⚠️ Розклад цього класу не заповнено');
    const sched=schedSnap.val();
    const bells=bellSnap.exists()?bellSnap.val():{};
    const days=['Monday','Tuesday','Wednesday','Thursday','Friday'];
    // Класна година лежить окремо від розкладу — на аркуш, що вішають на
    // стіну, вона потрібна нарівні з уроками. Вставляємо на місце за часом.
    const hour=(hourSnap&&hourSnap.exists())?hourSnap.val():null;
    if(hour&&hour.day&&days.includes(hour.day)){
      const slotTime=slot=>{const it=Array.isArray(slot)?slot[0]:slot;return it&&it.time;};
      sched[hour.day]=insertAtTime(
        Array.isArray(sched[hour.day])?sched[hour.day]:[], [classHourItem(hour)], slotTime);
    }
    // Скільки рядків потрібно — за найдовшим днем
    let maxRows=0;
    days.forEach(d=>{if(Array.isArray(sched[d]))maxRows=Math.max(maxRows,sched[d].length);});
    if(maxRows===0)return showToast('⚠️ У розкладі немає уроків');
    const itemsAt=(d,i)=>{
      const slot=(sched[d]||[])[i];
      return Array.isArray(slot)?slot:(slot&&slot.subject?[slot]:[]);
    };
    const cell=(d,i)=>itemsAt(d,i).map(l=>{
      const sn=typeof l.subject==='string'?l.subject:(l.subject?.ua||'');
      if(!sn)return '';
      const isBreak=isBreakItem(l);
      return `<div class="${isBreak?'ps-break':(l.type==='class_hour'?'ps-hour':'')}">${escHtml(sn)}</div>`;
    }).join('');
    // ЧАС БЕРЕМО З САМОГО ЗАПИСУ, а не з дзвінків за позицією.
    //
    // Раніше рядок i підписувався часом дзвінка i+1. Це вірно лише в дні
    // без перерв: щойно між уроками зʼявляється перерва, вона займає рядок,
    // і вся колонка часу зʼїжджає на один урок. У кожного запису час свій
    // і точний, тож беремо його; дзвінки лишаються запасним варіантом для
    // старих рядків, у яких часу немає.
    const timeFor=(i)=>{
      for(const d of days){
        const t=(itemsAt(d,i)[0]||{}).time;
        if(t)return escHtml(String(t).replace(' - ','–'));
      }
      const b=bells[i+1]||bells[String(i+1)];
      return b&&b.start?`${escHtml(b.start)}–${escHtml(b.end||'')}`:'';
    };
    let rows='', num=0;
    for(let i=0;i<maxRows;i++){
      const filled=days.some(d=>cell(d,i).trim());
      if(!filled)continue;
      // Перерви й класна година номера не забирають — інакше в надрукованому
      // розкладі номери уроків не збігалися б зі щоденником
      const service=days.every(d=>{const it=itemsAt(d,i);return !it.length||it.every(l=>isBreakItem(l)||l.type==='class_hour');});
      if(!service)num++;
      rows+=`<tr><td class="ps-num">${service?'·':num}<div class="ps-time">${timeFor(i)}</div></td>`+
        days.map(d=>`<td>${cell(d,i)}</td>`).join('')+'</tr>';
    }
    holder.innerHTML=`<div class="ps-sheet">
      <div class="ps-head">
        <div class="ps-title">Розклад уроків</div>
        <div class="ps-cls">${escHtml(cls.replace('class_',''))} клас · ${escHtml(ACADEMIC_YEAR_ID_LOCAL)} н.р.</div>
      </div>
      <table class="ps-table">
        <thead><tr><th>№</th>${days.map(d=>`<th>${escHtml(dayNamesUA[d])}</th>`).join('')}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="ps-foot">Push School Warsaw · роздруковано ${new Date().toLocaleDateString('uk-UA')}</div>
    </div>`;
    document.body.classList.add('printing');
    window.print();
    // Прибираємо після діалогу друку — інакше вміст лишиться у DOM
    setTimeout(()=>{document.body.classList.remove('printing');holder.innerHTML='';},600);
  }catch(e){alert('Помилка: '+e.message);}
};
// ══════════ ВХІД УЧНЯ (власний email) ══════════
// Раніше пошту учня можна було вказати ЛИШЕ під час створення. Якщо тоді її
// не ввели — додати чи змінити було ніде, і в списку не було видно, у кого
// взагалі є доступ. Тепер це керується звідси.
let studentLoginTarget={cls:'',name:'',oldEmail:''};
window.openStudentLogin=function(cls,name,oldEmail){
  studentLoginTarget={cls,name,oldEmail:oldEmail||''};
  document.getElementById('sl-student').textContent=name;
  document.getElementById('sl-email').value=oldEmail||'';
  document.getElementById('sl-remove').style.display=oldEmail?'block':'none';
  document.getElementById('student-login-modal').style.display='flex';
  setTimeout(()=>document.getElementById('sl-email').focus(),60);
};
window.closeStudentLogin=function(){document.getElementById('student-login-modal').style.display='none';};
window.saveStudentLogin=async function(){
  const {cls,name,oldEmail}=studentLoginTarget;
  const raw=document.getElementById('sl-email').value.trim().toLowerCase();
  if(!raw)return alert('Введіть email або натисніть «Прибрати вхід».');
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw))return alert('Схоже, це не email.');
  if(raw===oldEmail)return window.closeStudentLogin();
  const newSafe=emailKey(raw);
  try{
    const busy=await get(child(ref(db),`student_links/${newSafe}`));
    if(busy.exists()){
      const v=busy.val();
      return alert(`Ця адреса вже прив'язана до учня «${v.studentName}». Оберіть іншу.`);
    }
    await set(ref(db,`student_links/${newSafe}`),{studentName:name,class:cls});
    // Стару прив'язку прибираємо, інакше учень зможе заходити з обох адрес
    if(oldEmail)await remove(ref(db,`student_links/${emailKey(oldEmail)}`));
    logAction(oldEmail?'student_email':'student_login',{cls,target:name,value:raw,from:oldEmail||''});
    showToast(oldEmail?`✉️ Вхід змінено на ${raw}`:`🔑 Вхід створено: ${raw}`);
    window.closeStudentLogin();
    refreshRoster(cls);
  }catch(e){alert('Помилка: '+e.message);}
};
window.removeStudentLogin=async function(){
  const {cls,name,oldEmail}=studentLoginTarget;
  if(!oldEmail)return;
  if(!confirm(`Прибрати вхід для ${name}?\n\nУчень більше не зможе заходити у портал самостійно.\nОцінки та всі його дані залишаться недоторканими,\nбатьки бачитимуть їх як і раніше.\n\nПродовжити?`))return;
  try{
    await remove(ref(db,`student_links/${emailKey(oldEmail)}`));
    logAction('student_login_del',{cls,target:name,value:oldEmail});
    showToast('🔒 Вхід прибрано');
    window.closeStudentLogin();
    refreshRoster(cls);
  }catch(e){alert('Помилка: '+e.message);}
};
// Хто саме зараз відкрив редактор і куди повертатися після збереження
let parentEditorTarget={safeEmail:'',containerId:'',cls:''};
window.openParentEditor=async function(safeEmail){
  try{
  // Запам'ятовуємо, який список оновити після збереження
  const teacherBox=document.getElementById('t-parents-list');
  const visibleTeacher=teacherBox&&teacherBox.offsetParent!==null;
  parentEditorTarget={
    safeEmail,
    containerId:visibleTeacher?'t-parents-list':'po-list',
    cls:visibleTeacher?getActiveClass():(document.getElementById('po-class')?.value||'')
  };
  const modal=document.getElementById('parent-edit-modal');
  const body=document.getElementById('pe-fields');
  document.getElementById('pe-email').textContent=safeEmail.replace(/_/g,'.');
  body.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
  modal.style.display='flex';
  const snap=await get(child(ref(db),`parent_links/${safeEmail}`));
  const rec=snap.exists()?snap.val():{};
  const profile=getParentProfile(rec);
  const kids=normalizeChildren(rec);
  body.innerHTML=PARENT_FIELDS.map(f=>`
    <label for="pe-${f.k}">${f.label}</label>
    <input type="${f.type||'text'}" id="pe-${f.k}" value="${escHtml(profile[f.k])}" placeholder="${escHtml(f.ph)}">
  `).join('')+renderParentKids(safeEmail,kids)+renderEmailChange(safeEmail);
  }catch(err){
    // Читання не вдалося. Без цього блоку на екрані назавжди лишався б
    // напис-заглушка, і людина не знала б, зламалося чи просто повільно.
    console.error("common.js → pe-fields", err);
    const _b=document.getElementById("pe-fields");
    if(_b)_b.innerHTML='<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити: '+((err&&err.message)||'невідома помилка')+'</p>';
  }
};
// Прив'язані діти: можна змінити роль або відв'язати
function renderParentKids(safeEmail,kids){
  const opts=(sel)=>['mother','father','guardian']
    .map(r=>`<option value="${r}" ${r===sel?'selected':''}>${PARENT_ROLE_LABELS[r]}</option>`).join('');
  let h=`<div class="pe-section"><b>👶 Прив'язані діти</b>`;
  if(kids.length===0)h+=`<p class="empty-msg" style="font-size:.8rem;">Дітей не прив'язано.</p>`;
  else kids.forEach((k,i)=>{
    h+=`<div class="pe-kid">
      <span class="pe-kid-name">${escHtml(k.studentName)} <span style="color:var(--ink-3);">(${escHtml(String(k.class||'').replace('class_',''))} кл.)</span></span>
      <select onchange="setParentChildRole('${escJs(safeEmail)}',${i},this.value)">${opts(k.role||'guardian')}</select>
      <button class="pe-unlink" aria-label="Відв’язати дитину ${escHtml(k.studentName)}" onclick="unlinkParentChild('${escJs(safeEmail)}',${i},'${escJs(k.studentName)}')" data-tip="Відв'язати">✖</button>
    </div>`;
  });
  return h+'</div>';
}
// Пошта — це ключ запису, тож «зміна email» = перенесення запису.
// ВАЖЛИВО: акаунт Firebase Auth так не переїжджає, тому попереджаємо.
function renderEmailChange(safeEmail){
  return `<div class="pe-section">
    <b>✉️ Змінити email</b>
    <p style="font-size:.75rem;color:var(--ink-3);margin:4px 0 6px 0;">
      Контакти й діти перенесуться на нову адресу. Але вхід у портал прив'язаний
      до старої пошти — з новою людина заходить як «Перший вхід» і задає пароль наново.
    </p>
    <input type="email" id="pe-new-email" placeholder="нова@пошта.com" autocapitalize="none" spellcheck="false">
    <button onclick="changeParentEmail('${escJs(safeEmail)}')" style="background:var(--warn);color:var(--on-fill);margin-top:6px;">✉️ Перенести на новий email</button>
  </div>`;
}
async function refreshParentEditorAndList(safeEmail){
  await window.openParentEditor(safeEmail);
  const {containerId,cls}=parentEditorTarget;
  if(containerId&&cls)renderParentsBlock(containerId,cls);
}
window.setParentChildRole=async function(safeEmail,idx,role){
  const snap=await get(child(ref(db),`parent_links/${safeEmail}`));
  const kids=normalizeChildren(snap.exists()?snap.val():{});
  if(!kids[idx])return;
  kids[idx].role=role;
  await update(ref(db,`parent_links/${safeEmail}`),{children:kids});
  invalidateParentLinks();
  await syncParentUserChildren(safeEmail,kids);
  showToast('✅ Роль оновлено');
  const {containerId,cls}=parentEditorTarget;
  if(containerId&&cls)renderParentsBlock(containerId,cls);
};
window.unlinkParentChild=async function(safeEmail,idx,name){
  if(!confirm(`Відв'язати ${name} від ${safeEmail.replace(/_/g,'.')}?\n\nОцінки та інші дані дитини залишаться недоторканими —\nзникне лише доступ цих батьків до неї.`))return;
  const snap=await get(child(ref(db),`parent_links/${safeEmail}`));
  const kids=normalizeChildren(snap.exists()?snap.val():{});
  kids.splice(idx,1);
  await update(ref(db,`parent_links/${safeEmail}`),{children:kids});
  invalidateParentLinks();
  const failed = await syncParentUserChildren(safeEmail,kids);
  logAction('parent_unlink',{target:name,value:safeEmail.replace(/_/g,'.')});
  // Якщо профіль оновити не вдалося — привʼязку прибрано, але доступ у
  // батьків лишається до втручання адміністрації. Мовчати про це не можна:
  // людина вважатиме, що доступ закрито.
  if(failed) alert(`Привʼязку прибрано, але профіль батьків оновити не вдалося: `
    + `бракує прав.\n\nДоступ до класу в них залишиться, доки це не зробить `
    + `адміністрація школи. Передайте їй: ${safeEmail.replace(/_/g,'.')}.`);
  else showToast(`🔓 ${name} відвʼязаний`);
  refreshParentEditorAndList(safeEmail);
};
window.changeParentEmail=async function(oldSafe){
  const raw=document.getElementById('pe-new-email').value.trim().toLowerCase();
  if(!raw)return alert('Введіть нову адресу.');
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw))return alert('Схоже, це не email.');
  const newSafe=emailKey(raw);
  if(newSafe===oldSafe)return alert('Це та сама адреса.');
  const exists=await get(child(ref(db),`parent_links/${newSafe}`));
  if(exists.exists())return alert(`На ${raw} уже є запис. Об'єднання адрес робиться вручну.`);
  if(!confirm(`Перенести запис на ${raw}?\n\nСтара адреса ${oldSafe.replace(/_/g,'.')} перестане бути прив'язаною.\nЯкщо людина вже заходила зі старої пошти — доступ по ній зникне,\nа з новою вона увійде через «Перший вхід».\n\nПродовжити?`))return;
  try{
    const snap=await get(child(ref(db),`parent_links/${oldSafe}`));
    await set(ref(db,`parent_links/${newSafe}`),snap.exists()?snap.val():{});
    await remove(ref(db,`parent_links/${oldSafe}`));
    invalidateParentLinks();
    // СТАРА АДРЕСА МАЄ ВТРАТИТИ ДОСТУП.
    //
    // Вузол parent_links перенесено, але акаунт зі старою поштою нікуди
    // не подівся: у його users/{uid} лишався клас, а правила бази пускають
    // родину до даних саме за ним. Виходило, що після «перенесення» стара
    // адреса й далі читала оцінки й домашку класу — попри те, що вікно
    // підтвердження прямо обіцяло зворотне.
    const lost = await syncParentUserChildren(oldSafe, []);
    if(lost) alert('Запис перенесено, але profile старої адреси оновити не вдалося: '
      + 'бракує прав. Доступ по ній лишиться, доки це не зробить адміністрація.');
    logAction('parent_email',{from:oldSafe.replace(/_/g,'.'),target:raw});
    showToast('✉️ Запис перенесено на нову адресу');
    window.closeParentEditor();
    const {containerId,cls}=parentEditorTarget;
    if(containerId&&cls)renderParentsBlock(containerId,cls);
  }catch(e){alert('Помилка: '+e.message);}
};
// Якщо батьки вже заходили — тримаємо їхній профіль у синхроні

async function syncParentUserChildren(safeEmail,kids){
  const us=await getUsersSnap();
  if(!us.exists())return;
  const u=us.val();
  let failed=0;
  for(const uid in u){
    // Порівнюємо КЛЮЧІ, а не відновлену адресу. Зворотне перетворення
    // «підкреслення → крапка» бреше на адресах, де підкреслення справжнє:
    // i_petrenko@szkola.pl перетворилося б на i.petrenko@szkola.pl, і
    // потрібного користувача ми б не знайшли взагалі.
    if(emailKey(u[uid].email||'')!==safeEmail)continue;
    const roles=mergeAccountRoles(getUserRoles(u[uid]),{children:kids});
    const patch={children:kids,roles};
    if(kids.length){
      Object.assign(patch,parentAccountPatch({children:kids},u[uid]));
    } else {
      // ДІТЕЙ НЕ ЛИШИЛОСЯ — ПРИБИРАЄМО Й КЛАС.
      //
      // Раніше тут не робилося нічого: писався лише порожній children, а
      // studentName і class лишалися старими. Але саме за class правила
      // бази й пускають родину до даних: «$cls === users/{uid}/class».
      // Тобто відвʼязані батьки далі читали оцінки, домашку й розклад
      // усього класу — попри те, що вікно підтвердження обіцяло
      // протилежне: «зникне лише доступ цих батьків до неї».
      patch.studentName=null;patch.class=null;patch.studentId=null;
      patch.parentRole=null;
      if(u[uid].role==='parent'&&roles.length)patch.role=roles[0];
    }
    // Писати в чужий users/{uid} має право лише адміністрація. Класний
    // керівник відвʼязати може (parent_links його), а профіль оновити —
    // ні. Раніше ця відмова летіла нагору й ламала всю дію після того,
    // як привʼязку вже прибрано.
    try{ await update(ref(db,`users/${uid}`),patch); }
    catch(e){ failed++; console.warn('профіль батьків не оновлено:', e.message); }
  }
  return failed;
}
window.closeParentEditor=function(){document.getElementById('parent-edit-modal').style.display='none';};
window.saveParentProfile=async function(){
  const {safeEmail,containerId,cls}=parentEditorTarget;
  if(!safeEmail)return;
  const btn=document.getElementById('pe-save');
  const profile={};
  PARENT_FIELDS.forEach(f=>{
    const el=document.getElementById('pe-'+f.k);
    profile[f.k]=el?el.value.trim():'';
  });
  btn.disabled=true;btn.textContent='⏳ Збереження...';
  try{
    // update, а не set: children у цьому ж вузлі не можна зачепити
    await update(ref(db,`parent_links/${safeEmail}`),{profile});
    showToast('✅ Контакти збережено');
    logAction('parent_edit',{target:safeEmail.replace(/_/g,'.')});
    window.closeParentEditor();
    if(containerId&&cls)renderParentsBlock(containerId,cls);
  }catch(e){alert('Помилка: '+e.message);}
  finally{btn.disabled=false;btn.textContent='💾 Зберегти';}
};
// ══════════ ЕКРАНИ ВХОДУ ══════════
// Два ОКРЕМІ екрани, а не один з режимом:
//   #login-screen        — звичайний вхід
//   #first-login-screen  — створення пароля при першому вході
// Обробники submit навішені атрибутом onsubmit прямо в HTML (див. cabinet.html),
// тому форма фізично не може піти звичайним GET-запитом навіть якщо цей модуль
// не виконався — інакше пароль потрапляє в адресний рядок.
// email скрізь у нижньому регістрі: директор зберігає pre_approved_roles через
// .toLowerCase(), тож "Ivan@School.com" інакше не знаходив свій дозвіл.
function setBusy(btnId,on,label){
  const b=document.getElementById(btnId);
  if(!b)return;
  b.disabled=on;
  if(on){b.dataset.label=b.innerText;b.innerText='⏳ Зачекайте...';}
  else b.innerText=label||b.dataset.label||b.innerText;
}
function setMsg(id,msg,cls){
  const el=document.getElementById(id);
  if(!el)return;
  el.innerHTML=msg||'';
  if(cls!==undefined)el.className=cls;
  el.style.display=msg?'block':'none';
}
// ── перемикання екранів ──
// ПОКАЗ ЕКРАНА ЗАВЖДИ ПОВЕРТАЄ КНОПКИ В РОБОЧИЙ СТАН.
//
// setBusy лишає кнопку вимкненою з написом «Зачекайте...», і скидалася
// вона тільки в гілці помилки. Але людину повертають сюди й ПІСЛЯ
// успішного натискання: акаунт створився, а пошти в школі не знайшлося.
// Тоді на екрані висіла мертва кнопка «⏳ Зачекайте...», натиснути її
// вдруге було неможливо — і єдиним, що взагалі натискалося, лишалося
// «Забули пароль?».
function resetAuthButtons(){
  setBusy('btn-login-submit', false, 'Увійти');
  // Напис має збігатися з тим, що стоїть у cabinet.html. Тут лишався
  // старий — «Встановити пароль і увійти», — а showFirstLoginScreen
  // викликає цю функцію щоразу при відкритті екрана, тож розмітку він
  // перебивав одразу: людина бачила кнопку, яка обіцяє не те, що робить.
  setBusy('btn-fl-submit',    false, 'Надіслати лист для входу');
  setBusy('btn-rp-submit',    false, 'Зберегти новий пароль');
}

window.showFirstLoginScreen=function(prefillEmail,hint){
  resetAuthButtons();
  document.getElementById('login-screen').style.display='none';
  document.getElementById('first-login-screen').style.display='block';
  const em=document.getElementById('fl-email');
  const src=prefillEmail||document.getElementById('email').value;
  if(em&&src)em.value=String(src).trim().toLowerCase();
  setMsg('fl-error','');
  setMsg('fl-hint',hint||'','login-hint');
  // Поля пароля тут більше немає — фокус завжди на адресі.
  em?.focus();
};
window.showLoginScreen=function(prefillEmail,hint){
  resetAuthButtons();
  document.getElementById('first-login-screen').style.display='none';
  document.getElementById('login-screen').style.display='block';
  renderVendorCredit();
  const em=document.getElementById('email');
  if(em&&prefillEmail)em.value=String(prefillEmail).trim().toLowerCase();
  setMsg('login-error','');
  setMsg('login-hint',hint||'','login-hint');
  (em&&!em.value?em:document.getElementById('pass'))?.focus();
};
window.togglePassVisibility=function(inputId,btnId){
  const p=document.getElementById(inputId||'pass');
  const b=document.getElementById(btnId||'pass-toggle');
  if(!p)return;
  const show=p.type==='password';
  p.type=show?'text':'password';
  if(b){b.innerText=show?'🙈':'👁';b.setAttribute('aria-label',show?'Сховати пароль':'Показати пароль');}
};
// Чи додала школа цей email (три можливі джерела дозволу)
// Повертає true / false / null. null означає «не змогли перевірити» —
// саме так буває до входу, коли правила ще не дають читати базу.
// Тоді підказку показуємо нейтральну, а не стверджуємо неправду.
async function isEmailApproved(rawEmail){
  const se=emailKey(rawEmail);
  if(!se)return false;
  try{
    const [rs,ls,sls]=await Promise.all([
      get(child(ref(db),`pre_approved_roles/${se}`)),
      get(child(ref(db),`parent_links/${se}`)),
      get(child(ref(db),`student_links/${se}`))
    ]);
    return rs.exists()||ls.exists()||sls.exists();
  }catch(e){ return null; }
}
const AUTH_ERRORS={
  'auth/invalid-email':'Невірний формат email.',
  'auth/too-many-requests':'Забагато спроб. Спробуйте за кілька хвилин.',
  'auth/network-request-failed':"Немає зв'язку із сервером. Перевірте інтернет.",
  'auth/user-disabled':'Цей акаунт відключено. Зверніться до адміністрації.',
  'auth/weak-password':'Пароль занадто простий (мінімум 6 символів).',
  // Зʼявляється, коли у Firebase знято «Enable create (sign-up)», а
  // серверна функція першого входу недоступна. Для людини це не помилка
  // введення, тому й текст не про пароль.
  'auth/admin-restricted-operation':
    'Створення пароля тимчасово недоступне. Спробуйте за кілька хвилин '
    + 'або зверніться до адміністрації школи.'
};
// ── ВХІД ЗА НІКНЕЙМОМ ──
// Firebase Authentication уміє входити лише за поштою. Але в молодших
// класах у дитини пошти немає, а вигадувати її батькам — зайвий крок і
// ще одна скринька, яку ніхто не читає.
//
// Тому нікнейм перетворюється на технічну адресу виду nick@pupil.push.local.
// Домен існує тільки всередині системи: листи на нього не ходять і не
// мають ходити. Для Firebase це звичайна пошта, для дитини — просто логін.
//
// Унікальність нікнеймів окремо стежити не треба: Firebase не дасть
// створити другий акаунт з тією самою адресою.
export const PUPIL_DOMAIN = 'pupil.push.local';

// Дозволяємо тільки те, що переживе перетворення на адресу і не зіпсує
// ключ у базі: латиниця, цифри, крапка, дефіс, підкреслення.
export function normalizeNick(v){
  return String(v || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
}
export function nickToEmail(nick){ return normalizeNick(nick) + '@' + PUPIL_DOMAIN; }
export function isPupilEmail(email){ return String(email||'').endsWith('@' + PUPIL_DOMAIN); }
export function emailToNick(email){
  return isPupilEmail(email) ? String(email).split('@')[0] : '';
}
// Що ввели у полі входу — пошту чи нікнейм
export function loginIdToEmail(raw){
  const v = String(raw || '').trim();
  return v.includes('@') ? v.toLowerCase() : nickToEmail(v);
}

// ── ЗВИЧАЙНИЙ ВХІД ──
window.submitLogin=async function(ev){
  if(ev&&ev.preventDefault)ev.preventDefault();
  const raw=document.getElementById('email').value.trim();
  const email=loginIdToEmail(raw);
  const byNick=!raw.includes('@');
  const pass=document.getElementById('pass').value;
  setMsg('login-error','');setMsg('login-hint','','login-hint');
  if(!raw||!pass){setMsg('login-error','Введіть email або нікнейм і пароль.','login-err');return false;}
  setBusy('btn-login-submit',true);
  try{
    await signInWithEmailAndPassword(auth,email,pass);
    // Успіх — onAuthStateChanged сам відкриє потрібний кабінет.
  }catch(err){
    setBusy('btn-login-submit',false,'Увійти');
    const code=err&&err.code||'';
    // 🔐 Невдала спроба — у журнал (сервер сам перевірить, чи акаунт службовий,
    // і на 3-й спробі за день сповістить власника й адміністрацію)
    if(['auth/invalid-credential','auth/wrong-password','auth/too-many-requests','auth/user-disabled'].includes(code))
      fetch('/.netlify/functions/login-fail',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({email,code})}).catch(()=>{});
    if(code==='auth/user-not-found'){
      // Акаунт учня створює хтось із батьків — самостійного «першого входу»
      // за нікнеймом не буває, тож не пропонуємо його.
      if(byNick){
        setMsg('login-error','Такого нікнейма немає. Перевірте написання або попросіть батьків.','login-err');
        return false;
      }
      const approved=await isEmailApproved(email);
      if(approved!==false)
        window.showFirstLoginScreen(email,'Схоже, це ваш <b>перший вхід</b> — акаунта ще немає. '
          + 'Натисніть кнопку нижче, і ми надішлемо лист із посиланням на встановлення пароля.');
      else
        setMsg('login-error','Цей email не зареєстровано у школі.','login-err');
      return false;
    }
    if(code==='auth/invalid-credential'||code==='auth/wrong-password'){
      // Firebase із захистом від перебору не розрізняє "немає акаунта" і
      // "невірний пароль", тому підказуємо обидва варіанти.
      setMsg('login-error', byNick ? 'Невірний нікнейм або пароль.' : 'Невірний email або пароль.','login-err');
      if(byNick){
        setMsg('login-hint','Пароль можна змінити в кабінеті батьків.','login-hint');
        return false;
      }
      if(await isEmailApproved(email)!==false)
        setMsg('login-hint','Якщо ви входите <b>вперше</b> — натисніть «Перший вхід? Встановити пароль» внизу.','login-hint warn');
      return false;
    }
    setMsg('login-error',AUTH_ERRORS[code]||('Помилка входу: '+(err.message||code)),'login-err');
  }
  return false;
};
// ── ПЕРШИЙ ВХІД (створення пароля) ──

// ── ПЕРШИЙ ВХІД: НАДСИЛАЄМО ЛИСТ ──
//
// Поля пароля тут більше немає. Раніше пароль до адреси зі списку школи
// міг задати будь-хто, хто цю адресу знає, — а адреси вчителів лежать у
// класних чатах і на сайті. Тепер пароль задає лише той, хто читає цю
// скриньку: портал просить сервер надіслати лист із посиланням.
//
// Запасного шляху через браузер більше немає — і це навмисно. Раніше він
// прикривав невиклад функції, але водночас лишав відчиненими ті самі
// двері. Якщо функція не відповідає, чесніше сказати про це, ніж тихо
// створити акаунт в обхід перевірки.
window.submitFirstLogin=async function(ev){
  if(ev&&ev.preventDefault)ev.preventDefault();
  const email=document.getElementById('fl-email').value.trim().toLowerCase();
  setMsg('fl-error','');setMsg('fl-hint','','login-hint');
  if(!email){setMsg('fl-error','Введіть email.','login-err');return false;}
  if(!email.includes('@')){
    setMsg('fl-error','Схоже, це нікнейм, а не email. Учні тут пароль не створюють — '
      + 'його задають батьки у своєму кабінеті, розділ «Доступ дитини до порталу».','login-err');
    return false;
  }
  setBusy('btn-fl-submit',true);
  try{
    const r = await fetch('/.netlify/functions/first-login', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ email })
    });
    const d = await r.json().catch(()=>({}));
    setBusy('btn-fl-submit',false,'Надіслати лист для входу');
    if(r.ok){
      // Яким листом пішло — у консоль, не на екран. Батькам це знати
      // ні до чого, а нам без цього довелося б лізти в логи Netlify
      // щоразу, коли лист виявиться англійським.
      if(d && d.via === 'firebase'){
        const WHY = {
          'mailer-off':  'у Netlify немає BREVO_API_KEY / MAIL_FROM — або сайт не перезібрано після їх додавання',
          'link-failed': 'Firebase не віддав посилання — перевірте права службового ключа',
          'send-failed': 'Brevo не прийняв лист'
        };
        // «Не підтверджено відправника» була просто найчастішою здогадкою,
        // і саме тому виявилася поганою підказкою: причин у Brevo кілька,
        // а лагодяться вони по-різному. Номер відповіді розрізняє їх точно.
        const BREVO = {
          400: 'адресу у MAIL_FROM не підтверджено в Brevo (Senders → Add a sender)',
          401: 'ключ не підходить — потрібен саме API key v3 (SMTP & API → API keys), не SMTP-пароль',
          402: 'закінчилися безкоштовні листи на сьогодні',
          403: 'акаунт Brevo ще не активовано — нові акаунти вони перевіряють вручну',
            0: 'до Brevo не достукалися'
        };
        console.warn('[Push School] Пішов запасний лист від Firebase.\n'
          + 'Причина: ' + (WHY[d.why] || d.why || 'невідома')
          + (d.mailStatus ? ` (${d.mailStatus})` : '')
          + (BREVO[d.mailStatus] ? '\nСхоже, що: ' + BREVO[d.mailStatus] : '') + '\n'
          + 'Точний текст відмови — Netlify → Functions → first-login → логи.\n'
          + 'Докладніше: НАЛАШТУВАТИ-ЛИСТ-ВХОДУ.md');
      }
      // Про те, чи був акаунт раніше, не згадуємо: людині це байдуже,
      // а стороннім знати не варто.
      setMsg('fl-hint',`📧 Лист надіслано на <b>${escHtml(email)}</b>.<br>`
        + '<span style="font-size:.78rem;">Відкрийте його й задайте пароль. '
        + 'Перевірте також теку «Спам» — лист дійсний обмежений час.</span>','login-hint');
      return false;
    }
    if(d && d.code === 'not-in-school'){
      setMsg('fl-error', d.error, 'login-err');
      return false;
    }
    if(d && d.code === 'no-service-account'){
      setMsg('fl-error','Надсилання листів ще не налаштоване на сервері. '
        + 'Зверніться до адміністрації школи.','login-err');
      return false;
    }
    // Мовчать обидва поштарі. Текст сервер уже склав під причину —
    // «зачекайте пів години» при лічильнику спроб і «зверніться до
    // адміністрації», коли справа в налаштуваннях. Показуємо його як є,
    // а технічну частину кладемо в консоль: причина відмови Brevo тут
    // рівно та сама, що й у гілці із запасним листом, і губити її на
    // найгіршому зі сценаріїв було б безглуздо.
    if(d && (d.code === 'no-mail' || d.code === 'too-many')){
      setMsg('fl-error', d.error, 'login-err');
      console.warn('[Push School] Лист не пішов ЖОДНИМ шляхом.\n'
        + 'Свій лист: ' + (d.why || 'невідомо')
        + (d.mailStatus ? ` (${d.mailStatus})` : '') + '\n'
        + 'Запасний: ' + (d.code === 'too-many'
            ? 'Firebase притримує листи на цю адресу через часті спроби'
            : 'Firebase теж відмовив') + '\n'
        + 'Точні тексти — Netlify → Functions → first-login → логи.');
      return false;
    }
    setMsg('fl-error', (d && d.error) || 'Не вдалося надіслати лист. Спробуйте за хвилину.','login-err');
  }catch(e){
    setBusy('btn-fl-submit',false,'Надіслати лист для входу');
    setMsg('fl-error','Немає звʼязку із сервером. Перевірте інтернет і спробуйте ще раз.','login-err');
  }
  return false;
};
// ── ВІДНОВЛЕННЯ ПАРОЛЯ ──
// Пароль зберігається у Firebase Auth, а НЕ в базі даних порталу. Тому
// видалення й повторне створення email+ролі в «Управлінні персоналом» пароль
// не змінює — акаунт лишається зі старим паролем. Єдиний коректний шлях —
// лист для відновлення (або скидання вручну у Firebase Console).
// ЛИСТ СКЛАДАЄ НАШ СЕРВЕР, А НЕ FIREBASE.
//
// Firebase заблокував редагування шаблонів для цього проєкту, тому його
// власний лист лишається англійським і веде на firebaseapp.com. Функція
// first-login уміє те саме, але листом нашого вигляду й із посиланням на
// портал, тож і скидання пароля йде через неї — інакше в школі ходили б
// два різні листи про одну й ту саму дію.
//
// opts.silentUnknown — для екрана входу. Там не можна казати «такої
// адреси в школі немає»: форма стала б способом перевіряти, чи вчиться
// в школі така родина. Директору, навпаки, причину показуємо: він для
// того й натискає.
export async function sendPasswordReset(rawEmail, opts){
  const email=String(rawEmail||'').trim().toLowerCase();
  if(!email)throw new Error('Вкажіть email.');
  const silentUnknown = !!(opts && opts.silentUnknown);
  try{
    const r = await fetch('/.netlify/functions/first-login', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ email, mode:'reset' })
    });
    if(r.ok) return email;
    const d = await r.json().catch(()=>({}));
    if(d.code === 'not-in-school'){
      if(silentUnknown) return email;
      throw new Error(d.error || 'Цієї адреси немає у списках школи.');
    }
    // 404 — функцію ще не викладено. Тоді працюємо як раніше: лист від
    // Firebase негарний, але скидання пароля важливіше за вигляд.
    if(r.status !== 404 && d.code !== 'no-service-account')
      throw new Error(d.error || 'Не вдалося надіслати лист.');
  }catch(e){
    // Кидати далі треба лише свою помилку. Обрив звʼязку — привід
    // спробувати запасний шлях, а не здаватися.
    if(e && e.message && !/Failed to fetch|NetworkError|Load failed/i.test(e.message)) throw e;
  }
  // ── ЗАПАСНИЙ ШЛЯХ: лист від самого Firebase ──
  // Сюди доходимо, лише якщо функція недоступна. Лист англійський і веде
  // на firebaseapp.com, зате скидання пароля не залежить від того, чи
  // все вже викладено.
  //
  // continueUrl додає в лист кнопку «Продовжити», яка повертає людину на
  // портал. Але Firebase приймає його ЛИШЕ якщо домен є в
  // Authentication → Settings → Authorized domains, інакше кидає
  // auth/unauthorized-continue-uri і лист не надсилається взагалі.
  // Тому: пробуємо з кнопкою повернення, а якщо домен не дозволений —
  // мовчки надсилаємо звичайний лист. Відновлення пароля важливіше за
  // зручність повернення і не має залежати від налаштувань консолі.
  const origin=window.location.origin;
  const canUseContinue=/^https?:/i.test(origin); // file:// не підходить
  if(canUseContinue){
    try{
      await sendPasswordResetEmail(auth,email,{url:origin+window.location.pathname,handleCodeInApp:false});
      return email;
    }catch(err){
      if(!err||err.code!=='auth/unauthorized-continue-uri')throw err;
      console.warn(
        `[Push School] Домен ${origin} не дозволений у Firebase.\n`+
        `Лист надіслано БЕЗ кнопки повернення на портал.\n`+
        `Щоб додати кнопку: Firebase Console → Authentication → Settings →\n`+
        `Authorized domains → Add domain → ${location.hostname}`);
    }
  }
  await sendPasswordResetEmail(auth,email);
  return email;
}
// ══════════ СТОРІНКА ВСТАНОВЛЕННЯ НОВОГО ПАРОЛЯ ══════════
// Наш власний лист веде сюди завжди: посилання будує сервер, підставляючи
// адресу порталу замість адреси Firebase. Налаштування в консолі для
// цього не потрібне — і добре, бо редагування шаблонів нам заблокували.
//
// Нижческазане стосується лише запасного шляху — листа від самого
// Firebase. Він веде сюди, коли у Firebase Console → Authentication →
// Templates задано "Customize action URL". Тоді посилання з листа веде
// СЮДИ (з параметрами ?mode=resetPassword&oobCode=...), і людина взагалі не
// потрапляє на сторінку Firebase — усе відбувається на порталі, українською.
// Поки custom action URL не налаштований, цей код просто не спрацьовує.
let resetOobCode=null;
export function hasPendingAuthAction(){
  const p=new URLSearchParams(window.location.search);
  return p.get('mode')==='resetPassword'&&!!p.get('oobCode');
}
async function initPasswordResetScreen(){
  const p=new URLSearchParams(window.location.search);
  resetOobCode=p.get('oobCode');
  document.querySelectorAll('.panel').forEach(el=>el.style.display='none');
  const scr=document.getElementById('reset-password-screen');
  if(!scr)return;
  scr.style.display='block';
  try{
    // Перевіряємо код і показуємо, для якої адреси змінюється пароль
    const email=await verifyPasswordResetCode(auth,resetOobCode);
    const box=document.getElementById('rp-email');
    if(box)box.innerHTML=`Встановлення нового пароля для <b>${escHtml(email)}</b>`;
  }catch(err){
    setMsg('rp-error','Посилання недійсне або застаріле. Запросіть новий лист для відновлення пароля.','login-err');
    const form=document.getElementById('reset-password-form');
    if(form)form.style.display='none';
  }
}
window.submitNewPassword=async function(ev){
  if(ev&&ev.preventDefault)ev.preventDefault();
  const p1=document.getElementById('rp-pass').value;
  const p2=document.getElementById('rp-pass2').value;
  setMsg('rp-error','');
  if(p1.length<6){setMsg('rp-error','Пароль має бути не коротшим за 6 символів.','login-err');return false;}
  if(p1!==p2){setMsg('rp-error','Паролі не збігаються.','login-err');return false;}
  setBusy('btn-rp-submit',true);
  try{
    await confirmPasswordReset(auth,resetOobCode,p1);
    // Прибираємо oobCode з адреси, щоб при перезавантаженні не спрацював знову
    window.history.replaceState({},'',window.location.pathname);
    document.getElementById('reset-password-screen').style.display='none';
    window.showLoginScreen('','✅ Пароль змінено. Тепер увійдіть із новим паролем.');
  }catch(err){
    setBusy('btn-rp-submit',false,'Зберегти новий пароль');
    setMsg('rp-error',AUTH_ERRORS[err&&err.code]||('Не вдалося змінити пароль: '+(err.message||'')),'login-err');
  }
  return false;
};
window.requestPasswordReset=async function(){
  const email=document.getElementById('email').value.trim().toLowerCase();
  setMsg('login-error','');
  if(!email){
    setMsg('login-hint','Спочатку введіть свій email у поле вище — і натисніть «Забули пароль?» ще раз.','login-hint warn');
    document.getElementById('email').focus();
    return;
  }
  // Нікнейм не має пошти, тож і листа надсилати нікуди. Пароль дитині
  // змінює хтось із батьків у своєму кабінеті.
  if(!email.includes('@') || isPupilEmail(email)){
    setMsg('login-hint','Це вхід за нікнеймом — листа надсилати нікуди. Пароль змінюють батьки у своєму кабінеті, розділ «Доступ дитини».','login-hint');
    return;
  }
  try{
    await sendPasswordReset(email, { silentUnknown:true });
    // Нейтральне формулювання: Firebase із захистом від перебору не повідомляє,
    // чи існує акаунт, тому не стверджуємо це і ми.
    setMsg('login-hint',`📧 Якщо акаунт із адресою <b>${escHtml(email)}</b> існує, ми надіслали на неї лист для встановлення нового пароля.<br><span style="font-size:.76rem;">Перевірте також папку «Спам». Лист дійсний обмежений час.</span>`,'login-hint');
  }catch(err){
    const code=err&&err.code||'';
    setMsg('login-error',AUTH_ERRORS[code]||('Не вдалося надіслати лист: '+(err.message||code)),'login-err');
  }
};
// Сумісність зі старими викликами
window.loginUser=()=>window.submitLogin();
window.registerUser=()=>window.showFirstLoginScreen();
// ПРИ ВИХОДІ ЗНІМАЄМО ВСІ ПІДПИСКИ, А НЕ ТРИ З ВОСЬМИ.
//
// Сторінка після виходу не перезавантажується: onAuthStateChanged просто
// показує екран входу. Тому все, що підписалося за час сеансу, лишається
// живим і під наступним користувачем. Телефон у сім'ї спільний — мама
// вийшла, тато зайшов зі своєю дитиною, а слухачі на харчування і розклад
// попередньої дитини далі перемальовують йому кабінет. Якщо діти в
// одному класі, правила бази це навіть не зупинять: читання дозволене.
//
// Раніше знімалися лише значок непрочитаних, відвідуваність і таймер
// уроку. Лишалися: харчування (до шести підписок), класна година,
// чергування підгруп, мета наліпок і вікно переписок.
function stopAllListeners(){
  const calls = [
    () => window.stopWatchUnread && window.stopWatchUnread(),
    () => { if(teacherAttendanceListener) teacherAttendanceListener(); },
    () => window.stopMyMeals && window.stopMyMeals(),
    () => window.stopChatListeners && window.stopChatListeners(),
    () => stopStickerGoals(),
    () => listenClassHour(null),      // без класу функція лише знімає стару
    () => listenAltChoices(null),
    // Оцінки родини живуть на підписці, а не на разовому читанні —
    // інакше при вході блок лишався порожнім. Знімати обовʼязково:
    // після виходу база сипле permission_denied на кожну з них.
    () => window.stopGradesListeners && window.stopGradesListeners(),
    () => window.stopSeason && window.stopSeason(),
  ];
  // Кожну окремо: якщо один модуль не завантажився, решту це не має
  // зупиняти — інакше вихід лишить по собі половину підписок.
  calls.forEach(f => { try{ f(); }catch(e){ console.warn('відписка:', e.message); } });
}
window.stopAllListeners = stopAllListeners;

window.logoutUser=async function(){
  stopAllListeners();
  window.dispatchEvent(new Event('push:context'));
  if(parentLessonInterval)clearInterval(parentLessonInterval);
  document.getElementById('profile-bar').style.display='none';

  // ТОКЕН СПОВІЩЕНЬ ПРИБИРАЄМО ПРИ ВИХОДІ.
  //
  // У документі про захист даних школа обіцяє батькам, що токен пристрою
  // зберігається «до виходу з акаунта». Насправді він лишався назавжди.
  //
  // Це не лише формальність. Телефон у сім'ї часто спільний: мама вийшла
  // з порталу, а сповіщення про чужу дитину далі падають їй на екран
  // блокування. Так само з телефоном, який передали іншій людині.
  //
  // Видаляємо ДО signOut: після виходу правила бази вже не дадуть
  // торкнутися власного вузла. Помилку тут ковтаємо свідомо — вихід не
  // має зірватися через те, що не вдалося прибрати токен.
  // Прибираємо лише ЦЕЙ пристрій: вихід зі шкільного компʼютера не має
  // вимикати сповіщення на телефоні вчителя.
  try{
    const uid = auth.currentUser && auth.currentUser.uid;
    if(uid) await removePushDevice(uid);
  }catch(e){ console.warn('Токен сповіщень не прибрано:', e.message); }
  // І не повертаємо цей пристрій автоматично при наступному вході — так
  // само, як було до появи кількох пристроїв: після виходу сповіщення на
  // ньому вмикаються лише кнопкою.
  try{ localStorage.setItem('push_school_push_off', '1'); }catch(e){}

  signOut(auth);
};
// ══════════ ADMIN DASHBOARD ══════════
window.loadAdminDashboard=async function(){try{mountDatePicks();const date=pickedDate('school');document.getElementById('a-att-header').innerText=`🚨 Відсутні (${date.split('-').reverse().slice(0,2).join('.')})`;const wd=getWeekDates(date);let wl=0,wa=0,hw=0,com=0;const _lo=wd[0]<date?wd[0]:date, _hi=wd[wd.length-1]>date?wd[wd.length-1]:date;const[_ad,_hd,_cd]=await Promise.all([getSchoolRange('attendance',_lo,_hi),getSchoolRange('homeworks',_lo,_hi),getSchoolRange('comments',_lo,_hi)]);const s={exists:()=>true,val:()=>_ad},hwS={exists:()=>true,val:()=>_hd},comS={exists:()=>true,val:()=>_cd};let h='';if(s.exists()){const d=s.val();for(let i=1;i<=11;i++){const c=`class_${i}`;if(d[c]&&d[c][date])for(let st in d[c][date]){const slots=d[c][date][st];for(let sk in slots){const r=slots[sk];if(r?.status){const bc=r.status==='late'?'badge-late':'badge-absent';const markerIcon=r.markedBy==='teacher'?'👨‍🏫':(r.markedBy==='student'?'🎒':(r.markedBy==='administrator'?'🛡️':'👪'));h+=`<li style="margin-bottom:9px;border-bottom:1px solid var(--line-soft);padding-bottom:4px;"><span style="font-size:.75rem;background:var(--brand-ink);color:var(--on-fill);padding:2px 5px;border-radius:4px;margin-right:4px;">${i} Кл</span> <b>${escHtml(stuName(c, st))}</b> <span class="badge ${bc}">${r.status==='late'?'Запізнення':'Відсутність'}</span> <span style="font-size:.75rem;color:var(--ink-3);">${escHtml(formatAttendanceSlotLabel(sk,r.status))} ${markerIcon}</span></li>`;}}}
    // Week counters (same aggregation the director dashboard does)
    // Учень × день, а не кожен урок (див. countAttendanceDays)
    if(d[c]){const k=countAttendanceDays({[c]:d[c]},wd);wl+=k.late;wa+=k.absent;}
  }}
  const hd=hwS.exists()?hwS.val():{};const cd=comS.exists()?comS.val():{};
  for(let i=1;i<=11;i++){const c=`class_${i}`;if(hd[c]&&hd[c][date])hw+=Object.keys(hd[c][date]).length;if(cd[c]&&cd[c][date])for(let st in cd[c][date])if(typeof cd[c][date][st]==='object')com+=Object.keys(cd[c][date][st]).length;}
  document.getElementById('a-hw-counter').innerText=hw;document.getElementById('a-com-counter').innerText=com;
  document.getElementById('a-week-late').innerText=wl;document.getElementById('a-week-absent').innerText=wa;
  document.getElementById('a-unified-att-list').innerHTML=h||'<li class="empty-msg">Відсутніх немає.</li>';}catch(e){console.error(e);}};
// ══════════ ADMIN (SECRETARY) — mark absences for any class ══════════
// The secretary takes phone calls from parents and records them centrally, so
// unlike the teacher's version this one isn't scoped to teacher_access — the
// class is picked explicitly. markedBy:'administrator' distinguishes these
// entries in every list that renders an origin icon.
window.loadAdminStudentsForClass=async function(){
  try{
  const cls=document.getElementById('a-mark-class').value;
  const sel=document.getElementById('a-mark-student');
  if(!cls){sel.innerHTML='<option value="">Спочатку клас</option>';return;}
  sel.innerHTML='<option value="">Завантаження...</option>';
  const snap=await get(child(ref(db),`students_list/${cls}`));
  sel.innerHTML='<option value="">Учень...</option>';
  if(snap.exists())Object.entries(snap.val()).sort((a,b)=>String(a[1]).localeCompare(String(b[1]),'uk')).forEach(([sid,nm])=>{const o=document.createElement('option');o.value=sid;o.innerText=nm;sel.appendChild(o);});
  else sel.innerHTML='<option value="" disabled>Учнів немає</option>';
  }catch(err){
    // Читання не вдалося. Без цього блоку на екрані назавжди лишався б
    // напис-заглушка, і людина не знала б, зламалося чи просто повільно.
    console.error("common.js → a-mark-student", err);
    const _b=document.getElementById("a-mark-student");
    if(_b)_b.innerHTML='<option value="">Не вдалося завантажити</option>';
  }
};
window.adminMarkAbsent=async function(){
  const cls=document.getElementById('a-mark-class').value;
  const st=document.getElementById('a-mark-student').value;
  const reason=document.getElementById('a-mark-reason').value;
  if(!cls||!st)return alert('Оберіть клас та учня!');
  // Той самий день, що й у списку над формою; не сьогодні — питаємо
  const date=pickedDate('school');
  if(window.confirmAttendanceDate&&!window.confirmAttendanceDate(date))return;
  const status=reason==='запізнення'?'late':'absent';
  await set(ref(db,`attendance/${cls}/${date}/${st}/all`),{status,reason,markedBy:'administrator',by:(currentUserData&&currentUserData.email)||'',ts:Date.now()});
  showToast(`✅ ${stuName(cls, st)}: ${status==='late'?'запізнення':'відсутність'} (${reason})`);
  loadAdminDashboard();
};
// ══════════ ADMIN — read-only reference views ══════════
window.loadAdminBellSchedule=async function(){
  try{
  const cls=document.getElementById('a-bell-class').value;
  const box=document.getElementById('a-bell-view');
  if(!box)return;
  if(!cls){box.innerHTML='<p class="empty-msg">Оберіть клас.</p>';return;}
  box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
  const snap=await get(ref(db,`bell_schedules/${cls}`));
  if(!snap.exists()){box.innerHTML='<p class="empty-msg">Розклад дзвінків не задано.</p>';return;}
  const d=snap.val();
  const rows=Object.keys(d).sort((a,b)=>(parseInt(a)||0)-(parseInt(b)||0))
    .map(k=>`<div style="display:flex;justify-content:space-between;padding:6px 9px;background:var(--surface);border:1px solid var(--brand-line);border-radius:7px;margin-bottom:5px;font-size:.85rem;"><b>Урок ${escHtml(d[k].number??k)}</b><span style="color:var(--ink-2);">${escHtml(d[k].start||'—')} – ${escHtml(d[k].end||'—')}</span></div>`).join('');
  box.innerHTML=rows||'<p class="empty-msg">Уроків немає.</p>';
  }catch(err){
    // Читання не вдалося. Без цього блоку на екрані назавжди лишався б
    // напис-заглушка, і людина не знала б, зламалося чи просто повільно.
    console.error("common.js → a-bell-view", err);
    const _b=document.getElementById("a-bell-view");
    if(_b)_b.innerHTML='<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити: '+((err&&err.message)||'невідома помилка')+'</p>';
  }
};
window.loadAdminAcademicYear=async function(){
  try{
  const box=document.getElementById('a-academic-view');
  if(!box)return;
  box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
  const snap=await get(ref(db,'academic_year'));
  if(!snap.exists()){box.innerHTML='<p class="empty-msg">Навчальний рік не налаштовано.</p>';return;}
  const years=snap.val();const yearId=Object.keys(years)[0];const y=years[yearId]||{};
  const section=(title,obj,fmt)=>{
    const items=obj?Object.values(obj):[];
    if(items.length===0)return `<h4 style="margin:12px 0 6px 0;color:var(--warn);font-size:.86rem;">${title}</h4><p class="empty-msg" style="margin:0;">Немає.</p>`;
    return `<h4 style="margin:12px 0 6px 0;color:var(--warn);font-size:.86rem;">${title}</h4>`+
      items.map(it=>`<div style="background:var(--surface);border:1px solid var(--warn-line);border-radius:7px;padding:6px 9px;margin-bottom:5px;font-size:.83rem;">${fmt(it)}</div>`).join('');
  };
  box.innerHTML=
    section('Семестри',y.semesters,s=>`<b>${escHtml(s.name||'—')}</b><br><span style="color:var(--ink-2);">${escHtml(s.start||'')} – ${escHtml(s.end||'')}</span>`)+
    section('Канікули',y.breaks,b=>`<b>${escHtml(b.title||'—')}</b><br><span style="color:var(--ink-2);">${escHtml(b.start||'')} – ${escHtml(b.end||'')}</span>`)+
    section('Свята',y.holidays,h=>`<b>${escHtml(h.title||'—')}</b><br><span style="color:var(--ink-2);">${escHtml(h.date||'')}</span>`);
  }catch(err){
    // Читання не вдалося. Без цього блоку на екрані назавжди лишався б
    // напис-заглушка, і людина не знала б, зламалося чи просто повільно.
    console.error("common.js → a-academic-view", err);
    const _b=document.getElementById("a-academic-view");
    if(_b)_b.innerHTML='<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити: '+((err&&err.message)||'невідома помилка')+'</p>';
  }
};
// ══════════ UNIFIED INBOX (Chat) ══════════
// Used by director-screen, teacher-screen and parent/student-screen alike,
// so it lives here rather than in any single role file.
// Листування переїхало в chat.js: модель змінилася з «дві пошти» на
// список учасників, і код виріс до окремого модуля.

// Поле вводу поводиться як у месенджері: росте під текст, Enter надсилає,
// Shift+Enter переносить рядок. Без цього доводиться цілитися в кнопку.
(function(){
  const bind = () => {
    const ta = document.getElementById('msg-text-input');
    if(!ta || ta.dataset.bound) return;
    ta.dataset.bound = '1';
    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 110) + 'px'; };
    ta.addEventListener('input', grow);
    ta.addEventListener('keydown', e=>{
      if(e.key === 'Enter' && !e.shiftKey){
        e.preventDefault();
        if(window.sendInboxMessage) window.sendInboxMessage();
        setTimeout(()=>{ ta.style.height='auto'; }, 0);
      }
    });
  };
  document.addEventListener('DOMContentLoaded', bind);
  bind();
})();

// ══════════════════════════════════════════════════════════════════
//  БЛОКУВАННЯ ПРОКРУТКИ ПІД ВІДКРИТИМ ВІКНОМ
// ══════════════════════════════════════════════════════════════════
// НА ЩО СКАРЖИЛИСЯ. На iPhone при прокрутці сторінка «роз'їжджалася»:
// вікно лишалося на місці, а фон під ним їхав, і на екрані виходили
// дві половини різних екранів. На Android цього немає.
//
// ЧОМУ ТАК. Safari на iOS перераховує position:fixed не синхронно з
// прокруткою тіла сторінки. Поки фон можна крутити, накладка й вміст
// під нею живуть окремим життям. Лікується не косметикою, а тим, щоб
// фон під вікном не прокручувався взагалі.
//
// ЧОМУ СПОСТЕРІГАЧ, А НЕ ВИКЛИКИ В КОЖНОМУ ВІКНІ. Модальних вікон у
// порталі 25, і відкривають їх у десятках місць простим style.display.
// Дописати виклик у кожне — гарантовано забути про якесь. Тому стежимо
// за самими вікнами: щойно хоч одне стало видимим — блокуємо фон.
// УВАГА на назви. .cg-back і .sp-back — це справді підкладки вікон.
// А .chat-back — кнопка «‹ Назад» у шапці чату, а не підкладка: колись
// вона потрапила сюди за схожою назвою. Поки її display ніхто не чіпав
// інлайном, шкоди не було, але одного дня кнопка заблокувала б сторінку.
const MODAL_SEL = '.modal-overlay, .cg-back, .sp-back';
let _scrollY = 0, _locked = false;

function anyModalOpen(){
  return [...document.querySelectorAll(MODAL_SEL)]
    .some(el => el.style.display && el.style.display !== 'none');
}

function applyScrollLock(){
  const open = anyModalOpen();
  if(open === _locked) return;
  _locked = open;
  const b = document.body;
  if(open){
    _scrollY = window.scrollY || window.pageYOffset || 0;
    b.style.position = 'fixed';
    b.style.top = `-${_scrollY}px`;
    b.style.left = '0';
    b.style.right = '0';
    b.style.width = '100%';
    b.style.overflow = 'hidden';
  }else{
    b.style.position = '';
    b.style.top = '';
    b.style.left = '';
    b.style.right = '';
    b.style.width = '';
    b.style.overflow = '';
    // Повертаємо туди, де людина була. Без цього закриття вікна
    // викидало б на початок сторінки.
    window.scrollTo(0, _scrollY);
  }
}

export function initModalScrollLock(){
  if(!document.body) return;
  const obs = new MutationObserver(applyScrollLock);
  document.querySelectorAll(MODAL_SEL).forEach(el =>
    obs.observe(el, { attributes: true, attributeFilter: ['style', 'class'] }));
  // Вікна, додані пізніше (наприклад, чат), теж мають потрапити під нагляд
  new MutationObserver(muts => {
    muts.forEach(m => m.addedNodes.forEach(n => {
      if(n.nodeType !== 1) return;
      if(n.matches && n.matches(MODAL_SEL)) obs.observe(n, { attributes: true, attributeFilter: ['style', 'class'] });
      n.querySelectorAll && n.querySelectorAll(MODAL_SEL).forEach(x =>
        obs.observe(x, { attributes: true, attributeFilter: ['style', 'class'] }));
    }));
  }).observe(document.body, { childList: true, subtree: true });
  applyScrollLock();
}
window.initModalScrollLock = initModalScrollLock;

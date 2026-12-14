// ══════════════════════════════════════════════════════════════════
//  Push School — надсилання сповіщень (Firebase Cloud Messaging v1)
// ══════════════════════════════════════════════════════════════════
// НАЛАШТУВАННЯ (один раз):
//   1. Firebase Console → Project settings → Service accounts →
//      Generate new private key → завантажиться JSON
//   2. Netlify → Site configuration → Environment variables →
//      FIREBASE_SERVICE_ACCOUNT = увесь вміст того JSON одним рядком
//   3. Redeploy
//
// ЧОМУ НЕ firebase-admin: щоб не тягнути npm-залежність і не змінювати
// збірку. Токен доступу отримуємо самі — підписуємо JWT вбудованим crypto
// (~30 рядків нижче) і міняємо його на OAuth-токен Google.
//
// ЧОМУ КЛІЄНТ ВИКЛИКАЄ ЦЮ ФУНКЦІЮ, А НЕ ТРИГЕР БАЗИ: оцінки пишуться в
// Realtime Database напряму з браузера, серверного гачка немає. Тригери
// доступні лише через Cloud Functions — це наступний крок, коли дійдуть
// руки до серверної авторизації. Поки що модель довіри така сама, як у
// решті порталу.

const crypto = require('crypto');
// Перелік дозволених джерел — спільний для всіх функцій (lib/site.js).
// Раніше кожна тримала власну копію рядка з доменом, і зміна домену
// означала правку в шести файлах: забути один означає тиху відмову
// «запит із невідомого джерела» рівно в одній функції.
const { ALLOWED_HOSTS, CABINET_URL } = require('./lib/site');
const { verifyIdToken, rolesOf } = require('./lib/auth');
const { isQuiet } = require('./lib/absence-digest-core');
const { noSchool } = require('./lib/meal-ledger-core');

// ── ХТО ЩО МОЖЕ НАДСИЛАТИ ──────────────────────────────────────────
// Origin підробляється, тож кожен запит несе idToken (lib/auth.js), а
// тип події звіряємо з ролями людини в users/{uid}.
//   • меню — кухня й адміністрація (ті ж, кому правила дають писати menu);
//   • оголошення, оцінки, ДЗ, відмітки, нагадування, відповіді — лише
//     персонал: родина не повинна мати змоги розіслати «оголошення
//     школи» зі своїм текстом;
//   • решта (відсутність від батьків, запит учителю, перездача, ідея,
//     чат, перевірка) — будь-хто зі школи; запит, перездачу та ідею
//     сервер і так звіряє з записом у базі.
const FAMILY_ROLES = new Set(['parent', 'student']);
const KITCHEN_SENDERS = new Set(['kitchen', 'kitchen_admin', 'director', 'administrator']);
const STAFF_TYPES = new Set(['news', 'reminder', 'grade', 'semester', 'absence', 'late', 'comment', 'homework',
                             'retake_reply', 'retake_date', 'talk_reply']);
function mayNotify(type, roles, probe) {
  if (!roles.length) return false;
  if (probe) return true;
  if (type === 'menu') return roles.some(r => KITCHEN_SENDERS.has(r));
  if (type === 'idea_reply') return roles.some(r => r === 'director' || r === 'administrator');
  if (STAFF_TYPES.has(type)) return roles.some(r => !FAMILY_ROLES.has(r));
  return true;
}
const DB = 'https://test-4eb3e-default-rtdb.europe-west1.firebasedatabase.app';

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json; charset=utf-8'
  };
}
const fail = (code, msg, origin) => ({ statusCode: code, headers: cors(origin), body: JSON.stringify({ error: msg }) });
const b64url = (buf) => Buffer.from(buf).toString('base64')
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Кешуємо токен між викликами: Netlify часто перевикористовує процес,
// тож не ганяємо запит до Google на кожне сповіщення.
let cachedToken = null, cachedUntil = 0;
async function getAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && now < cachedUntil - 60) return cachedToken;
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: [
      'https://www.googleapis.com/auth/firebase.messaging',
      'https://www.googleapis.com/auth/firebase.database',
      'https://www.googleapis.com/auth/userinfo.email'
    ].join(' '),
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600
  }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const jwt = `${header}.${claim}.${b64url(signer.sign(sa.private_key))}`;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt })
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error_description || d.error || 'Не вдалося отримати токен доступу');
  cachedToken = d.access_token; cachedUntil = now + (d.expires_in || 3600);
  return cachedToken;
}

// Кому слати: усі, хто увімкнув сповіщення і кого стосується подія.
// Батьки — за прив'язаною дитиною; учень — за власним іменем.
// Видалення потрібне рівно для одного: прибрати мертвий токен.
async function deleteDb(token, path) {
  const r = await fetch(`${DB}/${path}.json?access_token=${encodeURIComponent(token)}`, { method: 'DELETE' });
  if (!r.ok) throw new Error(`не вдалося прибрати ${path}: ${r.status}`);
}

async function readDb(token, path) {
  const r = await fetch(`${DB}/${path}.json?access_token=${encodeURIComponent(token)}`);
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`база недоступна (${path}): ${(d && d.error) || r.status}`);
  return d;
}

// Поставити позначку РІВНО ОДИН раз, навіть якщо два запити прийшли
// одночасно: читаємо з ETag і пишемо лише за незмінного значення
// (умовний запис бази, if-match). Друга спроба отримає 412 → false.
async function claimFlag(token, path) {
  const url = `${DB}/${path}.json?access_token=${encodeURIComponent(token)}`;
  const r = await fetch(url, { headers: { 'X-Firebase-ETag': 'true' } });
  if (!r.ok) throw new Error(`база недоступна (${path}): ${r.status}`);
  const cur = await r.json().catch(() => null);
  if (cur) return false;
  const etag = r.headers && r.headers.get ? r.headers.get('ETag') : null;
  const w = await fetch(url, { method: 'PUT', body: 'true', headers: etag ? { 'if-match': etag } : {} });
  if (w.status === 412) return false;
  if (!w.ok) throw new Error(`не вдалося записати ${path}: ${w.status}`);
  return true;
}
async function patchDb(token, path, value) {
  const r = await fetch(`${DB}/${path}.json?access_token=${encodeURIComponent(token)}`, { method: 'PATCH', body: JSON.stringify(value) });
  if (!r.ok) throw new Error(`не вдалося записати ${path}: ${r.status}`);
}

// ── «💬 Хочу обговорити» (talk-requests.js) ──────────────────────
// Клієнт передає лише АДРЕСУ запису (клас, пошта батька, id). Текст
// сповіщення складаємо тут із самого запису: функція приймає запити без
// входу, і вільний текст звідти дозволив би писати вчителям що завгодно.
// Позначка notified / replyNotified робить повторний виклик порожнім.
const TALK_REASONS = { grades: 'оцінки знизились', topic: 'не розуміє тему', hw: 'забагато чи заскладне ДЗ',
                       behavior: 'поведінка чи стосунки в класі', other: 'інше' };
// КОПІЯ sameSubj з access.js — змінюєте тут, змініть і там.
// Чи це той самий предмет. Назви приходять із різних місць — матриця
// доступу, розклад із файлу, каталог — і пишуться по-різному: «Укр. мова» і
// «Українська мова», «Англ. мова» і «Англійська мова», чергування «Музика /
// Фізкультура». Точне порівняння тихо відрізало вчителя від сповіщень.
// Правило: однакові після нормалізації; або є спільна частина чергування;
// або слова попарно збігаються, де скорочення (від 3 літер) — початок слова.
function sameSubj(a, b){
  const nz = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const A = nz(a), B = nz(b);
  if(!A || !B) return false;
  if(A === B) return true;
  const pa = A.split(/\s*\/\s*/).filter(x => x.length >= 3), pb = B.split(/\s*\/\s*/).filter(x => x.length >= 3);
  if(pa.length > 1 || pb.length > 1) return pa.some(x => pb.some(y => sameSubj(x, y)));
  const ta = A.split(/[\s.,()\-]+/).filter(Boolean), tb = B.split(/[\s.,()\-]+/).filter(Boolean);
  if(!ta.length || ta.length !== tb.length) return false;
  return ta.every((x, i) => { const y = tb[i]; if(x === y) return true; const s = x.length < y.length ? x : y, l = x.length < y.length ? y : x; return s.length >= 3 && l.startsWith(s); });
}

// Учителі предмета в класі за матрицею доступу; немає — класний керівник
function subjectTeachers(access, heads, cls, subject) {
  const out = [];
  for (const [key, row] of Object.entries(access || {})) {
    const raw = row && row[cls];
    const list = (Array.isArray(raw) ? raw : Object.values(raw || {})).filter(v => typeof v === 'string');
    if (list.some(v => v.trim() === 'Всі предмети' || sameSubj(v, subject))) out.push(key);
  }
  if (!out.length && heads && heads[cls] && heads[cls].teacherEmail) out.push(emailKey(heads[cls].teacherEmail));
  return [...new Set(out)];
}
async function talkPlan(token, type, cls, who, id) {
  const base = `talk_requests/${cls}/${who}/${id}`;
  const meta = await readDb(token, base);
  if (!meta || typeof meta !== 'object') return { note: 'Запиту немає' };
  const done = type === 'talk' ? (meta.notified || meta.status !== 'open') : (meta.replyNotified || meta.status !== 'answered');
  if (done) return { note: 'Уже надіслано' };
  const at = Number(type === 'talk' ? meta.ts : meta.replyTs) || 0;
  if (Date.now() - at > 24 * 3600e3) return { note: 'Запит застарий' };
  const subject = String(meta.subject || '').slice(0, 80);
  if (type === 'talk') {
    // Не більше п'яти сповіщень від однієї родини в класі за добу
    const mine = await readDb(token, `talk_requests/${cls}/${who}`).catch(() => null) || {};
    if (Object.values(mine).filter(r => r && r.notified && Date.now() - Number(r.ts || 0) < 24 * 3600e3).length >= 5)
      return { note: 'Забагато запитів за добу' };
    if (!(await claimFlag(token, `${base}/notified`))) return { note: 'Уже надіслано' };
    const [text, access, heads] = await Promise.all([
      readDb(token, `talk_text/${cls}/${who}/${id}`).catch(() => null), readDb(token, 'teacher_access'), readDb(token, 'class_teachers')]);
    return { emails: subjectTeachers(access, heads, cls, subject), params: { subject, ref: id, reason: TALK_REASONS[text && text.reason] || '' } };
  }
  if (!(await claimFlag(token, `${base}/replyNotified`))) return { note: 'Уже надіслано' };
  return { emails: [meta.byEmail].filter(Boolean), params: { subject, ref: id } };
}

// ── 🔄 Перездачі (parent-student.js → teacher.js) ────────────────
// Як і з «Хочу обговорити»: клієнт передає лише АДРЕСУ заявки
// retake_requests/{клас}/{предмет}/{дата}/{учень}, а що й кому писати —
// сервер бере з бази. Позначка retake_notice/… (клієнтам закрита) робить
// повторний виклик порожнім: один push на заявку і один — на рішення.
//   retake       — учителям предмета в класі (немає — класному керівнику);
//   retake_reply — родині учня: дозволено чи ні.
// Підробити заявку без оцінки не вийде: сервер перевіряє, що оцінка за
// цю дату справді є в дзеркалі учня.
const RETAKE_SUBJ_RE = /^[^.#$\[\]\/]{1,80}$/;
// Ключ оцінки: дата уроку (старі заявки) або sem_{семестр} — ПЕРЕЗДАЧА ЛИШЕ
// СЕМЕСТРОВОЇ (рішення школи, 31.10.2026)
const RETAKE_DATE_RE = /^(\d{4}-\d{2}-\d{2}(__\d{1,2})?|sem_[-_A-Za-z0-9]{1,30})$/;
const isSemKey = k => String(k).startsWith('sem_');
const RETAKE_WHO_RE  = /^[^.#$\[\]\/]{1,120}$/;
const DAY_MS = 24 * 3600e3;
const retakeDay = date => isSemKey(date) ? '' : date.slice(8, 10) + '.' + date.slice(5, 7);
// «24.10 о 10:00 (каб. 12)» — з полів, які ставить лише персонал (правила бази)
function retakeWhen(rec) {
  const d = String(rec.retakeDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return '';
  const t = /^\d{2}:\d{2}$/.test(String(rec.retakeTime || '')) ? ` о ${rec.retakeTime}` : '';
  const n = String(rec.retakeNote || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
  return retakeDay(d) + t + (n ? ` (${n})` : '');
}
async function retakePlan(token, type, cls, subj, date, who) {
  // Кожну частину адреси кодуємо: у назві предмета бувають пробіли, а
  // «?» чи «%» у ключі зламали б адресу запиту до бази
  const enc = (...p) => p.map(encodeURIComponent).join('/');
  const path = enc(cls, subj, date, who);
  const rec = await readDb(token, `retake_requests/${path}`);
  if (!rec || typeof rec !== 'object') return { note: 'Заявки немає' };
  // Оцінку для тексту беремо з дзеркала учня (нижче), а не з заявки:
  // заявку пише родина, і число в ній могло б бути будь-яким
  const params = { subject: subj.slice(0, 80), day: retakeDay(date), value: String(rec.grade ?? '').slice(0, 4), when: retakeWhen(rec), sem: isSemKey(date) };
  if (type === 'retake') {
    if (rec.status !== 'pending') return { note: 'Заявку вже розглянуто' };
    // Свіжа: за позначкою часу, а в старих заявках — за датою подання
    const fresh = rec.ts ? Date.now() - Number(rec.ts) < DAY_MS
      : String(rec.requestDate || '') >= new Date(Date.now() - DAY_MS).toISOString().slice(0, 10);
    if (!fresh) return { note: 'Заявка застара' };
    const g = isSemKey(date)
      ? await readDb(token, `student_semester/${enc(cls, who, date.slice(4), subj)}`).catch(() => null)
      : await readDb(token, `student_grades/${enc(cls, who, date.slice(0, 7), subj, date)}`).catch(() => null);
    if (g == null) return { note: 'Оцінки немає' };
    // Перездати можна будь-яку оцінку (і рівні П/С/Д/В). Ліміт 10% рахує
    // лише браузер, тож сповіщень від однієї дитини з предмета — не
    // більше трьох за добу
    const real = String((g && typeof g === 'object' ? (g.v ?? g.value) : g) ?? '');
    params.value = real.slice(0, 4);
    const all = await readDb(token, `retake_requests/${enc(cls, subj)}`).catch(() => null) || {};
    const recent = Object.values(all).filter(day => day && day[who] && Date.now() - Number(day[who].ts || 0) < DAY_MS).length;
    if (recent > 3) return { note: 'Забагато заявок за добу' };
    if (!(await claimFlag(token, `retake_notice/${path}/req`))) return { note: 'Уже надіслано' };
    const [access, heads] = await Promise.all([readDb(token, 'teacher_access'), readDb(token, 'class_teachers').catch(() => null)]);
    return { emails: subjectTeachers(access, heads, cls, subj), params };
  }
  if (type === 'retake_date') {
    // Дату призначили чи змінили ПІСЛЯ рішення. Позначка — на кожну зміну
    // (за часом зміни), тож нова дата знову дійде, а повтор того самого — ні
    if (rec.status !== 'approved' || !params.when) return { note: 'Дати немає' };
    if (!rec.dateTs || Date.now() - Number(rec.dateTs) > DAY_MS) return { note: 'Зміна застара' };
    if (!(await claimFlag(token, `retake_notice/${path}/date${Math.floor(Number(rec.dateTs))}`))) return { note: 'Уже надіслано' };
    return { family: who, params };
  }
  if (rec.status !== 'approved' && rec.status !== 'rejected') return { note: 'Рішення ще немає' };
  if (!rec.decidedTs || Date.now() - Number(rec.decidedTs) > DAY_MS) return { note: 'Рішення застаре' };
  if (!(await claimFlag(token, `retake_notice/${path}/reply`))) return { note: 'Уже надіслано' };
  return { family: who, params: { ...params, approved: rec.status === 'approved' } };
}

// Старі токени мають одну role/дитину, нові — весь набір. Обидва
// формати читаються одночасно, тому оновлення не вимагає від усіх
// користувачів негайно перевмикати сповіщення.
function roleValues(raw){
  if(typeof raw==='string')return[raw];
  return Array.isArray(raw)?[...raw]:(raw&&typeof raw==='object'?Object.values(raw):[]);
}
function tokenRoles(t) {
  const list = roleValues(t&&t.roles);
  if(t && t.role && !list.includes(t.role)) list.push(t.role);
  return list.filter(Boolean);
}
function tokenHasRole(t, role) { return tokenRoles(t).includes(role); }
function tokenChildren(t) {
  const raw=t&&t.children;
  const list=Array.isArray(raw)?raw:(raw&&typeof raw==='object'?Object.values(raw):[]);
  const good=list.filter(k=>k&&k.class&&(k.studentName||k.studentId));
  if(good.length)return good;
  return t&&t.class&&(t.studentName||t.studentId)
    ?[{class:t.class,studentName:t.studentName||'',studentId:t.studentId||''}]:[];
}
function linkedChildren(raw){
  if(!raw)return[];
  if(typeof raw==='string')return[{studentName:raw,class:'class_2'}];
  const c=raw.children;
  const list=Array.isArray(c)?c:(c&&typeof c==='object'?Object.values(c):[]);
  if(list.length)return list.filter(k=>k&&k.class&&(k.studentName||k.studentId));
  return raw.class&&(raw.studentName||raw.studentId)?[raw]:[];
}
function effectiveChildren(t,parents,students){
  // Якщо сервер прочитав реєстри, вони є джерелом правди. Це одразу
  // припиняє пуші після відв'язки й одразу вмикає їх після прив'язки,
  // навіть якщо інший телефон ще не відкривав портал і токен застарів.
  if((parents&&typeof parents==='object')||(students&&typeof students==='object')){
    const se=emailKey(t&&t.email);
    const fromParent=linkedChildren(parents&&parents[se]);
    if(fromParent.length)return fromParent;
    const st=students&&students[se];
    return st&&st.class&&(st.studentName||st.studentId)?[st]:[];
  }
  return tokenChildren(t);
}

// ── ТОКЕНИ ВСІХ ПРИСТРОЇВ ЛЮДИНИ ────────────────────────────────────
//
// push_tokens/{uid} колись тримав ОДИН токен. Учитель, що увімкнув
// сповіщення на телефоні, заходив у портал зі шкільного компʼютера — і при
// вході токен компʼютера затирав телефонний: на телефон більше нічого не
// приходило. А вихід на будь-якому пристрої видаляв запис цілком.
//
// Тепер пристрої лежать у devices/{ключ} = {token}. Старі записи (одне
// поле token) читаються як раніше, поки людина не зайде з новою версією.
function tokensOf(t){
  if(!t || typeof t !== 'object') return [];
  const dev = (t.devices && typeof t.devices === 'object')
    ? Object.values(t.devices).map(d => d && d.token).filter(Boolean) : [];
  return dev.length ? dev : (t.token ? [t.token] : []);
}

async function findTargets(token, cls, studentName) {
  const [all,parents,students] = await Promise.all([
    readDb(token,'push_tokens'),readDb(token,'parent_links'),readDb(token,'student_links')
  ]);
  if (!all || typeof all !== 'object') return [];
  const out = [];
  for (const uid in all) {
    const t = all[uid];
    if (!tokensOf(t).length) continue;
    const kids=effectiveChildren(t,parents,students);
    if (!kids.some(k=>k.class===cls&&(k.studentName===studentName||k.studentId===studentName))) continue;
    out.push(...tokensOf(t));
  }
  return [...new Set(out)];
}

// Домашнє завдання адресоване КЛАСУ, а не окремій дитині: імені учня тут
// немає й бути не може. Тому окрема вибірка — усі батьки й учні класу.
async function findClassTargets(token, cls) {
  const [all,parents,students] = await Promise.all([
    readDb(token,'push_tokens'),readDb(token,'parent_links'),readDb(token,'student_links')
  ]);
  if (!all || typeof all !== 'object') return [];
  const out = [];
  for (const uid in all) {
    const t = all[uid];
    if (!tokensOf(t).length) continue;
    if (!effectiveChildren(t,parents,students).some(k=>k.class===cls)) continue;
    out.push(...tokensOf(t));
  }
  return [...new Set(out)];
}

// Повідомлення адресоване конкретним людям за поштою, а не класом:
// у розмові можуть бути і вчитель, і директор, і кілька батьків.
//
// ЗВІРЯЄМО ЗА КЛЮЧЕМ ПОШТИ, А НЕ ЗА САМОЮ ПОШТОЮ.
//
// Учасники розмови лежать у базі ключами (`emailKey`: крапки замінені на
// підкреслення), і чат довго слав сюди спробу відновити з них адресу —
// заміною ВСІХ підкреслень назад на крапки. Для `ivan_petrov@gmail.com`
// це давало `ivan.petrov@gmail.com`, тобто чужу адресу: жоден токен не
// збігався, сервер відповідав «0 надіслано», і людина просто не
// отримувала сповіщень про повідомлення. Мовчки, без жодної помилки.
//
// Відновити адресу з ключа неможливо в принципі — перетворення однобічне.
// Тому порівнюємо в один бік: обидві сторони зводимо до ключа. Клієнт
// може слати і ключ, і справжню адресу — результат той самий.
const emailKey = (e) => String(e || '').trim().toLowerCase().replace(/\./g, '_');
// Сьогодні за Варшавою (сервер Netlify живе в UTC)
function warsawToday(){
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
// Пристрої директора й адміністрації (банк ідей)
async function findAdminTargets(token) {
  const all = await readDb(token, 'push_tokens') || {};
  const out = [];
  for (const uid in all) {
    const t = all[uid];
    if (tokenHasRole(t, 'director') || tokenHasRole(t, 'administrator')) out.push(...tokensOf(t));
  }
  return [...new Set(out)];
}
// Звернення має існувати, бути новим і ще не оголошеним. Позначка
// ideas_notice/{id} ставиться рівно один раз — повторний чи чужий виклик
// з тим самим id нікому нічого не надішле. Анонімного запиту без запису
// в базі (а писати туди можна лише після входу) сервер не прийме.
const IDEA_GAP_MS = 2 * 60 * 1000;
async function ideaPlan(token, id) {
  const rec = await readDb(token, `ideas/${id}`);
  if (!rec || typeof rec !== 'object') return { note: 'Звернення немає' };
  if (rec.status && rec.status !== 'new') return { note: 'Уже розглянуто' };
  if (!(await claimFlag(token, `ideas_notice/${id}`))) return { note: 'Уже надіслано' };
  // Захист від флуду: звернення анонімні, тож обмежити «одного автора»
  // неможливо. Обмежуємо самі сповіщення: не частіше раз на IDEA_GAP_MS.
  // Звернення все одно в скриньці й у дзвіночку директора — губиться
  // лише зайвий push.
  const last = Number(await readDb(token, 'ideas_last_push').catch(() => 0)) || 0;
  if (Date.now() - last < IDEA_GAP_MS) return { note: 'Сповіщення надіслано нещодавно' };
  await fetch(`${DB}/ideas_last_push.json?access_token=${encodeURIComponent(token)}`, { method: 'PUT', body: String(Date.now()) }).catch(() => {});
  return { kind: String(rec.kind || '') };
}
// ВІДПОВІДЬ ШКОЛИ АВТОРУ (idea_reply). Хто автор, сервер дізнається лише
// для тих, хто сам поставив галочку «Зберігати в акаунті»
// (idea_mine/{uid}/{id}, ideas-account.js). Решта авторів анонімні й для
// сервера — їм відповідь видно лише на пристрої, з якого писали, або за
// кодом звернення. Звʼязок uid ↔ звернення нікуди не пишемо й не логуємо.
async function ideaReplyPlan(token, id) {
  const rec = await readDb(token, `ideas/${id}`);
  if (!rec || typeof rec !== 'object' || !rec.reply) return { note: 'Відповіді немає' };
  const ts = Number(rec.replyTs) || 0;
  if (Date.now() - ts > 24 * 3600e3) return { note: 'Відповідь застара' };
  if (!(await claimFlag(token, `ideas_notice/${id}_r${Math.floor(ts)}`))) return { note: 'Уже надіслано' };
  const mine = await readDb(token, 'idea_mine').catch(() => null) || {};
  const owners = Object.keys(mine).filter(uid => mine[uid] && typeof mine[uid] === 'object' && mine[uid][id]);
  if (!owners.length) return { targets: [] };
  const recs = await Promise.all(owners.map(uid => readDb(token, `push_tokens/${uid}`).catch(() => null)));
  return { targets: [...new Set(recs.flatMap(tokensOf))] };
}
async function findByEmails(token, emails) {
  const all = await readDb(token, 'push_tokens');
  if (!all || typeof all !== 'object') return [];
  const want = new Set(emails.map(emailKey));
  const out = [];
  for (const uid in all) {
    const t = all[uid];
    if (!t || !t.email || !tokensOf(t).length) continue;
    if (want.has(emailKey(t.email))) out.push(...tokensOf(t));
  }
  return [...new Set(out)];
}

// Оголошення. Окрема вибірка, хоч і схожа на решту — і ось чому.
//
// Раніше новини йшли тим самим шляхом, що й меню (findMealTargets), і це
// давало ДВІ помилки одночасно.
//
// ПЕРША: клас ігнорувався. Оголошення «завтра 3-А їде в театр» летіло
// всім батькам школи — сотні людей отримували чуже.
//
// ДРУГА: у вибірці меню стоїть відсів «дитина не харчується — не
// турбуємо». Для меню це доречно, для оголошень — ні. Родини, які
// відмовилися від обідів, не отримували шкільних оголошень узагалі, і
// побачити цей звʼязок ззовні було неможливо.
// КІЛЬКА КЛАСІВ. Оголошення може йти кільком класам одразу («Молодша
// школа» 1–5, «Старша» 6–11 або вибрані галочками). Кому саме — беремо з
// САМОГО оголошення в базі (за ref), а не з запиту: функція приймає
// запити без входу, і довіряти списку класів від браузера не варто.
// Запит — лише запасний шлях, коли оголошення ще не прочиталося.
// null — уся школа; [] — нікому (невідомий адресат не стає «усім»).
const NEWS_CLS_RE = /^class_([1-9]|1[01])$/;
function newsClassesFromRecord(a) {
  if (!a || typeof a !== 'object') return undefined;
  if (a.scope === 'school') return null;
  if (a.scope === 'classes') return Object.keys(a.classes && typeof a.classes === 'object' ? a.classes : {})
    .filter(c => a.classes[c] === true && NEWS_CLS_RE.test(c));
  return NEWS_CLS_RE.test(String(a.class || '')) ? [a.class] : [];
}
// Підпис оголошення в сповіщенні — як scopeLabel у news.js
const NEWS_ALL = Array.from({ length: 11 }, (_, i) => `class_${i + 1}`);
function newsLabel(a, list) {
  if (a.scope === 'school') return 'Вся школа';
  const l = [...list].sort((x, y) => parseInt(x.slice(6)) - parseInt(y.slice(6)));
  const same = m => l.length === m.length && l.every((x, i) => x === m[i]);
  if (same(NEWS_ALL.slice(0, 5))) return 'Молодша школа';
  if (same(NEWS_ALL.slice(5))) return 'Старша школа';
  if (same(NEWS_ALL)) return 'Усі класи';
  const n = c => c.replace('class_', '');
  return l.length <= 1 ? `${n(l[0] || '')} клас` : 'Класи: ' + l.map(n).join(', ');
}
async function findNewsTargets(token, classes) {
  const [all,parents,students] = await Promise.all([
    readDb(token,'push_tokens'),readDb(token,'parent_links'),readDb(token,'student_links')
  ]);
  if (!all || typeof all !== 'object') return [];
  // Старий виклик рядком: 'ALL' — уся школа, інакше один клас
  if (typeof classes === 'string') classes = classes && classes !== 'ALL' ? [classes] : null;
  const want = Array.isArray(classes) ? new Set(classes) : null;
  const out = [];
  for (const uid in all) {
    const t = all[uid];
    if (!tokensOf(t).length) continue;
    const kids=effectiveChildren(t,parents,students);
    if (!kids.length) continue;
    if (want&&!kids.some(k=>want.has(k.class))) continue;
    out.push(...tokensOf(t));
  }
  return [...new Set(out)];
}

// Меню стосується всіх одразу, тому шлемо однією розсилкою: 165 окремих
// викликів функції поклали б і ліміти Netlify, і квоту FCM.
// ХАРЧУВАННЯ — ЦЕ НЕ ЛИШЕ ОБІД.
//
// Тут стояла одна перевірка: plan.lunch === false — значить не харчується,
// не турбуємо. Але дитина може не обідати й при цьому щодня брати
// підвечірок або сніданок. Такі родини не отримували жодного сповіщення
// про оновлення меню — хоча підвечірок у тому меню теж є.
//
// Мовчання тут особливо підступне: ніхто не скаржиться на сповіщення,
// які не прийшли. Тому відсіюємо лише тих, хто не бере НІЧОГО.
function takesAnyMeal(plan){
  if(!plan) return true;                 // не відповідали — не наша справа вирішувати за них
  if(plan.lunch !== false) return true;
  return ['snack','breakfast'].some(k => plan[k] && plan[k] !== 'no');
}

async function findMealTargets(token) {
  const [all, plansRaw,parents,students] = await Promise.all([
    readDb(token, 'push_tokens'),
    readDb(token, 'meal_plan'),readDb(token,'parent_links'),readDb(token,'student_links')
  ]);
  const plans = plansRaw || {};
  if (!all || typeof all !== 'object') return [];
  const out = [];
  for (const uid in all) {
    const t = all[uid];
    if (!tokensOf(t).length) continue;
    const kids=effectiveChildren(t,parents,students);
    if (!kids.length) continue;
    // Для кількох дітей достатньо, щоб харчувалася хоча б одна. Один токен
    // однаково отримає одне повідомлення, дублювати його по дітях не треба.
    const eats=kids.some(k=>{
      const byClass=plans[k.class]||{};
      const plan=(k.studentId&&byClass[k.studentId])||byClass[k.studentName];
      return takesAnyMeal(plan);
    });
    if(!eats)continue;
    out.push(...tokensOf(t));
  }
  return [...new Set(out)];
}

// ── Хто цього дня веде уроки в класі ──
// КОПІЯ lessonTeachersOn з access.js (сервер не імпортує модулі браузера).
// Змінюєте тут — змініть і там; tests-access.mjs звіряє обидві.
const NO_NOTIFY_RE = /басейн|плаванн/i;
const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ALL_SUBJECTS = 'Всі предмети';
function itemNames(item){
  const alt = item && item.alt ? (Array.isArray(item.alt) ? item.alt : Object.values(item.alt))
    .map(x => typeof x === 'string' ? x : (x && x.ua) || '').map(s => String(s).trim()).filter(Boolean) : [];
  if(alt.length > 1) return alt;
  const raw = item && (typeof item.subject === 'object' ? (item.subject && item.subject.ua) : item.subject);
  const s = String(raw || '').trim();
  if(!s) return [];
  const p = s.split(/\s+\/\s+/).map(x => x.trim()).filter(Boolean);
  return p.length > 1 ? p : [s];
}
function lessonTeachersOn({ lessons, access, heads, subs, cls, weekday, keyOf }){
  const out = new Set();
  const head = heads && heads[cls] && heads[cls].teacherEmail;
  if(head) out.add(keyOf(head));
  if(!lessons || typeof lessons !== 'object' || !Object.keys(lessons).length) return { keys: out, known: false };
  const raw = lessons[WEEK[weekday]] || [];
  // Array.from, а не map: Firebase віддає «дірявий» масив, коли якийсь
  // номер уроку пропущено, а map дірки зберігає — і перебір падав.
  const slots = Array.isArray(raw) ? Array.from(raw, (s, i) => [String(i), s]) : (raw && typeof raw === 'object' ? Object.entries(raw) : []);
  const nm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const holders = name => Object.entries(access || {}).filter(([, row]) => {
    const l = row && row[cls];
    return (Array.isArray(l) ? l : Object.values(l || {})).some(v => typeof v === 'string' && (v.trim() === ALL_SUBJECTS || sameSubj(v, name)));
  }).map(([k]) => k);
  for(const [idx, slot] of slots){
    const items = Array.isArray(slot) ? slot : (slot && typeof slot === 'object' && Object.keys(slot).length ? [slot] : []);
    for(const it of items){
      if(!it || typeof it !== 'object' || it.type === 'break' || it.type === 'extra') continue;
      for(const name of itemNames(it)){
        if(NO_NOTIFY_RE.test(name)) continue;
        const s = subs || {};
        const cover = (s[idx] && sameSubj(s[idx].subject, name)) ? s[idx] : (s.any && sameSubj(s.any.subject, name)) ? s.any : null;
        if(cover && cover.subEmail){ out.add(keyOf(cover.subEmail)); continue; }
        if(it.teacherEmail){ out.add(keyOf(it.teacherEmail)); continue; }
        holders(name).forEach(k => out.add(k));
      }
    }
  }
  return { keys: out, known: true };
}

// Родина попереджає вчителів свого класу, а не інші родини.
// Клас у токені вчителя не є призначенням: звіряємо реєстр і матрицю.
//
// І НЕ ВСІХ УЧИТЕЛІВ КЛАСУ, А ТИХ, ХТО ЦЬОГО ДНЯ ТАМ ВЕДЕ УРОК. Учитель з
// одним уроком у пʼятницю отримував сповіщення про клас щоранку, а супровід
// на басейн — узагалі ні до чого. Класний керівник — завжди. Якщо розкладу
// класу немає, лишається старе правило «усім з доступом» — краще зайве
// сповіщення, ніж жодного.
// 🌙 Чи записала родина це повідомлення в тихі години (21:00–7:00) — тоді
// класний керівник отримає його о 7:00 разом з іншими нічними
// (absence-digest.js). Час — із самого запису в базі, як і в ранковій
// розсилці. Немає класного керівника — не відкладаємо (сповіщення йде
// вчителям уроків, ранкової розсилки для них немає).
async function deferredToMorning(token, cls, date, studentName) {
  // Ранкова розсилка працює лише в будні: про суботу/неділю — не відкладаємо
  const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (!(wd >= 1 && wd <= 5)) return false;
  const [heads, list] = await Promise.all([readDb(token, `class_teachers/${cls}`).catch(() => null),
                                           readDb(token, `students_list/${cls}`).catch(() => null)]);
  if (!heads || !heads.teacherEmail) return false;
  const sid = Object.keys(list || {}).find(k => list[k] === studentName);
  for (const key of [sid, studentName].filter(Boolean)) {
    if (/[.#$\[\]\/]/.test(key)) continue;
    const r = await readDb(token, `attendance/${cls}/${date}/${key}/all`).catch(() => null);
    if (r && ['parent', 'student'].includes(r.markedBy)) return isQuiet(Number(r.ts) || 0);
  }
  return false;
}
// ДЗ ЗАДАНО на уроці `from` — на який день його робити: наступний урок цього
// предмета за розкладом класу, без свят і канікул. Те саме правило, що й
// nextLessonDate у common.js (батьки бачать «зробити до …»), тож у сповіщенні
// і в кабінеті — однакова дата. Повертає «чт, 11.12» або ''.
const DOW_UA = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const WEEK_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function nextLessonOn(lessons, years, subject, from, horizon = 21) {
  const want = String(subject || '').trim().toLowerCase();
  if (!lessons || !want || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return '';
  const dt = new Date(`${from}T12:00:00Z`);
  for (let i = 1; i <= horizon; i++) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    const ds = dt.toISOString().slice(0, 10);
    if (noSchool(ds, years)) continue;
    const raw = lessons[WEEK_EN[dt.getUTCDay()]];
    const slots = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.values(raw) : []);
    const flat = []; slots.forEach(s => Array.isArray(s) ? flat.push(...s) : (s && flat.push(s)));
    const hit = flat.some(l => {
      if (!l || l.type === 'break') return false;
      const sn = (l.subject && l.subject.ua) ? l.subject.ua : l.subject;
      return typeof sn === 'string' && sn.trim().toLowerCase() === want;
    });
    if (hit) return `${DOW_UA[dt.getUTCDay()]}, ${ds.slice(8, 10)}.${ds.slice(5, 7)}`;
  }
  return '';
}
async function hwDue(token, cls, subject, from) {
  if (!/^class_\d{1,2}$/.test(cls) || !from) return '';
  const [lessons, years] = await Promise.all([readDb(token, `schedules/${cls}/lessons`).catch(() => null),
                                              readDb(token, 'academic_year').catch(() => null)]);
  return nextLessonOn(lessons, years, subject, from);
}
async function findTeacherTargets(token, cls, date) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? date : warsawToday();
  const [all, access, heads, approved, lessons, subs] = await Promise.all([
    readDb(token, 'push_tokens'), readDb(token, 'teacher_access'),
    readDb(token, 'class_teachers'),readDb(token,'pre_approved_roles'),
    readDb(token, `schedules/${cls}/lessons`).catch(() => null),
    readDb(token, `substitutions/${day}/${cls}`).catch(() => null)
  ]);
  const [y, m, d] = day.split('-').map(Number);
  const plan = lessonTeachersOn({ lessons, access, heads, subs, cls, weekday: new Date(Date.UTC(y, m - 1, d)).getUTCDay(), keyOf: emailKey });
  const head = emailKey(heads?.[cls]?.teacherEmail);
  const roles = ['teacher', 'class_teacher', 'art_school_teacher', 'music_teacher', 'master_class_teacher'];
  // ОДРАЗУ — ЛИШЕ КЛАСНОМУ КЕРІВНИКУ (прохання вчителів, 08.12.2026).
  // Предметникам повідомлення родин приходять одним пушем перед їхнім
  // уроком у цьому класі, на перерві — netlify/functions/absence-digest.js.
  // Класного керівника не призначено — як раніше, учителям уроків цього
  // дня: краще зайве сповіщення, ніж жодного.
  const onlyHead = !!head;
  return [...new Set(Object.values(all || {}).filter(t => {
    if (!tokensOf(t).length || !t.email) return false;
    const key = emailKey(t.email);
    const actual=(approved&&typeof approved==='object')?roleValues(approved[key]):tokenRoles(t);
    if(!roles.some(r=>actual.includes(r)))return false;
    if(onlyHead) return key === head;
    if(plan.known) return plan.keys.has(key);
    const assigned = access?.[key]?.[cls];
    const subjects = Array.isArray(assigned) ? assigned : Object.values(assigned || {});
    return key === head || subjects.some(v => typeof v === 'string' && v.trim());
  }).flatMap(tokensOf))];
}

// Тексти подій. Імена дітей у сповіщення не пишемо: воно з'являється на
// екрані блокування, де його може побачити хто завгодно.
const EVENTS = {
  // Оцінка за минулий день — з датою («за 02.12»): учитель часто довиставляє
  // оцінки заднім числом, і батьки думали, що це за сьогоднішній урок.
  // p.day — лише коли дата не сьогоднішня (див. build вище).
  grade:      (p) => ({ title: '📊 Нова оцінка', body: `${p.subject || 'Предмет'}: ${p.value || ''}`.trim() + (p.day ? ` · за ${p.day}` : ''), tag: 'grade' }),
  // Семестрова (журнал → стовпець 🎓 або «Підсумкові оцінки»). value вже
  // з назвою семестру: «9 · I семестр». Тег — свій на дитину й предмет:
  // семестрові з кількох предметів чи двох дітей не заміняють одна одну,
  // а виправлення тієї ж оцінки заміняє попереднє сповіщення.
  semester:   (p) => ({ title: '🎓 Семестрова оцінка', body: `${p.subject || 'Предмет'} — ${p.value || ''}`.trim(), tag: 'semester-' + (p.subjTag || 'x') }),
  absence:    (p) => ({ title: '🚨 Відсутність на уроці', body: `Учитель відмітив відсутність${p.subject ? ' — ' + p.subject : ''}`, tag: 'absence' }),
  late:       (p) => ({ title: '⏰ Запізнення на урок', body: `Учитель відмітив запізнення${p.subject ? ' — ' + p.subject : ''}`, tag: 'late' }),
  // СПЕРШУ — ХТО, ПОТІМ — ЩО. Учитель на уроці бачить сповіщення краєм ока:
  // «Учень запізнюється» змушувало відкривати портал, щоб дізнатися, хто
  // саме. Тепер у заголовку дитина і клас, у тексті — що сталося.
  // Причину відсутності («через хворобу») не пишемо: сповіщення видно на
  // екрані блокування. Хвилини запізнення — пишемо, вони нічого не
  // розкривають і саме їх учитель хоче знати.
  // tag — окремий на кожну дитину: раніше тег був спільний, і друге
  // сповіщення тихо заміняло перше.
  attendance_report: (p) => ({
    title: [p.student, p.clsLabel].filter(Boolean).join(', ') || 'Учень',
    body: (p.value === 'late' ? `⏰ Запізнюється${p.reason ? ' ' + p.reason : ''}` : '🚨 Не буде на уроках')
          + (p.day ? ` · ${p.day}` : ''),
    tag: 'attendance-report-' + (p.tagKey || 'x') }),
  comment:    (p) => ({ title: '💬 Коментар учителя', body: p.subject ? `Новий коментар: ${p.subject}` : 'Новий коментар у щоденнику', tag: 'comment' }),
  // НА ЯКИЙ ДЕНЬ ДЗ: наступний урок цього предмета (як «зробити до» у батьків).
  // Не знайшли в розкладі — кажемо хоча б, від якого дня завдання (якщо не сьогодні).
  homework:   (p) => ({ title: '📚 Нове завдання',
                        body: p.due ? `${p.subject || 'Предмет'}: ДЗ на ${p.due}`
                                    : `${p.subject || 'Предмет'}: задано домашнє завдання${p.day ? ` · від ${p.day}` : ''}`, tag: 'hw' }),
  chat:       (p) => ({ title: '💬 Нове повідомлення',
                        body: `${p.subject || 'Школа'}: ${p.value || 'Відкрийте портал, щоб прочитати'}`,
                        tag: 'chat' }),
  // Сповіщення йде на КОЖНЕ оголошення. Важливе відрізняється заголовком,
  // нагадування (кнопка «🔔 Нагадати» під оголошенням) — теж. tag свій на
  // кожне оголошення: інакше друге тихо заміняло б перше в шторці.
  news:       (p) => ({ title: p.remind ? '🔔 Нагадування про оголошення'
                               : p.important ? '❗ Важливе оголошення' : '📣 Оголошення школи',
                        body: `${p.subject ? p.subject + ': ' : ''}${p.value || 'Нове оголошення в кабінеті'}`,
                        tag: 'news' + (p.ref ? '-' + p.ref : '') }),
  // Нагадування директора вчителю про незаповнений журнал. Текст складаємо
  // ТУТ і лише з чисел: функція приймає запити без входу, тож вільний текст
  // «від директора» дозволив би будь-кому розсилати вчителям що завгодно.
  reminder:   (p) => ({ title: '📝 Нагадування про журнал',
                        body: 'Не заповнено: ' + ([p.topics && `тем — ${p.topics}`, p.hw && `ДЗ — ${p.hw}`,
                                                   p.grades && `класів без оцінок — ${p.grades}`].filter(Boolean).join(', ') || 'записи')
                              + '. Відкрийте портал і допишіть.',
                        tag: 'reminder' }),
  // 💡 Банк ідей: нове анонімне звернення — директору й адміністрації.
  // Текст складаємо ТУТ лише з виду звернення (бере сервер із бази):
  // жодного тексту від клієнта, жодного слова про автора.
  idea_reply: (p) => ({ title: '💡 Школа відповіла на ваше звернення',
                        body: 'Відповідь — у «Банку ідей», розділ «Мої звернення»',
                        tag: 'idea-reply-' + (p.ref || 'x') }),
  idea:       (p) => ({ title: '💡 Банк ідей',
                        body: ({ idea: 'Нова ідея', complaint: 'Нова скарга', thanks: 'Нова подяка' }[p.kind] || 'Нове звернення') + ' — відкрийте портал',
                        tag: 'idea' + (p.ref ? '-' + p.ref : '') }),
  // Імені дитини немає: сповіщення видно на заблокованому екрані
  talk:       (p) => ({ title: '💬 Батьки просять звʼязатися',
                        body: `${p.clsLabel ? p.clsLabel + ' · ' : ''}${p.subject || 'Предмет'}${p.reason ? ': ' + p.reason : ''}`,
                        tag: 'talk' + (p.ref ? '-' + p.ref : '') }),
  // Імені дитини в сповіщенні вчителю немає: видно на заблокованому екрані
  retake:     (p) => ({ title: '🔄 Заявка на перездачу',
                        body: `${p.clsLabel ? p.clsLabel + ' · ' : ''}${p.subject || 'Предмет'}${p.value ? `: ${p.sem ? 'семестрова ' : ''}оцінка ${p.value}` : ''}${p.day ? ` від ${p.day}` : ''}`,
                        tag: 'retake' + (p.tagKey ? '-' + p.tagKey : '') }),
  retake_reply: (p) => ({ title: p.approved ? '✅ Перездачу дозволено' : '❌ Перездачу не дозволено',
                        body: `${p.subject || 'Предмет'}${p.value ? `: ${p.sem ? 'семестрова ' : ''}оцінка ${p.value}` : ''}${p.day ? ` від ${p.day}` : ''}`
                              + (p.approved ? (p.when ? ` — перездача ${p.when}` : ' — дату вчитель повідомить') : ''),
                        tag: 'retake-reply' + (p.tagKey ? '-' + p.tagKey : '') }),
  retake_date: (p) => ({ title: '📅 Перездачу призначено',
                        body: `${p.subject || 'Предмет'}${p.value ? ` (${p.sem ? 'семестрова ' : ''}оцінка ${p.value}${p.day ? ` від ${p.day}` : ''})` : ''}: ${p.when || 'дата в кабінеті'}`,
                        tag: 'retake-date' + (p.tagKey ? '-' + p.tagKey : '') }),
  talk_reply: (p) => ({ title: '💬 Учитель відповів',
                        body: `${p.subject || 'Предмет'}: відповідь на ваш запит — у кабінеті`,
                        tag: 'talk-reply' + (p.ref ? '-' + p.ref : '') }),
  menu:       (p) => ({ title: p.value === 'upd' ? '🍽️ Меню змінено' : '🍽️ Меню опубліковано',
                        body: p.value === 'upd' ? `Кухня оновила меню${p.subject ? ' на ' + p.subject : ''}`
                                                : `Меню${p.subject ? ' на ' + p.subject : ''} вже в кабінеті`,
                        tag: 'menu' })
};

exports._test = { lessonTeachersOn, sameSubj, newsClassesFromRecord, retakePlan, nextLessonOn };

exports.handler = async (event) => {
  const origin = event.headers.origin || event.headers.Origin || '';
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors(origin) };
  if (event.httpMethod !== 'POST') return fail(405, 'Метод не підтримується', origin);
  // Origin ОБОВ'ЯЗКОВИЙ. Раніше перевірка стояла під `if (origin)`, тож
  // запит без цього заголовка проходив: браузер його шле завжди, а curl
  // чи бот — ні. Для розсилки сповіщень це особливо неприємно: чужий
  // скрипт міг надіслати push усім батькам школи.
  {
    let host = ''; try { host = new URL(origin || '').hostname; } catch (e) {}
    if (!host || !ALLOWED_HOSTS.includes(host))
      return fail(403, 'Запит із невідомого джерела', origin);
  }
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) return fail(500, 'Сповіщення не налаштовані: потрібна змінна FIREBASE_SERVICE_ACCOUNT', origin);

  let sa, body;
  try { sa = JSON.parse(raw); } catch (e) { return fail(500, 'FIREBASE_SERVICE_ACCOUNT — некоректний JSON', origin); }
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return fail(400, 'Некоректний запит', origin); }

  const build = EVENTS[body.type];
  if (!build) return fail(400, 'Невідомий тип події', origin);
  // Чат адресується поштами (body.to), меню й новини — усій школі.
  // Ні тим, ні тим клас та імʼя учня не потрібні.
  const isBroadcast = body.type === 'menu' || body.type === 'news' || body.type === 'chat' || body.type === 'reminder';
  // ДЗ — подія класу: потрібен клас, але не потрібне (і не передається) імʼя учня.
  const isClassWide = body.type === 'homework';
  // Запит батька вчителю / відповідь: лише адреса запису в базі
  const isTalk = body.type === 'talk' || body.type === 'talk_reply';
  const talkWho = String(body.who || ''), talkId = String(body.ref || '');
  const isIdea = body.type === 'idea';
  const isIdeaReply = body.type === 'idea_reply';
  const isRetake = body.type === 'retake' || body.type === 'retake_reply' || body.type === 'retake_date';
  const rSubj = String(body.subject || ''), rDate = String(body.date || ''), rWho = String(body.who || '');
  if ((isIdea || isIdeaReply) && !/^[a-z0-9]{20,32}$/.test(String(body.ref || ''))) return fail(400, 'Некоректне звернення', origin);
  const cls = String(body.class || '').slice(0, 20);
  const studentName = String(body.studentName || '').slice(0, 120);
  if (isClassWide && !cls) return fail(400, 'Не вказано клас', origin);
  if (isTalk && !(/^class_\d{1,2}$/.test(cls) && /^[^.#$\[\]\/]{3,200}$/.test(talkWho) && /^[-_A-Za-z0-9]{1,40}$/.test(talkId)))
    return fail(400, 'Некоректна адреса запиту', origin);
  if (isRetake && !(/^class_\d{1,2}$/.test(cls) && RETAKE_SUBJ_RE.test(rSubj) && RETAKE_DATE_RE.test(rDate) && RETAKE_WHO_RE.test(rWho)))
    return fail(400, 'Некоректна адреса заявки', origin);
  if (!isBroadcast && !isClassWide && !isTalk && !isIdea && !isIdeaReply && !isRetake && (!cls || !studentName))
    return fail(400, 'Не вказано клас або учня', origin);
  if ((body.type === 'chat' || body.type === 'reminder') && !(Array.isArray(body.to) && body.to.length))
    return fail(400, 'Не вказано, кому надсилати', origin);

  // Для повідомлення про відсутність/запізнення: дата й хвилини — лише
  // у відомому вигляді. Функція приймає запити без входу, тож вільний
  // текст сюди не пускаємо.
  const reportDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || '')) ? String(body.date) : '';
  const lateReason = String(body.reason || '');
  let msg = build({
    subject: String(body.subject || '').slice(0, 80),
    // Лічильники для нагадування — лише цілі числа 0…999
    topics: /^\d{1,3}$/.test(String(body.topics ?? '')) ? Number(body.topics) : 0,
    hw:     /^\d{1,3}$/.test(String(body.hw ?? '')) ? Number(body.hw) : 0,
    grades: /^\d{1,3}$/.test(String(body.grades ?? '')) ? Number(body.grades) : 0,
    // Лише прапорці й id у відомому вигляді: функція приймає запити без входу
    important: body.important === true,
    remind: body.remind === true,
    ref: /^[-_A-Za-z0-9]{1,40}$/.test(String(body.ref || '')) ? String(body.ref) : '',
    // 120, а не 20: ліміт ставився під оцінку («12»), але сюди приходить
    // і текст на кшталт «нове повідомлення» — його різало на півслові.
    value: String(body.value || '').slice(0, 120),
    student: studentName,
    clsLabel: /^class_\d{1,2}$/.test(cls) ? cls.replace('class_', '') + ' клас' : '',
    reason: /^(на \d{1,2} хвилин|до \d{1,2}-го уроку)$/.test(lateReason) ? lateReason : '',
    // Сьогоднішню дату не пишемо — «· 24.09» у день самого уроку лише
    // заважає; інший день (зазвичай завтра) показуємо.
    day: reportDate && reportDate !== warsawToday()
      ? reportDate.slice(8, 10) + '.' + reportDate.slice(5, 7) : '',
    tagKey: crypto.createHash('sha1').update(cls + '|' + studentName).digest('hex').slice(0, 12),
    // Дитина + предмет: двоє дітей в одній родині з тієї ж математики —
    // два різні сповіщення; виправлена оцінка того ж предмета — заміняє стару
    subjTag: crypto.createHash('sha1').update(cls + '|' + studentName + '|' + String(body.subject || '')).digest('hex').slice(0, 12)
  });

  if (!body.idToken) return fail(401, 'Немає підтвердження входу — оновіть сторінку й увійдіть знову', origin);
  try {
    const me = await verifyIdToken(body.idToken);
    if (!me) return fail(401, 'Вхід не підтверджено — оновіть сторінку й увійдіть знову', origin);
    const token = await getAccessToken(sa);
    const meRec = await readDb(token, `users/${me.uid}`);
    const roles = rolesOf(meRec);
    if (!mayNotify(body.type, roles, !!body.probe)) {
      console.log(`[notify] ${body.type}: відмовлено (ролі: ${roles.join(',') || 'немає'})`);
      return fail(403, 'Немає права надсилати такі сповіщення', origin);
    }
    // ВІДСУТНІСТЬ ВІД БАТЬКІВ — лише про власну дитину. Імʼя учня стоїть у
    // заголовку сповіщення вчителю, тож без цієї звірки будь-хто зі школи міг
    // слати вчителям будь-якого класу push із власним «заголовком».
    if (body.type === 'attendance_report') {
      const se = emailKey(me.email);
      const [pl, sl] = await Promise.all([readDb(token, `parent_links/${se}`).catch(() => null),
                                          readDb(token, `student_links/${se}`).catch(() => null)]);
      const kids = effectiveChildren({ email: me.email }, { [se]: pl }, { [se]: sl });
      if (!kids.some(k => k.class === cls && String(k.studentName || '') === studentName)) {
        console.log(`[notify] attendance_report: дитина не привʼязана до відправника`);
        return fail(403, 'Можна повідомляти лише про свою дитину', origin);
      }
    }
    // ЧАТ: лише «Імʼя: нове повідомлення». Імʼя — з профілю відправника,
    // текст — з короткого переліку. Інакше будь-хто зі школи міг би слати
    // вчителям і батькам push із власним текстом від чужого імені.
    if (body.type === 'chat') {
      const who = [meRec && meRec.firstName, meRec && meRec.lastName]
        .filter(x => typeof x === 'string' && x.trim()).join(' ').trim().slice(0, 60);
      const CHAT_TEXTS = ['нове повідомлення', 'тестове сповіщення'];
      // Без імені в профілі — роль, але не імʼя дитини (воно на екрані блокування)
      const fallback = meRec && meRec.role === 'parent' ? 'Батьки' : meRec && meRec.role === 'student' ? 'Учень' : 'Школа';
      msg = build({ subject: who || fallback,
                    value: CHAT_TEXTS.includes(String(body.value || '')) ? String(body.value) : CHAT_TEXTS[0] });
    }
    // Діагностика: чи взагалі є кому слати. Без цього «0 надіслано» не
    // відрізнити від зламаних ключів.
    if (body.probe) {
      const all = await readDb(token, 'push_tokens');
      const list = all && typeof all === 'object' ? Object.values(all) : [];
      const eligible = list.filter(t => tokensOf(t).length && (t.role === 'parent' || t.role === 'student'));
      return { statusCode: 200, headers: cors(origin), body: JSON.stringify({
        ok: true, project: sa.project_id, tokens: list.length, eligible: eligible.length
      }) };
    }
    let replyTargets = null;
    if (isIdeaReply) {
      const plan = await ideaReplyPlan(token, String(body.ref));
      if (!plan.targets) return { statusCode: 200, headers: cors(origin), body: JSON.stringify({ sent: 0, note: plan.note }) };
      replyTargets = plan.targets;
      msg = build({ ref: String(body.ref) });
    }
    if (isIdea) {
      const plan = await ideaPlan(token, String(body.ref));
      if (!plan.kind && plan.note) return { statusCode: 200, headers: cors(origin), body: JSON.stringify({ sent: 0, note: plan.note }) };
      msg = build({ kind: plan.kind, ref: String(body.ref) });
    }
    const msgRef = /^[-_A-Za-z0-9]{1,40}$/.test(String(body.ref || '')) ? String(body.ref) : '';
    // ОГОЛОШЕННЯ — ЛИШЕ ТЕ, ЩО Є В БАЗІ. Кому, який текст і чи «важливе» —
    // беремо із запису announcements/{ref}, а не з запиту. Запис створено
    // за правилами бази (учитель — лише своїм класам), тож і push повторює
    // їх; власного тексту «від школи» в запиті ніхто не підставить.
    let newsClasses;
    if (body.type === 'news') {
      const rec = msgRef ? await readDb(token, `announcements/${msgRef}`).catch(() => null) : null;
      newsClasses = newsClassesFromRecord(rec);
      if (newsClasses === undefined)
        return { statusCode: 200, headers: cors(origin), body: JSON.stringify({ sent: 0, note: 'Оголошення не знайдено' }) };
      msg = build({ subject: newsLabel(rec, newsClasses || []),
                    value: String(rec.title || String(rec.text || '').slice(0, 60)).slice(0, 120),
                    important: rec.important === true, remind: body.remind === true, ref: msgRef });
    }
    let retake = null;
    if (isRetake) {
      retake = await retakePlan(token, body.type, cls, rSubj, rDate, rWho);
      if (!retake.emails && !retake.family) return { statusCode: 200, headers: cors(origin), body: JSON.stringify({ sent: 0, note: retake.note }) };
      msg = build({ ...retake.params, clsLabel: cls.replace('class_', '') + ' клас',
                    tagKey: crypto.createHash('sha1').update(cls + '|' + rSubj + '|' + rDate + '|' + rWho).digest('hex').slice(0, 12) });
    }
    let talk = null;
    if (isTalk) {
      talk = await talkPlan(token, body.type, cls, talkWho, talkId);
      if (!talk.emails) return { statusCode: 200, headers: cors(origin), body: JSON.stringify({ sent: 0, note: talk.note }) };
      msg = build({ ...talk.params, clsLabel: cls.replace('class_', '') + ' клас' });
    }
    if (body.type === 'homework') {
      msg = build({ subject: String(body.subject || '').slice(0, 80),
        due: await hwDue(token, cls, String(body.subject || ''), reportDate).catch(() => ''),
        day: reportDate && reportDate !== warsawToday() ? reportDate.slice(8, 10) + '.' + reportDate.slice(5, 7) : '' });
    }
    if (body.type === 'attendance_report' && !body.probe
        && await deferredToMorning(token, cls, reportDate || warsawToday(), studentName)) {
      console.log('[notify] attendance_report: тихі години — класному керівнику о 7:00');
      return { statusCode: 200, headers: cors(origin), body: JSON.stringify({ sent: 0, deferred: true, note: 'Класний керівник отримає сповіщення о 7:00' }) };
    }
    const targets = isIdeaReply ? replyTargets
      : isIdea ? await findAdminTargets(token)
      : isRetake ? (retake.family ? await findTargets(token, cls, retake.family) : await findByEmails(token, retake.emails))
      : isTalk ? await findByEmails(token, talk.emails)
      : body.type === 'attendance_report'
      ? await findTeacherTargets(token, cls, reportDate)
      : body.type === 'chat'
      ? await findByEmails(token, Array.isArray(body.to) ? body.to.slice(0, 30) : [])
      // Нагадування — лише одному вчителю за раз
      : body.type === 'reminder'
      ? await findByEmails(token, Array.isArray(body.to) ? body.to.slice(0, 1) : [])
      : (body.type === 'news' ? await findNewsTargets(token, newsClasses)
      : (isClassWide ? await findClassTargets(token, cls)
      : (isBroadcast ? await findMealTargets(token)
                     : await findTargets(token, cls, studentName))));
    if (targets.length === 0) {
      console.log(`[notify] ${body.type}: адресатів 0`);
      return { statusCode: 200, headers: cors(origin), body: JSON.stringify({ sent: 0, note: 'Немає підписників' }) };
    }

    // data-only: показ бере на себе Service Worker — так вигляд сповіщення
    // однаковий і у фоні, і при відкритому порталі
    // Куди вести з натискання на сповіщення.
    //
    // Раніше посилання завжди вело просто на /cabinet, і портал відкривався
    // на вкладці за замовчуванням. Людина отримувала «Оголошення школи»,
    // натискала — і бачила «Сьогодні», без жодного натяку, де ж оголошення.
    //
    // Тепер у посиланні є підказка, яку вкладку відкрити. Кабінет її читає
    // й перемикається (див. openFromNotification у common.js).
    const TAB_BY_TYPE = {
      news:     'news',     // оголошення — вкладка «Новини» (і в батьків, і в учня)
      grade:    'grades',
      semester: 'grades',
      absence:  'day',
      late:     'day',
      attendance_report: 'att',   // «Сьогодні» і одразу до блоку відвідуваності
      // МЕНЮ Й ДЗ МАЮТЬ ВЛАСНІ ВКЛАДКИ. Обидва вели на «Сьогодні» — так
      // було, коли окремих вкладок не існувало. Тепер батько зі сповіщення
      // «оновлено меню» потрапляв на розклад і шукав меню сам.
      menu:     'meals',
      homework: 'hw',
      chat:     'chat',     // особливий випадок: відкриваємо саме листування
      reminder: 'lesson',   // учитель — одразу на вкладку уроку
      talk:       'talk',   // «Сьогодні» і прокрутка до блоку запитів
      talk_reply: 'talk',
      retake:       'retake', // учитель — одразу список заявок цього класу
      retake_reply: 'grades',
      retake_date:  'grades',
      idea:       'ideas',  // кабінет директора одразу відкриє скриньку (ideas.js)
      idea_reply: 'ideas'   // автору — «Банк ідей» з його зверненнями
    };
    const tab = TAB_BY_TYPE[body.type] || 'day';
    // Адреса кабінету — з lib/site.js, а не з першого елемента списку
    // дозволених джерел: у тому списку тепер є і старий домен, і
    // localhost, і порядок у ньому — не місце вирішувати, куди вести
    // людину зі сповіщення.
    // Для відвідуваності в адресі ще клас і дата: учитель може дивитися
    // інший свій клас або інший день, а відмітка стоїть саме тут.
    const extra = body.type === 'attendance_report'
      ? (/^class_\d{1,2}$/.test(cls) ? `&cls=${cls}` : '') + (reportDate ? `&date=${reportDate}` : '')
      : body.type === 'retake' ? `&cls=${cls}`
      : '';
    const url = `${CABINET_URL}?open=${tab}${extra}`;
    const URGENT = new Set(['attendance_report', 'chat']);
    const results = await Promise.allSettled(targets.map(t =>
      fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            token: t,
            data: { title: msg.title, body: msg.body, tag: msg.tag, url },
            // Відсутність/запізнення і чат — термінові: з Urgency normal Android
            // у режимі сну (телефон лежить із вимкненим екраном) відкладає
            // доставку до пробудження, і вчитель бачить сповіщення з запізненням
            // або не бачить зовсім. Решта (оцінки, меню) лишається normal.
            webpush: { headers: { Urgency: URGENT.has(body.type) ? 'high' : 'normal' }, fcmOptions: { link: url } }
          }
        })
      })
    ));
    const sent = results.filter(r => r.status === 'fulfilled' && r.value.ok).length;

    // ── МЕРТВІ ТОКЕНИ ТРЕБА ПРИБИРАТИ ──────────────────────────────
    //
    // FCM відповідає UNREGISTERED, коли підписки браузера більше немає:
    // людина перевстановила застосунок, почистила дані сайту або —
    // найчастіше — портал переїхав на інший домен. Дозвіл на сповіщення
    // і токен привʼязані до АДРЕСИ сайту, а не до акаунта, тож після
    // переїзду всі старі токени стають мертвими одночасно.
    //
    // Раніше такий рядок лишався в базі назавжди. Наслідків два, і обидва
    // кепські: у розсилці щоразу числиться отримувач, якого насправді
    // немає («надіслано 0 з 3»), а батько бачить у кабінеті англійське
    // «Device unregistered» і не розуміє, збереглося щось чи ні.
    //
    // Тепер такий токен видаляємо. Наступного разу людина просто не буде
    // в списку отримувачів — чесно й тихо, — а щойно вона знову натисне
    // «Увімкнути», запис зʼявиться сам.
    const DEAD = /UNREGISTERED|NOT_FOUND|INVALID_ARGUMENT|Requested entity was not found/i;
    let firstError = '', cleaned = 0;
    if (sent < targets.length) {
      const problems = [];
      for (let i = 0; i < results.length; i++) {
        const r = results[i];
        if (r.status === 'rejected') { problems.push({ i, msg: r.reason && r.reason.message || 'мережева помилка', dead: false }); continue; }
        if (r.value.ok) continue;
        const d = await r.value.json().catch(() => null);
        const msg = (d && d.error && (d.error.message || d.error.status)) || `HTTP ${r.value.status}`;
        const code = (d && d.error && d.error.details || []).map(x => x && x.errorCode).join(' ');
        problems.push({ i, msg, dead: DEAD.test(msg) || DEAD.test(code) || r.value.status === 404 });
      }
      const deadTokens = new Set(problems.filter(p => p.dead).map(p => targets[p.i]));
      if (deadTokens.size) {
        // Токен не знає свого власника — шукаємо його в тому ж вузлі,
        // з якого щойно брали адресатів.
        try {
          const all = await readDb(token, 'push_tokens') || {};
          for (const uid in all) {
            const rec = all[uid];
            if (!rec) continue;
            const devs = (rec.devices && typeof rec.devices === 'object') ? rec.devices : null;
            if (devs && Object.keys(devs).length) {
              // Прибираємо лише мертвий пристрій — решта пристроїв людини лишаються
              for (const k of Object.keys(devs)) {
                if (devs[k] && deadTokens.has(devs[k].token))
                  await deleteDb(token, `push_tokens/${uid}/devices/${k}`).then(() => { cleaned++; }).catch(() => {});
              }
            } else if (deadTokens.has(rec.token)) {
              await deleteDb(token, `push_tokens/${uid}`).then(() => { cleaned++; }).catch(() => {});
            }
          }
        } catch (e) { /* прибирання не має зривати саму розсилку */ }
      }
      // Про мертві токени окремо не звітуємо: для того, хто натиснув
      // кнопку, це не помилка. Показуємо лише справжні збої.
      const real = problems.find(p => !p.dead);
      firstError = real ? real.msg : '';
    }
    // Лише тип і лічильники — без імен і токенів: щоб у Netlify → Functions →
    // notify → Logs було видно, чи пішла розсилка і на чому спіткнулася.
    console.log(`[notify] ${body.type}: адресатів ${targets.length}, надіслано ${sent}, прибрано ${cleaned}${firstError ? ', помилка: ' + firstError : ''}`);
    return { statusCode: 200, headers: cors(origin),
             body: JSON.stringify({ sent, total: targets.length, firstError,
                                    stale: cleaned || undefined }) };
  } catch (e) {
    console.error(`[notify] ${body && body.type}: збій — ${e.message}`);
    return fail(500, 'Не вдалося надіслати: ' + e.message, origin);
  }
};

// ══════════════════════════════════════════════════════════════════
//  Хто відсутній — учителю ПЕРЕД ЙОГО УРОКОМ, на перерві (08.12.2026)
// ══════════════════════════════════════════════════════════════════
// Прохання вчителів: «сповіщення про відсутніх — лише класним керівникам,
// бо всі потерпають від купи повідомлень про всіх учнів». Раніше кожне
// повідомлення родини («не буде», «запізнюється») одразу летіло кожному,
// хто цього дня має урок у класі: зранку — десятки пушів підряд.
//
// ТЕПЕР:
//   • класний керівник — одразу, як і було (notify.js);
//   • предметник — ОДИН пуш перед своїм уроком у цьому класі, на перерві:
//     «3 клас · 2-й урок · Математика — немає: Іван П., Марія К.».
//     Лише якщо є кого назвати; хто не має уроку з класом — нічого.
//
// КОЛИ саме: від кінця попереднього уроку класу (почалась перерва), але не
// раніше ніж за 15 хв до початку; перший урок — за 15 хв. Запуск щоп'ять
// хвилин, тож вікно тягнемо до 5-ї хвилини уроку, щоб жоден не проскочив.
// Новий запис від родини, що прийшов уже після пушу (до кінця вікна), —
// ще один пуш із тим самим тегом: на телефоні він замінює попередній.
//
// ХТО у списку — лише те, що повідомили родини чи самі учні (слот 'all',
// markedBy parent/student), як і раніше. Запізнення «на N хвилин» — лише до
// першого уроку; «до 3-го уроку» — до уроків 1 і 2; відсутність — до всіх.
//
// Чисті функції — tests-absence-digest.mjs.
const LEAD_MIN = 15, GRACE_MIN = 5;
const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ALL_SUBJECTS = 'Всі предмети';
const NO_NOTIFY_RE = /басейн|плаванн/i;

// КОПІЇ sameSubj / itemNames з notify.js (сервер не імпортує модулі браузера)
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
const emailKey = e => String(e || '').trim().toLowerCase().replace(/\./g, '_');
const toMin = (h, m) => Number(h) * 60 + Number(m);
function parseTime(t){
  const m = String(t || '').match(/(\d{1,2})[:.](\d{2})\s*[-–—]\s*(\d{1,2})[:.](\d{2})/);
  return m ? { start: toMin(m[1], m[2]), end: toMin(m[3], m[4]) } : null;
}
const isLessonItem = it => it && typeof it === 'object' && it.type !== 'break' && it.type !== 'extra'
  && it.type !== 'class_hour' && !/^\s*(перерва|обід|обед|сніданок)/i.test(itemNames(it).join(' '));

// Уроки класу цього дня: [{idx, no, start, end, items}] за часом.
// Час — із самого запису (time), запасний — розклад дзвінків за номером.
function lessonsOfDay(lessons, weekday, bells){
  const raw = lessons && lessons[WEEK[weekday]];
  const slots = Array.isArray(raw) ? Array.from(raw, (s, i) => [String(i), s]) : (raw && typeof raw === 'object' ? Object.entries(raw) : []);
  const out = []; let n = 0;
  for(const [idx, slot] of slots){
    const items = (Array.isArray(slot) ? slot : (slot && typeof slot === 'object' && Object.keys(slot).length ? [slot] : [])).filter(isLessonItem);
    if(!items.length) continue;
    n++;
    const no = Number(items[0].number) || n;
    const t = parseTime(items[0].time) || (bells && bells[no] ? parseTime(`${bells[no].start} - ${bells[no].end}`) : null);
    if(!t) continue;
    out.push({ idx, no, start: t.start, end: t.end, items });
  }
  return out.sort((a, b) => a.start - b.start);
}
// Хто веде цей урок: заміна → учитель із розкладу → у кого предмет у матриці
function teachersOfLesson(lesson, { access, subs, cls }){
  const out = new Set();
  const holders = name => Object.entries(access || {}).filter(([, row]) => {
    const l = row && row[cls];
    return (Array.isArray(l) ? l : Object.values(l || {})).some(v => typeof v === 'string' && (v.trim() === ALL_SUBJECTS || sameSubj(v, name)));
  }).map(([k]) => k);
  const s = subs || {};
  for(const it of lesson.items) for(const name of itemNames(it)){
    if(NO_NOTIFY_RE.test(name)) continue;
    const cover = (s[lesson.idx] && sameSubj(s[lesson.idx].subject, name)) ? s[lesson.idx] : (s.any && sameSubj(s.any.subject, name)) ? s.any : null;
    if(cover && cover.subEmail){ out.add(emailKey(cover.subEmail)); continue; }
    if(it.teacherEmail){ out.add(emailKey(it.teacherEmail)); continue; }
    holders(name).forEach(k => out.add(k));
  }
  return out;
}
// Повідомлення родин на цей день: [{sid, name, status, reason}]
function familyReports(attDay, students){
  const out = [];
  for(const [sid, slots] of Object.entries(attDay || {})){
    const r = slots && slots.all;
    if(!r || !['absent', 'late'].includes(r.status) || !['parent', 'student'].includes(r.markedBy)) continue;
    out.push({ sid, name: String((students && students[sid]) || sid), status: r.status, reason: String(r.reason || ''), ts: Number(r.ts) || 0 });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'uk'));
}
// Чи стосується повідомлення цього уроку
function reportFits(rep, lesson, firstNo){
  if(rep.status === 'absent') return true;
  const upTo = rep.reason.match(/до\s*(\d+)/);
  if(upTo) return lesson.no < Number(upTo[1]);
  return lesson.no === firstNo;               // «на 10 хвилин» — лише перший урок
}
// Чи час слати перед цим уроком (now — хвилини від півночі за Варшавою)
function dueNow(lesson, prev, now){
  const from = Math.max(lesson.start - LEAD_MIN, prev ? prev.end : -Infinity);
  return now >= from && now <= lesson.start + GRACE_MIN;
}
// План розсилки: що й кому слати в цей запуск (без урахування «вже слали»)
function digestPlan({ now, cls, lessons, weekday, bells, access, subs, head, attDay, students }){
  const list = lessonsOfDay(lessons, weekday, bells);
  const reps = familyReports(attDay, students);
  if(!list.length || !reps.length) return [];
  const firstNo = Math.min(...list.map(l => l.no));
  const plan = [];
  list.forEach((l, i) => {
    if(!dueNow(l, list[i - 1], now)) return;
    const who = reps.filter(r => reportFits(r, l, firstNo));
    if(!who.length) return;
    const subject = [...new Set(l.items.flatMap(itemNames))].join(' / ');
    for(const t of teachersOfLesson(l, { access, subs, cls }))
      if(t !== head) plan.push({ teacher: t, cls, no: l.no, subject, start: l.start, who });
  });
  return plan;
}
// 🌙 ТИХІ ГОДИНИ: що родина записала з 21:00 до 7:00 за Варшавою, класний
// керівник отримує не вночі, а одним пушем о 7:00 у день, якого воно
// стосується. Рішення — за часом самого запису (ts): notify.js і ранкова
// розсилка дивляться на одне й те саме число, тож нічого не губиться й не
// дублюється.
const QUIET_FROM = 21, QUIET_TO = 7;
const warsawHour = ts => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', hour: '2-digit', hourCycle: 'h23' }).format(new Date(ts)));
const isQuiet = ts => { if(!ts) return false; const h = warsawHour(ts); return h >= QUIET_FROM || h < QUIET_TO; };
const nightReports = (attDay, students) => familyReports(attDay, students).filter(r => isQuiet(r.ts));
// Імʼя коротко: «Іван Петренко» → «Іван П.» (на заблокованому екрані менше видно)
const shortName = n => { const p = String(n || '').trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[1][0]}.` : p[0] || ''; };
const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
function digestMessage(p){
  const abs = p.who.filter(w => w.status === 'absent').map(w => shortName(w.name));
  const late = p.who.filter(w => w.status === 'late').map(w => `${shortName(w.name)}${w.reason ? ` (${w.reason.replace(/хвилин/, 'хв')})` : ''}`);
  return {
    title: `${p.cls.replace('class_', '')} клас · ${p.no}-й урок о ${hm(p.start)}${p.subject ? ` · ${p.subject}` : ''}`.slice(0, 120),
    body: [abs.length ? `🚨 Немає: ${abs.join(', ')}` : '', late.length ? `⏰ Запізнюється: ${late.join(', ')}` : ''].filter(Boolean).join(' · ').slice(0, 300),
    tag: `absence-digest-${p.cls}-${p.no}`
  };
}
function headMessage(cls, who){
  const d = digestMessage({ cls, no: 0, start: 0, subject: '', who });
  return { title: `${cls.replace('class_', '')} клас · родини повідомили вночі`, body: d.body, tag: `absence-head-${cls}` };
}
module.exports = { QUIET_FROM, QUIET_TO, isQuiet, nightReports, headMessage, LEAD_MIN, GRACE_MIN, parseTime, lessonsOfDay, teachersOfLesson, familyReports, reportFits, dueNow, digestPlan, digestMessage, shortName, emailKey, WEEK };

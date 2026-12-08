// ══════════════════════════════════════════════════════════════════
//  🚨 Хто відсутній — предметнику перед уроком, на перерві (08.12.2026)
// ══════════════════════════════════════════════════════════════════
// Запускається сама кожні 5 хвилин у будні (netlify.toml), працює з 07:00
// до 17:00 за Варшавою. Правила — у lib/absence-digest-core.js.
// Класний керівник отримує повідомлення родини одразу (notify.js), тут
// його не дублюємо.
//
// Позначки «вже слали» — absence_digest/{дата}/{клас}/{урок}/{учитель} =
// перелік учнів, про яких сказали. Пише лише сервер (корінь бази закритий
// правилами); старші за 14 днів прибираються самі.
const crypto = require('crypto');
const { CABINET_URL } = require('./lib/site');
const { warsawParts } = require('./lib/kitchen-day');
const { noSchool } = require('./lib/meal-ledger-core');
const { digestPlan, digestMessage, emailKey, nightReports, headMessage } = require('./lib/absence-digest-core');
const DB = 'https://test-4eb3e-default-rtdb.europe-west1.firebasedatabase.app';
const TEACH_ROLES = ['teacher', 'class_teacher', 'art_school_teacher', 'music_teacher', 'master_class_teacher'];

const b64url = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({ iss: sa.client_email,
    scope: ['https://www.googleapis.com/auth/firebase.messaging', 'https://www.googleapis.com/auth/firebase.database',
            'https://www.googleapis.com/auth/userinfo.email'].join(' '),
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const signer = crypto.createSign('RSA-SHA256'); signer.update(`${header}.${claim}`);
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claim}.${b64url(signer.sign(sa.private_key))}` }) });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error_description || d.error || 'OAuth');
  return d.access_token;
}
const url = (token, path, q = '') => `${DB}/${path}.json?access_token=${encodeURIComponent(token)}${q}`;
async function readDb(token, path, shallow) {
  const r = await fetch(url(token, path, shallow ? '&shallow=true' : ''));
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`база недоступна (${path}): ${(d && d.error) || r.status}`);
  return d;
}
async function writeDb(token, path, value) {
  const r = await fetch(url(token, path), { method: 'PUT', body: JSON.stringify(value) });
  if (!r.ok) throw new Error(`не вдалося записати ${path}: ${r.status}`);
}
const roleValues = raw => typeof raw === 'string' ? [raw] : Array.isArray(raw) ? [...raw] : (raw && typeof raw === 'object' ? Object.values(raw) : []);
const tokensOf = t => {
  if (!t || typeof t !== 'object') return [];
  const dev = t.devices && typeof t.devices === 'object' ? Object.values(t.devices).map(d => d && d.token).filter(Boolean) : [];
  return dev.length ? dev : (t.token ? [t.token] : []);
};
// Токени вчителя за ключем пошти; роль — з чинного реєстру (як у notify.js)
function teacherTokens(all, approved, key) {
  const out = [];
  for (const t of Object.values(all || {})) {
    if (!t || emailKey(t.email) !== key) continue;
    const roles = approved && typeof approved === 'object' ? roleValues(approved[key]) : [...roleValues(t.roles), t.role].filter(Boolean);
    if (roles.some(r => TEACH_ROLES.includes(r))) out.push(...tokensOf(t));
  }
  return [...new Set(out)];
}
async function send(token, sa, targets, msg, link) {
  const res = await Promise.allSettled(targets.map(t => fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: { token: t,
      data: { title: msg.title, body: msg.body, tag: msg.tag, url: link },
      webpush: { headers: { Urgency: 'high' }, fcmOptions: { link } } } })
  })));
  return res.filter(r => r.status === 'fulfilled' && r.value.ok).length;
}
const ok = body => ({ statusCode: 200, body: JSON.stringify(body) });
const safe = s => String(s).replace(/[.#$\[\]\/]/g, '_');

exports.handler = async () => {
  try {
    if (!process.env.FIREBASE_SERVICE_ACCOUNT) throw new Error('FIREBASE_SERVICE_ACCOUNT не задано');
    const now = warsawParts();
    if (now.hour < 7 || now.hour >= 17) return ok({ skip: 'поза вікном', at: now.hm });
    const date = now.date;
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (weekday < 1 || weekday > 5) return ok({ skip: 'вихідний' });
    const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    const token = await accessToken(sa);
    const years = await readDb(token, 'academic_year').catch(() => null);
    if (noSchool(date, years)) return ok({ skip: 'канікули чи свято', date });
    const students = await readDb(token, 'students_list') || {};
    const classes = Object.keys(students);
    const att = await Promise.all(classes.map(c => readDb(token, `attendance/${c}/${date}`).catch(() => null)));
    const withReports = classes.filter((c, i) => att[i] && Object.values(att[i]).some(s => s && s.all && ['parent', 'student'].includes(s.all.markedBy)));
    if (!withReports.length) return ok({ skip: 'родини сьогодні нічого не повідомляли', at: now.hm });
    let [schedules, bells, access, heads, subs, tokens, approved, sentAll] = await Promise.all([
      readDb(token, 'schedules'), readDb(token, 'bell_schedules').catch(() => null), readDb(token, 'teacher_access'),
      readDb(token, 'class_teachers'), readDb(token, `substitutions/${date}`).catch(() => null),
      readDb(token, 'push_tokens'), readDb(token, 'pre_approved_roles').catch(() => null),
      readDb(token, `absence_digest/${date}`).catch(() => null)]);
    const nowMin = now.hour * 60 + now.minute;
    // Позначка «вже слали» — і в базу, і в памʼять цього запуску (щоб наступний
    // урок у тому самому запуску бачив її одразу)
    const mark = async (cls, no, teacher, path, sig) => {
      await writeDb(token, path, sig);
      const byNo = (((sentAll || (sentAll = {}))[cls] = sentAll[cls] || {})[no] = sentAll[cls][no] || {});
      byNo[safe(teacher)] = sig;
    };
    let sent = 0, pushes = 0;
    for (const cls of withReports) {
      // 🌙 Класному керівнику — усе, що родини записали вночі (21:00–7:00),
      // одним пушем зранку. Вікно до 11:00 — якщо ранкові запуски зірвались.
      const headKey = emailKey(heads?.[cls]?.teacherEmail);
      const night = headKey && now.hour < 11 ? nightReports(att[classes.indexOf(cls)], students[cls]) : [];
      if (night.length) {
        const sig = night.map(w => `${w.sid}:${w.status}`).sort().join(',');
        if (sentAll?.[cls]?.head !== sig) {
          const targets = teacherTokens(tokens, approved, headKey);
          const n = targets.length ? await send(token, sa, targets, headMessage(cls, night), `${CABINET_URL}?open=att&cls=${cls}&date=${date}`) : 0;
          if (n || !targets.length) {
            await writeDb(token, `absence_digest/${date}/${cls}/head`, sig);
            ((sentAll || (sentAll = {}))[cls] = sentAll[cls] || {}).head = sig;
            if (n) { sent += n; pushes++; }
          }
        }
      }
      const plan = digestPlan({ now: nowMin, cls, weekday, lessons: schedules?.[cls]?.lessons, bells: bells?.[cls],
        access, subs: subs?.[cls], head: emailKey(heads?.[cls]?.teacherEmail), attDay: att[classes.indexOf(cls)], students: students[cls] });
      for (const p of plan) {
        const sig = p.who.map(w => `${w.sid}:${w.status}`).sort().join(',');
        const path = `absence_digest/${date}/${cls}/${p.no}/${safe(p.teacher)}`;
        if (sentAll?.[cls]?.[p.no]?.[safe(p.teacher)] === sig) continue;   // про цих уже казали
        // Спарені уроки (або два уроки з класом за день): той самий учитель
        // уже отримав рівно цей список перед попереднім уроком — не повторюємо
        // Нічого нового: кожного з цього списку вже називали цьому вчителю перед
        // попереднім уроком (спарені уроки; запізнілий учень уже не в списку)
        const mine = new Set(sig.split(','));
        const earlier = Object.entries(sentAll?.[cls] || {}).some(([no, byT]) => Number(no) < p.no && byT
          && typeof byT[safe(p.teacher)] === 'string' && [...mine].every(x => byT[safe(p.teacher)].split(',').includes(x)));
        if (earlier) { await mark(cls, p.no, p.teacher, path, sig); continue; }
        const targets = teacherTokens(tokens, approved, p.teacher);
        if (!targets.length) { await mark(cls, p.no, p.teacher, path, sig); continue; }   // і без токенів — щоб не перевіряти щоразу
        const n = await send(token, sa, targets, digestMessage(p), `${CABINET_URL}?open=att&cls=${cls}&date=${date}`);
        // Позначаємо «вже слали» лише коли хоч один пуш дійшов: збій FCM —
        // повтор у наступний запуск (поки вікно перед уроком відкрите)
        if (n) { await mark(cls, p.no, p.teacher, path, sig); sent += n; pushes++; }
      }
    }
    // Раз на день прибираємо позначки, старші за 14 днів
    if (now.hour === 7 && now.minute < 5) {
      try {
        const keys = Object.keys(await readDb(token, 'absence_digest', true) || {});
        const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 14);
        const edge = d.toISOString().slice(0, 10);
        await Promise.all(keys.filter(k => k < edge).map(k => fetch(url(token, `absence_digest/${k}`), { method: 'DELETE' })));
      } catch (e) { /* прибирання не має зривати розсилку */ }
    }
    return ok({ date, at: now.hm, pushes, sent });
  } catch (e) {
    console.error('[absence-digest]', e.message);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
exports._test = { teacherTokens };

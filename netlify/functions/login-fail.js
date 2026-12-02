// ══════════════════════════════════════════════════════════════════
//  🔐 Невдалі спроби входу в службові акаунти
// ══════════════════════════════════════════════════════════════════
// Форма входу після «невірний пароль» повідомляє сюди: яка пошта.
// Сервер дописує IP, місто й браузер і рахує спроби за день:
//   login_fail/{РРРР-ММ}/{день_пошта} = {email, n, first, last,
//     ips: {ip_: {ip, city, country, ua, n, last}}, a3, a10}
// На 3-й спробі за день — push власнику акаунта; адміністрації — з 3-ї про
// акаунти адміністрації й з 10-ї про решту. Записуємо всі акаунти школи —
// службові, батьків і учнів (kind: staff | parent | student), щоб директор
// бачив спроби підбору будь-якого пароля. Пошти поза школою не пишемо — і
// не кажемо у відповіді, чи пошта належить школі.
//
// ОБМЕЖЕННЯ: бачимо лише спроби через форму входу порталу. Хто підбирає
// пароль напряму через Firebase — сюди не потрапить; від цього захищає
// сам Firebase (після серії помилок тимчасово блокує вхід).
const { ALLOWED_HOSTS, CABINET_URL } = require('./lib/site');
const { accessToken, readDb, writeDb } = require('./lib/partner-person');

const CODES = new Set(['auth/invalid-credential', 'auth/wrong-password', 'auth/too-many-requests', 'auth/user-disabled']);
const ADMIN_ROLES = ['director', 'administrator'];
const KEEP_MONTHS = 3, MAX_IPS = 20, MAX_PER_IP = 50;
const cors = origin => ({ 'Access-Control-Allow-Origin': origin || '*', 'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Content-Type': 'application/json; charset=utf-8' });
const reply = (code, obj, origin) => ({ statusCode: code, headers: cors(origin), body: JSON.stringify(obj) });
const h = (event, name) => { const hs = event.headers || {}; return hs[name] || hs[name.toLowerCase()] || ''; };
const emailKey = e => String(e || '').trim().toLowerCase().replace(/\./g, '_');
const safe = s => String(s || '').replace(/[.#$\[\]\/:%]/g, '-').slice(0, 80);
const warsawDate = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(d);
const ymAgo = (d, k) => { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - k, 1)); return x.toISOString().slice(0, 7); };
function clientIp(event){
  const ip = h(event, 'x-nf-client-connection-ip') || String(h(event, 'x-forwarded-for')).split(',')[0];
  return String(ip || '').trim().slice(0, 64);
}
function geoOf(event){
  try{
    const raw = h(event, 'x-nf-geo'); if(!raw) return { city: '', country: String(h(event, 'x-country') || '').slice(0, 8) };
    const g = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
    return { city: String((g && g.city) || '').slice(0, 60), country: String((g && g.country && (g.country.code || g.country.name)) || '').slice(0, 40) };
  }catch(e){ return { city: '', country: '' }; }
}
const staffRoles = pre => {
  const raw = pre && typeof pre === 'object' ? (pre.roles || pre.role || pre) : pre;
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.values(raw) : []);
  return list.filter(r => typeof r === 'string' && r !== 'parent' && r !== 'student');
};
// Новий стан запису після ще однієї спроби (чиста функція — для тестів)
function bump(old, { email, ip, city, country, ua, ts }){
  const r = old && typeof old === 'object' ? { ...old, ips: { ...(old.ips || {}) } } : { email, n: 0, first: ts, ips: {} };
  r.email = email; r.n = Math.min(9999, (Number(r.n) || 0) + 1); r.last = ts;
  const k = safe(ip || 'невідомо');
  if(r.ips[k] || Object.keys(r.ips).length < MAX_IPS)
    r.ips[k] = { ip, city, country, ua, n: ((r.ips[k] && Number(r.ips[k].n)) || 0) + 1, last: ts };
  return r;
}
// Кого сповістити: 3-тя спроба — власника й адміністрацію, 10-та — адміністрацію
function alertsFor(r){
  const out = [];
  if(r.n >= 3 && !r.a3) out.push('a3');
  if(r.n >= 10 && !r.a10) out.push('a10');
  return out;
}
const tokensOf = t => {
  if(!t || typeof t !== 'object') return [];
  const dev = t.devices && typeof t.devices === 'object' ? Object.values(t.devices).map(d => d && d.token).filter(Boolean) : [];
  return dev.length ? dev : (t.token ? [t.token] : []);
};
const rolesOfTok = t => { const raw = t && t.roles; const l = Array.isArray(raw) ? [...raw] : (raw && typeof raw === 'object' ? Object.values(raw) : []); if(t && t.role) l.push(t.role); return l; };
async function push(token, sa, targets, msg){
  await Promise.allSettled([...new Set(targets)].map(t => fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: { token: t, data: { title: msg.title, body: msg.body, tag: msg.tag, url: CABINET_URL },
      webpush: { headers: { Urgency: 'high' }, fcmOptions: { link: CABINET_URL } } } })
  })));
}

exports.handler = async (event) => {
  const origin = h(event, 'origin');
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors(origin) };
  if (event.httpMethod !== 'POST') return reply(405, {}, origin);
  let host = ''; try { host = new URL(origin).hostname; } catch (e) {}
  if (!ALLOWED_HOSTS.includes(host)) return reply(403, {}, origin);
  let body; try { body = JSON.parse(event.body || '{}'); } catch (e) { return reply(400, {}, origin); }
  const email = String(body.email || '').trim().toLowerCase();
  // Відповідь завжди однакова — щоб не можна було перевіряти, чи пошта службова
  const done = reply(200, { ok: true }, origin);
  if (!/^[^\s@]{1,64}@[^\s@]{1,190}$/.test(email) || !CODES.has(String(body.code || ''))) return done;
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) return done;
  try {
    const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    const token = await accessToken(sa);
    const se = emailKey(email);
    const [pre, pl, sl] = await Promise.all(['pre_approved_roles', 'parent_links', 'student_links']
      .map(n => readDb(token, `${n}/${se}`).catch(() => null)));
    const roles = staffRoles(pre);
    const kind = roles.length ? 'staff' : pl ? 'parent' : sl ? 'student' : '';
    if (!kind) return done;
    // Акаунт адміністрації — про нього кажемо адміністрації вже з 3-ї спроби;
    // про звичайного вчителя — з 10-ї (хто забув пароль, той і так дізнається сам)
    const vip = roles.some(r => ADMIN_ROLES.includes(r));
    const now = new Date(), ts = now.getTime(), day = warsawDate(now);
    const path = `login_fail/${day.slice(0, 7)}/${safe(`${day}_${emailKey(email)}`)}`;
    const geo = geoOf(event), ip = clientIp(event);
    const old = await readDb(token, path).catch(() => null);
    // Хтось «засипає» запитами з однієї адреси — далі не пишемо (уже видно, що це атака)
    const ipRec = old && old.ips && old.ips[safe(ip || 'невідомо')];
    if (ipRec && Number(ipRec.n) >= MAX_PER_IP) return done;
    const r = bump(old, { email, ip, city: geo.city, country: geo.country, ua: String(h(event, 'user-agent')).slice(0, 300), ts });
    r.kind = kind;
    const alerts = alertsFor(r); alerts.forEach(a => { r[a] = ts; });
    await writeDb(token, path, r);
    if (alerts.length) {
      const all = await readDb(token, 'push_tokens').catch(() => null) || {};
      const where = [ip, [geo.city, geo.country].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
      const admins = [], owner = [];
      for (const t of Object.values(all)) {
        if (rolesOfTok(t).some(x => ADMIN_ROLES.includes(x))) admins.push(...tokensOf(t));
        if (String(t && t.email || '').toLowerCase() === email) owner.push(...tokensOf(t));
      }
      if (alerts.includes('a3') && owner.length)
        await push(token, sa, owner, { title: '🔐 Невдалі спроби входу у ваш акаунт', tag: 'login-fail-own',
          body: `Сьогодні ${r.n} невдалі спроби (${where || 'адреса невідома'}). Якщо це були не ви — змініть пароль.` });
      const adm = admins.filter(t => !owner.includes(t));
      if (adm.length && (vip || alerts.includes('a10')))
        await push(token, sa, adm, { title: alerts.includes('a10') ? '⚠️ Багато невдалих спроб входу' : '🔐 Невдалі спроби входу',
          tag: 'login-fail-' + emailKey(email), body: `${email}: сьогодні ${r.n} спроб${where ? ` (${where})` : ''}. Подробиці — «Журнал дій» → «🔐 Входи».` });
    }
    if (Math.random() < 0.05)
      await Promise.all([1, 2, 3, 4, 5, 6].map(k => writeDb(token, `login_fail/${ymAgo(now, KEEP_MONTHS + k)}`, null).catch(() => {})));
    return done;
  } catch (e) {
    console.error('[login-fail]', e.message);
    return done;
  }
};

exports._test = { bump, alertsFor, staffRoles, safe, emailKey };

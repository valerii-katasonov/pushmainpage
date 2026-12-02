// ══════════════════════════════════════════════════════════════════
//  🔐 Журнал входів співробітників (IP, місто, браузер, пристрій)
// ══════════════════════════════════════════════════════════════════
// НАВІЩО. Журнал дій каже «хто» — але це лише імʼя з профілю акаунта.
// Коли директор чує «я цього не робила», треба розуміти: з якого
// пристрою й звідки входили в цей акаунт. Браузер свою IP-адресу не знає
// (і підробив би її), тож пише сервер: адресу бачить Netlify.
//
// Що пишемо: login_log/{РРРР-ММ}/{день_uid_пристрій_ip} =
//   {uid, email, name, role, ip, city, country, ua, dev, first, last, n}
// Один рядок на день × акаунт × пристрій × IP — журнал не розростається
// від кожного оновлення сторінки. Лише службові акаунти (не батьки й не
// учні): для розслідування дій персоналу цього досить, а зайвих
// персональних даних не збираємо. Зберігаємо ~3 місяці.
//
// Запит: { idToken, dev }. Читати login_log може лише адміністрація
// (правила бази); писати — лише цей сервер.
const { ALLOWED_HOSTS } = require('./lib/site');
const { verifyIdToken, rolesOf } = require('./lib/auth');
const { accessToken, readDb, writeDb } = require('./lib/partner-person');

const NOT_STAFF = new Set(['parent', 'student']);
const KEEP_MONTHS = 3;
const cors = origin => ({ 'Access-Control-Allow-Origin': origin || '*', 'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Content-Type': 'application/json; charset=utf-8' });
const reply = (code, obj, origin) => ({ statusCode: code, headers: cors(origin), body: JSON.stringify(obj) });
const h = (event, name) => { const hs = event.headers || {}; return hs[name] || hs[name.toLowerCase()] || ''; };

// Звідки запит. Netlify кладе справжню адресу клієнта в x-nf-client-connection-ip
// (x-forwarded-for — запасний варіант, перша адреса в списку).
function clientIp(event){
  const ip = h(event, 'x-nf-client-connection-ip') || String(h(event, 'x-forwarded-for')).split(',')[0];
  return String(ip || '').trim().slice(0, 64);
}
// Місто й країна — з x-nf-geo (base64 JSON від Netlify), якщо є
function geoOf(event){
  try{
    const raw = h(event, 'x-nf-geo'); if(!raw) return { city: '', country: String(h(event, 'x-country') || '').slice(0, 8) };
    const g = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
    return { city: String((g && g.city) || '').slice(0, 60), country: String((g && g.country && (g.country.code || g.country.name)) || '').slice(0, 40) };
  }catch(e){ return { city: '', country: '' }; }
}
// Ключ запису: лише дозволені в Firebase символи
const safe = s => String(s || '').replace(/[.#$\[\]\/:%]/g, '-').slice(0, 60);
// Ключ запису невдалих спроб — ТОЧНО як у login-fail.js (там обрізання до 80 символів)
const failKey = (day, se) => String(`${day}_${se}`).replace(/[.#$\[\]\/:%]/g, '-').slice(0, 80);
// Місяць N місяців тому, 'РРРР-ММ'
const ymAgo = (d, k) => { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - k, 1)); return x.toISOString().slice(0, 7); };
const warsawDate = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(d);

exports.handler = async (event) => {
  const origin = h(event, 'origin');
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors(origin) };
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Метод не підтримується' }, origin);
  let host = ''; try { host = new URL(origin).hostname; } catch (e) {}
  if (!ALLOWED_HOSTS.includes(host)) return reply(403, { error: 'Запит із невідомого джерела' }, origin);
  let body; try { body = JSON.parse(event.body || '{}'); } catch (e) { return reply(400, { error: 'Некоректний запит' }, origin); }
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) return reply(503, { error: 'Сервер не налаштовано' }, origin);
  try {
    const me = await verifyIdToken(body.idToken);
    if (!me) return reply(401, { error: 'Вхід не підтверджено' }, origin);
    const token = await accessToken(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT));
    const rec = await readDb(token, `users/${me.uid}`) || {};
    const roles = rolesOf(rec);
    if (!roles.some(r => !NOT_STAFF.has(r))) return reply(200, { skipped: 'not-staff' }, origin);
    const now = new Date(), ts = now.getTime();
    const dev = /^[a-z0-9]{6,16}$/.test(String(body.dev || '')) ? body.dev : 'nodev';
    const ip = clientIp(event), geo = geoOf(event);
    const ua = String(h(event, 'user-agent')).slice(0, 300);
    const ym = warsawDate(now).slice(0, 7);
    const key = safe(`${warsawDate(now)}_${me.uid}_${dev}_${ip}`);
    const path = `login_log/${ym}/${key}`;
    const old = await readDb(token, path).catch(() => null);
    const name = [rec.firstName, rec.lastName].filter(x => typeof x === 'string' && x.trim()).join(' ').trim();
    await writeDb(token, path, {
      uid: me.uid, email: me.email, name: name.slice(0, 120), role: String(rec.role || roles[0] || '').slice(0, 40),
      ip, city: geo.city, country: geo.country, ua, dev,
      first: (old && old.first) || ts, last: ts, n: ((old && Number(old.n)) || 0) + 1
    });
    // Невдалі спроби входу в ЦЕЙ акаунт сьогодні й учора — покажемо власнику
    const se = me.email.replace(/\./g, '_'), y = warsawDate(new Date(ts - 864e5));
    const fails = (await Promise.all([warsawDate(now), y].map(d => readDb(token, `login_fail/${d.slice(0, 7)}/${failKey(d, se)}`).catch(() => null))))
      .filter(f => f && f.n).map(f => ({ n: Number(f.n) || 0, last: Number(f.last) || 0,
        // Усі спроби — з тієї ж адреси, звідки людина щойно увійшла: найімовірніше, сама помилилась
        same: Object.values(f.ips || {}).every(i => i && i.ip === ip),
        where: Object.values(f.ips || {}).map(i => [i.ip, i.city].filter(Boolean).join(' · ')).slice(0, 3) }));
    // Прибирання: місяці, старші за KEEP_MONTHS, — зрідка, щоб не робити зайві запити щоразу.
    // Кілька місяців за раз: улітку входів мало, і окремий місяць інакше міг би «проскочити»
    if (Math.random() < 0.05)
      await Promise.all([1, 2, 3, 4, 5, 6].map(k => writeDb(token, `login_log/${ymAgo(now, KEEP_MONTHS + k)}`, null).catch(() => {})));
    return reply(200, { ok: true, fails }, origin);
  } catch (e) {
    console.error('[session-log]', e.message);
    return reply(500, { error: 'Не вдалося' }, origin);
  }
};

// Для тестів
exports._test = { clientIp, geoOf, safe, ymAgo, warsawDate, failKey };

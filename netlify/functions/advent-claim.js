// 🎄 Приз одразу (22.12.2026): дитина відкрила останнє віконце — і відразу
// бачить, що випало, не чекаючи загального підсумку 22 грудня о 9:00.
//
// Телефон лише просить: «розіграй для цієї дитини». Скільки іграшок, чи
// рахунок уже остаточний і який приз — вирішує сервер (runClaim). Другого
// призу не буде: якщо він уже є, повертаємо той самий.
//
// ХТО МОЖЕ. Читаємо віконця дитини ТОКЕНОМ ТОГО, ХТО ПРОСИТЬ, — тож
// «чи це його дитина» перевіряють ті самі правила бази, що й для ялинки.
const { ALLOWED_HOSTS } = require('./lib/site');
const { verifyIdToken } = require('./lib/auth');
const { accessToken, canSeeDoors, runClaim } = require('./lib/advent-run');

const cors = origin => ({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Content-Type': 'application/json; charset=utf-8' });

exports.handler = async (event) => {
  const origin = event.headers.origin || event.headers.Origin || '';
  let host = ''; try { host = new URL(origin).hostname; } catch (e) {}
  if (!ALLOWED_HOSTS.includes(host)) return { statusCode: 403, body: JSON.stringify({ error: 'Запит із невідомого джерела' }) };
  const reply = (code, obj) => ({ statusCode: code, headers: cors(origin), body: JSON.stringify(obj) });
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors(origin) };
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Метод не підтримується' });
  let body; try { body = JSON.parse(event.body || '{}') || {}; } catch (e) { return reply(400, { error: 'Некоректний запит' }); }
  const cls = String(body.cls || ''), sid = String(body.sid || '');
  if (!/^class_\d{1,2}$/.test(cls) || !/^[^.#$\[\]\/]{1,120}$/.test(sid)) return reply(400, { error: 'Некоректна адреса' });
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) return reply(503, { error: 'Сервер не налаштовано' });
  try {
    if (!(await verifyIdToken(body.idToken))) return reply(401, { error: 'Вхід не підтверджено — оновіть сторінку й увійдіть знову' });
    const token = await accessToken(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT));
    if (!(await canSeeDoors(token, body.idToken, cls, sid))) return reply(403, { error: 'Це не ваша дитина' });
    const res = await runClaim(token, { cls, sid });
    return reply(200, res);
  } catch (e) {
    console.error('[advent-claim]', e.message);
    return reply(500, { error: 'Не вдалося визначити приз' });
  }
};

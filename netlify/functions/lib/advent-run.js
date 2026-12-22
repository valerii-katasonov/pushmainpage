// ══════════════════════════════════════════════════════════════════
//  🎄 Адвент — запуск розіграшу (спільне для трьох функцій)
// ══════════════════════════════════════════════════════════════════
//
// advent-draw.js     — сам, за розкладом, 22 грудня з 9:00 за Варшавою;
// advent-draw-now.js — кнопка директора «Розіграти зараз», якщо розклад
//                      чомусь не спрацював (Netlify не відкриває функції за
//                      розкладом за адресою, тож запасний вхід — окремий).
//
// advent-claim.js    — ОДНА дитина, щойно її рахунок став остаточним
//                      (runClaim): приз видно одразу, а не о 9:00.
//
// Загальний розіграш до 9:00 22 грудня неможливий: інакше випадкове
// натискання завчасно визначило б призи, поки діти ще збирають ялинку.
//
// Пишемо ОДНИМ запитом (PATCH кількох шляхів — атомарно): або всі призи
// й нові залишки, або нічого. Повторний запуск дорозігрує лише тих, у кого
// призу ще немає (наприклад, учня додали пізніше), і не переграє виданих.
const crypto = require('crypto');
const { DAY, startMs, drawAtMs, isFinal, planDraw } = require('./advent-core');
const DB = 'https://test-4eb3e-default-rtdb.europe-west1.firebasedatabase.app';

const b64url = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: ['https://www.googleapis.com/auth/firebase.database',
            'https://www.googleapis.com/auth/userinfo.email'].join(' '),
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600
  }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
                                assertion: `${header}.${claim}.${b64url(signer.sign(sa.private_key))}` })
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error_description || d.error || 'OAuth');
  return d.access_token;
}
const url = (token, path) => `${DB}/${path}.json?access_token=${encodeURIComponent(token)}`;
async function readDb(token, path) {
  const r = await fetch(url(token, path));
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`база недоступна (${path}): ${(d && d.error) || r.status}`);
  return d;
}
// Замок, щоб два запуски (розклад + кнопка) не розіграли одне й те саме
// двічі з різним результатом. Завислий замок (функцію обірвало) старіє за
// хвилину: розіграш триває секунди, а поки замок висить, призів не дізнається ніхто.
const LOCK_MS = 60e3;
async function takeLock(token, path) {
  const r = await fetch(url(token, path), { headers: { 'X-Firebase-ETag': 'true' } });
  if (!r.ok) throw new Error(`база недоступна (${path}): ${r.status}`);
  const cur = await r.json().catch(() => null);
  if (typeof cur === 'number' && Date.now() - cur < LOCK_MS) return false;
  const etag = r.headers.get('ETag');
  const w = await fetch(url(token, path), { method: 'PUT', body: String(Date.now()), headers: etag ? { 'if-match': etag } : {} });
  if (w.status === 412) return false;
  if (!w.ok) throw new Error(`не вдалося записати ${path}: ${w.status}`);
  return true;
}

// Замок тримають частки секунди, але просити приз можуть одразу багато дітей
// (і саме о 9:00 — розклад). Зайнято — пробуємо ще, а не відступаємо.
async function waitLock(token, path, tries, pause = 350) {
  for (let i = 0; ; i++) {
    if (await takeLock(token, path)) return true;
    if (i + 1 >= tries) return false;
    await new Promise(r => setTimeout(r, pause + Math.floor(Math.random() * pause)));
  }
}
// Залишки — РІЗНИЦЕЮ, а не готовим числом: директор у цю ж мить може
// замінювати комусь приз (advent.js → awardChange), і його правка не загубиться
function leftPatch(prizes, left) {
  const out = {};
  for (const [id, n] of Object.entries(left)) {
    const d = n - (Number(prizes[id] && prizes[id].left) || 0);
    if (d) out[`advent_prizes/${id}/left`] = { '.sv': { increment: d } };
  }
  return out;
}
async function patchRoot(token, patch) {
  const w = await fetch(url(token, ''), { method: 'PATCH', body: JSON.stringify(patch) });
  if (!w.ok) throw new Error(`не вдалося записати розіграш: ${w.status}`);
}

// rnd(n) — справжній випадок (crypto), а не Math.random
const rnd = n => crypto.randomInt(0, Math.max(1, Math.min(n, 2 ** 47)));

async function runDraw(token, { now = Date.now(), tries = 12 } = {}) {
  const cfg = await readDb(token, 'advent_cfg');
  if (!cfg || cfg.enabled !== true || !/^20\d\d$/.test(String(cfg.year || ''))) return { skip: 'адвент вимкнено' };
  const year = String(cfg.year);
  if (now < drawAtMs(year)) return { skip: 'ще рано: розіграш 22 грудня о 9:00' };
  if (now > drawAtMs(year) + 60 * 86400000) return { skip: 'календар уже давно скінчився' };
  if (!(await waitLock(token, `advent/${year}/lock`, tries))) return { skip: 'розіграш уже йде' };
  try {
    const [students, opens, awards, prizes] = await Promise.all([
      readDb(token, 'students_list'), readDb(token, `advent/${year}/open`),
      readDb(token, `advent/${year}/award`), readDb(token, 'advent_prizes')]);
    const plan = planDraw({ students, opens, awards, prizes, tiers: cfg.tiers, rnd, now });
    const patch = { [`advent/${year}/drawnAt`]: now };
    for (const [cls, list] of Object.entries(plan.awards))
      for (const [sid, rec] of Object.entries(list)) patch[`advent/${year}/award/${cls}/${sid}`] = rec;
    Object.assign(patch, leftPatch(prizes || {}, plan.left));
    if (plan.total) await patchRoot(token, patch);
    return { year, drawn: plan.total, ...plan.stats };
  } finally {
    await fetch(url(token, `advent/${year}/lock`), { method: 'DELETE' }).catch(() => {});
  }
}

// Чи бачить людина віконця цієї дитини — питаємо базу її ж токеном: рішення
// за правилами (родина цієї дитини, її класний керівник, адміністрація)
async function canSeeDoors(token, idToken, cls, sid) {
  const cfg = await readDb(token, 'advent_cfg');
  const year = String((cfg && cfg.year) || '');
  if (!/^20\d\d$/.test(year)) return false;
  const r = await fetch(`${DB}/advent/${year}/open/${encodeURIComponent(cls)}/${encodeURIComponent(sid)}.json?auth=${encodeURIComponent(idToken)}`);
  return r.ok;
}

const shown = a => ({ tier: a.tier, count: a.count || 0, prize: a.prize || '', note: a.note || '', given: !!a.given });
// Приз ОДНІЄЇ дитини, щойно її рахунок остаточний. → { award } |
// { wait: true } — ще можна надолужити віконце | { busy: true } | { skip }
// tries менше, ніж у розкладу: Netlify обриває звичайну функцію за 10 секунд, і
// обірвана з замком у руках затримала б усіх. Не встигли — { busy }, портал повторить.
async function runClaim(token, { cls, sid, now = Date.now(), tries = 6 } = {}) {
  const cfg = await readDb(token, 'advent_cfg');
  if (!cfg || cfg.enabled !== true || !/^20\d\d$/.test(String(cfg.year || ''))) return { skip: 'адвент вимкнено' };
  const year = String(cfg.year), at = `${encodeURIComponent(cls)}/${encodeURIComponent(sid)}`;
  if (now > drawAtMs(year) + 60 * DAY) return { skip: 'календар уже давно скінчився' };
  const [had, rec] = await Promise.all([readDb(token, `advent/${year}/award/${at}`), readDb(token, `advent/${year}/open/${at}`)]);
  if (had) return { award: shown(had) };
  if (!isFinal(rec, now, year)) return { wait: true };
  if (!(await waitLock(token, `advent/${year}/lock`, tries))) return { busy: true };
  try {
    const [award, name, prizes] = await Promise.all([readDb(token, `advent/${year}/award/${at}`),
      readDb(token, `students_list/${at}`), readDb(token, 'advent_prizes')]);
    if (award) return { award: shown(award) };          // поки чекали замок, розіграли
    if (!name) return { skip: 'учня немає у списку класу' };
    const plan = planDraw({ students: { [cls]: { [sid]: name } }, opens: { [cls]: { [sid]: rec } }, awards: {}, prizes, tiers: cfg.tiers, rnd, now });
    const a = plan.awards[cls] && plan.awards[cls][sid];
    if (!a) return { wait: true };
    await patchRoot(token, { [`advent/${year}/award/${cls}/${sid}`]: a, ...leftPatch(prizes || {}, plan.left) });
    return { award: shown(a) };
  } finally {
    await fetch(url(token, `advent/${year}/lock`), { method: 'DELETE' }).catch(() => {});
  }
}

module.exports = { accessToken, readDb, runDraw, runClaim, canSeeDoors, startMs };

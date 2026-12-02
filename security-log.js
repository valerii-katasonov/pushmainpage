// ═══════════════════════════════════════════════════════════════
// security-log.js — 🔐 ВХОДИ СПІВРОБІТНИКІВ
//
// 1) Після входу службового акаунта браузер повідомляє сервер
//    (netlify/functions/session-log.js), а той записує IP, місто,
//    браузер і пристрій. Не частіше ніж раз на 2 години з одного пристрою.
// 2) Директор у «🕓 Журнал дій» відкриває «🔐 Входи»: хто, коли, звідки,
//    з якого пристрою; новий пристрій чи нова адреса для акаунта — виділено.
// Кожен запис журналу дій теж має позначку пристрою (dev), тож дію
// можна звʼязати з конкретним входом.
// ═══════════════════════════════════════════════════════════════
import { ref, get, child } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-database.js";
import { db, auth, escHtml, authIdToken, getUserRoles, currentUserData, deviceId, showToast } from './common.js';

const PING_EVERY = 2 * 3600 * 1000;

// ── Чисті функції (tests-security-log.mjs) ──
// Браузер і система з рядка User-Agent — коротко й зрозуміло людині
export function uaLabel(ua){
  const s = String(ua || '');
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android'
    : /Windows/.test(s) ? 'Windows' : /Mac OS X|Macintosh/.test(s) ? 'Mac' : /CrOS/.test(s) ? 'Chromebook' : /Linux/.test(s) ? 'Linux' : '';
  const br = /Edg\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /SamsungBrowser/.test(s) ? 'Samsung Internet'
    : /Firefox\//.test(s) ? 'Firefox' : /CriOS|Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : '';
  return [br, os].filter(Boolean).join(' · ') || 'невідомий браузер';
}
// Рядки входів → список із позначками «новий пристрій» / «нова адреса»
// для акаунта (порівняно з УСІМ, що завантажено раніше за цей запис).
export function loginRows(months){
  const rows = [];
  for(const m of months) for(const [k, r] of Object.entries(m || {})) if(r && typeof r === 'object' && r.uid) rows.push({ k, ...r });
  rows.sort((a, b) => (a.first || 0) - (b.first || 0));
  const devs = {}, ips = {};
  for(const r of rows){
    const d = devs[r.uid] = devs[r.uid] || new Set(), i = ips[r.uid] = ips[r.uid] || new Set();
    r.newDev = d.size > 0 && !d.has(r.dev);
    r.newIp = i.size > 0 && !i.has(r.ip);
    d.add(r.dev); i.add(r.ip);
  }
  return rows.sort((a, b) => (b.last || 0) - (a.last || 0));
}
const STAFF = r => r && r !== 'parent' && r !== 'student';
const KIND = { staff: 'співробітник', parent: 'батьки', student: 'учень' };
// Підсумок для панелі на «Огляді»: скільки спроб сьогодні / за 7 днів, найактивніші
export function failSummary(rows, now = Date.now()){
  const day = 864e5, d0 = new Date(now); d0.setHours(0, 0, 0, 0);
  const today = rows.filter(r => r.last >= d0.getTime()), week = rows.filter(r => r.last >= now - 7 * day);
  const sum = l => l.reduce((s, r) => s + r.n, 0);
  return { today: sum(today), week: sum(week), accounts: new Set(week.map(r => r.email)).size,
    alarm: week.filter(r => r.n >= 10 || (r.kind === 'staff' && r.n >= 3)).length,
    top: week.slice().sort((a, b) => b.n - a.n || b.last - a.last).slice(0, 5) };
}
// ── Панель директора на «Огляді» ──
window.paintFailPanel = async function(){
  const box = document.getElementById('d-sec-panel'); if(!box) return;
  try{
    const u = currentUserData; if(!u || !getUserRoles(u).some(r => r === 'director' || r === 'administrator')){ box.hidden = true; return; }
    const now = new Date(), yms = [1, 0].map(k => ymOf(now, k));
    const months = await Promise.all(yms.map(ym => get(child(ref(db), `login_fail/${ym}`)).then(s => s.exists() ? s.val() : {})));
    const s = failSummary(failRows(months));
    const fmt = ts => new Date(ts).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    box.hidden = false;
    box.innerHTML = `<div class="secp-h"><b>🔐 Невдалі спроби входу</b><button type="button" class="secp-all" onclick="openLoginLog()">Усі входи й спроби →</button></div>
      <div class="secp-nums${s.alarm ? ' warn' : ''}"><span><b>${s.today}</b>сьогодні</span><span><b>${s.week}</b>за 7 днів</span><span><b>${s.accounts}</b>акаунтів</span><span><b>${s.alarm}</b>підозрілих</span></div>
      ${s.top.length ? `<div class="secp-list">${s.top.map(r => `<div class="secp-row${r.n >= 10 || (r.kind === 'staff' && r.n >= 3) ? ' warn' : ''}" data-no-i18n>
        <span><b>${escHtml(r.email)}</b><small>${KIND[r.kind] || ''}</small></span>
        <span>${r.n}×<small>${fmt(r.last)}</small></span>
        <span>${escHtml((r.ips[0] && r.ips[0].ip) || '—')}<small>${escHtml((r.ips[0] && [r.ips[0].city, r.ips[0].country].filter(Boolean).join(', ')) || '')}</small></span></div>`).join('')}</div>`
        : '<p class="secp-ok">✅ За тиждень невдалих спроб не було.</p>'}`;
  }catch(e){ box.hidden = true; }
};
// Невдалі спроби: рядок на акаунт × день, найсвіжіші зверху
export function failRows(months){
  const rows = [];
  for(const m of months) for(const r of Object.values(m || {})) if(r && typeof r === 'object' && r.email && r.n)
    rows.push({ email: String(r.email), kind: String(r.kind || 'staff'), n: Number(r.n) || 0, first: Number(r.first) || 0, last: Number(r.last) || 0,
      ips: Object.values(r.ips || {}).filter(i => i && typeof i === 'object').sort((a, b) => (b.n || 0) - (a.n || 0)) });
  return rows.sort((a, b) => b.last - a.last);
}
function failsHtml(rows){
  if(!rows || !rows.length) return '<p class="sl-note sl-ok">✅ Невдалих спроб входу за 3 місяці не було.</p>';
  const fmt = ts => new Date(ts).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return `<details class="sl-fails"${rows.some(r => Date.now() - r.last < 7 * 864e5) ? ' open' : ''}><summary>⚠️ Невдалі спроби входу: ${rows.length} (акаунт × день)</summary>
    ${rows.slice(0, 100).map(r => `<div class="sl-row${r.n >= 3 ? ' warn' : ''}">
      <span class="sl-t">${fmt(r.last)}<small>${r.n}× за день</small></span>
      <span class="sl-who" data-no-i18n><b>${escHtml(r.email)}</b><small>${KIND[r.kind] || ''} · з ${fmt(r.first).slice(-5)}</small></span>
      <span class="sl-where" data-no-i18n>${r.ips.slice(0, 3).map(i => `<b>${escHtml(i.ip || '—')}${i.n > 1 ? ` ×${i.n}` : ''}</b><small>${escHtml([i.city, i.country].filter(Boolean).join(', ') || 'місто невідоме')}</small>`).join('')}</span>
      <span class="sl-dev" data-no-i18n>${r.ips.slice(0, 1).map(i => `<b>${escHtml(uaLabel(i.ua))}</b>`).join('')}</span>
      <span class="sl-tags">${r.n >= 10 ? '<i>багато спроб</i>' : ''}</span>
    </div>`).join('')}
    <p class="sl-note">Видно лише спроби через форму входу порталу. Якщо спроб багато й не з ваших адрес — змініть пароль цього акаунта.</p></details>`;
}

// ── Відмітка входу ──
window.pingSecurityLog = async function(force){
  try{
    const u = currentUserData; if(!u || !auth.currentUser) return;
    if(!getUserRoles(u).some(STAFF)) return;
    const key = 'ps_sl_' + auth.currentUser.uid;
    let last = 0; try{ last = Number(localStorage.getItem(key)) || 0; }catch(e){}
    // Панель на «Огляді» директора — щоразу після входу
    window.paintFailPanel?.();
    if(!force && Date.now() - last < PING_EVERY) return;
    const idToken = await authIdToken(); if(!idToken) return;
    const r = await fetch('/.netlify/functions/session-log', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken, dev: deviceId() }) });
    if(r.ok){
      try{ localStorage.setItem(key, String(Date.now())); }catch(e){}
      const d = await r.json().catch(() => ({}));
      showOwnFails(d && d.fails);
    }
  }catch(e){ /* журнал входів не має заважати роботі */ }
};

// Власнику: «у ваш акаунт намагалися увійти» — один раз на кожну нову кількість
export function failsNotice(fails){
  // Спроби лише з цієї ж адреси — це, найпевніше, сама людина помилилась паролем: не лякаємо
  const list = (Array.isArray(fails) ? fails : []).filter(f => f && f.n > 0 && !f.same);
  if(!list.length) return '';
  const n = list.reduce((s, f) => s + f.n, 0), last = Math.max(...list.map(f => f.last || 0));
  const where = [...new Set(list.flatMap(f => f.where || []))].slice(0, 3).join('; ');
  return { key: `${last}_${n}`, text: `🔐 Учора й сьогодні — ${n} невдал${n === 1 ? 'а спроба' : n < 5 ? 'і спроби' : 'их спроб'} увійти у ваш акаунт${where ? ` (${where})` : ''}. Якщо це були не ви — змініть пароль.` };
}
function showOwnFails(fails){
  const nt = failsNotice(fails); if(!nt) return;
  const k = 'ps_fail_seen_' + (auth.currentUser && auth.currentUser.uid);
  try{ if(localStorage.getItem(k) === nt.key) return; localStorage.setItem(k, nt.key); }catch(e){}
  // Клікабельний тост живе довше й веде в профіль — там змінюється пароль
  showToast(nt.text, () => window.openProfileModal?.());
}

// ── Вікно директора ──
let st = null;
const ymOf = (d, k = 0) => { const x = new Date(d.getFullYear(), d.getMonth() - k, 1); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`; };
window.openLoginLog = async function(q){
  document.querySelectorAll('.sl-ov').forEach(x => x.remove());
  const ov = document.createElement('div');
  ov.className = 'modal-overlay sl-ov'; ov.style.display = 'flex'; ov.style.zIndex = '1030';
  ov.innerHTML = '<div class="modal-content sl" role="dialog" aria-modal="true" aria-label="Входи співробітників"><p class="empty-msg is-loading">Завантаження...</p></div>';
  document.body.appendChild(ov);
  const box = ov.querySelector('.sl');
  // q — одразу шукати (напр. пристрій із журналу дій)
  st = { ov, box, rows: [], q: typeof q === 'string' ? q.trim().toLowerCase() : '' };
  ov.addEventListener('click', e => { if(e.target === ov || e.target.closest('[data-sl="close"]')){ ov.remove(); st = null; } });
  ov.addEventListener('keydown', e => { if(e.key === 'Escape'){ ov.remove(); st = null; } });
  box.addEventListener('input', e => { if(e.target.matches('[data-sl="q"]') && st){ st.q = e.target.value.trim().toLowerCase(); paintList(); } });
  try{
    // Поточний і два попередні місяці — щоб «новий пристрій» рахувався від історії
    const now = new Date(), yms = [2, 1, 0].map(k => ymOf(now, k));
    const snaps = await Promise.all(yms.map(ym => get(child(ref(db), `login_log/${ym}`)).then(s => s.exists() ? s.val() : {})));
    const fails = await Promise.all(yms.map(ym => get(child(ref(db), `login_fail/${ym}`)).then(s => s.exists() ? s.val() : {}).catch(() => ({}))));
    if(!st) return;
    st.rows = loginRows(snaps);
    st.fails = failRows(fails);
    paint();
  }catch(e){ box.innerHTML = `<p class="empty-msg">Не вдалося прочитати: ${escHtml(e.message || e)}</p>`; }
};
function paint(){
  st.box.innerHTML = `<div class="sl-h"><h3>🔐 Входи співробітників</h3><button type="button" class="sl-x" data-sl="close" aria-label="Закрити">✕</button></div>
    <p class="sl-note">Хто входив у службові акаунти, звідки (IP-адреса й місто — приблизно, за даними провайдера) і з якого пристрою. Записи зберігаються 3 місяці. <b>Новий пристрій</b> (рядок підсвічено) чи <b>нова адреса</b> — уперше за цей час для цього акаунта. Нова адреса сама по собі — звична річ (телефон перейшов з Wi-Fi на мобільний інтернет), новий пристрій — привід перепитати.</p>
    ${failsHtml(st.fails)}
    <input type="search" data-sl="q" placeholder="Пошук: імʼя, пошта, IP, місто, пристрій" aria-label="Пошук" value="${escHtml(st.q)}">
    <div class="sl-list" role="list"></div>`;
  paintList();
}
function paintList(){
  const list = st.box.querySelector('.sl-list'); if(!list) return;
  const fmt = ts => ts ? new Date(ts).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
  const rows = st.rows.filter(r => !st.q || `${r.name} ${r.email} ${r.ip} ${r.city} ${r.country} ${uaLabel(r.ua)} ${r.dev}`.toLowerCase().includes(st.q));
  list.innerHTML = rows.length ? rows.slice(0, 400).map(r => `<div class="sl-row${r.newDev ? ' warn' : ''}" role="listitem">
      <span class="sl-t">${fmt(r.last)}${r.n > 1 ? `<small>${r.n}× з ${fmt(r.first).slice(-5)}</small>` : ''}</span>
      <span class="sl-who" data-no-i18n><b>${escHtml(r.name || r.email)}</b><small>${escHtml(r.email)}${r.role ? ' · ' + escHtml(r.role) : ''}</small></span>
      <span class="sl-where" data-no-i18n><b>${escHtml(r.ip || '—')}</b><small>${escHtml([r.city, r.country].filter(Boolean).join(', ') || 'місто невідоме')}</small></span>
      <span class="sl-dev" data-no-i18n><b>${escHtml(uaLabel(r.ua))}</b><small>пристрій ${escHtml(String(r.dev || '').slice(0, 6))}</small></span>
      <span class="sl-tags">${r.newDev ? '<i>новий пристрій</i>' : ''}${r.newIp ? '<i>нова адреса</i>' : ''}</span>
    </div>`).join('') : '<p class="empty-msg">Записів немає. Вони зʼявляться після наступних входів співробітників.</p>';
}

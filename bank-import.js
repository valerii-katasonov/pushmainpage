// ═══════════════════════════════════════════════════════════════
// bank-import.js — 🏦 ОПЛАТА ХАРЧУВАННЯ З БАНКІВСЬКОЇ ВИПИСКИ
//
// Кухня (або директор) завантажує PDF-виписку PKO BP за місяць. Файл
// читається В БРАУЗЕРІ (pdf.js) — на сервер і в базу він не йде. Беремо
// лише надходження (додатна сума), для кожного шукаємо дитину:
//   ✅ за кодом «PS4821» у призначенні (pay_codes, батьки бачать код у
//      вкладці оплати, він же в QR);
//   🤔 за імʼям дитини латиницею в призначенні — лише підказка;
//   ✋ кілька кодів або кілька дітей — кухня ділить суму сама;
//   ❓ не знайдено — кухня обирає дитину або пропускає;
//   ⏭ уже зараховано — ідентифікатор операції банку є в meal_bank_ops.
// Далі — список з редагуванням, підтвердження й запис звичайних надходжень
// у meal_accounts (ті самі, що кухня вносить руками), разом із позначкою
// meal_bank_ops/{операція}: та сама виписка вдруге не зарахується.
//
// ФОРМАТ PDF (PKO BP, «WYCIĄG za okres …»): рядок операції —
//   дата · ідентифікатор · ТИП · сума · сальдо;
// під ним — дата валютування й опис (призначення, рахунок відправника
// 26 цифр, імʼя й адреса, «Ref. wł. zlec.» / «Data dokumentu»), часом у
// кілька рядків. Самоперевірка: сума прочитаних надходжень має дорівнювати
// «Obroty MA» з шапки виписки.
// ═══════════════════════════════════════════════════════════════
import { ref, get, child, update, push } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-database.js";
import { db, auth, currentUserData, escHtml, showToast, logAction, localDateString } from './common.js';
import { latinName } from './payment.js';
import { loadMealPrices } from './kitchen.js';

// ── ЧИСТА ЧАСТИНА (tests-bank-import.mjs) ──────────────────────
const money = n => Math.round((Number(n) || 0) * 100) / 100;
export function plMoney(s){
  const t = String(s == null ? '' : s).replace(/[\s ]/g, '').replace(',', '.');
  return /^-?\d+(\.\d{1,2})?$/.test(t) ? money(parseFloat(t)) : NaN;
}
export const plDate = s => { const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(s || '').trim()); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };

// Текстові шматки сторінок → рядки (однаковий y ±2), зліва направо
export function groupLines(pages){
  const out = [];
  for(const pg of pages){
    const rows = [];
    for(const it of pg.items){
      const s = String(it.s || ''); if(!s.trim()) continue;
      let r = rows.find(r => Math.abs(r.y - it.y) <= 2);
      if(!r){ r = { y: it.y, cells: [] }; rows.push(r); }
      r.cells.push([it.x, s]);
    }
    rows.sort((a, b) => b.y - a.y).forEach(r => out.push({ p: pg.p, y: r.y, cells: r.cells.sort((a, b) => a[0] - b[0]).map(([x, s]) => [Math.round(x), s.trim()]) }));
  }
  return out;
}
const lineText = l => l.cells.map(c => c[1]).join(' ').replace(/\s+/g, ' ').trim();
const SKIP = /^(Saldo (do|z) przeniesienia|Saldo końcowe|Saldo koncowe|Obroty (MA|WN)|Niniejszy dokument|Powszechna Kasa|Sąd Rejonowy|NIP: 525)/i;
function headerOf(l){
  const c = l.cells, n = c.length;
  if(n < 5 || !/^\d{2}\.\d{2}\.\d{4}$/.test(c[0][1]) || !/^[0-9A-Z]{10,}$/.test(c[1][1])) return null;
  const amount = plMoney(c[n - 2][1]), saldo = plMoney(c[n - 1][1]);
  if(!Number.isFinite(amount) || !Number.isFinite(saldo)) return null;
  return { date: plDate(c[0][1]), id: c[1][1], type: c.slice(2, n - 2).map(x => x[1]).join(' '), amount, saldo };
}
// Опис → призначення / рахунок відправника / відправник
export function splitDesc(desc){
  const d = String(desc || '').replace(/\s+/g, ' ').trim();
  const m = /(?:^|\s)(\d{26}|\d{2}(?: \d{4}){6})(?=\s|$)/.exec(d);
  let title = d, acc = '', rest = '';
  if(m){ title = d.slice(0, m.index).trim(); acc = m[1].replace(/ /g, ''); rest = d.slice(m.index + m[0].length).trim(); }
  const REF = /\s*(Ref\. wł\. zlec\.|Ref\. zlec\.|Data dokumentu)/;
  const cut = rest.search(REF);
  const sender = (cut >= 0 ? rest.slice(0, cut) : rest).trim();
  const tcut = title.search(REF);
  if(tcut >= 0) title = title.slice(0, tcut).trim();
  return { title, acc, sender };
}
export function parseStatement(lines){
  const out = { account: '', from: '', to: '', turnIn: null, turnOut: null, ops: [] };
  let page = 0, inTable = false, cur = null;
  const close = () => { if(cur){ Object.assign(cur, splitDesc(cur.desc)); out.ops.push(cur); cur = null; } };
  for(const l of lines){
    const t = lineText(l);
    if(l.p !== page){ page = l.p; inTable = false; }
    if(!out.account && /Nr rachunku\/karty:/i.test(t)) out.account = t.replace(/^.*Nr rachunku\/karty:/i, '').replace(/\D/g, '');
    const per = /WYCIĄG za okres (\d{2}\.\d{2}\.\d{4}) - (\d{2}\.\d{2}\.\d{4})/i.exec(t);
    if(per && !out.from){ out.from = plDate(per[1]); out.to = plDate(per[2]); }
    if(/^Obroty MA\b/i.test(t) && out.turnIn == null) out.turnIn = plMoney(l.cells[l.cells.length - 1][1]);
    if(/^Obroty WN\b/i.test(t) && out.turnOut == null) out.turnOut = plMoney(l.cells[l.cells.length - 1][1]);
    if(/^Data waluty\b/i.test(t) && /Opis operacji/i.test(t)){ inTable = true; continue; }
    if(!inTable || SKIP.test(t)) continue;
    const h = headerOf(l);
    if(h){ close(); cur = { ...h, valueDate: '', desc: '' }; continue; }
    if(!cur) continue;
    let cells = l.cells;
    if(!cur.valueDate && !cur.desc && /^\d{2}\.\d{2}\.\d{4}$/.test(cells[0][1])){ cur.valueDate = plDate(cells[0][1]); cells = cells.slice(1); }
    cur.desc = (cur.desc + ' ' + cells.map(c => c[1]).join(' ')).trim();
  }
  close();
  return out;
}
// Коди «PS4821» (також «PS 4821», «ps-4821») — лише 4 цифри, не частина більшого числа
export function findCodes(text){
  return [...new Set([...String(text || '').toUpperCase().matchAll(/(?<![A-Z])PS[\s\-_.]?(\d{4})(?!\d)/g)].map(m => 'PS' + m[1]))];
}
// Імена: латиницею, без діакритики (Ł → L, польські літери в описах)
export const normWords = s => String(s || '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .split(/[^a-z]+/).filter(w => w.length >= 2);
function lev(a, b){
  if(Math.abs(a.length - b.length) > 2) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for(let j = 1; j <= b.length; j++) d[0][j] = j;
  for(let i = 1; i <= a.length; i++) for(let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
// Різні транслітерації (Kirieieva / Kireeva, Mykhailo / Michajlo): довшим словам — більше допуску
const close = (w, t) => w === t || (t.length >= 7 ? lev(w, t) <= 2 : t.length >= 4 ? lev(w, t) <= 1 : false);
export function nameIndex(students){
  const out = [];
  for(const [cls, list] of Object.entries(students || {})) for(const [sid, name] of Object.entries(list || {})){
    if(typeof name !== 'string' || !name.trim()) continue;
    const toks = normWords(latinName(name)).filter(w => w.length >= 3).slice(0, 3);
    if(toks.length >= 2) out.push({ cls, sid, name, toks });
  }
  return out;
}
// Діти, усі слова імені яких (прізвище й імʼя) є в тексті
export function matchNames(text, idx){
  const words = normWords(text);
  return idx.filter(s => s.toks.slice(0, 2).every(t => words.some(w => close(w, t))));
}
// Що робити з надходженням
export function classify(op, ctx){
  const base = { op, parts: [], include: false };
  if(ctx.done && ctx.done[op.id]) return { ...base, status: 'dup' };
  // Виплати платіжного терміналу (Fiserv тощо: «/OPF/…») — не оплата батьків
  if(/^\/OPF\//.test(String(op.title || ''))) return { ...base, status: 'other' };
  // Коди — лише в призначенні (в адресі відправника їм не місце)
  const codes = findCodes(op.title);
  let unknown = [];
  if(codes.length){
    const found = codes.map(c => ({ code: c, st: ctx.byCode(c) }));
    const known = found.filter(f => f.st);
    unknown = found.filter(f => !f.st).map(f => f.code);
    if(found.length === 1 && known.length === 1)
      return { ...base, status: 'code', include: true, codes, parts: [{ ...known[0].st, amount: op.amount }] };
    if(known.length)
      return { ...base, status: 'manual', codes, unknown, parts: known.map(f => ({ ...f.st, amount: known.length === 1 ? op.amount : 0 })) };
    // Код з помилкою (жодного відомого) — не здаємося: шукаємо за імʼям, як і без коду
  }
  const extra = codes.length ? { codes, unknown } : {};
  const byName = matchNames(op.title, ctx.names);
  if(byName.length === 1) return { ...base, ...extra, status: 'name', include: true, parts: [{ cls: byName[0].cls, sid: byName[0].sid, amount: op.amount }] };
  if(byName.length > 1) return { ...base, ...extra, status: 'manual', parts: byName.map(s => ({ cls: s.cls, sid: s.sid, amount: 0 })) };
  return { ...base, ...extra, status: 'none' };
}
// Схожий запис, УЖЕ внесений на рахунок дитини (зазвичай вручну, до появи
// цього модуля): та сама сума, дата — від дня оплати до 7 днів після
// (кухня вносила, коли побачила платіж). Записи цього ж модуля мають
// «🏦 <операція>» у примітці й ловляться точно — через meal_bank_ops.
const addDays = (d, n) => { const t = new Date(d + 'T12:00:00'); t.setDate(t.getDate() + n); return t.toISOString().slice(0, 10); };
export function findSimilar(entries, date, amount){
  const lo = addDays(date, -1), hi = addDays(date, 7);
  return Object.values(entries || {}).find(e => e && Math.abs(money(e.amount) - money(amount)) < 0.005
    && String(e.date || '') >= lo && String(e.date || '') <= hi && !/^🏦/.test(String(e.note || ''))) || null;
}
// Рядок готовий до запису: діти обрані, суми додатні й дають рівно суму платежу
export function rowProblem(r){
  if(!r.parts.length) return 'оберіть дитину';
  if(r.parts.some(p => !p.cls || !p.sid)) return 'оберіть дитину';
  if(r.parts.some(p => !(money(p.amount) > 0))) return 'вкажіть суму для кожної дитини';
  const keys = r.parts.map(p => p.cls + '/' + p.sid);
  if(new Set(keys).size !== keys.length) return 'одна дитина двічі';
  const sum = money(r.parts.reduce((s, p) => s + money(p.amount), 0));
  if(Math.abs(sum - money(r.op.amount)) > 0.004) return `сума частин ${sum.toFixed(2)} ≠ ${money(r.op.amount).toFixed(2)} zł`;
  return '';
}
// Видати коди: кожному учневі без коду — новий унікальний; переведеному в інший
// клас — його колишній код (за ідентифікатором учня)
export function planCodes(students, codes, rnd = Math.random, index = {}){
  // Зайняті — і ті, що лише в індексі (запис коду прибрали, а індекс лишився):
  // правила не дадуть переписати індекс на іншого учня, і весь запис упав би
  const patch = {}, used = new Set(Object.keys(index || {})), bySid = {};
  for(const [cls, l] of Object.entries(codes || {})) for(const [sid, c] of Object.entries(l || {})){ used.add(c); if(!bySid[sid]) bySid[sid] = c; }
  let created = 0, moved = 0;
  for(const [cls, list] of Object.entries(students || {})) for(const sid of Object.keys(list || {})){
    if(codes?.[cls]?.[sid]) continue;
    let code = bySid[sid];
    if(code){ moved++; }
    else{
      let tries = 0;
      do{ code = 'PS' + String(1000 + Math.floor(rnd() * 9000)); }while(used.has(code) && ++tries < 50000);
      used.add(code); created++;
    }
    patch[`pay_codes/${cls}/${sid}`] = code;
    patch[`pay_code_index/${code}`] = { cls, sid };
  }
  return { patch, created, moved };
}
export const STATUS = {
  code:   { icon: '✅', label: 'За кодом' },
  name:   { icon: '🤔', label: 'За імʼям — перевірте' },
  manual: { icon: '✋', label: 'Розібрати вручну' },
  none:   { icon: '❓', label: 'Дитину не знайдено' },
  other:  { icon: '🏧', label: 'Не від батьків (термінал)' },
  dup:    { icon: '⏭', label: 'Уже зараховано' }
};

// ── PDF → рядки (pdf.js з cdnjs, лише коли потрібно) ─────────────
const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
function loadScript(src){
  return new Promise((ok, bad) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => bad(new Error('не вдалося завантажити читач PDF')); document.head.appendChild(s); });
}
async function pdfLines(file){
  if(!window.pdfjsLib) await loadScript(PDFJS + 'pdf.min.js');
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js';
  const doc = await window.pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages = [];
  for(let p = 1; p <= doc.numPages; p++){
    const tc = await (await doc.getPage(p)).getTextContent();
    pages.push({ p, items: tc.items.map(it => ({ x: it.transform[4], y: Math.round(it.transform[5]), s: it.str })) });
  }
  return groupLines(pages);
}

// ── ВІКНО ────────────────────────────────────────────────────────
let st = null;
const clsLabel = c => String(c || '').replace('class_', '') + ' клас';
const fmtDate = d => d ? d.split('-').reverse().join('.') : '';
const zl = n => money(n).toFixed(2).replace('.', ',') + ' zł';
const plat = n => (n % 10 === 1 && n % 100 !== 11) ? 'платіж' : ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)) ? 'платежі' : 'платежів';
const nameOf = (cls, sid) => (st.students[cls] || {})[sid] || sid;

window.openBankImport = async function(){
  document.querySelectorAll('.bi-ov').forEach(x => x.remove());
  const ov = document.createElement('div');
  ov.className = 'modal-overlay bi-ov'; ov.style.display = 'flex'; ov.style.zIndex = '1030';
  ov.innerHTML = '<div class="modal-content bi" role="dialog" aria-modal="true" aria-label="Оплата з банківської виписки"><p class="empty-msg is-loading">Завантаження...</p></div>';
  document.body.appendChild(ov);
  const box = ov.querySelector('.bi');
  st = { ov, box, students: {}, codes: {}, index: {}, done: {}, starts: {}, acct: {}, rows: [], stmt: null, filter: '', file: '' };
  ov.addEventListener('click', onClick);
  ov.addEventListener('change', onChange);
  ov.addEventListener('keydown', e => { if(e.key === 'Escape') closeAll(); });
  try{ await loadBase(); paint(); }
  catch(e){ box.innerHTML = `<p class="empty-msg">Не вдалося завантажити: ${escHtml(e.message || e)}</p><button type="button" class="ui-btn ui-btn-2" data-bi="close">Закрити</button>`; }
};
function closeAll(){
  if(st && st.saving) return showToast('Зачекайте — триває зарахування');
  if(st){ st.ov.remove(); st = null; }
}
async function loadBase(){
  const val = p => get(child(ref(db), p)).then(s => s.exists() ? s.val() : {});
  const [students, codes, index, done, pd] = await Promise.all([val('students_list'), val('pay_codes'), val('pay_code_index'), val('meal_bank_ops'), val('payment_details')]);
  Object.assign(st, { students, codes, index, done });
  // Рахунки харчування з «Реквізитів для оплати» — щоб помітити виписку не з того рахунку
  st.mealIbans = Object.values((pd && pd.accounts) || {}).filter(a => a && a.kind === 'meals' && a.iban).map(a => String(a.iban).replace(/\D/g, '').slice(-26));
  st.names = nameIndex(students); optCache = '';
}
// Учень за кодом: з індексу; переведений — шукаємо той самий ідентифікатор в інших класах
function byCode(code){
  const e = st.index[code]; if(!e) return null;
  if(st.students[e.cls] && st.students[e.cls][e.sid] != null) return { cls: e.cls, sid: e.sid };
  for(const [cls, l] of Object.entries(st.students)) if(l && l[e.sid] != null) return { cls, sid: e.sid };
  return null;
}
function codeStats(){
  let all = 0, has = 0;
  for(const [cls, l] of Object.entries(st.students)) for(const sid of Object.keys(l || {})){ all++; if(st.codes?.[cls]?.[sid]) has++; }
  return { all, has };
}
// ~170 дітей × ~160 рядків — не будуємо список щоразу: кешуємо й лише позначаємо вибраного
let optCache = '';
function studentOptions(cur){
  if(!optCache) optCache = allOptions();
  const v = escHtml(cur || '');
  return v ? optCache.replace(`value="${v}"`, `value="${v}" selected`) : optCache;
}
function allOptions(){
  return '<option value="">— оберіть дитину —</option>' + Object.keys(st.students).sort((a, b) => Number(a.slice(6)) - Number(b.slice(6))).map(cls =>
    `<optgroup label="${escHtml(clsLabel(cls))}">${Object.entries(st.students[cls] || {}).filter(([, n]) => typeof n === 'string')
      .sort((a, b) => a[1].localeCompare(b[1], 'uk')).map(([sid, n]) => { const v = cls + '|' + sid;
        return `<option value="${escHtml(v)}">${escHtml(n)}</option>`; }).join('')}</optgroup>`).join('');
}
function paint(){
  const keep = st.box.querySelector('.bi-list'), top = keep ? keep.scrollTop : 0;
  paintInner();
  const list = st.box.querySelector('.bi-list'); if(list) list.scrollTop = top;
}
function paintInner(){
  const c = codeStats();
  const head = `<div class="bi-h"><h3>🏦 Оплата з банківської виписки</h3><button type="button" class="bi-x" data-bi="close" aria-label="Закрити">✕</button></div>
    <div class="bi-codes"><span>🔑 Коди для оплати: <b>${c.has}</b> з ${c.all} учнів.</span>
      ${c.has < c.all ? `<button type="button" class="ui-btn ui-btn-2" data-bi="codes">Видати коди учням без коду (${c.all - c.has})</button>` : ''}
      ${c.has ? '<button type="button" class="ui-btn ui-btn-2" data-bi="codes-csv">⬇️ Список кодів (CSV)</button>' : ''}
      <small>Батьки бачать код у вкладці «💳 Оплата» — він сам стоїть на початку призначення й у QR.</small></div>
    <label class="bi-file">📄 Виписка PKO BP у PDF<input type="file" accept="application/pdf,.pdf" data-bi="file"></label>`;
  if(!st.stmt){ st.box.innerHTML = head + (st.busy ? `<p class="empty-msg is-loading">${escHtml(st.busy)}</p>` : '<p class="bi-note">Файл читається лише у вашому браузері — у портал і на сервер він не завантажується. Беремо тільки надходження.</p>'); return; }
  const s = st.stmt, inc = s.ops.filter(o => o.amount > 0), sumIn = money(inc.reduce((a, o) => a + o.amount, 0));
  const ok = s.turnIn == null || Math.abs(sumIn - s.turnIn) < 0.01;
  const foreign = s.account && st.mealIbans && st.mealIbans.length && !st.mealIbans.includes(s.account.slice(-26));
  const cnt = k => k === 'similar' ? st.rows.filter(r => r.similar && r.similar.length).length : st.rows.filter(r => r.status === k).length;
  const chip = (k, label) => `<button type="button" class="bi-chip${st.filter === k ? ' on' : ''}" data-bi="f:${k}">${label} <b>${k ? cnt(k) : st.rows.length}</b></button>`;
  const rows = st.rows.filter(r => !st.filter || (st.filter === 'similar' ? r.similar && r.similar.length : r.status === st.filter));
  const sel = st.rows.filter(r => r.include && r.status !== 'dup');
  const bad = sel.filter(r => rowProblem(r));
  const total = money(sel.reduce((a, r) => a + r.op.amount, 0));
  st.box.innerHTML = head + `
    <div class="bi-sum${ok ? '' : ' warn'}">
      <span>Виписка <b>${escHtml(fmtDate(s.from))} – ${escHtml(fmtDate(s.to))}</b>${s.account ? ` · рахунок …${escHtml(s.account.slice(-4))}` : ''} · «${escHtml(st.file)}»</span>
      <span>Надходжень: <b>${inc.length}</b> на <b>${zl(sumIn)}</b> ${ok ? '✅ збігається з банком' : `⚠️ у банку ${zl(s.turnIn)} — частину не прочитано, перевірте`}. Видатків пропущено: ${s.ops.length - inc.length}.</span>
      ${foreign ? '<span class="bi-bad">⚠️ Це виписка не з рахунку харчування, вказаного в «Реквізитах для оплати». Перевірте, чи той файл.</span>' : ''}</div>
    <div class="bi-chips">${chip('', 'Усі')}${['code', 'name', 'manual', 'none', 'other', 'dup'].map(k => chip(k, STATUS[k].icon + ' ' + STATUS[k].label)).join('')}${cnt('similar') ? chip('similar', '⚠️ Схоже на вже внесене') : ''}</div>
    <div class="bi-list">${rows.map(rowHtml).join('') || '<p class="empty-msg">Тут нічого.</p>'}</div>
    <div class="bi-foot"><span>До зарахування: <b>${sel.length}</b> на <b>${zl(total)}</b>${bad.length ? ` · <span class="bi-bad">з помилками: ${bad.length}</span>` : ''}</span>
      <button type="button" class="ui-btn ui-btn-1" data-bi="save"${!sel.length || bad.length || st.saving ? ' disabled' : ''}>${st.saving ? '⏳ Зараховую…' : `Зарахувати ${sel.length} ${plat(sel.length)}`}</button></div>`;
}
function rowHtml(r){
  const i = st.rows.indexOf(r), S = STATUS[r.status], o = r.op, prob = r.include ? rowProblem(r) : '';
  const parts = r.status === 'dup' ? '' : `<div class="bi-parts">${r.parts.map((p, j) => {
      const v = p.cls ? p.cls + '|' + p.sid : '', start = st.starts[v];
      const pick = !p.cls || p.edit
        ? `<select data-bi="pst:${i}:${j}" aria-label="Дитина">${studentOptions(v)}</select>`
        : `<span class="bi-kid"><b data-no-i18n>${escHtml(nameOf(p.cls, p.sid))}</b> · ${escHtml(clsLabel(p.cls))} <button type="button" class="bi-chg" data-bi="pedit:${i}:${j}">змінити</button></span>`;
      return `<div class="bi-part">${pick}
        <input type="text" inputmode="decimal" value="${p.amount ? money(p.amount).toFixed(2) : ''}" data-bi="pam:${i}:${j}" aria-label="Сума" placeholder="сума">
        ${r.parts.length > 1 ? `<button type="button" class="bi-del" data-bi="pdel:${i}:${j}" aria-label="Прибрати">✕</button>` : ''}
        ${p.cls && start === '' ? `<small class="bi-new">нова дитина в обліку — рахувати від <input type="date" value="${escHtml(p.startDate || o.date)}" data-bi="pstart:${i}:${j}"></small>` : ''}</div>`; }).join('')}
      <button type="button" class="bi-add" data-bi="padd:${i}">+ ${r.parts.length ? 'ще дитина' : 'обрати дитину'}</button></div>`;
  return `<div class="bi-row s-${r.status}${r.include ? ' on' : ''}">
    <label class="bi-inc">${r.status === 'dup' ? '' : `<input type="checkbox" data-bi="inc:${i}" ${r.include ? 'checked' : ''} aria-label="Зарахувати">`}</label>
    <div class="bi-main">
      <div class="bi-top"><b>${zl(o.amount)}</b><span>${escHtml(fmtDate(o.date))}</span><span class="bi-st">${S.icon} ${escHtml(S.label)}</span>${r.codes && r.codes.length ? `<span class="bi-code">${escHtml(r.codes.join(' '))}</span>` : ''}</div>
      <div class="bi-desc" data-no-i18n>${escHtml(o.title || '—')}</div>
      <div class="bi-from" data-no-i18n>${escHtml(o.sender || '')}${r.unknown && r.unknown.length ? ` · <span class="bi-bad">невідомий код ${escHtml(r.unknown.join(', '))}</span>` : ''}</div>
      ${parts}${prob ? `<div class="bi-bad">⚠️ ${escHtml(prob)}</div>` : ''}
      ${r.similar && r.similar.length ? `<div class="bi-sim">⚠️ Схоже, ця оплата вже є: ${r.similar.map(x => `<b data-no-i18n>${escHtml(x.name)}</b> — ${escHtml(fmtDate(x.date))}, ${escHtml(zl(x.amount))}${x.note ? ` <small data-no-i18n>«${escHtml(x.note.slice(0, 60))}»</small>` : ''}`).join('; ')}. ${r.include ? 'Ви все одно її зараховуєте.' : 'Не зараховуємо — поставте галочку, якщо це інша оплата.'}</div>` : ''}
    </div></div>`;
}
// Хто вже має рахунок харчування (дата «рахувати від») — для позначки «нова дитина в обліку»
async function loadStarts(keys){
  const need = [...new Set(keys)].filter(k => k && st.starts[k] === undefined);
  await Promise.all(need.map(async k => {
    const [cls, sid] = k.split('|');
    const e = await get(child(ref(db), `meal_accounts/${cls}/${sid}`)).then(s => s.exists() ? s.val() : {}).catch(() => ({}));
    const starts = Object.values(e || {}).filter(x => x && Number(x.amount) > 0).map(x => String(x.startDate || x.date || '')).filter(Boolean).sort();
    st.starts[k] = starts[0] || '';
    st.acct[k] = e || {};
  }));
}
// Позначаємо рядки, схожі на вже внесену оплату; автоматично вибрані — знімаємо
function markSimilar(rows, auto){
  for(const r of rows){
    if(r.status === 'dup') continue;
    const hits = r.parts.filter(p => p.cls).map(p => ({ p, e: findSimilar(st.acct[p.cls + '|' + p.sid], r.op.date, p.amount || r.op.amount) })).filter(h => h.e);
    r.similar = hits.map(h => ({ name: nameOf(h.p.cls, h.p.sid), date: h.e.date, amount: money(h.e.amount), note: String(h.e.note || '') }));
    if(auto && r.similar.length) r.include = false;
  }
}
const partKeys = () => st.rows.flatMap(r => r.parts.filter(p => p.cls).map(p => p.cls + '|' + p.sid));
async function onChange(e){
  const t = e.target, a = (t.dataset.bi || '').split(':');
  if(a[0] === 'file' && t.files && t.files[0]) return readFile(t.files[0]);
  const r = st && st.rows[Number(a[1])]; if(!r) return;
  if(a[0] === 'inc') r.include = t.checked;
  if(a[0] === 'pst'){ const [cls, sid] = String(t.value).split('|'); Object.assign(r.parts[Number(a[2])], { cls: cls || '', sid: sid || '' }); if(t.value){ r.include = true; await loadStarts([t.value]); } }
  if(a[0] === 'pst' || a[0] === 'pam') markSimilar([r], false);
  if(a[0] === 'pam') r.parts[Number(a[2])].amount = plMoney(t.value) || 0;
  if(a[0] === 'pstart' && /^\d{4}-\d{2}-\d{2}$/.test(t.value)) r.parts[Number(a[2])].startDate = t.value;
  paint();
}
async function readFile(file){
  const S = st;
  S.file = file.name; S.stmt = null; S.busy = 'Читаю виписку…'; paint();
  try{
    const stmt = parseStatement(await pdfLines(file));
    if(st !== S) return;                                   // вікно закрили, поки читалось
    if(!stmt.ops.length) throw new Error('у файлі не знайдено жодної операції — це точно виписка PKO BP у PDF?');
    const ctx = { done: st.done, byCode, names: st.names };
    st.rows = stmt.ops.filter(o => o.amount > 0).map(o => classify(o, ctx));
    st.stmt = stmt; st.busy = '';
    await loadStarts(partKeys());
    if(st !== S) return;
    markSimilar(S.rows, true);
  }catch(e){ if(st === S){ S.busy = ''; showToast('Не вдалося прочитати: ' + (e.message || e)); } }
  if(st === S) paint();
}
async function onClick(e){
  if(e.target === st.ov) return closeAll();
  const b = e.target.closest('[data-bi]'); if(!b || b.tagName === 'INPUT' || b.tagName === 'SELECT') return;
  const a = b.dataset.bi.split(':');
  if(a[0] === 'close') return closeAll();
  if(a[0] === 'f'){ st.filter = a[1] || ''; return paint(); }
  if(a[0] === 'codes') return issueCodes(b);
  if(a[0] === 'codes-csv') return codesCsv();
  if(a[0] === 'save') return save();
  const r = st.rows[Number(a[1])]; if(!r) return;
  if(a[0] === 'padd'){ r.parts.push({ cls: '', sid: '', amount: r.parts.length ? 0 : r.op.amount }); }
  if(a[0] === 'pedit'){ r.parts[Number(a[2])].edit = true; }
  if(a[0] === 'pdel'){ r.parts.splice(Number(a[2]), 1); if(r.parts.length === 1) r.parts[0].amount = r.op.amount; }
  paint();
}
async function issueCodes(b){
  const plan = planCodes(st.students, st.codes, Math.random, st.index);
  if(!Object.keys(plan.patch).length) return;
  if(!confirm(`Видати коди: нових — ${plan.created}${plan.moved ? `, перенести після переведення — ${plan.moved}` : ''}?\n\nБатьки побачать код у вкладці «💳 Оплата».`)) return;
  b.disabled = true;
  try{
    await update(ref(db), plan.patch);
    logAction('pay_codes', { value: `видано кодів: ${plan.created}${plan.moved ? `, перенесено: ${plan.moved}` : ''}` });
    await loadBase(); showToast('🔑 Коди видано');
  }catch(e){ showToast('Не вдалося: ' + (e.message || '')); }
  paint();
}
function codesCsv(){
  const cell = v => { let s = String(v == null ? '' : v); if(/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  const rows = [['Клас', 'Учень', 'Код для оплати']];
  Object.keys(st.students).sort((a, b) => Number(a.slice(6)) - Number(b.slice(6))).forEach(cls =>
    Object.entries(st.students[cls] || {}).filter(([, n]) => typeof n === 'string').sort((a, b) => a[1].localeCompare(b[1], 'uk'))
      .forEach(([sid, n]) => rows.push([clsLabel(cls), n, st.codes?.[cls]?.[sid] || ''])));
  const url = URL.createObjectURL(new Blob(['﻿' + rows.map(r => r.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = `kody-oplaty-${localDateString}.csv`; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function save(){
  const sel = st.rows.filter(r => r.include && r.status !== 'dup');
  if(!sel.length || sel.some(rowProblem) || st.saving || st.confirming) return;
  st.confirming = true;                                    // подвійне натискання не відкриє друге підтвердження
  try{ await loadStarts(sel.flatMap(r => r.parts.map(p => p.cls + '|' + p.sid))); }
  finally{ st.confirming = false; }
  const kids = new Set(sel.flatMap(r => r.parts.map(p => p.cls + '|' + p.sid)));
  const fresh = [...kids].filter(k => !st.starts[k]).length;
  const total = money(sel.reduce((a, r) => a + r.op.amount, 0));
  const byName = sel.filter(r => r.status === 'name').length;
  const twice = sel.filter(r => r.similar && r.similar.length).length;
  if(!confirm(`Зарахувати ${sel.length} ${plat(sel.length)} на ${zl(total)} для ${kids.size} дітей?`
    + (byName ? `\n\n🤔 ${byName} — знайдено за імʼям: ви їх перевірили?` : '')
    + (twice ? `\n⚠️ ${twice} — схожа оплата вже є на рахунку дитини. Точно не двічі?` : '')
    + (fresh ? `\n🆕 ${fresh} дітей уперше в обліку — їхній баланс почнеться з указаної дати.` : '')
    + '\n\nПісля запису змінити не можна — помилку виправляють новим рядком у «Баланс харчування».')) return;
  st.saving = true; paint();
  const by = auth.currentUser?.email || '', ts = Date.now(), patch = {};
  // Як і ручне перше надходження (meal-balance.js): якщо історії цін ще немає —
  // фіксуємо поточні ціни з найранішої дати, інакше баланс нових рахунків не порахується
  const firstStart = sel.flatMap(r => r.parts.map(p => st.starts[p.cls + '|' + p.sid] || p.startDate || r.op.date)).sort()[0];
  if(fresh){
    try{
      const val = p => get(child(ref(db), p)).then(s => s.exists() ? s.val() : {});
      const [ph, th, items] = await Promise.all([val('meal_price_history'), val('takeaway_price_history'), val('takeaway_items')]);
      if(!Object.keys(ph || {}).length) patch[`meal_price_history/${firstStart}`] = { ...(await loadMealPrices(true)), ts };
      for(const itemId of Object.keys(items || {})) if(!Object.keys(th?.[itemId] || {}).length) patch[`takeaway_price_history/${itemId}/${firstStart}`] = Number(items[itemId]?.price) || 0;
    }catch(e){ console.warn('[bank-import] історія цін:', e.message); }
  }
  for(const r of sel){
    for(const p of r.parts){
      const k = p.cls + '|' + p.sid, startDate = st.starts[k] || p.startDate || r.op.date;
      const id = push(ref(db, `meal_accounts/${p.cls}/${p.sid}`)).key;
      patch[`meal_accounts/${p.cls}/${p.sid}/${id}`] = { amount: money(p.amount), date: r.op.date, startDate,
        note: `🏦 ${r.op.id} · ${r.op.title || r.op.sender || ''}`.slice(0, 120), by, ts };
      if(!st.starts[k]) st.starts[k] = startDate;
    }
    patch[`meal_bank_ops/${r.op.id}`] = { date: r.op.date, amount: money(r.op.amount), n: r.parts.length, by, ts };
  }
  // Запис — окремо від решти: якщо після вдалого запису щось піде не так,
  // людина не має побачити «жодного запису не зроблено»
  let wrote = false;
  try{ await update(ref(db), patch); wrote = true; }
  catch(e){
    alert('Не вдалося зарахувати: ' + (e.message || '') + '\n\nЖодного запису не зроблено (запис або весь, або ніякий). Можливо, частину цієї виписки вже зарахував хтось інший — відкрийте файл ще раз.');
  }
  if(wrote){
    sel.forEach(r => { r.status = 'dup'; r.include = false; st.done[r.op.id] = true; });
    showToast(`✅ Зараховано ${sel.length} ${plat(sel.length)} на ${zl(total)}`);
    try{
      logAction('meal_bank_import', { value: `${sel.length} ${plat(sel.length)} · ${total.toFixed(2)} zł · ${st.file}`.slice(0, 160) });
      if(window.invalidateMealBalance) window.invalidateMealBalance();
    }catch(e){ console.warn('[bank-import]', e.message); }
  }
  st.saving = false; paint();
}

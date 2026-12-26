// ═══════════════════════════════════════════════════════════════
// honor-path.js — 🏅 ШЛЯХ ДО ПОХВАЛЬНОГО ЛИСТА (для батьків, 26.12.2026)
//
// НАВІЩО. Батьки бачать оцінки, але не бачать, чого саме бракує до
// похвального листа. Тут — одна картка в «Оцінки → Огляд»: скільки
// предметів уже на високому рівні й найближчі кроки по решті.
//
// ТОН. Це не «проблеми»: 9 із 12 — хороша оцінка, просто не «високий
// рівень». Тому жодного червоного, спершу — що вже вийшло, далі лише три
// НАЙБЛИЖЧІ предмети, решта згорнута. Справді низькі бали показує сусідній
// блок «Підсумок» (class-stats.js) — тут їх не дублюємо.
//
// ПРАВИЛА — ТІ САМІ, ЩО В ДИРЕКТОРА (awards.js): лист дають учням 2–8 і 10
// класів за високий рівень з УСІХ предметів; 9 і 11 класам — грамота за
// максимум з окремих предметів. Функції беремо звідти, а не копіюємо:
// інакше родина й школа колись побачили б різне.
//
// РАХУЄМО за поточний семестр: виставлена семестрова, а поки її немає —
// прогноз так само, як портал пропонує її вчителеві (середнє тематичних,
// інакше середньозважений поточних). Дані — дзеркало дитини, яке вкладка
// вже прочитала; додатково читаються лише її семестрові.
// ═══════════════════════════════════════════════════════════════
import { escHtml, getClassNum, LEVEL_MAX_CLASS, displayGrade, semesterGradesOf } from './common.js';
import { loadPeriods, pickPeriod, subjectAvg } from './class-stats.js';
import { subjResult, highOf, ruleFits } from './awards.js';

export const SHOW_FIRST = 3;
export const FEW_GRADES = 3;

// Яких тематичних досить, щоб прогноз округлився до need. Поки тематичних
// немає, семестрову пропонують із поточних, але перша ж тематична їх
// заміняє — тож рахуємо від неї (n = 0). → {k, v} або null (за три не вийде)
export function nextSteps({ by, avg, n, need, max }){
  const cnt = by === 'thematic' ? n : 0, sum = by === 'thematic' ? avg * n : 0, target = need - 0.5;
  for(let k = 1; k <= 3; k++){
    const v = Math.max(1, Math.ceil((target * (cnt + k) - sum) / k - 1e-9));
    if(v <= max) return { k, v };
  }
  return null;
}

// mirror — {місяць: {предмет: {ключ: {v, t}}}}; finals / prevFinals — {предмет: значення}
// → { goal: 'list'|'gram', hi: [...], next: [...], total } | null — картки немає
export function honorPath({ mirror, scales, cls, period, finals = {}, prevFinals = {} }){
  const n = getClassNum(cls), junior = n <= LEVEL_MAX_CLASS;
  const goal = ruleFits('list', n) ? 'list' : ruleFits('gram', n) ? 'gram' : '';
  if(!goal || !period) return null;
  const per = {};
  for(const ym in (mirror || {})) for(const subj in (mirror[ym] || {})) for(const key in (mirror[ym][subj] || {})){
    const c = mirror[ym][subj][key] || {}, d = key.slice(0, 10);
    if(c.v === '' || c.v == null || d < period.start || d > period.end) continue;
    if(junior && Number(c.v) > 6) continue;           // старі бали понад 6 — як у пропозиції семестрової
    const s = (per[subj] ||= { g: {}, t: {} }); s.g[key] = c.v; s.t[key] = c.t || 'П';
  }
  const items = [...new Set([...Object.keys(per), ...Object.keys(finals)])].map(subj => {
    const a = per[subj] ? subjectAvg(per[subj].g, per[subj].t) : { avg: null, by: '', n: 0 };
    const sc = scales && scales[subj], max = Number(sc && (sc.max || sc)) || 6;
    const r = subjResult(subj, { final: finals[subj], avg: a.avg, max, junior });
    if(!r) return null;
    const top = junior ? 5 : r.max, need = goal === 'gram' ? top : highOf(r.max, junior);
    const count = per[subj] ? Object.keys(per[subj].g).length : 0;
    return { ...r, need, count, ok: r.val >= need, gap: Math.max(0, (need - 0.5 - r.avg) / r.max),
      few: !r.final && a.by !== 'thematic' && count < FEW_GRADES,   // є тематична — прогноз уже спирається на неї
      prev: prevFinals[subj] ?? null,
      step: r.final || r.val >= need ? null : nextSteps({ by: a.by, avg: a.avg, n: a.n, need, max: top }) };
  }).filter(Boolean);
  if(!items.length) return null;
  const byName = (a, b) => a.subj.localeCompare(b.subj, 'uk');
  const hi = items.filter(x => x.ok).sort(byName);
  // Ще можна вплинути оцінками — вище за вже виставлені семестрові
  let next = items.filter(x => !x.ok).sort((a, b) => a.final - b.final || a.gap - b.gap || byName(a, b));
  if(goal === 'gram') next = next.filter(x => x.need - x.val <= Math.max(1, Math.round(x.max / 6)));
  return { goal, junior, hi, next, total: items.length };
}

const pl = (n, f) => { const a = n % 100, b = a % 10; return f[a > 10 && a < 20 ? 2 : b === 1 ? 0 : b > 1 && b < 5 ? 1 : 2]; };
const show = (v, junior, cls) => junior ? displayGrade(String(Math.max(2, Math.min(5, v))), cls) : String(v);

function rowHtml(x, P, cls){
  const g = v => escHtml(show(v, P.junior, cls)), goalW = P.goal === 'gram' ? 'максимум' : 'високий рівень';
  let hint;
  if(x.final) hint = `<span>Семестрову вже виставлено.</span> <button type="button" class="hp-link" onclick="honorToRetake()">Можна перездати</button>`;
  else if(x.step && x.step.k === 1) hint = `<span>Наступна тематична на</span> <b>${g(x.step.v)}</b> <span>— і це ${goalW}</span>`;
  else if(x.step) hint = `<b>${x.step.k}</b> <span>тематичні на</span> <b>${g(x.step.v)}</b> <span>— і це ${goalW}</span>`;
  else hint = '<span>Потрібно трохи більше часу — порадьтеся з учителем, з чого почати</span>';
  return `<li class="hp-row${x.gap <= 1 / 12 + 1e-9 ? ' near' : ''}">
    <button type="button" class="hp-subj" data-subj="${escHtml(x.subj)}" onclick="gvOpenSubject(this.dataset.subj)" title="Детальний графік">${escHtml(x.subj)}</button>
    <span class="hp-val"><b>${g(x.val)}</b><i aria-hidden="true">→</i><span class="hp-sr">потрібно</span><em>${g(x.need)}</em></span>
    <span class="hp-hint">${hint}${x.few ? ' <small>· поки мало оцінок</small>' : ''}</span></li>`;
}

export function honorHtml(P, { cls, periodName = '' } = {}){
  if(!P) return '';
  const { goal, hi, next, total } = P, gram = goal === 'gram';
  if(gram && !hi.length && !next.length) return '';
  const all = !gram && !next.length;
  const title = gram ? 'Похвальна грамота' : 'До похвального листа';
  const lead = all ? 'Усі предмети на високому рівні. Так тримати до кінця року!'
    : gram ? 'Її дають випускникам за найвищий бал з окремих предметів.'
    : !hi.length ? 'Почніть із предметів, де до високого рівня найближче.'
    : next.length <= 2 ? 'Лишилося зовсім трохи!' : 'Найближчі кроки — ось ці предмети.';
  // Кожна поділка — предмет: зелені вже є, решта чекає
  const bar = gram || !hi.length ? '' : `<div class="hp-bar" role="img" aria-label="${hi.length} із ${total}">${'<i class="on"></i>'.repeat(hi.length)}${next.map(x => `<i${x.gap <= 1 / 12 + 1e-9 ? ' class="near"' : ''}></i>`).join('')}</div>`;
  const cnt = gram ? (hi.length ? `<b>${hi.length}</b> <span>${pl(hi.length, ['предмет', 'предмети', 'предметів'])} на максимумі</span>` : '')
    : hi.length ? `<b>${hi.length}</b> <span>із</span> <b>${total}</b> <span>${pl(total, ['предмета', 'предметів', 'предметів'])} на високому рівні</span>` : '';
  const li = a => a.map(x => rowHtml(x, P, cls)).join('');
  const first = next.slice(0, SHOW_FIRST), rest = next.slice(SHOW_FIRST);
  const before = gram ? [] : hi.filter(x => x.prev != null && x.prev !== '' && !subjOk(x, x.prev, P.junior));
  return `<div class="hp-head"><span class="hp-ic" aria-hidden="true">🏅</span><div><h4>${title}</h4>${periodName ? `<small>${escHtml(periodName)}</small>` : ''}</div></div>
    ${cnt ? `<p class="hp-cnt">${cnt}</p>` : ''}${bar}
    <p class="hp-lead${all ? ' done' : ''}">${lead}</p>
    ${first.length ? `<ul class="hp-list">${li(first)}</ul>` : ''}
    ${rest.length ? `<details class="hp-more"><summary><span>Ще предмети</span> · <b>${rest.length}</b></summary><ul class="hp-list">${li(rest)}</ul></details>` : ''}
    ${before.length ? `<p class="hp-note"><span>У минулому семестрі було нижче високого:</span> ${before.map(x => escHtml(x.subj)).join(', ')}. <span>Лист дають за рік, тож учитель зважає на обидва.</span></p>` : ''}
    ${hi.length ? `<details class="hp-more"><summary><span>${gram ? 'Уже на максимумі' : 'Уже на високому рівні'}</span> · <b>${hi.length}</b></summary><p class="hp-chips">${hi.map(x => `<span>${escHtml(x.subj)} <b>${escHtml(show(x.val, P.junior, cls))}</b></span>`).join('')}</p></details>` : ''}
    <p class="hp-note">${gram ? 'Це орієнтир, а не рішення: грамоту присуджує педрада за підсумками року.' : 'Це орієнтир на зараз, а не підсумок: оцінки виставляє вчитель, а лист присуджує педрада за рік — коли високий рівень з усіх предметів.'}</p>`;
}
const subjOk = (x, v, junior) => { const r = subjResult(x.subj, { final: v, max: x.max, junior }); return !r || r.val >= x.need; };

// ── Екран ──
let seq = 0, P0 = null, fin = { key: '', at: 0, v: null };
async function finalsOf(cls, sid, name){
  const key = `${cls}|${sid}`;
  if(fin.key === key && Date.now() - fin.at < 60000) return fin.v;   // оцінки перемальовуються часто
  const v = await semesterGradesOf(cls, sid, name).catch(() => ({}));
  fin = { key, at: Date.now(), v: v || {} };
  return fin.v;
}
const pickFinals = (all, semId, sid, name) => {
  const out = {};
  for(const [subj, by] of Object.entries((all && semId && all[semId]) || {})){
    const r = by && (by[sid] || by[name]); if(r && r.value != null && r.value !== '') out[subj] = r.value;
  }
  return out;
};
window.renderHonorPath = async function(cls, sid, name, mirror, scales){
  const box = document.getElementById('p-honor'); if(!box) return;
  const my = ++seq, hide = () => { box.hidden = true; box.innerHTML = ''; };
  if(!cls || !sid) return hide();
  if(box.dataset.kid !== `${cls}|${sid}`){ hide(); box.dataset.kid = `${cls}|${sid}`; }   // інша дитина — старе не показуємо
  try{
    if(!P0) P0 = await loadPeriods();
    const sems = P0.semesters, p = P0.cur.kind === 'semester' ? pickPeriod(P0, P0.cur) : P0.year;
    const i = sems.findIndex(s => s.id === p.id), all = await finalsOf(cls, sid, name);
    if(my !== seq) return;
    const html = honorHtml(honorPath({ mirror, scales, cls, period: p,
      finals: i >= 0 ? pickFinals(all, p.id, sid, name) : {}, prevFinals: i > 0 ? pickFinals(all, sems[i - 1].id, sid, name) : {} }), { cls, periodName: p.name });
    if(!html) return hide();
    const open = [...box.querySelectorAll('details')].map(d => d.open);
    box.innerHTML = html; box.hidden = false;
    // Перемальовується на кожну нову оцінку — розгорнуте лишаємо розгорнутим
    const ds = box.querySelectorAll('details'); if(ds.length === open.length) ds.forEach((d, k) => { d.open = open[k]; });
  }catch(e){ console.warn('Шлях до похвального листа:', e && e.message); if(my === seq) hide(); }
};
window.honorToRetake = () => document.getElementById('p-final-grades')?.scrollIntoView({ behavior: 'smooth', block: 'center' });

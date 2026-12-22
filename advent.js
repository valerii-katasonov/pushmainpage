// ═══════════════════════════════════════════════════════════════
// advent.js — 🎄 АДВЕНТ-КАЛЕНДАР
//
// 1–21 грудня дитина щодня відкриває віконце й вішає нову іграшку на
// свою ялинку. Забула — можна відкрити наступного дня; пропущене двічі
// згорає (місце на ялинці лишається порожнім). 22 грудня, в останній
// навчальний день, засвічується зірка й випадає приз. Рівень призу — від
// кількості іграшок (золотий / срібний / бронзовий, пороги задає
// директор), сам приз — випадковий із тих, що внесла школа.
//
// ХТО ЩО БАЧИТЬ
//   • батьки (за активною дитиною) й учень — картка на «Сьогодні» і
//     повноекранна ялинка;
//   • класний керівник — з 22 грудня список призів свого класу з
//     відміткою «вручено»;
//   • директор — «Налаштування» → «🎄 Адвент-календар»: увімкнення,
//     пороги, призи, хто що отримав, CSV.
//
// ДЕ ЩО ЗБЕРІГАЄТЬСЯ (правила — database.rules.gen.py, блок «Адвент»)
//   advent_cfg                          — увімкнено, рік, початок, пороги;
//   advent_prizes/{id}                  — призи (бачить лише адміністрація);
//   advent/{рік}/open/{клас}/{учень}/dN — коли відкрили віконце N;
//   advent/{рік}/award/{клас}/{учень}   — приз (розігрує лише сервер;
//                                         директор може замінити, див. awardSelect).
// Приз визначає сервер: одразу, щойно рахунок дитини остаточний (відкрито
// останнє віконце — advent-claim.js), а решті — 22 грудня о 9:00 за
// Варшавою (advent-draw.js): телефон дитини не може «підкрутити» собі приз.
//
// КОПІЇ. tierOf, DEFAULT_TIERS, startMs, isFinal і drawAtMs мають близнюків у
// netlify/functions/lib/advent-core.js; tests-advent.mjs звіряє обидві.
// ═══════════════════════════════════════════════════════════════
import { ref, get, set, update, remove, increment, serverTimestamp, onValue } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-database.js";
import { db, auth, currentUserData, sidOf, nameOf, showToast, escHtml } from './common.js';
// ЧАС — СЕРВЕРНИЙ. Віконця відкриває правило бази за часом сервера; якщо в
// дитячого планшета збитий годинник, екран показував би не те віконце, а
// натискання закінчувалося б відмовою. Поправку Firebase дає сам.
let tOff = 0;
try{ onValue(ref(db, '.info/serverTimeOffset'), s => { tOff = Number(s && s.val()) || 0; }); }catch(e){}
export const nowMs = () => Date.now() + tOff;
// Час екрана ялинки: у демо — уявний день, обраний директором
const stNow = st => st && st.demo ? st.demo.now : nowMs();

// ── Календар і рівні (чисті функції — перевіряються в tests-advent.mjs) ──
export const DAY = 86400000;
export const DOORS = 21;                 // віконця з іграшками; 22-ге — зірка
export const DEFAULT_TIERS = { gold: 21, silver: 15, bronze: 7 };
export const TIERS = ['gold', 'silver', 'bronze'];
export const TIER_LABEL = { gold: 'Золотий приз', silver: 'Срібний приз', bronze: 'Бронзовий приз', none: 'Без призу' };
export const TIER_SHORT = { gold: 'Золотий', silver: 'Срібний', bronze: 'Бронзовий', none: '—' };
// 1 грудня, 00:00 за Варшавою (у грудні це UTC+1)
export const startMs = year => Date.UTC(Number(year), 11, 1) - 3600000;
// Підсумок для всіх: 22 грудня, 9:00 за Варшавою
export const DRAW_AT = '9:00';
export const drawAtMs = year => Date.UTC(Number(year), 11, 22, 8, 0);
// Котрий сьогодні день календаря (1 — це 1 грудня; 0 і менше — ще не почався)
export const advDay = (now, year) => Math.floor((now - startMs(year)) / DAY) + 1;
// Рік календаря: з липня — цей рік, до липня — минулий (січень після свят)
export const adventYear = (d = new Date()) => String(d.getMonth() >= 6 ? d.getFullYear() : d.getFullYear() - 1);

export function tierOf(count, tiers){
  const t = { ...DEFAULT_TIERS, ...(tiers || {}) };
  if(count >= t.gold) return 'gold';
  if(count >= t.silver) return 'silver';
  if(count >= t.bronze) return 'bronze';
  return 'none';
}
export function countOpened(rec){
  if(!rec || typeof rec !== 'object') return 0;
  let n = 0;
  for(let d = 1; d <= DOORS; d++) if(typeof rec['d' + d] === 'number') n++;
  return n;
}
// РАХУНОК ОСТАТОЧНИЙ — приз можна визначати одразу (22.12.2026). Відкрито
// 21-ше, а 20-те теж відкрито або вже згоріло (настало 22-ге). Після
// загального підсумку (9:00) остаточний він у всіх, хто має хоч одну іграшку.
export function isFinal(rec, now, year){
  if(!countOpened(rec)) return false;
  if(now >= drawAtMs(year)) return true;
  return typeof rec.d21 === 'number' && (typeof rec.d20 === 'number' || advDay(now, year) >= 22);
}
// Те саме вікно, що й у правилах бази: віконце N — у день N і наступний.
// Виняток: 21-ше 22 грудня — лише до розіграшу (afterDraw = вже 9:00 22-го).
export const canOpen = (n, D, afterDraw = false) => n >= 1 && n <= DOORS && (D === n || D === n + 1) && !(n === DOORS && D === DOORS + 1 && afterDraw);
export function doorState(n, D, opened, afterDraw = false){
  if(n === 22) return D >= 22 ? 'star' : 'final';
  if(opened) return 'opened';
  if(n === DOORS && D === DOORS + 1 && afterDraw) return 'burned';
  if(n === D) return 'today';
  if(n === D - 1) return 'catchup';
  if(n < D - 1) return 'burned';
  return 'locked';
}
// Скільки ще можна встигнути: сьогоднішнє, учорашнє (якщо не відкрите) і всі майбутні
export function maxReachable(rec, D){
  let n = 0;
  for(let d = 1; d <= DOORS; d++){
    const o = rec && typeof rec['d' + d] === 'number';
    if(o || d >= D - 1) n++;
  }
  return n;
}
// Підказка під прогресом: що вже є і що ще можливо
export function tierHint(count, rec, D, tiers){
  const t = { ...DEFAULT_TIERS, ...(tiers || {}) };
  const now = tierOf(count, t), best = tierOf(maxReachable(rec, D), t);
  const next = now === 'none' ? 'bronze' : now === 'bronze' ? 'silver' : now === 'silver' ? 'gold' : null;
  return { now, best, next, need: next ? Math.max(0, t[next] - count) : 0 };
}

// ── Іграшки: 8 форм × 6 кольорів; день N — своя форма й колір ──
export const kindOf = n => (n - 1) % 8;
export const colorOf = n => (n - 1) % 6;
export const ORN_NAMES = [
  'Червона кулька', 'Блакитна кулька в горошок', 'Золотий дзвіночок', 'Рожева сніжинка',
  'Синій льодяник', 'Пряничок із білими ґудзиками', 'Червона рукавичка', 'Блакитна шкарпетка',
  'Золота кулька', 'Рожева кулька в горошок', 'Синій дзвіночок', 'Біла сніжинка',
  'Червоний льодяник', 'Пряничок із блакитними ґудзиками', 'Золота рукавичка', 'Рожева шкарпетка',
  'Синя кулька', 'Біла кулька в горошок', 'Червоний дзвіночок', 'Блакитна сніжинка', 'Золотий льодяник'
];
// «Добра справа на сьогодні» — по одній на віконце
export const KIND_DEEDS = [
  'Привітайся сьогодні з кимось, із ким зазвичай не говориш.',
  'Допоможи вдома накрити на стіл.',
  'Намалюй сніжинку й подаруй комусь.',
  'Скажи вчителю «дякую» за урок.',
  'Пригадай три речі, за які ти вдячний сьогодні.',
  'Сьогодні — день Святого Миколая! Зроби маленький сюрприз комусь із рідних.',
  'Зроби комусь щирий комплімент.',
  'Прибери свою полицю чи стіл — хай буде місце для свята.',
  'Подзвони бабусі чи дідусеві й розкажи, як минув тиждень.',
  'Пограй із молодшими у їхню улюблену гру.',
  'Вивчи нове слово польською чи англійською й навчи когось.',
  'Зроби ранкову зарядку разом із родиною.',
  'Почитай 15 хвилин книжку, яку давно хотів.',
  'Пригости когось чимось смачним.',
  'Зроби паперову гірлянду для кімнати.',
  'Запитай батьків, якою була їхня зима в дитинстві.',
  'Відклади телефон на годину й пограйте разом у настільну гру.',
  'Допоможи комусь у класі з завданням.',
  'Напиши листівку вчителеві чи другові.',
  'Подаруй усмішку кожному, кого сьогодні зустрінеш.',
  'Загадай бажання на канікули й розкажи про нього вдома.'
];
// Місця на ялинці (центр іграшки в системі 390×520), рядами згори донизу
export const SLOTS = [
  [168,185],[222,185],
  [140,240],[195,240],[250,240],
  [112,295],[165,295],[218,295],[271,295],
  [140,350],[195,350],[250,350],
  [92,400],[144,400],[195,400],[246,400],[298,400],
  [75,440],[155,440],[235,440],[315,440]
];
// День → місце: перемішано, щоб ялинка заповнювалась рівномірно
export const SLOT_OF_DAY = [11,4,18,0,15,8,20,2,13,6,17,1,19,9,3,16,5,12,7,14,10];

// Кольори — лише токенами (cabinet.html → :root, --adv-*): класи f-*/s-*
const HOOK = '<path class="s-h" stroke-width="1.6" d="M20 1.5a3 3 0 1 1 0 .1"/>';
const CAP = '<rect class="f-g" x="15.5" y="5" width="9" height="6" rx="1.5"/>';
const SHAPES = [
  HOOK + CAP + '<circle class="f-b" cx="20" cy="27" r="16"/><path class="s-w o85" stroke-width="3" d="M5.5 22h29M4.6 30h30.8"/><path class="s-g" stroke-width="1.6" d="M5 26h30"/><circle class="f-w o45" cx="14" cy="20" r="3"/>',
  HOOK + CAP + '<circle class="f-b" cx="20" cy="27" r="16"/><circle class="f-w" cx="13" cy="24" r="2.2"/><circle class="f-w" cx="24" cy="19" r="2.2"/><circle class="f-w" cx="27" cy="31" r="2.2"/><circle class="f-w" cx="17" cy="35" r="2.2"/><circle class="f-g" cx="20" cy="27" r="1.6"/><circle class="f-g" cx="31" cy="24" r="1.6"/><circle class="f-g" cx="10" cy="31" r="1.6"/>',
  HOOK + '<path class="f-b" d="M20 7c-7 0-10 6-10 13v8l-4 6h28l-4-6v-8c0-7-3-13-10-13z"/><path class="s-w o80" stroke-width="2.4" stroke-linecap="round" d="M6 34h28"/><circle class="f-g" cx="20" cy="39" r="4"/><path class="s-w o55" stroke-width="2" stroke-linecap="round" d="M14 17c1-4 3-6 6-6"/>',
  HOOK + '<path class="s-b" stroke-width="3" stroke-linecap="round" d="M20 9v36M4.4 18l31.2 18M4.4 36l31.2-18"/><path class="s-b" stroke-width="2.2" stroke-linecap="round" d="M15 12l5 4 5-4M15 42l5-4 5 4M6 24l6 1-2 6M34 24l-6 1 2 6M6 30l6-1-2-6M34 30l-6-1 2-6"/><circle class="f-g" cx="20" cy="27" r="3.2"/>',
  HOOK + '<path class="s-w" stroke-width="7" stroke-linecap="round" d="M24 44V17a7 7 0 0 0-14 0"/><path class="s-b" stroke-width="7" stroke-dasharray="4 4" d="M24 44V17a7 7 0 0 0-14 0"/>',
  HOOK + '<path class="f-n" d="M20 6a7 7 0 0 1 4.6 12.3H32a3 3 0 0 1 0 6h-6v4l5 10a3 3 0 0 1-5.4 2.6L20 31l-5.6 9.9A3 3 0 0 1 9 38.3l5-10v-4H8a3 3 0 0 1 0-6h7.4A7 7 0 0 1 20 6z"/><circle class="f-w" cx="17.4" cy="12" r="1.3"/><circle class="f-w" cx="22.6" cy="12" r="1.3"/><path class="s-w" stroke-width="1.4" stroke-linecap="round" d="M17 15.5q3 2 6 0"/><circle class="f-b" cx="20" cy="22" r="1.6"/><circle class="f-b" cx="20" cy="27" r="1.6"/>',
  HOOK + '<path class="f-b" d="M13 14h14v8l5-4a3.5 3.5 0 0 1 4.5 5.3L28 33v7H12V22c0-4 0-8 1-8z"/><rect class="f-w" x="11" y="36" width="18" height="7" rx="2.5"/><path class="s-w o80" stroke-width="1.6" d="M16 22l2 2 2-2 2 2 2-2"/>',
  HOOK + '<path class="f-b" d="M14 13h14v17l-5 9a5 5 0 0 1-6.8 2L8 37a5 5 0 0 1-1.8-6.8L14 24z"/><rect class="f-w" x="12" y="7" width="18" height="8" rx="2.5"/><path class="s-w o70" stroke-width="1.8" stroke-linecap="round" d="M16 22h8M15 27h8"/><circle class="f-g" cx="24" cy="34" r="2"/>'
];
export function ornamentSvg(n, cls = ''){
  return `<svg class="adv-orn oc${colorOf(n)} ${cls}" viewBox="0 0 40 46" aria-hidden="true" focusable="false">${SHAPES[kindOf(n)]}</svg>`;
}
const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 1.8l3 6.4 7 .8-5.2 4.8 1.5 6.9L12 17.2l-6.3 3.5 1.5-6.9L2 9l7-.8z"/></svg>';

export function treeHtml(rec, star){
  const hung = [], empty = new Set(SLOTS.map((_, i) => i));
  for(let n = 1; n <= DOORS; n++){
    if(!(rec && typeof rec['d' + n] === 'number')) continue;
    const s = SLOT_OF_DAY[n - 1]; empty.delete(s);
    const [x, y] = SLOTS[s];
    hung.push(`<span class="adv-hang" style="left:${(x / 3.9).toFixed(2)}%;top:${(y / 5.2).toFixed(2)}%">${ornamentSvg(n)}</span>`);
  }
  const dots = [...empty].map(i => { const [x, y] = SLOTS[i];
    return `<i class="adv-spot" style="left:${(x / 3.9).toFixed(2)}%;top:${(y / 5.2).toFixed(2)}%"></i>`; }).join('');
  const count = hung.length;
  return `<div class="adv-tree" role="img" aria-label="Ялинка: ${count} іграшок із ${DOORS}${star ? ', зірка світиться' : ''}">
    <svg class="adv-tree-svg" viewBox="0 0 390 520" aria-hidden="true" focusable="false">
      <ellipse class="t-snow" cx="195" cy="500" rx="185" ry="26"/><ellipse class="t-snow2" cx="195" cy="494" rx="150" ry="14"/>
      <rect class="t-trunk" x="176" y="452" width="38" height="44" rx="4"/>
      <path class="t-1" d="M195 70L270 205H120z"/><path class="t-2" d="M195 130L322 330H68z"/><path class="t-3" d="M195 235L360 462H30z"/>
      <path class="t-shade" d="M195 70L270 205H232zM195 130L322 330H262zM195 235L360 462H282z"/>
      <path class="t-garl" d="M120 205Q150 214 195 207Q240 214 270 205M68 330Q130 342 195 333Q260 342 322 330M30 462Q110 474 195 465Q280 474 360 462"/>
      <path class="t-lights" d="M150 160Q195 182 246 168M110 262Q190 300 290 270M70 380Q190 430 330 392"/>
    </svg>
    ${dots}${hung.join('')}
    <span class="adv-star${star ? ' on' : ''}">${STAR}</span>
  </div>`;
}

// ── Хто дитина: активна дитина батька або сам учень ──
async function activeKid(){
  const u = currentUserData || {};
  if(u.role !== 'parent' && u.role !== 'student') return null;
  const cls = u.class, sid = (await sidOf(cls, u.studentName).catch(() => null)) || u.studentId || '';
  return cls && sid ? { cls, sid, name: u.studentName || '' } : null;
}
const clsLabel = c => String(c || '').replace('class_', '') + ' клас';
let cfgCache = null, cfgAt = 0;
async function readCfg(fresh){
  if(!fresh && cfgCache && nowMs() - cfgAt < 60e3) return cfgCache;
  const s = await get(ref(db, 'advent_cfg')).catch(() => null);
  cfgCache = s && s.exists() ? s.val() : {}; cfgAt = nowMs();
  return cfgCache;
}
const isOn = c => c && c.enabled === true && /^20\d\d$/.test(String(c.year || ''));
const val = async path => { const s = await get(ref(db, path)); return s.exists() ? s.val() : null; };

// ═══════════ КАРТКА НА «СЬОГОДНІ» (батьки й учень) ═══════════
let paintSeq = 0;
export async function paintFamilyCard(){
  const my = ++paintSeq;
  const boxes = ['p-advent', 's-advent'].map(id => document.getElementById(id)).filter(Boolean);
  if(!boxes.length) return;
  const hide = () => boxes.forEach(b => { b.hidden = true; b.innerHTML = ''; });
  const kid = await activeKid();
  if(!kid) return hide();
  const cfg = await readCfg();
  if(my !== paintSeq) return;
  if(!isOn(cfg)) return hide();
  const y = String(cfg.year), D = advDay(nowMs(), y);
  let html = '';
  if(D >= -6 && D <= 0){
    html = cardHtml('Скоро адвент-календар', `З 1 грудня щодня — нова іграшка на ялинку, а 22-го — приз`, '');
  }else if(D >= 1 && D <= 22){
    const rec = await val(`advent/${y}/open/${kid.cls}/${kid.sid}`).catch(() => null);
    if(my !== paintSeq) return;
    const cnt = countOpened(rec);
    let line;
    const aw = D >= DOORS && isFinal(rec, nowMs(), y) ? await val(`advent/${y}/award/${kid.cls}/${kid.sid}`).catch(() => null) : null;
    if(my !== paintSeq) return;
    if(aw && aw.prize) line = `Тобі випало: ${aw.prize}`;
    else if(D === 22) line = !(rec && rec['d' + DOORS]) && nowMs() < drawAtMs(y) ? `Віконце №${DOORS} — ще до ${DRAW_AT}, і приз одразу` : 'Сьогодні засвітиться зірка — подивись свій приз';
    else{
      const todayOpen = rec && typeof rec['d' + D] === 'number';
      const late = D > 1 && !(rec && typeof rec['d' + (D - 1)] === 'number');
      line = (todayOpen ? 'Сьогоднішнє віконце відкрито' : `Віконце №${D} чекає`) + (late ? ` · і вчорашнє №${D - 1}` : '');
    }
    html = cardHtml('Адвент-календар', `${line} · на ялинці ${cnt} із ${DOORS}`, D === 22 || !(rec && rec['d' + D]) ? 'Відкрити' : 'Ялинка');
  }else if(D > 22 && D <= 62){
    const a = await val(`advent/${y}/award/${kid.cls}/${kid.sid}`).catch(() => null);
    if(my !== paintSeq) return;
    if(a && a.prize && !a.given) html = cardHtml('Твій приз адвенту', `${a.prize} · подробиці — у класного керівника`, 'Ялинка');
  }
  boxes.forEach(b => { b.hidden = !html; b.innerHTML = html; });
}
function cardHtml(title, line, btn){
  return `<button type="button" class="adv-card" onclick="openAdvent()">
    <span class="adv-card-tree" aria-hidden="true">${ornamentSvg(9, 'adv-card-orn')}</span>
    <span class="adv-card-txt"><b>${escHtml(title)}</b><small>${escHtml(line)}</small></span>
    ${btn ? `<span class="adv-card-btn">${escHtml(btn)}</span>` : ''}
  </button>`;
}

// ═══════════ ЯЛИНКА НА ВЕСЬ ЕКРАН ═══════════
let ovState = null;
window.openAdvent = async function(){
  const kid = await activeKid();
  const cfg = await readCfg(true);
  if(!kid || !isOn(cfg)) return showToast('Адвент-календар зараз не працює');
  const y = String(cfg.year);
  document.querySelectorAll('.adv-ov').forEach(x => x.remove());
  const ov = document.createElement('div');
  ov.className = 'adv-ov';
  ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Адвент-календар');
  document.body.appendChild(ov);
  document.body.classList.add('adv-open');
  ovState = { ov, kid, cfg, y, rec: null, award: null };
  ov.addEventListener('click', onOvClick);
  ov.addEventListener('keydown', e => { if(e.key === 'Escape') closeAdvent(); });
  await reloadOv();
  ov.querySelector('.adv-x')?.focus();
};
function closeAdvent(){
  document.querySelectorAll('.adv-ov').forEach(x => x.remove());
  document.body.classList.remove('adv-open');
  ovState = null;
  paintFamilyCard();
}
window.closeAdvent = closeAdvent;
async function reloadOv(){
  const st = ovState; if(!st) return;
  const D = advDay(stNow(st), st.y);
  if(st.demo){ st.award = isFinal(st.rec, stNow(st), st.y) ? demoAward(st) : null; st.bonusGiven = {}; st.bonusPicks = {}; st.ov.innerHTML = demoBar(st, D) + ovHtml(st, D); return; }
  st.rec = await val(`advent/${st.y}/open/${st.kid.cls}/${st.kid.sid}`).catch(() => null) || {};
  // || st.award: відповідь сервера про приз могла прийти, поки ми читали базу
  const aw = D >= DOORS ? await val(`advent/${st.y}/award/${st.kid.cls}/${st.kid.sid}`).catch(() => null) : null;
  st.award = aw || st.award;
  st.bonusGiven = bonusList(st.cfg).length ? await val(`advent/${st.y}/bonus_given/${st.kid.cls}/${st.kid.sid}`).catch(() => null) || {} : {};
  st.bonusPicks = bonusList(st.cfg).length ? await val(`advent/${st.y}/bonus_pick/${st.kid.cls}/${st.kid.sid}`).catch(() => null) || {} : {};
  if(ovState !== st) return;
  st.ov.innerHTML = ovHtml(st, D);
  // Рахунок остаточний, а призу ще немає — просимо сервер (раз на відкриття
  // ялинки): і хто відкрив усе до цього оновлення, і якщо звʼязок зірвався
  if(!st.award && !st.claimed && isFinal(st.rec, nowMs(), st.y)) claimPrize(st);
  // Відмова прийшла, поки ялинка перемальовувалась, — не лишаємо «Дізнаємось…»
  else if(!st.award && st.claimed && !st.asking) claimMsg(st, CLAIM_FAIL);
}
// 🌟 ПРИЗ ОДРАЗУ. Телефон лише просить — рахує й розігрує сервер.
async function claimPrize(st){
  st.claimed = st.asking = true;
  try{
    const idToken = await window.authIdToken();
    // Сервер зайнятий іншими дітьми — чекаємо кілька секунд і питаємо ще
    for(let i = 0; i < 4; i++){
      const r = await fetch('/.netlify/functions/advent-claim', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken, cls: st.kid.cls, sid: st.kid.sid }) });
      const d = await r.json().catch(() => ({}));
      if(d && d.award) st.award = d.award;
      if(!d || !d.busy || ovState !== st) break;
      await new Promise(ok => setTimeout(ok, 1500 + Math.random() * 2000));
    }
  }catch(err){ console.warn('Адвент, приз:', err && err.message); }
  st.asking = false;
  if(ovState !== st) return;
  const slot = st.ov.querySelector('.adv-rev-prize');
  if(slot){
    slot.innerHTML = revPrize(st);
    if(!st.award) st.claimed = false;   // «Повісити на ялинку» спробує ще раз
  }
  else if(st.award) st.ov.innerHTML = ovHtml(st, advDay(stNow(st), st.y));
  else claimMsg(st, CLAIM_FAIL);
}
const CLAIM_FAIL = 'Не вийшло дізнатися одразу — натисни на зірку ще раз за хвилину. Приз від тебе не втече!';
const claimMsg = (st, t) => st.ov.querySelector('.adv-prize.wait span')?.replaceChildren(t);
// Рядок про приз у віконці «Нова іграшка!» — лише для останніх віконець
function revPrize(st){
  const a = st.award;
  if(a) return prizeHtml(a, DOORS, st.y);
  if(isFinal(st.rec, stNow(st), st.y))
    return `<div class="adv-prize wait"><b>🌟 Ялинку зібрано!</b><span>${st.claimed === 'run' ? 'Дізнаємось, що тобі випало…' : 'Приз зʼявиться на ялинці за кілька хвилин.'}</span></div>`;
  return `<div class="adv-prize wait"><b>Лишилось віконце №${DOORS - 1}!</b><span>Відкрий і його — і одразу дізнаєшся свій приз.</span></div>`;
}
function ovHtml(st, D){
  const { rec, cfg, kid } = st;
  const tiers = { ...DEFAULT_TIERS, ...(cfg.tiers || {}) };
  const cnt = countOpened(rec);
  const doors = [];
  for(let n = 1; n <= 22; n++){
    // Зірка натискається, щойно ялинку зібрано, — навіть ще 21-го ввечері
    const s = n === 22 && isFinal(rec, stNow(st), st.y) ? 'star' : doorState(n, D, rec && typeof rec['d' + n] === 'number', stNow(st) >= drawAtMs(st.y));
    let inner = s === 'opened' ? `${ornamentSvg(n)}<small>${n}</small>`
      : s === 'today' ? `<b>${n}</b><small>сьогодні</small>`
      : s === 'catchup' ? `<b>${n}</b><small>встигни</small>`
      : s === 'burned' ? `<b class="x">${n}</b><small>пропущено</small>`
      : s === 'star' ? `${STAR}<small>зірка</small>`
      : s === 'final' ? `${STAR}<small>22 · приз</small>`
      : `<b>${n}</b>`;
    const bn = n <= DOORS && bonusOf(cfg, n);
    if(bn && s !== 'burned') inner += '<i class="adv-gift" aria-hidden="true">🎁</i>';
    const act = s === 'today' || s === 'catchup' || s === 'star';
    const lbl = s === 'opened' ? `Віконце ${n}: ${ORN_NAMES[n - 1]}` : s === 'burned' ? `Віконце ${n}: пропущено`
      : s === 'locked' ? `Віконце ${n}: ще закрите` : s === 'final' ? 'Віконце 22: зірка й приз' : `Відкрити віконце ${n}`;
    doors.push(act
      ? `<button type="button" class="adv-door ${s}" data-door="${n}" aria-label="${lbl}">${inner}</button>`
      : `<span class="adv-door ${s}" role="img" aria-label="${lbl}">${inner}</span>`);
  }
  let banner = '';
  if(D >= 1 && D <= DOORS && !(rec && rec['d' + D]))
    banner += `<div class="adv-banner"><span><small>${D} ГРУДНЯ</small><b>${bonusOf(cfg, D) ? `🎁 У віконці №${D} сьогодні ще й сюрприз!` : `Нова іграшка чекає у віконці №${D}`}</b></span><button type="button" class="adv-go" data-door="${D}">Відкрити</button></div>`;
  // 22-го 21-ше віконце — лише до підсумку (9:00), далі воно закрите й у правилах бази
  if(D >= 2 && D - 1 <= DOORS && !(rec && rec['d' + (D - 1)]) && canOpen(D - 1, D, stNow(st) >= drawAtMs(st.y))){
    banner += `<button type="button" class="adv-late" data-door="${D - 1}"><span>Учорашнє віконце №${D - 1} ще можна відкрити — лише сьогодні${D === 22 ? `, до ${DRAW_AT}` : ''}</span><b>Встигнути</b></button>`;
  }
  if(D >= 22 || st.award || (rec && rec['d' + DOORS])) banner += prizeHtml(st.award, D, st.y, cnt, rec, stNow(st));
  const myBonus = bonusList(cfg).filter(b => rec && typeof rec['d' + b.n] === 'number');
  if(myBonus.length) banner += `<div class="adv-bonus-my"><b>🎁 Твої сюрпризи</b>${myBonus.map(b => `<span><i>${b.n} грудня</i> ${escHtml(bonusPick(b, st.y, kid.sid, st.bonusPicks))}${b.note ? ` <small>${escHtml(b.note)}</small>` : ''}<em>${st.bonusGiven && st.bonusGiven['d' + b.n] ? '✓ вручено' : 'подробиці — у класного керівника'}</em></span>`).join('')}</div>`;
  const h = tierHint(cnt, rec, D, tiers);
  const rank = t => t === 'none' ? 3 : TIERS.indexOf(t);
  const tierRows = TIERS.map(t => `<li class="${h.now === t ? 'now' : ''}"><i class="adv-dot ${t}"></i><span>${TIER_LABEL[t]}</span><em>${t === 'gold' ? `усі ${tiers.gold}` : `від ${tiers[t]}`}</em></li>`).join('');
  const hint = D > DOORS || st.award ? '' : h.next
    ? `<p class="adv-hint">${h.now === 'none' ? 'Поки без призу' : `Зараз: ${TIER_LABEL[h.now].toLowerCase()}`} · ${TIER_SHORT[h.next].toLowerCase()} — ще ${h.need} ${plural(h.need)}${rank(h.best) > rank(h.next) ? ' (на жаль, уже не встигнути)' : ''}</p>`
    : `<p class="adv-hint">Золотий рівень! Головне — не пропусти далі.</p>`;
  return `<div class="adv-wrap">
    <header class="adv-head">
      <button type="button" class="adv-x" aria-label="Закрити адвент-календар" data-act="close">✕</button>
      <span class="adv-title"><b>Адвент-календар</b><small>${escHtml(kid.name)} · ${escHtml(kid.label || clsLabel(kid.cls))}</small></span>
      <span class="adv-count"><b>${cnt}</b><small>з ${DOORS} на ялинці</small></span>
    </header>
    ${treeHtml(rec, D >= 22 || !!st.award)}
    ${banner}
    <section class="adv-doors" aria-label="Віконця 1–22 грудня">${doors.join('')}</section>
    <section class="adv-tiers" aria-label="Призи">
      <h4>22 грудня — зірка й приз</h4>
      <p>Відкриєш останнє віконце — засвітиться зірка, і тобі випаде приз від школи. Що більше іграшок на ялинці — то кращий:</p>
      <ul>${tierRows}</ul>${hint}
      <p class="adv-small">Забув відкрити — є ще наступний день. Приз вручить класний керівник 22 грудня.</p>
    </section>
    ${rulesHtml(cfg, tiers, cnt === 0)}
  </div>`;
}
// 📜 Повні правила — для дітей і батьків (при першому заході розгорнуті)
export function rulesHtml(cfg, tiers, open){
  const days = bonusList(cfg).map(b => b.n);
  const dates = days.length ? days.join(', ').replace(/, (\d+)$/, ' і $1') + ' грудня' : '';
  return `<details class="adv-rules"${open ? ' open' : ''}><summary>📜 Правила календаря</summary><ol>
    <li><b>Щодня з 1 по 21 грудня</b> відкривається нове віконце з іграшкою для ялинки.</li>
    <li><b>Пропустили день?</b> Віконце можна відкрити ще й наступного дня. Потім воно закривається. Останнє, 21-ше, — до ${DRAW_AT} 22 грудня.</li>
    <li><b>Ялинка одна на дитину.</b> Відкривати може і дитина, і будь-хто з батьків — іграшка зараховується один раз.</li>
    <li><b>У кожному віконці — добре діло на день.</b> Це не обовʼязково, просто для гарного настрою.</li>
    ${dates ? `<li><b>🎁 ${escHtml(dates)}</b> у віконці ще й сюрприз від школи. Його отримує кожен, хто відкрив це віконце (у свій день або наступного)${bonusList(cfg).some(b => b.opts.length) ? ', а який саме — випадає кожному свій' : ''}. Подробиці — у класного керівника.</li>` : ''}
    <li><b>Приз — одразу після останнього віконця.</b> Відкрито 21-ше (і 20-те, якщо його ще можна) — засвітиться зірка, і випаде приз. Хто не відкрив 21-ше, дізнається <b>22 грудня о ${DRAW_AT}</b>. Скільки треба іграшок: 🥇 усі ${tiers.gold} — золотий, 🥈 від ${tiers.silver} — срібний, 🥉 від ${tiers.bronze} — бронзовий приз. Який саме подарунок — випадає з подарунків свого рівня.</li>
    <li><b>Приз вручає класний керівник.</b> Менше ${tiers.bronze} іграшок — без призу, але з подякою за участь.</li>
  </ol></details>`;
}
const plural = n => (n % 10 === 1 && n % 100 !== 11) ? 'іграшка' : ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)) ? 'іграшки' : 'іграшок';
function prizeHtml(a, D, y, cnt = 0, rec = null, now = nowMs()){
  if(!a){
    if(now < drawAtMs(y)){
      if(isFinal(rec, now, y)) return `<div class="adv-prize wait"><b>🌟 Ялинку зібрано!</b><span>Дізнаємось, що тобі випало…</span></div>`;
      if(rec && rec['d' + DOORS]) return `<div class="adv-prize wait"><b>Лишилось віконце №${DOORS - 1}!</b><span>Відкрий і його — і одразу дізнаєшся свій приз.</span></div>`;
      return `<div class="adv-prize wait"><b>Приз уже близько!</b><span>Відкрий віконце №${DOORS} до ${DRAW_AT} — і приз випаде одразу. Не встигнеш — підсумуємо іграшки о ${DRAW_AT}.</span></div>`;
    }
    // Розіграш іде кілька хвилин (і має повтори до 12:00) — поки результату немає,
    // дитину з іграшками не лякаємо «жодного віконця»
    return cnt > 0
      ? `<div class="adv-prize wait"><b>Зірка вже світиться!</b><span>Призи саме розігруються — зазирни за кілька хвилин.</span></div>`
      : `<div class="adv-prize wait"><b>Дякуємо, що були з нами!</b><span>Цього разу в календарі не відкрито жодного віконця.</span></div>`;
  }
  if(a.tier === 'none' || !a.prize){
    return `<div class="adv-prize thanks"><b>Дякуємо, що були з нами!</b><span>${a.tier === 'none'
      ? `На ялинці ${a.count || 0} ${plural(a.count || 0)} — для призу треба було більше. Наступного року вийде!`
      : 'Твій приз уточнить класний керівник.'}</span></div>`;
  }
  return `<div class="adv-prize ${a.tier}">
    <span class="adv-tier ${a.tier}">${TIER_LABEL[a.tier]}</span>
    <small>ТОБІ ВИПАЛО</small><b>${escHtml(a.prize)}</b>${a.note ? `<span>${escHtml(a.note)}</span>` : ''}
    <em>${a.given ? '✓ Вручено' : 'Подробиці — у класного керівника'}</em>
  </div>`;
}
async function onOvClick(e){
  const st = ovState; if(!st) return;
  if(e.target.closest('[data-act="close"]')) return closeAdvent();
  if(st.demo && demoClick(st, e)) return;
  if(e.target.closest('[data-act="hang"]')){ st.ov.querySelector('.adv-rev')?.remove(); return reloadOv(); }
  const b = e.target.closest('[data-door]'); if(!b) return;
  const n = Number(b.dataset.door), D = advDay(stNow(st), st.y);
  if(n === 22){
    st.ov.querySelector('.adv-prize')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    // Лишилась тільки зірка, а призу ще немає (зірвався звʼязок) — просимо ще раз
    if(!st.demo && !st.award && !st.asking && isFinal(st.rec, nowMs(), st.y)){ claimMsg(st, 'Дізнаємось, що тобі випало…'); claimPrize(st); }
    return;
  }
  if(!canOpen(n, D, stNow(st) >= drawAtMs(st.y))) return showToast(n === DOORS && D === DOORS + 1 ? 'Розіграш уже відбувся — 21-ше віконце закрилося о ' + DRAW_AT : 'Це віконце зараз не відкривається');
  if(st.rec && st.rec['d' + n]) return;
  if(st.demo){ st.rec = { ...(st.rec || {}), ['d' + n]: stNow(st) }; st.award = isFinal(st.rec, stNow(st), st.y) ? demoAward(st) : null; return showReveal(st, n); }
  b.disabled = true;
  try{
    await set(ref(db, `advent/${st.y}/open/${st.kid.cls}/${st.kid.sid}/d${n}`), serverTimestamp());
  }catch(err){
    b.disabled = false;
    // Найчастіша причина відмови — віконце щойно відкрив хтось інший з родини
    if(/permission/i.test(err.message || '')){
      const fresh = await val(`advent/${st.y}/open/${st.kid.cls}/${st.kid.sid}`).catch(() => null);
      if(fresh && typeof fresh['d' + n] === 'number'){ showToast('Це віконце вже відкрили — іграшка на ялинці 🙂'); return reloadOv(); }
      return showToast('Це віконце вже не відкрити');
    }
    return showToast('Не вдалося відкрити: ' + (err.message || ''));
  }
  st.rec = { ...(st.rec || {}), ['d' + n]: nowMs() };
  const ask = !st.award && isFinal(st.rec, nowMs(), st.y);
  if(ask) st.claimed = 'run';
  showReveal(st, n);
  if(ask) claimPrize(st);
}
// ═══════════ ДЕМО ДЛЯ ДИРЕКТОРА: показати, як це бачать діти ═══════════
// Та сама ялинка, але нічого не пишемо в базу: уявний учень, уявний день,
// віконця відкриваються лише в памʼяті. Сюрпризи, рівні й призи — справжні з налаштувань.
export const demoNow = (y, d) => d >= 22 ? drawAtMs(y) + 3 * 3600000 : startMs(y) + (d - 1) * DAY + 10 * 3600000;
window.openAdventDemo = async function(){
  const cfg = await readCfg(true).catch(() => ({})) || {};
  const y = cfg.year ? String(cfg.year) : adventYear();
  const prizes = await val('advent_prizes').catch(() => null) || {};
  const real = advDay(nowMs(), y), d = real >= 1 && real <= 22 ? real : 1;
  document.querySelectorAll('.adv-ov').forEach(x => x.remove());
  const ov = document.createElement('div');
  ov.className = 'adv-ov adv-demo';
  ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Адвент-календар — демонстрація');
  document.body.appendChild(ov);
  document.body.classList.add('adv-open');
  ovState = { ov, cfg, y, rec: {}, award: null, prizes,
              // Щоразу інший уявний учень — і різні варіанти сюрпризів у показі
              kid: { cls: 'demo', sid: 'demo-' + Math.random().toString(36).slice(2, 8), name: 'Учень (приклад)', label: 'демонстрація' },
              demo: { now: demoNow(y, d), d } };
  ov.addEventListener('click', onOvClick);
  ov.addEventListener('change', e => {
    const s = e.target.closest('[data-demo="day"]'); const st = ovState; if(!s || !st || !st.demo) return;
    st.demo.d = Number(s.value); st.demo.now = demoNow(st.y, st.demo.d);
    // Віконця «з майбутнього» прибираємо, щоб ялинка лишалася правдоподібною
    for(const k of Object.keys(st.rec)) if(Number(k.slice(1)) > st.demo.d) delete st.rec[k];
    reloadOv();
  });
  ov.addEventListener('keydown', e => { if(e.key === 'Escape') closeAdvent(); });
  await reloadOv();
};
function demoBar(st, D){
  const d = st.demo.d;
  return `<div class="adv-demo-bar" role="region" aria-label="Керування демонстрацією">
    <span><b>👀 Демонстрація</b> — так бачать діти й батьки. Нічого не зберігається.</span>
    <label>День <select data-demo="day" aria-label="Уявний день">${Array.from({ length: 22 }, (_, i) => i + 1).map(n => `<option value="${n}"${n === d ? ' selected' : ''}>${n} грудня${n === 22 ? ' · приз' : ''}</option>`).join('')}</select></label>
    <button type="button" data-demo="fill">🎄 Заповнити</button>
    <button type="button" data-demo="clear">↺ Очистити</button>
  </div>`;
}
function demoClick(st, e){
  const b = e.target.closest('[data-demo]'); if(!b) return false;
  const a = b.dataset.demo, d = st.demo.d;
  if(a === 'fill'){ for(let n = 1; n < Math.min(d, DOORS + 1); n++) st.rec['d' + n] = st.demo.now; reloadOv(); }
  if(a === 'clear'){ st.rec = {}; reloadOv(); }
  return true;
}
// Приз у демо — справжній список призів, рівень — за зібраним
function demoAward(st){
  const cnt = countOpened(st.rec), tier = tierOf(cnt, st.cfg.tiers);
  // Той самий результат, поки не змінилася кількість іграшок (інакше приз «стрибав» би)
  if(st.demo.aw && st.demo.aw.count === cnt) return st.demo.aw;
  return (st.demo.aw = demoPick(st, cnt, tier));
}
function demoPick(st, cnt, tier){
  if(tier === 'none') return { tier, count: cnt };
  const pool = Object.values(st.prizes || {}).filter(p => p && p.tier === tier && p.name);
  const p = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
  return { tier, count: cnt, prize: p ? p.name : '', note: p && p.note ? p.note : '' };
}
function showReveal(st, n){
  const cnt = countOpened(st.rec), tiers = { ...DEFAULT_TIERS, ...(st.cfg.tiers || {}) };
  const h = tierHint(cnt, st.rec, advDay(stNow(st), st.y), tiers);
  const pct = Math.round(cnt / DOORS * 100);
  const mark = t => `<i class="adv-mark ${t}" style="left:${(tiers[t] / DOORS * 100).toFixed(1)}%"></i>`;
  const d = document.createElement('div');
  d.className = 'adv-rev';
  d.innerHTML = `<div class="adv-rev-in">
    <small>ВІКОНЦЕ №${n} · ${n} ГРУДНЯ</small>
    <div class="adv-rev-orn">${ornamentSvg(n)}</div>
    <span class="adv-rev-new">Нова іграшка!</span>
    <h3>${escHtml(ORN_NAMES[n - 1])}</h3>
    ${bonusOf(st.cfg, n) ? `<div class="adv-bonus-rev"><small>🎁 А ЩЕ — СЮРПРИЗ!</small><b>${escHtml(bonusPick(bonusOf(st.cfg, n), st.y, st.kid.sid, st.bonusPicks))}</b>${bonusOf(st.cfg, n).note ? `<span>${escHtml(bonusOf(st.cfg, n).note)}</span>` : ''}<em>Подробиці — у класного керівника</em></div>` : ''}
    ${st.rec && st.rec['d' + DOORS] ? `<div class="adv-rev-prize" role="status">${revPrize(st)}</div>` : ''}
    <div class="adv-deed"><small>ДОБРА СПРАВА НА СЬОГОДНІ</small><span>${escHtml(KIND_DEEDS[n - 1])}</span></div>
    <div class="adv-prog"><span>На ялинці ${cnt} із ${DOORS}</span><span>${h.now === 'none' ? 'поки без призу' : TIER_LABEL[h.now].toLowerCase()}</span></div>
    <div class="adv-bar" role="img" aria-label="Зібрано ${cnt} із ${DOORS}"><i style="width:${pct}%"></i>${mark('bronze')}${mark('silver')}</div>
    <button type="button" class="adv-hang-btn" data-act="hang">Повісити на ялинку</button>
  </div>`;
  st.ov.appendChild(d);
  d.querySelector('.adv-hang-btn').focus();
}

// ═══════════ КЛАСНИЙ КЕРІВНИК: ВРУЧЕННЯ ═══════════
let tSeq = 0;
export async function paintTeacherCard(){
  const my = ++tSeq;
  const box = document.getElementById('t-advent'); if(!box) return;
  const hide = () => { box.hidden = true; box.innerHTML = ''; };
  const email = String(auth.currentUser?.email || '').toLowerCase();
  if(!email) return hide();
  const cfg = await readCfg();
  if(!isOn(cfg)) return hide();
  const y = String(cfg.year), D = advDay(nowMs(), y);
  if(D < 1 || D > 62) return hide();
  const ct = await val('class_teachers').catch(() => null) || {};
  let mine = Object.keys(ct).filter(c => String(ct[c] && ct[c].teacherEmail || '').toLowerCase() === email);
  // Майстер-класний керівник (налагодження) — класний керівник БУДЬ-ЯКОГО
  // класу: бачить картку того класу, що обраний у журналі. У class_teachers
  // його пошти немає, тож без цього картка просто не зʼявлялась.
  if(currentUserData && currentUserData.role === 'master_class_teacher'){
    const ac = String(document.getElementById('t-class-selector')?.value || '');
    mine = /^class_([1-9]|1[01])$/.test(ac) ? [ac] : [];
  }
  if(!mine.length) return hide();
  const tiers = { ...DEFAULT_TIERS, ...(cfg.tiers || {}) };
  // Сюрпризи, день яких уже настав
  const bonus = bonusList(cfg).filter(b => b.n <= Math.min(D, DOORS));
  const lists = {}, opens = {}, given = {}, picks = {}; let failed = '';
  for(const cls of mine){
    try{
      lists[cls] = await val(`students_list/${cls}`) || {};
      opens[cls] = await val(`advent/${y}/open/${cls}`) || {};
      given[cls] = bonus.length ? (await val(`advent/${y}/bonus_given/${cls}`) || {}) : {};
      picks[cls] = bonus.length ? (await val(`advent/${y}/bonus_pick/${cls}`).catch(() => null) || {}) : {};
    }catch(err){ failed = err.message || 'немає доступу'; }
  }
  if(my !== tSeq) return;
  const before = D < 22 || nowMs() < drawAtMs(y);
  const parts = [];
  if(failed){
    parts.push(`<div class="adv-tc"><div class="adv-tc-h"><b>🎄 Адвент</b></div><p class="adv-adm-note">Не вдалося прочитати дані класу (${escHtml(failed)}). Спробуйте пізніше або зверніться до адміністрації.</p></div>`);
  }else{
    // 🎁 Кому сьогодні (і раніше) вручити сюрприз
    for(const cls of mine){
      const h = bonusTeacherHtml(cls, bonus, lists[cls], opens[cls], given[cls], y, picks[cls]);
      if(h) parts.push(h);
    }
    if(before){
      // До розіграшу — хто на що виходить у моєму класі
      parts.push(`<div class="adv-tc"><div class="adv-tc-h"><b>🎄 Адвент · хто на що виходить</b><span>приз — 22 грудня</span></div>${progressHtml(progressRows(lists, opens, D, tiers), DOORS)}</div>`);
    }
    // Призи: після підсумку — всі, до нього — тих, хто вже зібрав ялинку
    if(D >= DOORS){
      for(const cls of mine){
        const aw = await val(`advent/${y}/award/${cls}`).catch(() => null) || {};
        const rows = [];
        for(const [sid, a] of Object.entries(aw)){
          if(!a || !a.prize) continue;
          rows.push({ sid, a, name: String((lists[cls] || {})[sid] || (await nameOf(cls, sid).catch(() => null)) || sid) });
        }
        if(!rows.length) continue;
        rows.sort((p, q) => p.name.localeCompare(q.name, 'uk'));
        const done = rows.filter(r => r.a.given).length;
        parts.push(`<div class="adv-tc">
          <div class="adv-tc-h"><b>🎄 Призи адвенту · ${escHtml(clsLabel(cls))}</b><span>вручено ${done} із ${rows.length}</span></div>
          ${rows.map(r => `<label class="adv-tc-row"><input type="checkbox" ${r.a.given ? 'checked' : ''} data-cls="${escHtml(cls)}" data-sid="${escHtml(r.sid)}">
            <span><b>${escHtml(r.name)}</b><small>${escHtml(r.a.prize)}</small></span><em class="adv-tier ${r.a.tier}">${TIER_SHORT[r.a.tier] || ''}</em></label>`).join('')}
        </div>`);
      }
    }
  }
  if(my !== tSeq) return;
  if(!parts.length) return hide();
  box.hidden = false;
  box.innerHTML = parts.join('');
  box.onchange = async e => {
    const cb = e.target.closest('input[data-sid]'); if(!cb) return;
    cb.disabled = true;
    try{
      if(cb.dataset.bonus) await set(ref(db, `advent/${y}/bonus_given/${cb.dataset.cls}/${cb.dataset.sid}/${cb.dataset.bonus}`), cb.checked ? true : null);
      else await update(ref(db, `advent/${y}/award/${cb.dataset.cls}/${cb.dataset.sid}`),
        { given: cb.checked, givenAt: nowMs(), givenBy: auth.currentUser.email });
      paintTeacherCard();
    }catch(err){ cb.checked = !cb.checked; cb.disabled = false; showToast('Не вдалося зберегти: ' + (err.message || '')); }
  };
}
// 🎁 Блок класного керівника: по кожному сюрпризу — хто відкрив те віконце, галочка «вручено»
function bonusTeacherHtml(cls, bonus, list, opens, given, y, picks){
  if(!bonus.length) return '';
  const blocks = bonus.slice().reverse().map(b => {
    const rows = bonusWinners(list, opens, b.n);
    const done = rows.filter(r => given && given[r.sid] && given[r.sid]['d' + b.n]).length;
    return `<details class="adv-pg adv-bn"${done < rows.length ? ' open' : ''}><summary><b>🎁 ${b.n} грудня · ${escHtml(b.opts.length ? b.opts.join(' / ') : b.name)}</b><span>вручено ${done} із ${rows.length}</span>${b.note ? `<small>${escHtml(b.note)}</small>` : ''}</summary>
      <div class="adv-pg-rows">${rows.length ? rows.map(r => `<label class="adv-tc-row"><input type="checkbox" ${given && given[r.sid] && given[r.sid]['d' + b.n] ? 'checked' : ''} data-cls="${escHtml(cls)}" data-sid="${escHtml(r.sid)}" data-bonus="d${b.n}">
        <span><b data-no-i18n>${escHtml(r.name)}</b>${(b.opts.length || (picks && picks[r.sid] && picks[r.sid]['d' + b.n])) ? `<small>${escHtml(bonusPick(b, y, r.sid, picks && picks[r.sid]))}</small>` : ''}</span></label>`).join('') : '<p class="adv-adm-note">Віконце цього дня ще ніхто не відкрив.</p>'}</div></details>`;
  }).join('');
  return `<div class="adv-tc"><div class="adv-tc-h"><b>🎁 Сюрпризи адвенту · ${escHtml(clsLabel(cls))}</b><span>кожному, хто відкрив віконце</span></div>${blocks}</div>`;
}

// ═══════════ ДИРЕКТОР: НАЛАШТУВАННЯ, ПРИЗИ, РЕЗУЛЬТАТИ ═══════════
const WHO = { all: 'Усі класи', junior: '1–5 класи', senior: '6–11 класи' };
let adm = null;
window.openAdventAdmin = async function(){
  document.querySelectorAll('.adv-adm-ov').forEach(x => x.remove());
  const ov = document.createElement('div');
  ov.className = 'modal-overlay adv-adm-ov';
  ov.style.display = 'flex'; ov.style.zIndex = '1020';
  ov.innerHTML = '<div class="modal-content adv-adm" role="dialog" aria-modal="true" aria-label="Адвент-календар"><p class="empty-msg is-loading">Завантаження...</p></div>';
  document.body.appendChild(ov);
  ov.addEventListener('click', e => { if(e.target === ov) ov.remove(); });
  ov.addEventListener('keydown', e => { if(e.key === 'Escape') ov.remove(); });
  adm = { ov };
  await admLoad();
};
async function admLoad(){
  const st = adm; if(!st) return;
  const cfg = await readCfg(true);
  const y = isOn(cfg) ? String(cfg.year) : (cfg.year ? String(cfg.year) : adventYear());
  const [prizes, opens, awards, students, bonusGiven, bonusPicks] = await Promise.all([
    val('advent_prizes').catch(() => null), val(`advent/${y}/open`).catch(() => null),
    val(`advent/${y}/award`).catch(() => null), val('students_list').catch(() => null),
    val(`advent/${y}/bonus_given`).catch(() => null), val(`advent/${y}/bonus_pick`).catch(() => null)]);
  Object.assign(st, { cfg, y, prizes: prizes || {}, opens: opens || {}, awards: awards || {}, students: students || {}, bonusGiven: bonusGiven || {}, bonusPicks: bonusPicks || {} });
  if(adm !== st) return;
  st.ov.querySelector('.adv-adm').innerHTML = admHtml(st);
  st.ov.querySelector('.adv-adm').onchange = admChange;
  st.ov.querySelector('.adv-adm').onclick = admClick;
}
// 🎁 СЮРПРИЗИ У ВІКОННЦЯХ: advent_cfg/bonus/d{N} = {name, note?}. Отримує кожен,
// хто відкрив віконце N (у свій день або наздогнавши наступного).
export function bonusList(cfg){
  return Object.entries((cfg && cfg.bonus) || {})
    .map(([k, v]) => bonusNorm(Number(String(k).slice(1)), String((v && v.name) || ''), String((v && v.note) || ''), splitOpts(v && v.opts)))
    .filter(b => b.n >= 1 && b.n <= DOORS && b.name)
    .sort((a, b) => a.n - b.n)
    // k — порядковий номер серед сюрпризів із варіантами (для чергування)
    .map((b, i, all) => ({ ...b, k: all.slice(0, i).filter(x => x.opts.length).length }));
}
export const bonusOf = (cfg, n) => bonusList(cfg).find(b => b.n === n) || null;
// Варіанти вписали прямо в назву («Місце мрії / +3 бали / Таємна пошта») — теж розуміємо
function bonusNorm(n, name, note, opts){
  if(!opts.length && /[\/|]/.test(name)){
    const fromName = splitOpts(name);
    if(fromName.length >= 2) return { n, name: 'Сюрприз від школи', note, opts: fromName };
  }
  return { n, name, note, opts };
}
// Варіанти: opts = "Місце мрії|+3 бали|Таємна пошта" (у полі — через / ; або |; кома — частина назви)
export const splitOpts = v => String(v || '').split(/[|\/;\n]/).map(x => x.trim()).filter(Boolean).slice(0, 6);
// Кожній дитині — свій варіант: випадковий старт (FNV-1a від року й учня), далі по колу.
// Тож за три пʼятниці з трьома варіантами дитина отримає кожен по разу, без повторів.
// Сталий: той самий у дитини, батьків і вчителя; нічого не пишемо в базу.
// ov — ручні заміни цієї дитини {d4: 'Таємна пошта'} (advent/{рік}/bonus_pick/{клас}/{учень})
export function bonusPick(b, y, sid, ov){
  if(!b) return '';
  const own = ov && ov['d' + b.n];
  if(typeof own === 'string' && own.trim()) return own;
  if(!b.opts || !b.opts.length) return b.name;
  let h = 2166136261; const key = `${y}|${sid}`;
  for(let i = 0; i < key.length; i++){ h ^= key.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return b.opts[(h + (b.k || 0)) % b.opts.length];
}
export function bonusWinners(list, opens, n){
  return Object.entries(list || {})
    .filter(([sid]) => opens && opens[sid] && typeof opens[sid]['d' + n] === 'number')
    .map(([sid, nm]) => ({ sid, name: String(nm || sid) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'uk'));
}
// 🎁 Хто що отримав за сюрпризом — по класах (директор; чиста функція)
export function bonusReport(students, opens, given, b, y, picks){
  const byNum = (a, c) => parseInt(String(a).slice(6)) - parseInt(String(c).slice(6));
  return Object.keys(opens || {}).sort(byNum).map(cls => {
    const rows = bonusWinners((students || {})[cls] || {}, opens[cls], b.n).map(r => ({ ...r,
      auto: bonusPick(b, y, r.sid), edited: !!(picks && picks[cls] && picks[cls][r.sid] && picks[cls][r.sid]['d' + b.n]),
      pick: bonusPick(b, y, r.sid, picks && picks[cls] && picks[cls][r.sid]), given: !!(given && given[cls] && given[cls][r.sid] && given[cls][r.sid]['d' + b.n]) }));
    return { cls, rows, done: rows.filter(r => r.given).length };
  }).filter(c => c.rows.length);
}
// П'ятниці грудня (1–21) — підказка директору
export function fridaysOf(year){
  const out = [];
  for(let d = 1; d <= DOORS; d++) if(new Date(Date.UTC(Number(year), 11, d)).getUTCDay() === 5) out.push(d);
  return out;
}
// ХТО НА ЩО ВИХОДИТЬ (до розіграшу): по кожній дитині — скільки зібрано,
// рівень зараз і найкращий, що ще досяжний (якщо не пропускати далі).
// students: students_list; opens: advent/{рік}/open; D: день календаря.
export function progressRows(students, opens, D, tiers, afterDraw = false){
  const out = {};
  for(const [cls, list] of Object.entries(students || {})){
    if(!list || typeof list !== 'object') continue;
    const rows = Object.entries(list).map(([sid, nm]) => {
      const rec = opens && opens[cls] && opens[cls][sid];
      const count = countOpened(rec);
      // Після розіграшу нічого не «досяжне» — лише те, що є
      const reach = afterDraw ? count : maxReachable(rec, D);
      return { cls, sid, name: String(nm || sid), count, now: tierOf(count, tiers), best: tierOf(reach, tiers), reach };
    }).sort((x, y) => (y.count - x.count) || x.name.localeCompare(y.name, 'uk'));
    if(rows.length) out[cls] = rows;
  }
  return out;
}
export function progressSum(rows){
  const s = { kids: 0, idle: 0, now: { gold: 0, silver: 0, bronze: 0, none: 0 }, best: { gold: 0, silver: 0, bronze: 0, none: 0 } };
  for(const r of rows){ if(!r.count){ s.idle++; continue; } s.kids++; s.now[r.now]++; s.best[r.best]++; }
  return s;
}
const TIER_ICON = { gold: '🥇', silver: '🥈', bronze: '🥉', none: '—' };
function progressHtml(byCls, cnt){
  const classes = Object.keys(byCls).sort((a, b) => parseInt(a.slice(6)) - parseInt(b.slice(6)));
  return classes.map(cls => {
    const rows = byCls[cls], sm = progressSum(rows);
    const head = `${TIERS.map(t => sm.now[t] ? `${TIER_ICON[t]} ${sm.now[t]}` : '').filter(Boolean).join(' · ') || 'поки без рівня'}`;
    return `<details class="adv-pg"><summary><b>${escHtml(clsLabel(cls))}</b><span>${head}</span><small>${sm.kids} із ${rows.length} беруть участь${sm.best.gold ? ` · на 🥇 ще можуть ${sm.best.gold}` : ''}</small></summary>
      <div class="adv-pg-rows">${rows.filter(r => r.count).map(r => `<div class="adv-pg-r"><span data-no-i18n>${escHtml(r.name)}</span><span>${r.count} із ${cnt}</span>
        <span class="adv-tier ${r.now}">${r.now === 'none' ? 'ще без рівня' : TIER_SHORT[r.now]}</span>
        <span class="adv-pg-best">${r.best !== r.now ? `може: ${TIER_ICON[r.best]} ${TIER_SHORT[r.best]}` : r.best === 'gold' ? 'тримає золото' : 'вище вже не встигне'}</span></div>`).join('')
        || '<p class="adv-adm-note">Ще ніхто не відкривав.</p>'}
        ${sm.idle ? `<p class="adv-adm-note">Не відкривали жодного віконця: ${sm.idle}</p>` : ''}</div></details>`;
  }).join('');
}
export function forecast(opens, tiers){
  const by = { gold: 0, silver: 0, bronze: 0, none: 0 }; let kids = 0;
  for(const list of Object.values(opens || {}))
    for(const rec of Object.values(list || {})){
      const c = countOpened(rec); if(!c) continue;
      kids++; by[tierOf(c, tiers)]++;
    }
  return { kids, ...by };
}
// Призів рівня вистачить? Запасний (без ліміту) знімає питання
export function shortage(prizes, tier, kids){
  const list = Object.values(prizes || {}).filter(p => p && p.tier === tier);
  if(list.some(p => typeof p.qty !== 'number')) return 0;
  const units = list.reduce((s, p) => s + (Number(p.left) || 0), 0);
  return Math.max(0, kids - units);
}
function bonusAdmHtml(st){
  const list = bonusList(st.cfg), D = advDay(nowMs(), st.y);
  // Минулі дні не пропонуємо: сюрприз заднім числом дістався б лише тим, хто вже відкрив
  const fr = fridaysOf(st.y).filter(d => d >= D);
  const dayOpt = cur => Array.from({ length: DOORS }, (_, i) => i + 1).filter(d => d === cur || d >= D).map(d => `<option value="${d}"${d === cur ? ' selected' : ''}>${d} грудня${fridaysOf(st.y).includes(d) ? ' · пт' : ''}</option>`).join('');
  const stat = n => {
    let got = 0, done = 0;
    for(const [cls, l] of Object.entries(st.opens || {})) for(const [sid, r] of Object.entries(l || {}))
      if(r && typeof r['d' + n] === 'number'){ got++; if(st.bonusGiven?.[cls]?.[sid]?.['d' + n]) done++; }
    return got ? `відкрили ${got} · вручено ${done}` : '';
  };
  // Скільки якого варіанта випало (для закупівлі/підготовки)
  const split = b => {
    if(!b.opts.length) return '';
    const c = Object.fromEntries(b.opts.map(o => [o, 0]));
    for(const [cls, l] of Object.entries(st.opens || {})) for(const [sid, r] of Object.entries(l || {}))
      if(r && typeof r['d' + b.n] === 'number'){ const o = bonusPick(b, st.y, sid, st.bonusPicks?.[cls]?.[sid]); c[o] = (c[o] || 0) + 1; }
    return Object.values(c).some(Boolean) ? ' · ' + Object.entries(c).map(([o, k]) => `${escHtml(o)}: ${k}`).join(', ') : '';
  };
  return `${list.length ? `<div class="adv-adm-pz">${list.map(b => `<div class="adv-adm-row adv-bn-row" data-bn="${b.n}">
      <select data-b="n" aria-label="День"${b.n <= D ? ' disabled title="Цей день уже настав — перенести не можна"' : ''}>${dayOpt(b.n)}</select>
      <input data-b="name" maxlength="60" value="${escHtml(b.name)}" placeholder="Назва сюрпризу" aria-label="Назва сюрпризу">
      <input data-b="note" maxlength="80" value="${escHtml(b.note)}" placeholder="Примітка (необовʼязково)" aria-label="Примітка">
      <input data-b="opts" maxlength="150" value="${escHtml(b.opts.join(' / '))}" placeholder="Кожному випадково: варіанти через / (необовʼязково)" aria-label="Варіанти: кожній дитині випадково один"${b.n <= D ? ' title="Цей день уже настав — назви варіантів можна уточнити, але не додавати, не прибирати й не міняти порядок"' : ''}${b.n <= D && !b.opts.length ? ' disabled' : ''}>
      <span class="lf">${stat(b.n)}${split(b)}</span>
      <button type="button" class="del" data-a="bn-del" aria-label="Прибрати сюрприз ${b.n} грудня">✕</button></div>`).join('')}</div>`
    : `<p class="adv-adm-note">Сюрпризів ще немає.</p>`}
    <div class="adv-adm-tools"><button type="button" class="ui-btn ui-btn-2" data-a="bn-add">+ Сюрприз</button>
      ${!list.length && fr.length ? `<button type="button" class="ui-btn ui-btn-2" data-a="bn-fridays">Щоп'ятниці: ${fr.join(', ')} грудня</button>` : ''}</div>
    ${bonusWhoHtml(st)}`;
}
// 👀 Директор: поіменно — хто відкрив віконце із сюрпризом, що випало, чи вручено.
// Галочку може поставити й директор (правила бази це дозволяють) — напр.,
// коли класного керівника немає й вручала адміністрація.
// ✏️ Що отримала дитина — можна замінити: інший варіант зі списку або своє
// («Інше…»). Перший пункт — те, що випало саме (вибрати його = скасувати заміну).
function pickSelect(b, cls, r){
  const opts = b.opts.length ? b.opts : [b.name];
  const cur = r.edited ? r.pick : '';
  const list = [...opts.filter(o => o !== r.auto), ...(cur && !opts.includes(cur) ? [cur] : [])];
  // Заміну навмисно не виділяємо: у списку просто те, що дитина отримує
  return `<span class="adv-bnw-pk"><select data-a="bnw-pick" data-cls="${escHtml(cls)}" data-sid="${escHtml(r.sid)}" data-n="${b.n}" aria-label="Що отримав(ла) ${escHtml(r.name)}">
      <option value=""${cur ? '' : ' selected'}>${escHtml(r.auto)}</option>
      ${list.map(o => `<option value="${escHtml(o)}"${o === cur ? ' selected' : ''}>${escHtml(o)}</option>`).join('')}
      <option value="__other">Інше…</option></select></span>`;
}
// Перемалювати лише блок сюрпризів, не все вікно: розгорнуті дні й
// прокрутка лишаються, директор продовжує з того ж місця.
function repaintBonus(st){
  const sec = st.ov.querySelector('.adv-bn-sec'); if(!sec) return;
  const open = new Set([...sec.querySelectorAll('details.adv-bnw')].filter(d => d.open).map(d => d.querySelector('[data-bnw-sum]')?.dataset.bnwSum));
  sec.innerHTML = bonusAdmHtml(st);
  sec.querySelectorAll('details.adv-bnw').forEach(d => { d.open = open.has(d.querySelector('[data-bnw-sum]')?.dataset.bnwSum); });
}
function bonusWhoHtml(st){
  const D = advDay(nowMs(), st.y);
  const past = bonusList(st.cfg).filter(b => b.n <= Math.min(D, DOORS)).reverse();
  if(!past.length) return '';
  const blocks = past.map((b, i) => {
    const rep = bonusReport(st.students, st.opens, st.bonusGiven, b, st.y, st.bonusPicks);
    const got = rep.reduce((x, c) => x + c.rows.length, 0), done = rep.reduce((x, c) => x + c.done, 0);
    return `<details class="adv-pg adv-bnw"${i === 0 ? ' open' : ''}><summary><b>🎁 ${b.n} грудня · ${escHtml(b.opts.length ? b.opts.join(' / ') : b.name)}</b><span data-bnw-sum="${b.n}">вручено ${done} із ${got}</span></summary>
      <div class="adv-pg-rows">${rep.length ? rep.map(c => `<div class="adv-bnw-cls"><div class="adv-bnw-ch"><b>${escHtml(clsLabel(c.cls))}</b><span data-bnw-cls="${b.n}|${escHtml(c.cls)}">вручено ${c.done} із ${c.rows.length}</span></div>
        ${c.rows.map(r => `<label class="adv-tc-row${r.given ? ' done' : ''}"><input type="checkbox" ${r.given ? 'checked' : ''} data-a="bnw" data-cls="${escHtml(c.cls)}" data-sid="${escHtml(r.sid)}" data-n="${b.n}">
          <span><b data-no-i18n>${escHtml(r.name)}</b>${pickSelect(b, c.cls, r)}</span><em>${r.given ? '✓ вручено' : 'ще ні'}</em></label>`).join('')}</div>`).join('')
        : '<p class="adv-adm-note">Віконце цього дня ще ніхто не відкрив.</p>'}</div></details>`;
  }).join('');
  return `<div class="adv-bnw-wrap${st.bnwLeft ? ' only-left' : ''}"><div class="adv-bnw-h"><h5>👀 Хто що отримав</h5>
      <label class="adv-bnw-f"><input type="checkbox" data-a="bnw-left"${st.bnwLeft ? ' checked' : ''}> лише не вручені</label>
      <button type="button" class="ui-btn ui-btn-2" data-a="bn-csv">⬇️ CSV</button></div>${blocks}</div>`;
}
// ✏️ ГОЛОВНИЙ ПРИЗ ТЕЖ МОЖНА ЗАМІНИТИ (22.12.2026) — як і сюрпризи п'ятниць.
// Пишемо прямо в award/…/prize: дитина, батьки, класний керівник і CSV
// читають це саме поле, тож новий приз видно всюди без окремої логіки.
// Що випало спершу, лишається в award/…/drawn (записується раз) — перший
// пункт списку повертає його. Значення: '' — що випало, 'id:…' — приз зі
// списку, '__cur' — поточний, якого у списку вже немає, '__other' — своє.
export function awardOptions(a, prizes){
  const drawn = a.drawn || { prize: a.prize || '', note: a.note || '', id: a.prizeId || '' };
  const isDrawn = (a.prize || '') === (drawn.prize || '') && (a.prizeId || '') === (drawn.id || '');
  const all = Object.entries(prizes || {}).filter(([id, p]) => p && p.name && id !== drawn.id)
    .sort((x, y) => String(x[1].name).localeCompare(String(y[1].name), 'uk'));
  const cur = isDrawn ? '' : (a.prizeId && prizes && prizes[a.prizeId] ? 'id:' + a.prizeId : '__cur');
  const groups = [a.tier, ...TIERS.filter(t => t !== a.tier)].map(t => ({ tier: t,
    items: all.filter(([, p]) => p.tier === t).map(([id, p]) => {
      const lim = typeof p.qty === 'number', left = Number(p.left) || 0;
      return { v: 'id:' + id, name: p.name, left: lim ? left : null, off: lim && left <= 0 && cur !== 'id:' + id };
    }) })).filter(g => g.items.length);
  return { drawn, cur, groups };
}
// Що записати при заміні: приз + залишки (старий лімітований приз
// повертається на склад, новий списується). null — міняти нічого.
export function awardChange(a, prizes, v, own = ''){
  const { drawn, cur } = awardOptions(a, prizes);
  if(v === '__cur' || v === cur) return null;
  let next;
  if(v === '') next = { prize: drawn.prize || '', note: drawn.note || '', id: drawn.id || '' };
  else if(v === '__other') next = { prize: own, note: '', id: '' };
  else{
    const id = v.slice(3), p = (prizes || {})[id];
    if(!p) return null;
    next = { prize: p.name, note: p.note || '', id };
  }
  const lim = id => id && prizes && prizes[id] && typeof prizes[id].qty === 'number';
  const back = lim(a.prizeId) && (Number(prizes[a.prizeId].left) || 0) < prizes[a.prizeId].qty ? a.prizeId : '';
  return { next, drawn: a.drawn ? null : drawn, back, take: lim(next.id) ? next.id : '' };
}
function awardSelect(st, w){
  const { drawn, cur, groups } = awardOptions(w.a, st.prizes);
  return `<select class="adv-w-pk" data-a="win-pick" data-cls="${escHtml(w.cls)}" data-sid="${escHtml(w.sid)}" aria-label="Приз: ${escHtml(w.name)}">
    <option value=""${cur === '' ? ' selected' : ''}>${escHtml(drawn.prize || '⚠️ бракувало призу')}</option>
    ${cur === '__cur' ? `<option value="__cur" selected>${escHtml(w.a.prize || '')}</option>` : ''}
    ${groups.map(g => `<optgroup label="${TIER_SHORT[g.tier]}">${g.items.map(o => `<option value="${escHtml(o.v)}"${o.v === cur ? ' selected' : ''}${o.off ? ' disabled' : ''}>${escHtml(o.name)}${o.left === null || o.v === cur ? '' : ` (лиш. ${o.left})`}</option>`).join('')}</optgroup>`).join('')}
    <option value="__other">Інше…</option></select>`;
}
function winnersOf(st){
  const out = [];
  for(const [cls, list] of Object.entries(st.awards))
    for(const [sid, a] of Object.entries(list || {})) if(a) out.push({ cls, sid, a, name: (st.students[cls] && st.students[cls][sid]) || sid });
  return out.sort((p, q) => (parseInt(p.cls.slice(6)) - parseInt(q.cls.slice(6))) || p.name.localeCompare(q.name, 'uk'));
}
const winRows = (st, winners) => winners.map(w => `<div class="adv-adm-w"><span>${escHtml(w.name)}</span><span>${escHtml(clsLabel(w.cls))}</span>
        <span class="adv-tier ${w.a.tier}">${TIER_SHORT[w.a.tier] || ''}</span><span>${w.a.tier === 'none' ? 'подяка' : awardSelect(st, w)}</span>
        <span>${w.a.prize ? (w.a.given ? '✓ вручено' : 'не вручено') : ''}</span></div>`).join('');
// Лише список призів і залишки: прокрутка вікна й списку лишається на місці
function repaintWinners(st){
  const box = st.ov.querySelector('.adv-adm-win'); if(!box) return;
  const top = box.scrollTop;
  box.innerHTML = winRows(st, winnersOf(st));
  box.scrollTop = top;
  st.ov.querySelectorAll('.adv-adm-row').forEach(r => {
    const p = st.prizes[r.dataset.id], lf = r.querySelector('.lf');
    if(p && lf && typeof p.qty === 'number') lf.textContent = `лиш. ${Number(p.left) || 0}`;
  });
}
function admHtml(st){
  const { cfg, y } = st, on = isOn(cfg);
  const tiers = { ...DEFAULT_TIERS, ...(cfg.tiers || {}) };
  const D = advDay(nowMs(), y);
  const fc = forecast(st.opens, tiers);
  const todayOpened = D >= 1 && D <= DOORS
    ? Object.values(st.opens).reduce((s, l) => s + Object.values(l || {}).filter(r => r && r['d' + D]).length, 0) : 0;
  const prizes = Object.entries(st.prizes).sort((a, b) => TIERS.indexOf(a[1].tier) - TIERS.indexOf(b[1].tier) || String(a[1].name).localeCompare(String(b[1].name), 'uk'));
  // Кому приз уже випав, того зі складу списано — на них призів не бракуватиме
  const rest = Object.fromEntries(Object.entries(st.opens).map(([c, l]) => [c, Object.fromEntries(Object.entries(l || {}).filter(([s]) => !(st.awards[c] && st.awards[c][s])))]));
  const need = forecast(rest, tiers);
  const warn = TIERS.map(t => ({ t, miss: shortage(st.prizes, t, need[t]) })).filter(x => x.miss > 0);
  const winners = winnersOf(st);
  const given = winners.filter(w => w.a.given).length, withPrize = winners.filter(w => w.a.prize).length;
  const canDraw = on && nowMs() >= drawAtMs(y);
  return `
  <div class="adv-adm-h"><h3>🎄 Адвент-календар ${escHtml(y)}</h3><button type="button" class="adv-adm-x" data-a="close" aria-label="Закрити">✕</button></div>
  <p class="adv-adm-sub">Віконця 1–22 грудня · приз — одразу після останнього віконця, решті — 22 грудня о ${DRAW_AT} · вручають класні керівники.</p>
  <button type="button" class="ui-btn ui-btn-2 adv-demo-btn" data-a="demo">👀 Показати, як бачать діти (демо)</button>
  <label class="adv-adm-on"><input type="checkbox" data-a="enabled" ${on ? 'checked' : ''}> <span><b>Увімкнено</b> — картка зʼявиться в батьків і учнів за тиждень до старту</span></label>
  <div class="adv-adm-stats">
    <div><b>${fc.kids}</b><span>беруть участь</span></div>
    <div><b>${D >= 1 && D <= DOORS ? (fc.kids ? Math.round(todayOpened / fc.kids * 100) + '%' : '—') : '—'}</b><span>${D >= 1 && D <= DOORS ? `відкрили віконце №${D}` : 'відкривають сьогодні'}</span></div>
    <div><b>${fc.gold} · ${fc.silver} · ${fc.bronze}</b><span>зараз на рівнях з / с / б</span></div>
    <div><b>${withPrize ? `${given} / ${withPrize}` : '—'}</b><span>призів вручено</span></div>
  </div>
  ${D >= 1 && (!winners.length || nowMs() < drawAtMs(y)) ? (() => { const pg = progressRows(st.students, st.opens, D, tiers, nowMs() >= drawAtMs(y)), all = Object.values(pg).flat(), sm = progressSum(all);
    return `<section class="adv-adm-sec"><h4>Хто на що виходить</h4>
    <p class="adv-adm-note">Зараз: 🥇 ${sm.now.gold} · 🥈 ${sm.now.silver} · 🥉 ${sm.now.bronze}. Якщо далі не пропускати, можуть дійти до: 🥇 ${sm.best.gold} · 🥈 ${sm.best.silver} · 🥉 ${sm.best.bronze}. Це верхня межа для закупівлі — остаточно буде 22 грудня о ${DRAW_AT}.</p>
    <div class="adv-adm-tools"><button type="button" class="ui-btn ui-btn-2" data-a="pg-csv">⬇️ CSV прогресу</button></div>
    ${progressHtml(pg, DOORS)}</section>`; })() : ''}
  <section class="adv-adm-sec"><h4>🎁 Сюрпризи у віконцях</h4>
    <p class="adv-adm-note">Отримує кожен, хто відкрив віконце цього дня (або наздогнав наступного). Дитина бачить сюрприз, щойно відкриє віконце; класний керівник — список, кому вручити. Якщо вписати кілька варіантів через «/», кожній дитині випаде свій — випадково, а в наступні такі пʼятниці по черзі інші, без повторів.</p>
    <div class="adv-bn-sec">${bonusAdmHtml(st)}</div>
  </section>
  <section class="adv-adm-sec"><h4>Рівні — скільки іграшок треба (із ${DOORS})</h4>
    <div class="adv-adm-tiers">${TIERS.map(t => `<label><i class="adv-dot ${t}"></i>${TIER_SHORT[t]} — від <input type="number" min="1" max="21" value="${tiers[t]}" data-tier="${t}" aria-label="${TIER_SHORT[t]}: від скількох іграшок"></label>`).join('')}</div>
    <p class="adv-adm-note">Менше бронзового порогу — без призу, але з подякою. Пороги мають іти за спаданням: золотий &gt; срібний &gt; бронзовий.</p>
  </section>
  <section class="adv-adm-sec"><h4>Призи</h4>
    ${prizes.length ? `<div class="adv-adm-pz">${prizes.map(([id, p]) => `<div class="adv-adm-row" data-id="${escHtml(id)}">
      <span class="nm"><b>${escHtml(p.name)}</b>${p.note ? `<small>${escHtml(p.note)}</small>` : ''}</span>
      <select data-f="tier" aria-label="Рівень">${TIERS.map(t => `<option value="${t}" ${p.tier === t ? 'selected' : ''}>${TIER_SHORT[t]}</option>`).join('')}</select>
      <select data-f="who" aria-label="Для кого">${Object.entries(WHO).map(([k, v]) => `<option value="${k}" ${p.who === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <input data-f="qty" inputmode="numeric" placeholder="∞" value="${typeof p.qty === 'number' ? p.qty : ''}" aria-label="Кількість (порожньо — без ліміту)">
      <span class="lf" title="Лишилось">${typeof p.qty === 'number' ? `лиш. ${Number(p.left) || 0}` : '∞'}</span>
      <button type="button" class="del" data-a="del" aria-label="Видалити приз ${escHtml(p.name)}">✕</button>
    </div>`).join('')}</div>` : '<p class="adv-adm-note">Призів ще немає. Додайте хоча б по одному «без ліміту» на кожен рівень — тоді без подарунка не лишиться ніхто.</p>'}
    ${warn.length ? `<p class="adv-adm-warn">${warn.map(w => `${TIER_SHORT[w.t]}: за прогнозом бракує ${w.miss}`).join(' · ')}. Додайте кількість або запасний приз без ліміту.</p>` : ''}
    <div class="adv-adm-add">
      <input data-n="name" maxlength="80" placeholder="Назва, напр. «Вибрати музику на перерві»" aria-label="Назва призу">
      <input data-n="note" maxlength="80" placeholder="Примітка (необовʼязково)" aria-label="Примітка">
      <select data-n="tier" aria-label="Рівень">${TIERS.map(t => `<option value="${t}">${TIER_SHORT[t]}</option>`).join('')}</select>
      <select data-n="who" aria-label="Для кого">${Object.entries(WHO).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <input data-n="qty" inputmode="numeric" placeholder="∞" aria-label="Кількість (порожньо — без ліміту)">
      <button type="button" class="ui-btn" data-a="add">+ Додати приз</button>
    </div>
    <p class="adv-adm-note">Порожня кількість — приз без ліміту (запасний): він дістається, коли лімітовані цього рівня скінчились. Дітям список призів не показується — це сюрприз.</p>
  </section>
  <section class="adv-adm-sec"><h4>Хто що отримав</h4>
    ${winners.length ? `<div class="adv-adm-tools"><button type="button" class="ui-btn ui-btn-2" data-a="csv">⬇️ CSV</button>${canDraw ? '<button type="button" class="ui-btn ui-btn-2" data-a="draw">Дорозіграти нових</button>' : ''}</div>
      <p class="adv-adm-note">Приз можна замінити: виберіть інший зі списку або «Інше…». Дитина, батьки й класний керівник побачать новий.</p>
      <div class="adv-adm-win">${winRows(st, winners)}</div>`
      : `<p class="adv-adm-note">${canDraw ? 'Розіграшу ще не було.' : `Зʼявиться, щойно хтось відкриє останнє віконце, а повністю — 22 грудня о ${DRAW_AT}.`}</p>${canDraw ? '<button type="button" class="ui-btn" data-a="draw">Розіграти зараз</button>' : ''}`}
  </section>
  ${D > 22 && (Object.keys(st.opens).length || winners.length) ? `<section class="adv-adm-sec"><h4>Дані календаря ${escHtml(y)}</h4>
    <p class="adv-adm-note">За політикою приватності дані адвенту (коли відкривали віконця, хто що отримав) зберігаються до кінця навчального року. Коли призи вручено, їх можна видалити.</p>
    <button type="button" class="ui-btn ui-btn-2" data-a="wipe">🗑 Видалити дані адвенту ${escHtml(y)}</button></section>` : ''}`;
}
async function saveCfg(patch){
  const st = adm; const y = st.cfg.year ? String(st.cfg.year) : adventYear();
  // bonus (сюрпризи) переносимо — інакше збереження порогів чи вмикання стирало б їх
  const next = { enabled: !!st.cfg.enabled, year: y, start: startMs(y), tiers: { ...DEFAULT_TIERS, ...(st.cfg.tiers || {}) },
                 ...(st.cfg.bonus ? { bonus: st.cfg.bonus } : {}), ...patch };
  await set(ref(db, 'advent_cfg'), next);
  cfgCache = next; cfgAt = nowMs();
}
async function admChange(e){
  const st = adm; if(!st) return;
  const t = e.target;
  if(t.dataset.a === 'bnw-left'){ st.bnwLeft = t.checked; t.closest('.adv-bnw-wrap')?.classList.toggle('only-left', t.checked); return; }
  if(t.dataset.a === 'bnw-pick'){
    const { cls, sid, n } = t.dataset, b = bonusOf(st.cfg, Number(n));
    let v = t.value;
    if(v === '__other'){
      v = (prompt('Що отримала дитина? (до 60 символів)') || '').trim().slice(0, 60);
      if(!v){ repaintBonus(st); return; }
    }
    if(v && v === bonusPick(b, st.y, sid)) v = '';   // те саме, що випало, — заміна не потрібна
    t.disabled = true;
    try{
      await set(ref(db, `advent/${st.y}/bonus_pick/${cls}/${sid}/d${n}`), v || null);
      const p = st.bonusPicks; ((p[cls] = p[cls] || {})[sid] = p[cls][sid] || {});
      if(v) p[cls][sid]['d' + n] = v; else delete p[cls][sid]['d' + n];
      showToast(v ? `Замінено: ${v}` : 'Повернуто те, що випало');
    }catch(err){ showToast('Не вдалося зберегти: ' + (err.message || '')); }
    repaintBonus(st);   // підсумки за варіантами, позначка «змінено»
    return;
  }
  if(t.dataset.a === 'win-pick'){
    const { cls, sid } = t.dataset, v = t.value;
    let own = '';
    if(v === '__other'){
      own = (prompt('Який приз отримує дитина? (до 80 символів)') || '').trim().slice(0, 80);
      if(!own){ repaintWinners(st); return; }
    }
    t.disabled = true;
    try{
      const path = `advent/${st.y}/award/${cls}/${sid}`;
      // Свіжі приз і залишки: вікно могло стояти відкритим, поки щось змінилось
      const [a, prizes] = await Promise.all([val(path), val('advent_prizes')]);
      if(!a) throw new Error('приз не знайдено — відкрийте вікно ще раз');
      st.prizes = prizes || {}; (st.awards[cls] = st.awards[cls] || {})[sid] = a;
      const ch = awardChange(a, st.prizes, v, own);
      if(ch && ch.take && !(Number(st.prizes[ch.take].left) > 0)) showToast(`«${ch.next.prize}» уже скінчився — виберіть інший`);
      else if(ch){
        const patch = { [`${path}/prize`]: ch.next.prize, [`${path}/note`]: ch.next.note || null, [`${path}/prizeId`]: ch.next.id || null };
        if(ch.drawn) patch[`${path}/drawn`] = ch.drawn;
        if(ch.back) patch[`advent_prizes/${ch.back}/left`] = increment(1);
        if(ch.take) patch[`advent_prizes/${ch.take}/left`] = increment(-1);
        await update(ref(db), patch);
        st.awards[cls][sid] = { ...a, prize: ch.next.prize, note: ch.next.note, prizeId: ch.next.id, ...(ch.drawn ? { drawn: ch.drawn } : {}) };
        if(ch.back) st.prizes[ch.back] = { ...st.prizes[ch.back], left: (Number(st.prizes[ch.back].left) || 0) + 1 };
        if(ch.take) st.prizes[ch.take] = { ...st.prizes[ch.take], left: (Number(st.prizes[ch.take].left) || 0) - 1 };
        showToast(v === '' ? 'Повернуто те, що випало' : `Замінено: ${ch.next.prize}`);
      }
    }catch(err){ showToast('Не вдалося зберегти: ' + (err.message || '')); }
    repaintWinners(st);
    return;
  }
  if(t.dataset.a === 'bnw'){
    const { cls, sid, n } = t.dataset, on = t.checked;
    t.disabled = true;
    try{
      await set(ref(db, `advent/${st.y}/bonus_given/${cls}/${sid}/d${n}`), on ? true : null);
      const g = st.bonusGiven, k = 'd' + n;
      ((g[cls] = g[cls] || {})[sid] = g[cls][sid] || {});
      if(on) g[cls][sid][k] = true; else delete g[cls][sid][k];
      const row = t.closest('.adv-tc-row'); row.classList.toggle('done', on); row.querySelector('em').textContent = on ? '✓ вручено' : 'ще ні';
      const b = bonusOf(st.cfg, Number(n)), rep = bonusReport(st.students, st.opens, g, b, st.y, st.bonusPicks);
      const c = rep.find(x => x.cls === cls), box = st.ov;
      const cs = box.querySelector(`[data-bnw-cls="${n}|${cls}"]`); if(cs && c) cs.textContent = `вручено ${c.done} із ${c.rows.length}`;
      const ss = box.querySelector(`[data-bnw-sum="${n}"]`); if(ss) ss.textContent = `вручено ${rep.reduce((x, y2) => x + y2.done, 0)} із ${rep.reduce((x, y2) => x + y2.rows.length, 0)}`;
    }catch(err){ t.checked = !on; showToast('Не вдалося зберегти: ' + (err.message || '')); }
    t.disabled = false;
    return;
  }
  try{
    if(t.dataset.a === 'enabled'){
      const Dn = advDay(nowMs(), st.y);
      if(!t.checked && isOn(st.cfg) && Dn >= 1 && Dn <= 22
        && !confirm('Вимкнути адвент-календар зараз?\n\nПоки він вимкнений, діти не зможуть відкривати віконця — пропущені дні потім не відкрити.')){ t.checked = true; return; }
      // Вмикаємо — завжди на поточний рік (минулорічний календар не підхопиться)
      await saveCfg(t.checked ? { enabled: true, year: adventYear(), start: startMs(adventYear()) } : { enabled: false });
      showToast(t.checked ? '🎄 Адвент-календар увімкнено' : 'Адвент-календар вимкнено');
      paintFamilyCard();
      return admLoad();
    }
    if(t.dataset.tier){
      const tiers = { ...DEFAULT_TIERS, ...(st.cfg.tiers || {}) };
      const v = Math.round(Number(t.value));
      const nt = { ...tiers, [t.dataset.tier]: v };
      if(!(v >= 1 && v <= DOORS) || !(nt.gold > nt.silver && nt.silver > nt.bronze)){
        t.value = tiers[t.dataset.tier];
        return showToast('Пороги: від 1 до 21, золотий > срібний > бронзовий');
      }
      await saveCfg({ tiers: nt });
      showToast('Пороги збережено');
      return admLoad();
    }
    const brow = t.closest('.adv-bn-row');
    if(brow && t.dataset.b){
      const old = Number(brow.dataset.bn), cur = bonusOf(st.cfg, old) || { name: '', note: '', opts: [] };
      const n = t.dataset.b === 'n' ? Number(t.value) : old;
      if(t.dataset.b === 'n' && n !== old && bonusOf(st.cfg, n)){ t.value = old; return showToast(`На ${n} грудня сюрприз уже є`); }
      const today = advDay(nowMs(), st.y);
      if(n !== old && (old <= today || n < today)){ t.value = old; return showToast('Минулий день змінити не можна'); }
      const name = (t.dataset.b === 'name' ? t.value : cur.name).trim().slice(0, 60);
      const note = (t.dataset.b === 'note' ? t.value : cur.note).trim().slice(0, 80);
      if(!name){ t.value = cur.name; return showToast('Вкажіть назву сюрпризу'); }
      const opts = (t.dataset.b === 'opts' ? splitOpts(t.value) : cur.opts).map(o => o.slice(0, 40));
      if(opts.length === 1){ t.value = cur.opts.join(' / '); return showToast('Для випадкового вибору потрібно хоча б 2 варіанти'); }
      // Настав день — дітям уже випали варіанти за ПОЗИЦІЄЮ в списку. Додати
      // чи прибрати варіант означало б перетасувати, хто що отримав. А от
      // уточнити назву на тому ж місці можна («+3 бали» → «+3 бали в
      // мотиваційну систему»): кожна дитина просто побачить нову назву.
      let renamed = null;
      if(t.dataset.b === 'opts' && old <= advDay(nowMs(), st.y)){
        if(opts.length !== cur.opts.length){ t.value = cur.opts.join(' / '); return showToast('Цей день уже настав — можна лише перейменувати варіанти, не додаючи й не прибираючи (і не міняючи порядок)'); }
        renamed = cur.opts.map((o, i) => [o, opts[i]]).filter(([a, b]) => a !== b);
        if(renamed.length && !confirm(`Перейменувати?\n\n${renamed.map(([a, b]) => `«${a}» → «${b}»`).join('\n')}\n\nДіти, які вже отримали цей варіант, побачать нову назву. Порядок варіантів не міняйте — за ним визначається, кому що випало.`)){ t.value = cur.opts.join(' / '); return; }
      }
      const rec = { name }; if(note) rec.note = note; if(opts.length) rec.opts = opts.join('|');
      const patch = { [`advent_cfg/bonus/d${n}`]: rec };
      // Ручні заміни зі старою назвою — теж на нову
      if(renamed && renamed.length){
        const map = Object.fromEntries(renamed);
        for(const [cls, kids] of Object.entries(st.bonusPicks || {})) for(const [sid, d] of Object.entries(kids || {}))
          if(d && typeof d['d' + old] === 'string' && map[d['d' + old]]) patch[`advent/${st.y}/bonus_pick/${cls}/${sid}/d${old}`] = map[d['d' + old]];
      }
      if(n !== old) patch[`advent_cfg/bonus/d${old}`] = null;
      await update(ref(db), patch);
      showToast('Збережено'); cfgCache = null;
      return admLoad();
    }
    const row = t.closest('.adv-adm-row');
    if(row && t.dataset.f){
      // Свіжий запис, а не той, що був при відкритті вікна: призи тепер
      // випадають будь-якої миті, і старий залишок повернув би на склад видане
      const id = row.dataset.id, now = await val(`advent_prizes/${id}`);
      if(!now){ showToast('Цей приз уже видалено'); return admLoad(); }
      const p = { ...now };
      if(t.dataset.f === 'qty'){
        const raw = t.value.trim();
        const oldQ = typeof p.qty === 'number' ? p.qty : null, oldL = Number(p.left) || 0;
        if(raw === ''){ delete p.qty; p.left = 0; }
        else{
          const q = Math.round(Number(raw));
          if(!(q >= 1 && q <= 10000)){ t.value = oldQ ?? ''; return showToast('Кількість — від 1 до 10000 або порожньо (без ліміту)'); }
          // Уже розіграні одиниці не повертаємо: лишок зсувається на різницю
          p.left = oldQ === null ? q : Math.max(0, oldL + (q - oldQ));
          p.qty = q;
        }
      }else p[t.dataset.f] = t.value;
      await set(ref(db, `advent_prizes/${id}`), p);
      showToast('Збережено');
      return admLoad();
    }
  }catch(err){ showToast('Не вдалося зберегти: ' + (err.message || '')); admLoad(); }
}
async function admClick(e){
  const st = adm; if(!st) return;
  const b = e.target.closest('[data-a]'); if(!b || b.tagName === 'INPUT') return;
  const a = b.dataset.a;
  if(a === 'close'){ st.ov.remove(); adm = null; return; }
  if(a === 'demo') return window.openAdventDemo();
  if(a === 'add'){
    const box = b.closest('.adv-adm-add'), f = k => box.querySelector(`[data-n="${k}"]`).value.trim();
    const name = f('name').slice(0, 80);
    if(!name) return showToast('Вкажіть назву призу');
    const p = { name, note: f('note').slice(0, 80), tier: f('tier'), who: f('who'), left: 0 };
    if(f('qty')){
      const q = Math.round(Number(f('qty')));
      if(!(q >= 1 && q <= 10000)) return showToast('Кількість — від 1 до 10000 або порожньо (без ліміту)');
      p.qty = q; p.left = q;
    }
    if(!p.note) delete p.note;
    const id = 'p' + nowMs().toString(36) + Math.random().toString(36).slice(2, 6);
    try{ await set(ref(db, `advent_prizes/${id}`), p); showToast('Приз додано'); admLoad(); }
    catch(err){ showToast('Не вдалося додати: ' + (err.message || '')); }
    return;
  }
  if(a === 'del'){
    const id = b.closest('.adv-adm-row').dataset.id;
    if(!confirm(`Видалити приз «${st.prizes[id]?.name || ''}»? Уже розіграні не зміняться.`)) return;
    try{ await set(ref(db, `advent_prizes/${id}`), null); admLoad(); }
    catch(err){ showToast('Не вдалося видалити: ' + (err.message || '')); }
    return;
  }
  if(a === 'bn-csv'){
    const D = advDay(nowMs(), st.y);
    const rows = [['Дата', 'Сюрприз', 'Клас', 'Учень', 'Що отримує', 'Вручено']];
    for(const b of bonusList(st.cfg).filter(x => x.n <= Math.min(D, DOORS)))
      for(const c of bonusReport(st.students, st.opens, st.bonusGiven, b, st.y, st.bonusPicks))
        for(const r of c.rows) rows.push([`${b.n}.12.${st.y}`, b.name, clsLabel(c.cls), r.name, r.pick, r.given ? 'так' : 'ні']);
    const cell = v => { const t = String(v); return `"${(/^[=+\-@]/.test(t) ? "'" + t : t).replace(/"/g, '""')}"`; };
    const url = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `advent-${st.y}-syurpryzy.csv`;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return;
  }
  if(a === 'pg-csv'){
    const tiers = { ...DEFAULT_TIERS, ...(st.cfg.tiers || {}) }, D = advDay(nowMs(), st.y);
    const pg = progressRows(st.students, st.opens, D, tiers, nowMs() >= drawAtMs(st.y));
    const rows = [['Клас', 'Учень', 'Іграшок', 'Рівень зараз', 'Може дійти до']];
    for(const cls of Object.keys(pg).sort((x, y2) => parseInt(x.slice(6)) - parseInt(y2.slice(6))))
      for(const r of pg[cls]) if(r.count) rows.push([clsLabel(cls), r.name, r.count, TIER_SHORT[r.now], TIER_SHORT[r.best]]);
    const cell = v => { const t = String(v); return `"${(/^[=+\-@]/.test(t) ? "'" + t : t).replace(/"/g, '""')}"`; };
    const url = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `advent-${st.y}-progres.csv`;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return;
  }
  if(a === 'bn-add' || a === 'bn-fridays'){
    const used = new Set(bonusList(st.cfg).map(x => x.n));
    const D = advDay(nowMs(), st.y), free = d => d >= D && !used.has(d);
    const days = a === 'bn-fridays' ? fridaysOf(st.y).filter(free) : [fridaysOf(st.y).find(free) || Array.from({ length: DOORS }, (_, i) => i + 1).find(free)];
    const patch = {};
    days.filter(d => d && !used.has(d)).forEach(d => { patch[`advent_cfg/bonus/d${d}`] = { name: 'Сюрприз від школи' }; });
    if(!Object.keys(patch).length) return showToast('Вільних днів немає');
    try{ await update(ref(db), patch); cfgCache = null; showToast('Додано — впишіть назви сюрпризів'); admLoad(); }
    catch(err){ showToast('Не вдалося: ' + (err.message || '')); }
    return;
  }
  if(a === 'bn-del'){
    const n = Number(b.closest('.adv-bn-row').dataset.bn);
    const gone = n <= advDay(nowMs(), st.y);
    if(!confirm(`Прибрати сюрприз ${n} грудня?${gone ? '\n\nЦей день уже настав: діти, які відкрили віконце, більше не побачать сюрприз у себе.' : ''}`)) return;
    try{ await set(ref(db, `advent_cfg/bonus/d${n}`), null); cfgCache = null; admLoad(); }
    catch(err){ showToast('Не вдалося: ' + (err.message || '')); }
    return;
  }
  if(a === 'csv'){
    const rows = [['Клас', 'Учень', 'Іграшок', 'Рівень', 'Приз', 'Вручено']];
    for(const [cls, list] of Object.entries(st.awards))
      for(const [sid, w] of Object.entries(list || {})) if(w)
        rows.push([clsLabel(cls), (st.students[cls] && st.students[cls][sid]) || sid, w.count || '', TIER_SHORT[w.tier] || '', w.prize || '', w.given ? 'так' : 'ні']);
    // Клітинка з = + - @ на початку в Excel стала б формулою — гасимо апострофом
    const cell = v => { const t = String(v); return `"${(/^[=+\-@]/.test(t) ? "'" + t : t).replace(/"/g, '""')}"`; };
    const csv = '\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `advent-${st.y}.csv`;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return;
  }
  if(a === 'wipe'){
    const left = Object.values(st.awards).reduce((n, l) => n + Object.values(l || {}).filter(w => w && w.prize && !w.given).length, 0);
    if(!confirm(`Видалити всі дані адвенту ${st.y}: віконця й призи?${left ? ` Ще не вручено призів: ${left}.` : ''} Це не скасувати.`)) return;
    try{ await remove(ref(db, `advent/${st.y}`)); showToast('Дані адвенту видалено'); admLoad(); }
    catch(err){ showToast('Не вдалося: ' + (err.message || '')); }
    return;
  }
  if(a === 'draw'){
    b.disabled = true;
    try{
      const idToken = await window.authIdToken();
      const r = await fetch('/.netlify/functions/advent-draw-now', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }) });
      const d = await r.json().catch(() => ({}));
      if(!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      showToast(d.skip ? d.skip : `Розіграно: ${d.drawn || 0}`);
      admLoad();
    }catch(err){ b.disabled = false; showToast('Не вдалося: ' + (err.message || '')); }
  }
}

// ── Коли малювати картки ──
// Дашборд перемальовується сам, а картка адвенту від нього не залежить:
// оновлюємо після входу, при зміні дитини чи кабінету і коли людина
// повертається у вкладку (міг змінитися день).
function paintAll(){ paintFamilyCard().catch(() => {}); paintTeacherCard().catch(() => {}); }
window.paintAdvent = paintAll;
window.addEventListener('push:context', () => { cfgCache = null; setTimeout(paintAll, 300); });
// Майстер-роль перемикає класи в журналі — картка має йти за обраним класом
document.addEventListener('change', e => { if(e.target && e.target.id === 't-class-selector') paintTeacherCard().catch(() => {}); });
document.addEventListener('visibilitychange', () => { if(!document.hidden) paintAll(); });
// Вхід буває будь-коли (людина довго стоїть на екрані входу), тож не
// чекаємо обмежений час, а дешево звіряємо «хто зараз» раз на 3 секунди.
let who = '';
function watchUser(){
  const u = currentUserData;
  // День (за Варшавою, у грудні UTC+1) — у ключі: після опівночі картка «Віконце №N» оновиться сама
  const key = u ? `${u.email || ''}|${u.role || ''}|${u.class || ''}|${u.studentName || ''}|${Math.floor((nowMs() + 3600000) / DAY)}` : '';
  if(key !== who){ who = key; if(key) paintAll(); }
}
setInterval(watchUser, 3000);
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchUser); else watchUser();

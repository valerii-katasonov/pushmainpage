// ═══════════════════════════════════════════════════════════════
// teacher.js — everything specific to teacher-screen: journal
// filling (topic + homework), behavior grades, textbooks, the
// legacy curriculum topic checklist, teacher-side retake request
// review, class/attendance management, teacher dashboard counters,
// exams calendar, and reactions/weekly-wrapped.
// ═══════════════════════════════════════════════════════════════
import { ref, set, get, child, push, remove, update, onValue } from "https://www.gstatic.com/firebasejs/10.8.1/firebase-database.js";
import { renderNewsFeed } from './news.js';
import { db, auth, attendanceAuthor, canClearDayAbsence, clearDayAbsence, CLOUDINARY_URL, UPLOAD_PRESET, uploadToCloudinary, HW_FILE_EXT, HW_FILE_MAX_MB, fileExt, isImageUrl, isAudioUrl, cldImage, safeHttpUrl, getActiveClass, currentUserData, showToast, displayGrade, validDailyGrade, getClassNum, LEVEL_MAX_CLASS, LEVEL_LETTERS, renderHwItem, renderHwList, dayKeys, formatAttendanceSlotLabel, allLateApplies, firstLessonKey, STICKER_GOAL, stickerGoal, ribbonState, ribbonsHtml, escJs, escHtml, safeUrl, normalizeChildren, notifyEvent, logAction, renderBirthdays, teacherAccessMatrix, getUsersSnap, getStudentDir, stuName, gradeWritePaths, journalBaseDate, journalSlot, localDateString, isMasterTeacher, gradeTypesCache, subjKey, emailKey, subjectsForClassWeek, COMMENT_REACTS, commentReactLabel } from './common.js';
import { sameSubj } from './access.js';
import { pickedDate, setPickedDate, mountDatePicks, onDatePick } from './date-pick.js';
import { populateTopicSelector, availableTopicsCache, planKey, loadAliases, isDoubleLesson, doubleLessonNumbers } from './curriculum.js';

let currentHwImages=[];
let hwLoadGeneration=0;
const HW_AUDIO_EXT=new Set(['mp3','m4a','wav','ogg','oga','aac','flac','webm','opus']);
const hwAudioPreviewUrls=new Map();
function clearHwAudioPreview(id){
  for(const url of (hwAudioPreviewUrls.get(id)||[])){
    try{URL.revokeObjectURL(url);}catch(e){}
  }
  hwAudioPreviewUrls.delete(id);
  const box=document.getElementById(id);if(box)box.innerHTML='';
}
function clearAllHwAudioPreviews(){
  for(const id of [...hwAudioPreviewUrls.keys()])clearHwAudioPreview(id);
}
function showHwAudioPreview(input,id){
  clearHwAudioPreview(id);
  const box=document.getElementById(id);
  const files=Array.from(input?.files||[]).filter(f=>HW_AUDIO_EXT.has(fileExt(f.name)));
  if(!box||!files.length||typeof globalThis.URL?.createObjectURL!=='function')return;
  const urls=files.map(file=>({file,url:URL.createObjectURL(file)}));
  hwAudioPreviewUrls.set(id,urls.map(x=>x.url));
  box.innerHTML=urls.map(({file,url})=>`<div class="hw-audio"><span>🎧 ${escHtml(file.name)}</span>`
    + `<audio controls preload="metadata" src="${escHtml(url)}"></audio></div>`).join('');
}
function hwAttachmentName(url){
  const raw=String(url||'').split('/').pop().split(/[?#]/)[0]||'файл';
  try{return decodeURIComponent(raw);}catch(e){return raw;}
}
function hwSavedAttachmentsHtml(urls,removeFn,id){
  return (urls||[]).map((url,index)=>{
    const su=safeHttpUrl(url);if(!su)return '';
    const name=hwAttachmentName(su);
    let view='';
    if(isAudioUrl(su))view=`<div class="hw-audio"><span>🎧 ${escHtml(name)}</span><audio controls preload="metadata" src="${escHtml(su)}"></audio></div>`;
    else if(isImageUrl(su))view=`<a class="hw-saved-photo" href="${escHtml(cldImage(su))}" target="_blank" rel="noopener noreferrer"><img src="${escHtml(cldImage(su,'c_fill,w_140,h_140'))}" alt="${escHtml(name)}"></a><span class="hw-saved-name">📷 ${escHtml(name)}</span>`;
    else view=`<a class="hw-doc" href="${escHtml(su)}" target="_blank" rel="noopener noreferrer"><span>📎 ${escHtml(name)}</span></a>`;
    const call=id===undefined?`${removeFn}(${index})`:`${removeFn}('${escJs(id)}',${index})`;
    return `<div class="hw-saved-item"><div class="hw-saved-main">${view}</div><button type="button" class="hw-saved-remove" onclick="${call}" aria-label="Прибрати ${escHtml(name)}">✕</button></div>`;
  }).join('');
}
function renderMainHwAttachments(note){
  const box=document.getElementById('existing-image-info');if(!box)return;
  const rows=hwSavedAttachmentsHtml(currentHwImages,'removeHomeworkAttachment');
  box.innerHTML=(note?`<div class="hw-saved-note">${escHtml(note)}</div>`:'')+rows;
  box.style.display=(rows||note)?'block':'none';
}
window.removeHomeworkAttachment=function(index){
  if(index<0||index>=currentHwImages.length)return;
  currentHwImages.splice(index,1);
  renderMainHwAttachments('Вкладення прибрано зі списку. Натисніть «Зберегти ДЗ».');
};
// teacherAttendanceListener is reassigned only here and read/invoked from
// common.js's logoutUser — plain export/import.
export let teacherAttendanceListener=null;
window.myDetailedReactions=[];

// ══════════ TEACHER: TOPIC & HW ══════════

// ═══════════════════════════════════════════════════════════════
//  ПРЕДМЕТ ПИТАЄМО В САМІЙ ДІЇ
//
// Раніше «Швидкий журнал», «Без оцінок» і копіювання ДЗ мовчки брали
// предмет із селектора на вкладці «Журнал». Учитель натискав кнопку на
// «Сьогодні» — і дія спиралася на контрол, якого в цю мить не видно.
// Зміна предмета в журналі непомітно міняла поведінку кнопок на іншій
// вкладці, і зрозуміти це з екрана було неможливо.
//
// Тепер кожне вікно має власний список предметів. Джерело те саме —
// #t-subject, тобто перелік, дозволений цьому вчителю в цьому класі,
// — але вибір видно поруч із кнопкою, якою людина зараз користується.
// ═══════════════════════════════════════════════════════════════
export async function fillActionSubject(selectId, preselect){
  const sel = document.getElementById(selectId);
  if(!sel) return '';
  const cls = getActiveClass();

  // ЗВІДКИ БЕРЕМО ПРЕДМЕТИ — за спаданням надійності:
  //
  // 1. Каталог предметів класу на навчальний рік. Це перелік того, що
  //    клас узагалі вивчає. Він не залежить ні від дати, ні від того,
  //    чи потрапив предмет у розклад.
  // 2. Розклад за весь тиждень — якщо каталог ще не заповнено.
  // 3. Список журналу — останній запасний варіант.
  //
  // Спершу тут стояв селектор журналу, який будується з уроків ОБРАНОГО
  // ДНЯ. Через це в суботу список був порожній, а в будній день залежав
  // від дати вгорі — хоча ці дії про предмет у класі, а не про розклад дня.
  let opts = [];
  if(typeof window.catalogNames === 'function'){
    try{ opts = await window.catalogNames(cls); }catch(e){ opts = []; }
    opts = opts.filter(x => window.isSubjectAllowed(cls, x));
  }
  if(!opts.length && typeof window.subjectsForClassWeek === 'function')
    opts = window.subjectsForClassWeek(cls);
  if(!opts.length){
    const src = document.getElementById('t-subject');
    opts = src ? Array.from(src.options).map(o => o.value).filter(Boolean) : [];
  }
  if(!opts.length){
    sel.innerHTML = '<option value="">— предметів класу не задано —</option>';
    return '';
  }
  const want = opts.includes(preselect) ? preselect : opts[0];
  sel.innerHTML = opts.map(o =>
    `<option value="${escHtml(o)}"${o === want ? ' selected' : ''}>${escHtml(o)}</option>`).join('');
  return want;
}

// Предмет для дії: беремо з її власного списку, а якщо його ще не
// наповнено — з журналу. Другий випадок буває лише в першу мить відкриття.
export function actionSubject(selectId){
  const sel = document.getElementById(selectId);
  if(sel && sel.value) return sel.value;
  const src = document.getElementById('t-subject');
  return src ? src.value : '';
}


// Список предметів для коментаря — з каталогу класу, як і в інших діях.
//
// ЧОМУ ОКРЕМО. Раніше це поле наповнювалося разом із журнальним, тобто
// з уроків ОБРАНОГО ДНЯ. У суботу чи в день без уроків воно лишалося
// порожнім і без підпису: друге поле незрозуміло навпроти імені учня,
// у яке нічого не можна обрати.
window.fillCommentSubjects = async function(){
  const sel = document.getElementById('t-subject-for-comment');
  if(!sel) return;
  const keep = sel.value;
  await fillActionSubject('t-subject-for-comment', keep);
  // Коментар буває не про урок: продовжений день, перерва. Ці пункти є
  // завжди — навіть у вихователя ГПД, у якого предметів у класі немає.
  // Батьки бачать коментар під цією назвою, як під назвою предмета.
  const extra = COMMENT_EXTRA.filter(x => !Array.from(sel.options).some(o => o.value === x));
  if(extra.length){
    sel.insertAdjacentHTML('beforeend', `<optgroup label="Поза уроком">${extra.map(x => `<option value="${escHtml(x)}">${escHtml(x)}</option>`).join('')}</optgroup>`);
    if(COMMENT_EXTRA.includes(keep)) sel.value = keep;
  }
};
export const COMMENT_EXTRA = ['Група продовженого дня', 'Перерва'];


// Поля вкладки «Клас» (коментар, наліпка) наповнюються звідси, а не з
// функцій вкладки «Урок». Вони належать іншому екрану, і чіпати їх звідти
// означало б знову зробити те, від чого ми щойно пішли: зміна на одному
// екрані мовчки міняє стан іншого. Викликається зі зміни класу — тобто з
// глобального селектора, спільного для всіх вкладок.
window.refreshClassTabPickers = async function(){
  if(document.getElementById('t-subject-for-comment')) await fillCommentSubjects();
  if(document.getElementById('t-sticker-subject'))
    await fillActionSubject('t-sticker-subject', actionSubject('t-sticker-subject'));
  const sticker=document.getElementById('t-sticker-subject');
  if(sticker&&!Array.from(sticker.options).some(o=>o.value==='Інше'))sticker.insertAdjacentHTML('beforeend','<option value="Інше">Інше — вказати причину</option>');
  if(sticker)window.toggleStickerOther();
};

window.handleSubjectChange=function(){
  loadCurrentTopicAndHW();
  const subj=document.getElementById('t-subject').value;
  // Поле коментаря живе на вкладці «Клас» і має власний список — звідси
  // його не чіпаємо взагалі. Інакше вибір на одному екрані мовчки міняв
  // би стан іншого, якого в цю мить не видно.
  loadTextbooksForTeacher();loadCurriculumTopics();
  populateTopicSelector(); /* CURRICULUM v3 */
  // Список підручників для ДЗ наповнювався ЛИШЕ при розгортанні блока
  // (ontoggle). Якщо вчитель відкрив його до вибору предмета або змінив
  // предмет після — там лишалося «спочатку оберіть предмет» назавжди.
  if(document.getElementById('hw-textbook')) fillHwTextbooks();
};
export function loadCurrentTopicAndHW(){
  const gen=++hwLoadGeneration;
  mountDatePicks();   // смужка дня на вкладці «Урок»
  loadTextbooksForTeacher();
  const date=lessonDate();const subject=document.getElementById('t-subject').value;const cls=getActiveClass();
  // Підручники прив'язані до пари «клас + предмет», тож після зміни класу
  // список теж застаріває
  if(document.getElementById('hw-textbook')) fillHwTextbooks();
  if(document.getElementById('t-subject-for-comment')) fillCommentSubjects();
  if(!subject)return;
  // ТЕМУ ТЕЖ ПЕРЕЧИТУЄМО. Раніше на зміну дати оновлювалося все, крім теми:
  // її підвантажував лише обробник зміни ПРЕДМЕТА. Через це, перейшовши на
  // інший день, учитель бачив тему попереднього дня — або порожнє поле там,
  // де тема насправді збережена. Звідси й питання «де подивитися, чи вона
  // збереглася».
  populateTopicSelector();
  if(document.getElementById('t-hw'))document.getElementById('t-hw').value='';
  if(document.getElementById('existing-image-info'))document.getElementById('existing-image-info').style.display='none';
  clearHwAudioPreview('hw-audio-preview');
  currentHwImages=[];
  // Поля контексту теж СКИДАЄМО. Вони не скидалися ніколи, тож перейшовши
  // з математики на читання, учитель ніс із собою сторінки з математики —
  // і вони мовчки потрапляли в чуже завдання.
  const pagesEl=document.getElementById('hw-pages');
  const bookCustomEl=document.getElementById('hw-textbook-custom');
  if(pagesEl)pagesEl.value='';
  if(bookCustomEl)bookCustomEl.value='';
  window.setHwTrainers?.('main',[]);
  /* Topic loading is now handled by populateTopicSelector() → loadSavedTopicForLesson() */
  get(ref(db,`homeworks/${cls}/${date}/${subject}`)).then(snap=>{
    if(gen!==hwLoadGeneration||getActiveClass()!==cls||lessonDate()!==date||document.getElementById('t-subject')?.value!==subject)return;
    if(!snap.exists())return;
    const val=snap.val();
    const hwEl=document.getElementById('t-hw');
    if(typeof val==='string'){ if(hwEl)hwEl.value=val; return; }
    if(hwEl)hwEl.value=val.text||'';
    // Повертаємо у форму те, з чого завдання складали: інакше наступне
    // збереження зібрало б текст із порожніх полів і затерло сторінки.
    if(pagesEl&&val.pages)pagesEl.value=val.pages;
    window.setHwTrainers?.('main',val.trainers||[]);
    if(val.book&&val.book.title){
      const sel=document.getElementById('hw-textbook');
      // Випадайка заповнюється окремо й асинхронно, тож обираємо збережений
      // підручник тоді, коли варіанти вже на місці.
      const pick=()=>{ if(!sel)return false;
        const o=[...sel.options].find(x=>x.value===val.book.title);
        if(o){sel.value=val.book.title;return true;} return false; };
      if(!pick())setTimeout(pick,400);
    }
    if(val.images&&Array.isArray(val.images))currentHwImages=val.images;
    else if(val.image)currentHwImages=[val.image];
    renderMainHwAttachments();
    loadLessonSubmissions(cls, date, subject);
  }).catch(e=>{
    if(gen!==hwLoadGeneration)return;
    renderMainHwAttachments('Не вдалося завантажити вкладення: '+e.message);
  });
}
window.loadCurrentTopicAndHW=loadCurrentTopicAndHW;

async function loadLessonSubmissions(cls, date, subject){
  const wrapper = document.getElementById('t-hw-submissions-wrapper');
  const listEl = document.getElementById('t-hw-submissions-list');
  if(!wrapper || !listEl) return;
  wrapper.style.display = 'none';
  listEl.innerHTML = '';
  if(!cls || !date || !subject) return;

  try {
    const snap = await get(child(ref(db), `homework_submissions/${cls}/${date}/${subjKey(subject)}`));
    if(!snap.exists()){
      wrapper.style.display = 'none';
      return;
    }
    const val = snap.val() || {};
    const students = Object.values(val);
    if(students.length === 0){
      wrapper.style.display = 'none';
      return;
    }

    students.sort((a,b) => (a.studentName||'').localeCompare(b.studentName||'', 'uk'));

    listEl.innerHTML = students.map(s => {
      const photos = (s.images || []).map(url => `
        <a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;border:1px solid var(--line);border-radius:6px;overflow:hidden;width:60px;height:60px;background:#000;">
          <img src="${escHtml(cldImage(url, 'c_fill,w_120,h_120'))}" style="width:100%;height:100%;object-fit:cover;" alt="Робота">
        </a>
      `).join('');
      const timeStr = s.ts ? new Date(s.ts).toLocaleTimeString('uk-UA', {hour:'2-digit', minute:'2-digit'}) : '';
      return `
        <details class="hw-sub-student" style="margin-bottom:8px;background:var(--surface);border:1px solid var(--line-soft);border-radius:8px;padding:8px;">
          <summary style="font-weight:700;cursor:pointer;display:flex;justify-content:space-between;align-items:center;">
            <span>👤 ${escHtml(s.studentName || 'Учень')} (${(s.images||[]).length} фото)</span>
            <small style="color:var(--ink-3);font-weight:normal;">⏰ ${timeStr}</small>
          </summary>
          <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">
            ${photos || '<i style="color:var(--ink-3);">Немає фото</i>'}
          </div>
        </details>
      `;
    }).join('');

    wrapper.style.display = 'block';
  } catch(e) {
    console.warn('loadLessonSubmissions:', e.message);
  }
}
window.loadLessonSubmissions = loadLessonSubmissions;

async function loadDailyHomeworkSubmissions(cls, date){
  const wrapper = document.getElementById('t-daily-submissions-wrapper');
  const listEl = document.getElementById('t-daily-submissions-list');
  if(!wrapper || !listEl) return;
  wrapper.style.display = 'none';
  listEl.innerHTML = '';
  // Лічильник для «Потребує уваги» (teacher-attention.js): спершу нуль,
  // нижче — скільки здали насправді
  const subsCounter = document.getElementById('t-subs-counter');
  if(subsCounter) subsCounter.textContent = '0';
  if(!cls || !date) return;

  try {
    const snap = await get(child(ref(db), `homework_submissions/${cls}/${date}`));
    if(!snap.exists()){
      wrapper.style.display = 'none';
      return;
    }
    const val = snap.val() || {};
    const subjs = Object.keys(val);
    if(subjs.length === 0){
      wrapper.style.display = 'none';
      return;
    }

    let totalSubmissions = 0;
    const itemsHtml = subjs.sort((a,b)=>a.localeCompare(b,'uk')).map(sk => {
      const studentsMap = val[sk] || {};
      const students = Object.values(studentsMap);
      if(students.length === 0) return '';
      totalSubmissions += students.length;
      students.sort((a,b) => (a.studentName||'').localeCompare(b.studentName||'', 'uk'));

      const studentsHtml = students.map(s => {
        const photos = (s.images || []).map(url => `
          <a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;border:1px solid var(--line);border-radius:6px;overflow:hidden;width:55px;height:55px;background:#000;">
            <img src="${escHtml(cldImage(url, 'c_fill,w_110,h_110'))}" style="width:100%;height:100%;object-fit:cover;" alt="Робота">
          </a>
        `).join('');
        const timeStr = s.ts ? new Date(s.ts).toLocaleTimeString('uk-UA', {hour:'2-digit', minute:'2-digit'}) : '';
        return `
          <details class="hw-sub-student" style="margin-bottom:6px;background:var(--surface);border:1px solid var(--line-soft);border-radius:6px;padding:6px;">
            <summary style="font-weight:600;cursor:pointer;display:flex;justify-content:space-between;align-items:center;">
              <span style="font-size:0.85rem;">👤 ${escHtml(s.studentName || 'Учень')} (${(s.images||[]).length} фото)</span>
              <small style="color:var(--ink-3);font-weight:normal;">⏰ ${timeStr}</small>
            </summary>
            <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">
              ${photos || '<i style="color:var(--ink-3);font-size:0.8rem;">Немає фото</i>'}
            </div>
          </details>
        `;
      }).join('');

      return `
        <details class="hw-sub-subj" style="margin-bottom:8px;background:var(--surface);border:1px solid var(--line-soft);border-radius:8px;padding:8px;">
          <summary style="font-weight:700;cursor:pointer;color:var(--brand-deep);font-size:0.9rem;">
            📘 ${escHtml(sk)} (${students.length} ${students.length === 1 ? 'учень здав' : 'учнів здали'})
          </summary>
          <div style="margin-top:8px;">
            ${studentsHtml}
          </div>
        </details>
      `;
    }).join('');

    if(subsCounter) subsCounter.textContent = String(totalSubmissions);
    if(totalSubmissions > 0){
      listEl.innerHTML = itemsHtml;
      wrapper.style.display = 'block';
    } else {
      wrapper.style.display = 'none';
    }
  } catch(e) {
    console.warn('loadDailyHomeworkSubmissions:', e.message);
  }
}
window.loadDailyHomeworkSubmissions = loadDailyHomeworkSubmissions;
// Phase 6: up to 2 topics per lesson. lesson_topics/{cls}/{sk}/{date} is now
// {topics:[{topicId|customText}, {topicId|customText}?]} (slot 2 optional).
// hoursUsed inc/dec now compares prev vs new PER ARRAY POSITION (slot 1 vs
// slot 1, slot 2 vs slot 2) instead of the old single prevTopicId/newTopicId pair.
// ══════════ AI: ЧЕРНЕТКА ДОМАШНЬОГО ЗАВДАННЯ ══════════
// Викликає нашу серверну функцію (netlify/functions/ai-assist.js), а не
// Gemini напряму: ключ до AI не має потрапляти в браузер.
// У запит іде ЛИШЕ предмет, тема і номер класу — жодних даних про учнів.
function readTopicSlotText(n){
  // Тема береться так само, як у saveLessonTopic: спершу обрана з плану,
  // інакше — введена вручну.
  const idEl=document.getElementById(`t-topic-value-${n}`);
  const selectedId=idEl?idEl.value:'__custom__';
  const edited=document.getElementById(`t-topic-${n}`);
  if(edited?.dataset.editing==='true')return edited.value.trim();
  if(selectedId&&selectedId!=='__custom__'){
    const t=availableTopicsCache[selectedId];
    if(t&&t.title)return t.title;
  }
  return edited?edited.value.trim():'';
}
function readCurrentTopicText(){
  // Спарений урок: ДЗ одне на обидва уроки, тож ШІ має знати обидві теми
  // (однакові — одну). Для звичайного уроку — лише перша, як і було.
  const t1=readTopicSlotText(1);
  if(!isDoubleLesson())return t1;
  const t2=readTopicSlotText(2);
  return [...new Set([t1,t2].filter(Boolean))].join('; ');
}
// Спільний виклик серверної AI-функції. Усі AI-можливості ходять в один
// endpoint із різним task — див. netlify/functions/ai-assist.js
async function callAI(task,payload){
  const r=await fetch('/.netlify/functions/ai-assist',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({task,...payload,idToken:await window.authIdToken()})
  });
  const data=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(data.error||`Помилка ${r.status}`);
  return data;
}
// Показ статусу під кнопкою (використовують обидві AI-кнопки)
function aiMsg(id,text,isErr){
  const el=document.getElementById(id);
  if(!el)return;
  el.textContent=text;el.className='ai-hw-msg'+(isErr?' err':'');
  el.style.display=text?'block':'none';
}
// Список підручників для цього предмета вже ведеться в порталі —
// підставляємо його, щоб учитель не набирав назву вручну щоразу.
window.fillHwTextbooks=async function(){
  const sel=document.getElementById('hw-textbook');
  const subj=document.getElementById('t-subject')?.value;
  if(!sel)return;
  if(!subj){sel.innerHTML='<option value="">— спочатку оберіть предмет —</option>';return;}
  const snap=await get(ref(db,`textbooks/${getActiveClass()}/${subjKey(subj)}`));
  let html='<option value="">— не вказувати —</option>';
  let n=0;
  if(snap.exists()){
    const d=snap.val();
    // value лишається назвою — на неї спирається підказка для ШІ. Посилання
    // веземо поруч, у data-url: без нього підручник у ДЗ у батьків був просто
    // текстом, і відкрити його з завдання було неможливо.
    for(const k in d){
      const t=d[k].title||d[k].url;
      html+=`<option value="${escHtml(t)}" data-url="${escHtml(d[k].url||'')}">${escHtml(t)}</option>`;
      n++;
    }
  }
  if(!n) html='<option value="">— для цього предмета підручників ще не додано —</option>';
  sel.innerHTML=html;
};
window.generateHomeworkAI=async function(){
  const subject=document.getElementById('t-subject').value;
  const topic=readCurrentTopicText();
  const classNum=parseInt(String(getActiveClass()||'').replace('class_',''),10);
  const btn=document.getElementById('btn-ai-hw');
  const area=document.getElementById('t-hw');
  // Контекст необов'язковий: якщо поля порожні — працює як раніше
  const textbook=(document.getElementById('hw-textbook-custom')?.value.trim())
                 ||(document.getElementById('hw-textbook')?.value||'');
  const pages=document.getElementById('hw-pages')?.value.trim()||'';
  const material=document.getElementById('hw-material')?.value.trim()||'';
  if(!subject)return aiMsg('ai-hw-msg','Спочатку оберіть предмет.',true);
  if(!topic)return aiMsg('ai-hw-msg','Спочатку вкажіть тему уроку — з плану або вручну.',true);
  if(area.value.trim()&&!confirm('Поле ДЗ не порожнє. Замінити його згенерованою чернеткою?'))return;
  btn.disabled=true;const label=btn.textContent;btn.textContent='⏳ Генерую...';
  aiMsg('ai-hw-msg','');
  try{
    const data=await callAI('homework',{subject,topic,classNum,textbook,pages,material});
    area.value=data.text||'';
    area.rows=Math.min(12,Math.max(3,String(data.text||'').split('\n').length+1));
    aiMsg('ai-hw-msg',data.truncated
      ?'⚠️ Текст обірвався на середині (модель уперлася в ліміт). Допишіть вручну або згенеруйте ще раз.'
      :'✨ Чернетку створено. Перевірте, за потреби відредагуйте — і збережіть.',!!data.truncated);
  }catch(e){aiMsg('ai-hw-msg','Не вдалося згенерувати: '+e.message,true);}
  finally{btn.disabled=false;btn.textContent=label;}
};
// ══════════════════════════════════════════════════════════════════
//  ШВИДКИЙ ЖУРНАЛ НА УРОЦІ
// ══════════════════════════════════════════════════════════════════
// Повний журнал зручний за комп'ютером, але на уроці вчитель стоїть із
// телефоном. Тут один екран: увесь клас списком, у кожного — присутність
// і поле оцінки. Зберігається все разом, одним натисканням.
// ⚡ Швидкий журнал має два режими: «Урок» (тут) і «Робота» (group-grades.js).
// Відкривається завжди в «Уроці» — це те, що потрібно на уроці; «Робота» —
// один дотик у перемикачі. subjHint — предмет із другого режиму.
window.openQuickJournal=async function(subjHint, opts){
  const cls=getActiveClass();
  // Свіже відкриття — на сьогодні. Перемикання предмета, дати чи режиму
  // «Робота → Урок» день не скидає.
  const qjm=document.getElementById('quick-journal-modal');
  if(!(opts&&opts.keepDate) && !(qjm&&qjm.style.display==='flex')) setPickedDate('qj','',{silent:true});
  mountDatePicks(qjm||undefined);
  const subj=await fillActionSubject('qj-subject', (typeof subjHint==='string'&&subjHint)||actionSubject('qj-subject'));
  const date=pickedDate('qj');
  qjShown=date;
  if(!subj)return showToast('⚠️ Предметів класу не задано. Директор заповнює їх у «📗 Предмети класу й учителі»');
  const box=document.getElementById('qj-body');
  box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
  document.getElementById('quick-journal-modal').style.display='flex';
  try{
    const ym=date.slice(0,7);
    // Картки учнів (і алергії в них) тут не читаємо: у швидкому журналі
    // позначка ⚠️ лише заважала, а медичні дані потрібні класному
    // керівнику, не кожному предметнику (див. «🗂 Картки учнів»).
    const [stSnap,gSnap,tSnap,aSnap,scaleSnap]=await Promise.all([
      get(child(ref(db),`students_list/${cls}`)),
      get(child(ref(db),`grades/${cls}/${ym}/${subj}/${date}`)),
      get(child(ref(db),`grade_types/${cls}/${ym}/${subj}/${date}`)),
      get(child(ref(db),`attendance/${cls}/${date}`)),
      get(child(ref(db),`grade_scales/${cls}/${subj}`))
    ]);
    const junior=getClassNum(cls)<=LEVEL_MAX_CLASS;
    const numericScale=!junior&&scaleSnap.exists();
    const scaleMax=numericScale?Number(scaleSnap.val().max||scaleSnap.val()):6;
    box.dataset.scale=Number.isInteger(scaleMax)?scaleMax:6;
    box.dataset.numericScale=numericScale?'1':'';
    box.dataset.junior=junior?'1':'0';
    box.dataset.modifiers=box.dataset.scale==='6'&&!junior?'1':'0';
    // [{sid, nm}] — дані ключуються ідентифікатором, людині показуємо імʼя
    const students=stSnap.exists()
      ?Object.entries(stSnap.val()).map(([sid,nm])=>({sid,nm:String(nm)}))
        .sort((a,b)=>a.nm.localeCompare(b.nm,'uk')):[];
    if(students.length===0){box.innerHTML='<p class="empty-msg">У класі немає учнів.</p>';return;}
    const g=gSnap.exists()?gSnap.val():{}, t=tSnap.exists()?tSnap.val():{}, a=aSnap.exists()?aSnap.val():{};
    const slotKey=document.getElementById('t-mark-absent-lesson')?.value||'all';
    const qjFirstKey=(()=>{const [yy,mm,dd]=String(date).split('-').map(Number);return firstLessonKey((window.schedule||{})[dayKeys[new Date(yy,mm-1,dd).getDay()]]);})();
    box.innerHTML=students.map((s,i)=>{
      // СТАТУС — САМЕ ЦЬОГО УРОКУ, А НЕ БУДЬ-ЯКОГО ЗА ДЕНЬ.
      //
      // Тут стояв перебір усіх слотів із break на першому знайденому. Через
      // це на ДРУГОМУ однаковому уроці поспіль (дві фізкультури підряд)
      // учителька відкривала журнал і бачила «Н», поставлену на першому. Вона
      // вважала, що вже відмітила, нічого не тиснула — і запис про другий
      // урок не зʼявлявся. У системі дитина пропустила один урок із двох.
      //
      // Відмітку на ВЕСЬ день показуємо теж: заявка родини «дитини не буде»
      // стосується і цього уроку. А от чужий урок — окремо, підписом нижче.
      // І за ідентифікатором, і за імʼям: повідомлення про запізнення пише
      // родина, а її записи донедавна лягали під імʼям. Та сама причина, через
      // яку кухня не бачила обраний гарнір.
      const slots=a[s.sid]||a[s.nm]||{};
      // Запізнення «зранку» — лише першому уроку дня (allLateApplies у common.js)
      const dayAll=slotKey!=='all'&&slots.all&&allLateApplies(slots.all,slotKey,qjFirstKey)?slots.all:null;
      const here=slots[slotKey]||dayAll;
      let status=here?.status||'';
      // Підпис «відмічено на іншому уроці» — щоб порожня строчка не читалася
      // як «учитель ще не дивився».
      const elsewhere=Object.entries(slots)
        .filter(([sk,r])=>r?.status&&sk!==slotKey&&sk!=='all')
        .map(([sk])=>formatAttendanceSlotLabel(sk));
      const current=String(g[s.sid]||'');
      const selected=junior?displayGrade(current,cls,false):current;
      const legacy=junior&&current&&!LEVEL_LETTERS.includes(selected);
      const gradeControl=junior
        ? `<select class="qj-g" aria-label="Рівень ${escHtml(s.nm)}" data-orig="${escHtml(selected)}">
             <option value="">—</option>
             ${legacy?`<option value="${escHtml(current)}" selected>${escHtml(current)}</option>`:''}
             ${LEVEL_LETTERS.map(level=>`<option value="${level}" ${selected===level?'selected':''}>${level}</option>`).join('')}
           </select>`
        : `<input type="text" class="qj-g" maxlength="${String(box.dataset.scale).length+(box.dataset.modifiers==='1'?1:0)}" value="${escHtml(current)}"
             data-orig="${escHtml(current)}" placeholder="${box.dataset.modifiers==='1'?'1–6 ±':`1–${box.dataset.scale}`}">`;
      return `<div class="qj-row" data-sid="${escHtml(s.sid)}" data-name="${escHtml(s.nm)}">
        <div class="qj-n">${i+1}</div>
        <div class="qj-name">${escHtml(s.nm)}${
          elsewhere.length?`<span class="qj-elsewhere" data-tip="Відмічено на іншому уроці">· ${escHtml(elsewhere.join(', '))}</span>`:''}</div>
        <div class="qj-att">
          <button type="button" class="qj-b ok${status===''?' on':''}" aria-label="Присутній: ${escHtml(s.nm)}" onclick="qjSet(this,'')">✓</button>
          <button type="button" class="qj-b lt${status==='late'?' on':''}" aria-label="Запізнився: ${escHtml(s.nm)}" onclick="qjSet(this,'late')">З</button>
          <button type="button" class="qj-b ab${status==='absent'?' on':''}" aria-label="Відсутній: ${escHtml(s.nm)}" onclick="qjSet(this,'absent')">Н</button>
        </div>
        ${gradeControl}
      </div>`;
    }).join('');
    // Тип оцінки — один на весь урок, як зазвичай і буває
    const ts=document.getElementById('qj-type');
    // Тематична (ТО) — не з довідника коефіцієнтів, тож додаємо її окремо:
    // швидким журналом ставлять і тематичні на весь клас.
    const codes=[...(Object.keys(gradeTypesCache).length?Object.keys(gradeTypesCache):['П','У','ДЗ','СР','К']).filter(c=>c!=='ТО'),'ТО'];
    ts.innerHTML=codes.map(c=>`<option value="${escHtml(c)}">${escHtml(c==='ТО'?'📘 Тематична (ТО)':(gradeTypesCache[c]&&gradeTypesCache[c].label)||c)}</option>`).join('');
    const firstType=Object.values(t)[0];
    if(firstType&&codes.includes(firstType))ts.value=firstType;
    box.dataset.slot=slotKey;
  }catch(e){box.innerHTML=`<p style="color:red;font-size:.8rem;">Помилка: ${escHtml(e.message)}</p>`;}
};
window.qjSet=function(btn,val){
  const row=btn.closest('.qj-row');
  row.querySelectorAll('.qj-b').forEach(b=>b.classList.remove('on'));
  btn.classList.add('on');
  row.dataset.status=val;
};
window.closeQuickJournal=function(){document.getElementById('quick-journal-modal').style.display='none';};
// Чи є у вікні незбережене: змінена оцінка або позначена присутність
export function quickJournalDirty(root=document){
  if([...root.querySelectorAll('#qj-body .qj-row')].some(r=>r.dataset.status!==undefined
     ||String(r.querySelector('.qj-g')?.value||'').trim()!==String(r.querySelector('.qj-g')?.dataset.orig||'').trim())) return true;
  return [...root.querySelectorAll('#gg-body .gg-row')].some(r=>{
    const v=String(r.querySelector('.gg-g')?.value||'').trim();
    return v!==String(r.dataset.orig||'').trim();
  });
}
// Перемикач «Урок · Робота» в обох вікнах швидкого журналу
// Вкладка «Урок» — свій день (сфера 'lesson'): предмети цього дня, тема, ДЗ.
onDatePick('lesson', () => {
  if(window.updateSubjectList) window.updateSubjectList();
  loadCurrentTopicAndHW();
});
// «ДЗ на день» у Журналі — свій день (сфера 'hwday'). Незбережене — з питанням.
let hwDayShown='';
onDatePick('hwday', v => {
  if(Object.values(hwDayState).some(x=>x&&x.dirty)
     && !confirm('Є незбережені зміни в ДЗ — вони пропадуть. Перейти на інший день?')){
    setPickedDate('hwday', hwDayShown, {silent:true}); return;
  }
  renderTeacherHwDay();
});
// Учитель гортає день у швидкому журналі — перечитуємо журнал на нього.
// Незбережене не губимо мовчки: питаємо, а на «ні» повертаємо попередній день.
let qjShown='';
onDatePick('qj', () => {
  const m=document.getElementById('quick-journal-modal');
  if(!(m&&m.style.display==='flex')) return;
  if(quickJournalDirty()&&!confirm('Є незбережені оцінки чи відмітки — вони пропадуть. Перейти на інший день?')){
    setPickedDate('qj', qjShown, {silent:true}); return;
  }
  window.openQuickJournal(actionSubject('qj-subject'), {keepDate:true});
});
window.qjSwitch=function(mode){
  const qj=document.getElementById('quick-journal-modal');
  const inWork=!!(window.isGroupGradesOpen&&window.isGroupGradesOpen());
  if((mode==='work')===inWork) return;
  if(quickJournalDirty()&&!confirm('Є незбережені оцінки чи відмітки — вони пропадуть. Перейти?')) return;
  if(mode==='work'){
    const subj=actionSubject('qj-subject');
    if(qj) qj.style.display='none';
    if(window.openGroupGrades) window.openGroupGrades(subj);
  }else{
    const subj=actionSubject('gg-subject');
    // День із «Роботи» переносимо в «Урок» — учитель його вже обрав
    const gd=document.querySelector('#gg-date');   // вікно створюється динамічно
    if(gd&&gd.value) setPickedDate('qj', gd.value, {silent:true});
    if(window.closeGroupGrades) window.closeGroupGrades();
    window.openQuickJournal(subj, {keepDate:true});
  }
};
window.saveQuickJournal=async function(){
  const cls=getActiveClass();
  // Саме той предмет, який видно у вікні, а не той, що лишився в журналі
  const subj=actionSubject('qj-subject');
  const date=pickedDate('qj');
  const ym=date.slice(0,7);
  const gtype=document.getElementById('qj-type').value;
  const slotKey=document.getElementById('qj-body').dataset.slot||'all';
  const rows=Array.from(document.querySelectorAll('.qj-row'));
  const qjBody=document.getElementById('qj-body');
  const max=Number(qjBody.dataset.scale||6);
  const junior=getClassNum(cls)<=LEVEL_MAX_CLASS;
  const modifiers=qjBody.dataset.modifiers==='1';
  const bad=rows.find(r=>{
    const input=r.querySelector('.qj-g');
    const v=input.value.trim().replace('−','-');
    const original=String(input.dataset.orig||'').trim().replace('−','-');
    return v!==original&&v&&(junior?!LEVEL_LETTERS.includes(v.toUpperCase()):!validDailyGrade(v,max)||(/[+\-]$/.test(v)&&!modifiers));
  });
  if(bad)return alert(junior?'Оберіть рівень: П, С, Д або В.':modifiers?'Оцінки мають бути від 1 до 6; можна додати + або −.':`Оцінки мають бути від 1 до ${max}.`);
  // У швидкому журналі та сама пастка: дата береться з поля вгорі сторінки.
  if(rows.some(r=>r.dataset.status!==undefined)&&!confirmAttendanceDate(date))return;
  const btn=document.getElementById('btn-qj-save');
  btn.disabled=true;btn.textContent='⏳ Збереження...';
  try{
    const gPatch={},tPatch={},gradeNotices=[];let nG=0,nA=0;
    for(const r of rows){
      const sid=r.dataset.sid, name=r.dataset.name;
      const v=r.querySelector('.qj-g').value.trim().replace('−','-');
      const orig=String(r.querySelector('.qj-g').dataset.orig||'').trim().replace('−','-');
      if(v!==orig){
        gPatch[sid]=v||null;
        tPatch[sid]=v?gtype:null;
        if(v){nG++;gradeNotices.push({class:cls,studentName:name,subject:subj,date,value:displayGrade(v,cls,document.getElementById('qj-body').dataset.numericScale==='1')+(gtype==='ТО'?' (тематична)':'')});}
      }
      // Відвідуваність пишемо лише там, де вчитель щось позначив
      const status=r.dataset.status;
      if(status===undefined)continue;
      if(status===''){await remove(ref(db,`attendance/${cls}/${date}/${sid}/${slotKey}`));}
      else{
        await set(ref(db,`attendance/${cls}/${date}/${sid}/${slotKey}`),
          {status,reason:status==='late'?'запізнення':'Відмічено вчителем',markedBy:'teacher',
           by:(currentUserData&&currentUserData.email)||'',ts:Date.now()});
        nA++;notifyEvent(status==='late'?'late':'absence',{class:cls,studentName:name,subject:subj});
      }
    }
    if(Object.keys(gPatch).length){
      // Один запис від кореня на всіх учнів: основа і дзеркало разом
      const upd = {};
      for(const sid in gPatch)
        Object.assign(upd, gradeWritePaths(cls,ym,subj,date,sid,gPatch[sid],tPatch[sid]));
      await update(ref(db), upd);
      gradeNotices.forEach(payload=>notifyEvent('grade',payload));
    }
    logAction('quick_journal',{cls,subject:subj,date,value:`оцінок: ${nG}, відміток: ${nA}`});
    showToast(`✅ Збережено — оцінок ${nG}, відміток ${nA}`);
    window.closeQuickJournal();
  }catch(e){alert('Помилка: '+e.message);}
  finally{btn.disabled=false;btn.textContent='💾 Зберегти все';}
};
// ══════════════════════════════════════════════════════════════════
//  ПОВІДОМЛЕННЯ ВСЬОМУ КЛАСУ
// ══════════════════════════════════════════════════════════════════
// Чат був лише один на один, і «завтра принести альбом» доводилося
// копіювати двадцять разів. Тут одне повідомлення розходиться всім
// батькам класу — кожному в його особистий чат, а не в спільну групу:
// так батьки не бачать контактів одне одного.
window.openClassBroadcast=function(){
  document.getElementById('cb-class').textContent=getActiveClass().replace('class_','')+' клас';
  document.getElementById('cb-text').value='';
  document.getElementById('cb-status').textContent='';
  document.getElementById('class-broadcast-modal').style.display='flex';
};
window.closeClassBroadcast=function(){document.getElementById('class-broadcast-modal').style.display='none';};
window.sendClassBroadcast=async function(){
  const cls=getActiveClass();
  const text=document.getElementById('cb-text').value.trim();
  if(!text)return alert('Введіть текст повідомлення.');
  const btn=document.getElementById('btn-cb-send');
  btn.disabled=true;btn.textContent='⏳ Надсилаю...';
  try{
    const plSnap=await get(child(ref(db),'parent_links'));
    const targets=[];
    if(plSnap.exists()){
      const pl=plSnap.val();
      for(const se in pl){
        if(normalizeChildren(pl[se]).some(k=>k.class===cls))targets.push(se);
      }
    }
    if(targets.length===0){alert('У цьому класі немає прив\'язаних батьків.');return;}
    if(!confirm(`Надіслати повідомлення ${targets.length} отримувачам?\n\nКожен отримає його в особистий чат.`))return;
    // Через chat.js: там розмова створюється по-справжньому (учасники,
    // покажчики обом) — інакше правила відхиляють запис, а батько не бачить чату
    if(typeof window.broadcastToParents!=='function')throw new Error('модуль чату ще не завантажився — спробуйте за мить');
    const res=await window.broadcastToParents(targets,text);
    logAction('broadcast',{cls,value:`${res.sent} отримувачів${res.failed.length?`, не доставлено ${res.failed.length}`:''}`});
    if(!res.sent)throw new Error('жодному отримувачу не вдалося надіслати. Перевірте, що ваша пошта є у «Управлінні персоналом».');
    document.getElementById('cb-status').textContent=res.failed.length
      ?`✅ Надіслано ${res.sent} · ⚠️ не вдалося ${res.failed.length}: ${res.failed.map(k=>k.replace(/_/g,'.')).join(', ')}`
      :`✅ Надіслано ${res.sent} отримувачам`;
    document.getElementById('cb-text').value='';
    showToast(`✉️ Надіслано: ${res.sent}`);
  }catch(e){alert('Помилка: '+e.message);}
  finally{btn.disabled=false;btn.textContent='✉️ Надіслати всім';}
};
// ══════════ УЧНІ БЕЗ ОЦІНОК ══════════
// Тихий учень, який не тягне руку, легко випадає з уваги на місяць —
// і це спливає аж на батьківських зборах. Показуємо, кого давно не оцінювали
// саме з цього предмета.
window.showUngraded=async function(){
  const cls=getActiveClass();
  const subj=await fillActionSubject('ungraded-subject', actionSubject('ungraded-subject'));
  const box=document.getElementById('ungraded-body');
  if(!subj)return showToast('⚠️ Предметів класу не задано. Директор заповнює їх у «📗 Предмети класу й учителі»');
  document.getElementById('ungraded-modal').style.display='flex';
  box.innerHTML='<p class="empty-msg">Обчислення...</p>';
  try{
    // РАХУЄМО ВІД СПРАВЖНЬОГО СЬОГОДНІ, а не від обраної дати.
    //
    // «Давно не оцінювали» означає «давно від цієї миті». Раніше точкою
    // відліку була дата з верхнього селектора: якщо вчитель лишив її на
    // минулому тижні, портал рахував давність від неї й показував інший
    // список. Дата тут не потрібна взагалі — це підсумок за період.
    const today=localDateString;
    // Дивимось поточний і два попередні місяці — цього досить, щоб побачити
    // «давно не оцінювали», і не читати весь рік
    const months=[];let [y,m]=today.split('-').map(Number);
    for(let i=0;i<3;i++){months.push(`${y}-${String(m).padStart(2,'0')}`);m--;if(m<1){m=12;y--;}}
    const [stSnap,...gs]=await Promise.all([
      get(child(ref(db),`students_list/${cls}`)),
      ...months.map(ym=>get(child(ref(db),`grades/${cls}/${ym}/${subj}`)))
    ]);
    const students=stSnap.exists()
      ?Object.entries(stSnap.val()).map(([sid,nm])=>({sid,nm:String(nm)}))
        .sort((a,b)=>a.nm.localeCompare(b.nm,'uk')):[];
    if(students.length===0){box.innerHTML='<p class="empty-msg">У класі немає учнів.</p>';return;}
    const last={};
    gs.forEach(sn=>{
      if(!sn.exists())return;
      const d=sn.val();
      for(const date in d)for(const sid in d[date])
        if(!last[sid]||date>last[sid])last[sid]=date;
    });
    const days=(a,b)=>Math.round((new Date(b)-new Date(a))/86400000);
    const rows=students.map(st=>({st:st.nm,date:last[st.sid]||null,d:last[st.sid]?days(last[st.sid],today):null}))
      .sort((a,b)=>(b.d===null?9999:b.d)-(a.d===null?9999:a.d));
    const problem=rows.filter(r=>r.date===null||r.d>=14);
    const note=`<p class="ug-note">Рахуємо від сьогодні, ${today.split('-').reverse().join('.')}. `
             + 'Обрана вгорі дата на цей список не впливає.</p>';
    let html=note+(problem.length===0
      ? '<div class="po-ok">✓ Усіх оцінювали протягом останніх двох тижнів</div>'
      : `<div class="bell-missing">⚠️ Давно без оцінок: ${problem.length} ${problem.length===1?'учень':'учнів'}</div>`);
    html+=rows.map(r=>`<div class="ug-row${r.date===null||r.d>=14?' warn':''}">
      <span class="ug-name">${escHtml(r.st)}</span>
      <span class="ug-when">${r.date
        ? `${escHtml(r.date.split('-').reverse().join('.'))} · ${r.d} дн. тому`
        : 'жодної оцінки'}</span>
    </div>`).join('');
    box.innerHTML=html;
  }catch(e){box.innerHTML=`<p style="color:red;font-size:.8rem;">Помилка: ${escHtml(e.message)}</p>`;}
};
window.closeUngraded=function(){document.getElementById('ungraded-modal').style.display='none';};
// ══════════ КОПІЮВАННЯ ДЗ У ПАРАЛЕЛЬНІ КЛАСИ ══════════
// Учитель веде той самий предмет у кількох класах і набирав те саме ДЗ
// двічі-тричі. Копіюємо ЛИШЕ домашнє завдання, а не тему уроку: теми
// пов'язані з календарним планом і вичиткою годин, і в кожного класу
// свій прогрес — копіювання їх зіпсувало б лічильники.
window.openHwCopy=async function(){
  const subject=await fillActionSubject('hw-copy-subject', actionSubject('hw-copy-subject'));
  const box=document.getElementById('hw-copy-classes');
  if(!subject)return showToast('⚠️ Предметів класу не задано. Директор заповнює їх у «📗 Предмети класу й учителі»');
  const cur=getActiveClass();
  // Пропонуємо лише класи, до яких у вчителя є доступ саме з цього предмета
  const mine=Object.keys(teacherAccessMatrix||{}).filter(c=>c!==cur&&window.isSubjectAllowed(c,subject));
  if(mine.length===0)return showToast('ℹ️ Немає інших класів із цим предметом');
  box.innerHTML=mine.map(c=>`<label class="hw-copy-opt">
      <input type="checkbox" value="${escHtml(c)}"> ${escHtml(c.replace('class_',''))} клас
    </label>`).join('');
  // Дата тут справді впливає на результат — копіюється ДЗ саме за цей день.
  // Тому вона має бути видна у вікні, а не лише в тексті підтвердження.
  const hd=document.getElementById('hw-copy-date');
  if(hd)hd.textContent=lessonDate().split('-').reverse().join('.');
  document.getElementById('hw-copy-modal').style.display='flex';
};
window.closeHwCopy=function(){document.getElementById('hw-copy-modal').style.display='none';};
window.doHwCopy=async function(){
  const subject=actionSubject('hw-copy-subject');
  const date=lessonDate();
  const targets=Array.from(document.querySelectorAll('#hw-copy-classes input:checked')).map(i=>i.value);
  if(targets.length===0)return alert('Оберіть хоча б один клас.');
  const text=document.getElementById('t-hw').value.trim();
  if(!text&&currentHwImages.length===0&&!(window.getHwTrainers?.('main')||[]).length)return alert('Поле ДЗ порожнє — нічого копіювати.');
  const names=targets.map(c=>c.replace('class_','')).join(', ');
  if(!confirm(`Скопіювати це ДЗ у класи: ${names}?\n\nПредмет: ${subject}\nДата: ${date.split('-').reverse().join('.')}\n\nЯкщо в цих класах на цю дату вже є ДЗ — воно буде замінено.\nТеми уроків не копіюються.`))return;
  const btn=document.getElementById('btn-hw-copy-do');
  btn.disabled=true;btn.textContent='⏳ Копіюю...';
  try{
    // Копія має бути ПОВНОЮ. Раніше сюди клалися лише текст і фото, тож
    // у паралельному класі зникали сторінки й посилання на підручник —
    // хоча вчитель бачив їх на екрані й був певен, що копіює все.
    const payload={text,images:currentHwImages,ts:Date.now()};
    const pagesRaw=document.getElementById('hw-pages')?.value.trim()||'';
    if(pagesRaw)payload.pages=pagesRaw;
    const bSel=document.getElementById('hw-textbook');
    const bOpt=bSel&&bSel.selectedIndex>=0?bSel.options[bSel.selectedIndex]:null;
    const bCustom=document.getElementById('hw-textbook-custom')?.value.trim()||'';
    const bTitle=bCustom||(bSel?bSel.value:'');
    const bUrl=bCustom?'':(bOpt?(bOpt.getAttribute('data-url')||''):'');
    if(bTitle&&bUrl)payload.book={title:bTitle,url:bUrl};
    const trs=window.getHwTrainers?.('main')||[];
    if(trs.length)payload.trainers=trs;
    for(const c of targets){
      const hwRef=ref(db,`homeworks/${c}/${date}/${subject}`);
      // Те саме правило, що й при звичайному збереженні: сповіщаємо лише
      // там, де завдання з цього предмета на цей день ще не було.
      const existed=(await get(hwRef)).exists();
      await set(hwRef,payload);
      await set(ref(db,`authors/${c}/${date}/${subject}`),auth.currentUser.uid);
      logAction('homework',{cls:c,subject,date,value:'копія'});
      if(!existed)notifyEvent('homework',{class:c,subject,date}).catch(()=>{});
    }
    showToast(`✅ ДЗ скопійовано у ${targets.length} кл.`);
    window.closeHwCopy();
  }catch(e){alert('Помилка: '+e.message);}
  finally{btn.disabled=false;btn.textContent='📋 Скопіювати';}
};
// ══════════ AI: ДОПОМОГА З КОМЕНТАРЕМ ДЛЯ БАТЬКІВ ══════════
// Учитель пише як думає («не готовий, заважає»), а отримує коректне
// формулювання. ПРИВАТНІСТЬ: у сервіс іде лише текст, який написав сам
// учитель, плюс предмет і номер класу. Ім'я учня не передається — і в
// підказці окремо сказано моделі не вигадувати імен.
window.improveCommentAI=async function(){
  const area=document.getElementById('t-comment');
  const note=area.value.trim();
  const subject=document.getElementById('t-subject-for-comment')?.value||'';
  const classNum=parseInt(String(getActiveClass()||'').replace('class_',''),10);
  const btn=document.getElementById('btn-ai-comment');
  if(!note)return aiMsg('ai-comment-msg','Спочатку напишіть кілька слів своїми словами — я допоможу сформулювати.',true);
  btn.disabled=true;const label=btn.textContent;btn.textContent='⏳ Формулюю...';
  aiMsg('ai-comment-msg','');
  try{
    const data=await callAI('comment',{note,subject,classNum});
    area.value=data.text||'';
    area.rows=Math.min(8,Math.max(2,String(data.text||'').split('\n').length+1));
    aiMsg('ai-comment-msg','✨ Варіант готовий. Перевірте формулювання — і збережіть.');
  }catch(e){aiMsg('ai-comment-msg','Не вдалося сформулювати: '+e.message,true);}
  finally{btn.disabled=false;btn.textContent=label;}
};
// Перевіряємо файли ОДРАЗУ при виборі, а не при збереженні: інакше вчитель
// напише завдання, натисне «Зберегти» і аж тоді дізнається, що формат не той.
window.hwFilesPicked=function(input){
  const lbl=document.getElementById('hw-file-name');
  const files=Array.from(input.files||[]);
  if(!files.length){ clearHwAudioPreview('hw-audio-preview');if(lbl){lbl.textContent='Файл не обрано';lbl.style.color='var(--ink-3)';} return; }
  const bad=files.filter(f=>!HW_FILE_EXT.includes(fileExt(f.name)));
  // Фото стискаємо перед відправкою (uploadToCloudinary) — для них межа більша
  const big=files.filter(f=>f.size>(/^image\/(jpeg|png|webp|heic|heif)$/i.test(f.type||'')?40:HW_FILE_MAX_MB)*1024*1024);
  if(bad.length||big.length){
    input.value='';
    clearHwAudioPreview('hw-audio-preview');
    if(lbl){lbl.style.color='var(--danger)';
      lbl.textContent=bad.length
        ? `Не підходить: ${bad.map(f=>f.name).join(', ')}. Можна лише ${HW_FILE_EXT.join(', ')}.`
        : `Завеликий файл: ${big.map(f=>f.name).join(', ')} — понад ${HW_FILE_MAX_MB} МБ.`;}
    return;
  }
  if(lbl){lbl.style.color='var(--ok)';
    lbl.textContent=files.length===1?files[0].name:`Обрано файлів: ${files.length}`;}
  showHwAudioPreview(input,'hw-audio-preview');
};
// ── ЗБЕРЕЖЕННЯ УРОКУ: ТЕМА Й ДЗ ОКРЕМО ──────────────────────────
//
// Раніше це була одна кнопка «Зберегти тему та ДЗ». Учитель заповнював
// щось одне, а натискав кнопку про двоє, і не було зрозуміло, що саме
// пішло в базу. Тепер у кожного блоку своя кнопка, і кожна відповідає
// рівно за своє.
const BTN_TOPIC = '💾 Зберегти тему';
const BTN_HW    = '💾 Зберегти ДЗ';

// Що зараз редагується. Предмет обов'язковий обом кнопкам: без нього
// невідомо, до чого чіпляти запис.
// ДВА КЛЮЧІ, А НЕ ОДИН — І ЦЕ НЕ ДРІБНИЦЯ.
//
//   sk — під цією назвою лежить те, що робив САМЕ ЦЕЙ урок:
//        lesson_topics/{клас}/{sk}/{дата}. Тут псевдонім не діє: два
//        рядки в розкладі — це два різні уроки, і зливати їхні журнали
//        ми навмисно не стали.
//
//   pk — під цією назвою лежить ПЛАН: curriculum_plans/{клас}/{pk}/…
//        Він може бути спільним, і тоді «Matematyka» бере теми з
//        «Математика».
//
// Досі скрізь стояв один sk на обидва вузли, і це працювало рівно доти,
// доки план не став спільним. Далі виходило так: список тем уроку
// приходив зі спільного плану (там свої ідентифікатори), а витрачені
// години дописувалися в curriculum_plans/{клас}/Matematyka — вузол,
// якого не існує. get().exists() повертав false, лічильник тихо не
// збільшувався, і в плані назавжди лишалося «0 з 140». Без жодної
// помилки на екрані.
function lessonCtx(){
  const subject=document.getElementById('t-subject').value;
  if(!subject){ alert('Оберіть предмет!'); return null; }
  const cls=getActiveClass();
  return { date:lessonDate(),
           subject, sk:subjKey(subject), pk:planKey(cls, subject), cls,
           uid:auth.currentUser.uid, sm:document.getElementById('status-msg') };
}

// Спільна обгортка: зайнятий стан, ловля помилок, звільнення кнопки.
// Кнопок тепер дві, і писати цей код двічі означало б рано чи пізно
// забути finally в одній із них — саме через це кнопка колись назавжди
// лишалася в стані «Збереження...».
async function runSave(btnId, label, sm, job){
  const btn=document.getElementById(btnId);
  if(btn){ btn.disabled=true; btn.innerText='⏳ Збереження...'; }
  try{
    const msg=await job();
    if(msg!==false&&sm){
      sm.style.display='block'; sm.style.color='var(--ok)'; sm.style.background='var(--ok-soft)';
      sm.innerText=msg||'✅ Збережено!';
      setTimeout(()=>{ sm.style.display='none'; },2500);
    }
  }catch(e){
    console.error(label+':',e);
    // PERMISSION_DENIED — це не поломка, а незаповнена матриця доступу.
    const denied=/permission[_ ]denied/i.test((e&&e.message)||'');
    if(sm){
      sm.style.display='block'; sm.style.color='var(--danger)'; sm.style.background='var(--danger-soft)';
      sm.innerText=denied
        ? '⛔ Немає прав на запис у цей клас. Директор має відкрити його вам у «Матриці доступу вчителів».'
        : ('❌ Не збережено: '+((e&&e.message)||'невідома помилка'));
    }
    // Причину — і в підказку внизу: у швидкій картці ДЗ іншого місця для
    // неї немає, і вчитель бачив лише «не вдалося», не знаючи, що робити.
    showToast(denied?'⛔ Немає прав на запис у цей клас':('❌ Не вдалося зберегти: '+(((e&&e.message)||'невідома помилка').slice(0,160))));
  }finally{
    if(btn){ btn.disabled=false; btn.innerText=label; }
  }
}

// ── ТЕМА УРОКУ ──────────────────────────────────────────────────
window.saveLessonTopic=function(){
  const c=lessonCtx(); if(!c) return;
  // Кнопок тепер дві, а раніше була одна — «Зберегти тему та ДЗ». За
  // звичкою натискають першу й вважають, що збережено все. Тема при цьому
  // лягає в базу, завдання — ні, і батьки бачать вчорашнє. Тож коли в
  // полях ДЗ щось є, попереджаємо про це прямо.
  const hw=document.getElementById('t-hw')?.value.trim()||'';
  const pages=document.getElementById('hw-pages')?.value.trim()||'';
  const files=document.getElementById('t-image')?.files.length||0;
  if(hw||pages||files){
    if(!confirm('Ця кнопка зберігає ЛИШЕ тему уроку.\n\n'
      +'Домашнє завдання нижче не збережеться — для нього є окрема кнопка '
      +'«💾 Зберегти ДЗ».\n\nЗберегти саму тему?')) return;
  }
  return runSave('btn-save-topic', BTN_TOPIC, c.sm, async()=>{
    const {cls,sk,date}=c;
    // Псевдоніми могли ще не прочитатися — тоді pk у контексті порахувався
    // за старим кешем. Читання одне на клас і з кешу, тож перестрахуватися
    // тут дешево, а помилитися ключем плану — ні: години пішли б у нікуди.
    await loadAliases(cls);
    const pk=planKey(cls, c.subject);

    // 1. Вибір з обох слотів (слот 2 — лише якщо його блок відкритий)
    const slot2Active=document.getElementById('t-topic-slot-2-wrap')&&document.getElementById('t-topic-slot-2-wrap').style.display!=='none';
    const slotInputs=[1,...(slot2Active?[2]:[])].map(n=>({
      selectedId:document.getElementById(`t-topic-value-${n}`)?document.getElementById(`t-topic-value-${n}`).value:'__custom__',
      customText:document.getElementById(`t-topic-${n}`)?document.getElementById(`t-topic-${n}`).value.trim():'',
      editing:document.getElementById(`t-topic-${n}`)?.dataset.editing==='true',
      changePlan:!!document.getElementById(`t-topic-plan-${n}`)?.checked
    }));

    // 2. Попередній стан (будь-яку стару форму запису зводимо до масиву)
    const prevSnap=await get(ref(db,`lesson_topics/${cls}/${sk}/${date}`));
    let prevTopics=[];
    if(prevSnap.exists()){
      const v=prevSnap.val();
      if(typeof v==='string')prevTopics=[{customText:v}];
      else if(Array.isArray(v.topics))prevTopics=v.topics;
      else if(v.topicId||v.customText)prevTopics=[v];
    }

    // 3. Новий масив тем; ліміт годин перевіряємо для КОЖНОЇ нової окремо.
    // У спарений день слот = урок: запис несе номер уроку (lesson), щоб
    // тему другого уроку не прийняли за першу, коли перший лишився порожнім.
    const dbl=isDoubleLesson(), lessonNums=dbl?doubleLessonNumbers():[];
    const tag=(i,entry)=>dbl?{...entry,lesson:lessonNums[i]}:entry;
    let newTopics=[];
    const updates={};
    for(let i=0;i<slotInputs.length;i++){
      const {selectedId,customText,editing,changePlan}=slotInputs[i];
      if(selectedId==='__custom__'){ if(customText)newTopics.push(tag(i,{customText})); continue; }
      // ЛІМІТ ГОДИН БІЛЬШЕ НЕ ЗАБОРОНЯЄ, А ПОПЕРЕДЖАЄ.
      //
      // Раніше тут стояла відмова: години теми вичерпані — зберегти не
      // можна. Учителі попросили прибрати, і слушно: клас не зрозумів
      // матеріал, урок випав через свято, контрольна показала прогалину.
      // Заборона змушувала вписувати ту саму тему «вручну», і план
      // переставав відповідати тому, що було на уроках, — тобто ставав
      // менш точним саме там, де мав бути точним.
      const prevTopicId=prevTopics[i]?.topicId||null;
      if(selectedId!==prevTopicId){
        const newTSnap=await get(ref(db,`curriculum_plans/${cls}/${pk}/topics/${selectedId}`));
        if(newTSnap.exists()){
          const t=newTSnap.val();
          if((t.hoursUsed||0)>=(t.plannedHours||0))
            showToast(`↻ Тема "${t.title}" береться повторно — години понад план`);
        }
      }
      if(!availableTopicsCache[selectedId])throw new Error('Обрану тему видалено з плану. Оберіть іншу тему.');
      if(editing&&!customText)throw new Error('Назва теми не може бути порожньою');
      if(editing&&changePlan)updates[`curriculum_plans/${cls}/${pk}/topics/${selectedId}/title`]=customText;
      newTopics.push(tag(i,editing&&!changePlan?{topicId:selectedId,customText}:{topicId:selectedId}));
    }
    // Дві однакові теми в ОДНОМУ уроці — помилка. На двох різних уроках
    // (спарений день) — звичайна річ: тема просто займає дві години.
    if(!dbl&&newTopics.length===2&&newTopics[0].topicId&&newTopics[0].topicId===newTopics[1].topicId){
      showToast('⚠️ Тема 1 і Тема 2 не можуть збігатися!');
      return false;
    }

    // Тема і години зберігаються одним update: відмова правил не може
    // залишити нову тему зі старими лічильниками. Порівнюємо внесок тем,
    // а не позиції: після видалення першої друга лише переміщується.
    updates[`lesson_topics/${cls}/${sk}/${date}`]=newTopics.length?{topics:newTopics}:null;
    const delta={};
    for(const t of prevTopics)if(t.topicId)delta[t.topicId]=(delta[t.topicId]||0)-1;
    for(const t of newTopics)if(t.topicId)delta[t.topicId]=(delta[t.topicId]||0)+1;
    for(const [id,change] of Object.entries(delta)){
      if(!change)continue;
      const snap=await get(ref(db,`curriculum_plans/${cls}/${pk}/topics/${id}`));
      if(snap.exists())updates[`curriculum_plans/${cls}/${pk}/topics/${id}/hoursUsed`]=Math.max(0,(snap.val().hoursUsed||0)+change);
    }
    await update(ref(db),updates);
    try{await populateTopicSelector();}
    catch(e){showToast('Тему збережено, але не вдалося оновити список. Оновіть сторінку.');}
    return newTopics.length ? '✅ Тему збережено' : '✅ Тему прибрано';
  });
};

// ── ДОМАШНЄ ЗАВДАННЯ ────────────────────────────────────────────
window.saveHomework=function(){
  const c=lessonCtx(); if(!c) return;
  return runSave('btn-save-hw', BTN_HW, c.sm, async()=>{
    const {cls,date,subject,uid,sm}=c;
    let hwText=document.getElementById('t-hw')?document.getElementById('t-hw').value.trim():'';
    const fileInput=document.getElementById('t-image');

    // Обраний підручник разом із посиланням — прикладаємо окремим полем,
    // щоб у батьків він був клікабельний, а не просто назвою.
    const bookSel=document.getElementById('hw-textbook');
    const bookOpt=bookSel&&bookSel.selectedIndex>=0?bookSel.options[bookSel.selectedIndex]:null;
    const bookCustom=document.getElementById('hw-textbook-custom')?.value.trim()||'';
    // Назва, вписана вручну, НЕ має посилання: інакше в завдання могло б
    // потрапити одне видання з посиланням на зовсім інше.
    const bookTitle=bookCustom||(bookSel?bookSel.value:'');
    const bookUrl=bookCustom?'':(bookOpt?(bookOpt.getAttribute('data-url')||''):'');

    // Тренажери з бази (trainers.js) — копії {title,url}
    const trainers=window.getHwTrainers?.('main')||[];
    // Поле ДЗ порожнє, але вказано підручник і сторінки — це і є завдання.
    if(!hwText&&!(fileInput&&fileInput.files.length)){
      const pages=document.getElementById('hw-pages')?.value.trim()||'';
      if(bookTitle||pages){
        // Є клікабельний підручник — назву в текст не дублюємо.
        hwText=(bookUrl&&pages)?pages:[bookTitle,pages].filter(Boolean).join(' — ');
        const area=document.getElementById('t-hw');
        if(area)area.value=hwText;
      }
    }

    let finalImageUrls=[...currentHwImages];
    if(fileInput&&fileInput.files.length>0){
      sm.style.display='block';sm.innerText='⏳ Завантаження файлів...';
      sm.style.color='var(--warn)';sm.style.background='var(--warn-soft)';
      const uploaded=await Promise.all(Array.from(fileInput.files).map(file=>uploadToCloudinary(file)));
      finalImageUrls=[...finalImageUrls,...uploaded];
    }

    const hwRef=ref(db,`homeworks/${cls}/${date}/${subject}`);
    // Чи це ПЕРШЕ завдання з предмета на цей день. Учитель зберігає той
    // самий урок по три-чотири рази — виправляє текст, дописує сторінки.
    // Слати push щоразу означало б навчити батьків не звертати уваги.
    const existed=(await get(hwRef)).exists();
    // Якщо прибрали останнє вкладення з завдання без тексту, зберігати
    // порожню картку немає сенсу. Кнопка «Зберегти ДЗ» у цьому випадку
    // підтверджує видалення самого порожнього завдання.
    if(!hwText&&finalImageUrls.length===0&&!trainers.length){
      if(!existed){showToast('⚠️ Завдання порожнє — нічого зберігати');return false;}
      const hwPaths={[`homeworks/${cls}/${date}/${subject}`]:null,[`authors/${cls}/${date}/${subject}`]:null};
      if(window.deleteWithUndo){
        // Після «Повернути» перечитуємо форму: інакше в ній лишився б порожній
        // список фото, і наступне збереження затерло б повернуте ДЗ
        await window.deleteWithUndo({paths:hwPaths,label:`ДЗ видалено: ${subject}`,onUndo:()=>{loadCurrentTopicAndHW();loadTeacherDashboard();}});
      } else await update(ref(db),hwPaths);
      currentHwImages=[];renderMainHwAttachments();setTimeout(()=>loadTeacherDashboard(),300);
      return '✅ Порожнє ДЗ видалено';
    }
    // Автора пишемо тільки разом із завданням: сам по собі запис про те,
    // хто відкривав урок, нікому не потрібен.
    await set(ref(db,`authors/${cls}/${date}/${subject}`),uid);
    // ts — коли завдання внесли. Дата в ключі каже, НА який день задано.
    const rec={text:hwText,images:finalImageUrls,ts:Date.now()};
    if(bookTitle&&bookUrl)rec.book={title:bookTitle,url:bookUrl};
    // Сторінки зберігаємо ОКРЕМИМ полем, хоч вони вже є в тексті.
    // Поля контексту ніде не зберігалися, тож при повторному відкритті
    // уроку вони були порожні: учитель правив щось одне, натискав
    // «Зберегти ДЗ» — і сторінки зникали, бо складати текст не було з чого.
    // Тепер їх можна відновити у формі.
    const pagesRaw=document.getElementById('hw-pages')?.value.trim()||'';
    if(pagesRaw)rec.pages=pagesRaw;
    if(trainers.length)rec.trainers=trainers;
    await set(hwRef,rec);
    // Сповіщення не має права зірвати збереження: воно вже відбулося.
    if(!existed)notifyEvent('homework',{class:cls,subject,date}).catch(()=>{});

    if(fileInput)fileInput.value='';
    clearHwAudioPreview('hw-audio-preview');
    currentHwImages=finalImageUrls;
    renderMainHwAttachments();
    const lbl=document.getElementById('hw-file-name');
    if(lbl){lbl.textContent='Файл не обрано';lbl.style.color='var(--ink-3)';}
    setTimeout(()=>loadTeacherDashboard(),300);
    return '✅ ДЗ збережено';
  });
};
// ══════════ BEHAVIOR GRADE ══════════
window.saveBehaviorGrade=async function(){
  const student=document.getElementById('t-behavior-student').value;
  const val=document.getElementById('t-behavior-grade').value.trim();
  const date=pickedDate('stu');const cls=getActiveClass();
  const yMonth=date.substring(0,7);
  if(!student||!val){showToast("⚠️ Оберіть учня та введіть оцінку (1-6)!");return;}
  const n=parseInt(val);if(isNaN(n)||n<1||n>6){showToast("⚠️ Оцінка поведінки: від 1 до 6!");return;}
  await set(ref(db,`behavior_grades/${cls}/${yMonth}/${date}/${student}`),n);
  showToast(`✅ Поведінка ${stuName(cls,student)}: ${displayGrade(n,cls)}`);
  document.getElementById('t-behavior-grade').value='';
};
// ══════════ TEXTBOOKS (teacher side) ══════════
let textbookGeneration=0;
function fillTextbookSubjects(){
  const select=document.getElementById('t-tb-subject');if(!select)return;
  const cls=getActiveClass();
  const current=select.dataset.cls===cls?select.value:'';
  // Навіть у вихідний беремо предмети всього тижня, а не лише уроки сьогодні.
  const names=new Set(subjectsForClassWeek(cls));
  const raw=teacherAccessMatrix[cls]||[];
  for(const name of (Array.isArray(raw)?raw:Object.values(raw))){
    if(typeof name==='string'&&name.trim()&&name!=='Всі предмети')names.add(name.trim());
  }
  const subjects=[...names].sort((a,b)=>a.localeCompare(b,'uk'));
  select.innerHTML='<option value="">Оберіть предмет...</option>'+subjects.map(s=>`<option value="${escHtml(s)}">${escHtml(s)}</option>`).join('');
  const lesson=document.getElementById('t-subject')?.value||'';
  select.value=subjects.includes(current)?current:subjects.includes(lesson)?lesson:'';
  select.dataset.cls=cls;
}
async function loadTextbooksForTeacher(refresh=true){
  if(refresh)fillTextbookSubjects();
  const cls=getActiveClass(),subj=document.getElementById('t-tb-subject')?.value||'';
  const container=document.getElementById('t-textbooks-list');if(!container)return;
  const gen=++textbookGeneration;
  if(!subj){container.innerHTML='<p class="empty-msg">Оберіть предмет підручника.</p>';return;}
  container.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
  try{
    const snap=await get(ref(db,`textbooks/${cls}/${subjKey(subj)}`));
    if(gen!==textbookGeneration)return;
    let html='';
    if(snap.exists())for(const [key,tb] of Object.entries(snap.val()||{})){
      if(!tb||typeof tb!=='object')continue;
      html+=`<div class="textbook-item">📘 <a href="${escHtml(safeUrl(tb.url))}" target="_blank" rel="noopener noreferrer">${escHtml(tb.title||tb.url)}</a><button aria-label="Видалити підручник ${escHtml(tb.title||tb.url)}" onclick="removeTextbook('${escJs(cls)}','${escJs(subj)}','${escJs(key)}')" style="background:none;border:none;color:var(--danger);cursor:pointer;padding:0;width:auto;margin:0;font-size:1rem;">✖</button></div>`;
    }
    container.innerHTML=html||'<p class="empty-msg">Підручників ще не додано.</p>';
  }catch(e){if(gen===textbookGeneration)container.innerHTML=`<p class="empty-msg">Не вдалося завантажити підручники: ${escHtml(e.message)}</p>`;}
}
window.loadTextbooksForTeacher=loadTextbooksForTeacher;
window.saveTextbook=async function(){
  const cls=getActiveClass(),subj=document.getElementById('t-tb-subject')?.value||'';
  const title=document.getElementById('t-tb-title').value.trim(),url=document.getElementById('t-tb-url').value.trim();
  if(!subj||!url)return showToast('⚠️ Оберіть предмет підручника та введіть посилання!');
  try{const parsed=new URL(url);if(!['http:','https:'].includes(parsed.protocol))throw Error();}
  catch(e){return showToast('⚠️ Введіть коректне посилання http:// або https://');}
  const button=document.getElementById('btn-save-textbook');if(button?.disabled)return;
  if(button)button.disabled=true;
  try{
    await push(ref(db,`textbooks/${cls}/${subjKey(subj)}`),{title:title||url,url,addedBy:auth.currentUser.uid});
    if(getActiveClass()===cls&&document.getElementById('t-tb-subject')?.value===subj){
      if(document.getElementById('t-tb-title').value.trim()===title)document.getElementById('t-tb-title').value='';
      if(document.getElementById('t-tb-url').value.trim()===url)document.getElementById('t-tb-url').value='';
    }
    showToast('📘 Підручник додано!');await loadTextbooksForTeacher(false);
  }catch(e){showToast('❌ Не вдалося додати підручник: '+e.message);}
  finally{if(button)button.disabled=false;}
};
window.removeTextbook=async function(cls,subj,key){
  try{
    const p=`textbooks/${cls}/${subjKey(subj)}/${key}`;
    if(window.deleteWithUndo) await window.deleteWithUndo({paths:{[p]:null},label:'Підручник прибрано',onUndo:()=>loadTextbooksForTeacher(false)});
    else{ await remove(ref(db,p)); showToast('🗑️ Видалено'); }
    await loadTextbooksForTeacher(false);
  }catch(e){showToast('❌ Не вдалося видалити підручник: '+e.message);}
};
// ══════════ CURRICULUM PLAN (legacy checklist) ══════════
//
// ДВА ПЛАНИ В ОДНОМУ ВУЗЛІ. curriculum_plans/{клас}/{предмет} використовують
// дві різні речі:
//   • цей простий чекліст — плоско: {pushId: {title, hours, covered}}
//   • календарне планування з файлу — вкладено: /meta та /topics
//
// Чекліст перебирав УСІ ключі вузла поспіль. Коли для предмета завантажено
// календарний план, у списку зʼявлялися два порожні рядки «1 год.» —
// це були самі `meta` і `topics`, показані як теми. Ані назви, ані сенсу;
// картка виглядала зламаною, і саме на це вона й була схожа.
//
// Тепер службові ключі відсіюються тут, в одному місці, і рядок без назви
// не малюється взагалі — хай би звідки він узявся.
const PLAN_SYS_KEYS = ['meta', 'topics', 'updatedAt', 'author'];
export function legacyTopics(node){
  const out = [];
  for(const k in (node || {})){
    if(PLAN_SYS_KEYS.includes(k)) continue;
    const t = node[k];
    if(!t || typeof t !== 'object') continue;
    const title = typeof t.title === 'string' ? t.title.trim() : '';
    if(!title) continue;                       // рядок без назви — не тема
    out.push({ key:k, title, hours: parseInt(t.hours, 10) || 1, covered: !!t.covered });
  }
  return out;
}
export function hasCalendarPlan(node){
  return !!(node && node.topics && Object.keys(node.topics).length);
}

async function loadCurriculumTopics(){
  const cls=getActiveClass();const subj=document.getElementById('t-subject').value;if(!subj)return;
  const snap=await get(ref(db,`curriculum_plans/${cls}/${subjKey(subj)}`));
  const container=document.getElementById('curriculum-topics');container.innerHTML='';
  const node=snap.exists()?snap.val():{};
  const list=legacyTopics(node);
  let totalHours=0,coveredHours=0,coveredCount=0;
  const topicCount=list.length;
  list.forEach(t=>{
    totalHours+=t.hours;
    if(t.covered){coveredHours+=t.hours;coveredCount++;}
    container.innerHTML+=`<div class="topic-row ${t.covered?'covered':''}">
      <input type="checkbox" ${t.covered?'checked':''} onchange="toggleTopicCovered('${cls}','${escJs(subj)}','${t.key}',this.checked)">
      <span style="flex:1;${t.covered?'text-decoration:line-through;color:var(--ink-3);':''}">${escHtml(t.title)}</span>
      <span style="font-size:.75rem;color:var(--ink-3);flex-shrink:0;">${t.hours} год.</span>
    </div>`;
  });
  // Календарний план — окрема картка нижче. Якщо він є, тут пояснюємо це,
  // а не мовчимо: інакше «Тем ще не додано» під завантаженим планом
  // виглядає як втрата даних.
  if(topicCount===0){
    container.innerHTML = hasCalendarPlan(node)
      ? '<p class="empty-msg" style="font-size:.8rem;">Для цього предмета завантажено '
        + '<b>календарне планування</b> — теми беруться звідти, у картці нижче. '
        + 'Цей список — простий чекліст на кілька тем, він потрібен лише коли '
        + 'календарного плану немає.</p>'
      : '<p class="empty-msg" style="font-size:.8rem;">Тем ще не додано.</p>';
  }
  // Smart alert: remaining hours >> remaining topics
  const remainingHours=totalHours-coveredHours;const remainingTopics=topicCount-coveredCount;
  const alertEl=document.getElementById('curriculum-smart-alert');
  if(remainingHours>remainingTopics+4&&topicCount>0){alertEl.style.display='block';alertEl.innerHTML=`⚠️ <b>Увага!</b> Залишок годин (<b>${remainingHours}</b>) перевищує кількість тем (<b>${remainingTopics}</b>) на ${remainingHours-remainingTopics}. Перевірте план або додайте теми.`;}
  else alertEl.style.display='none';
}
// Phase 6: ліміт 5 тем на рік для цього вчителя+предмета+класу. Це legacy-чеклист
// (curriculum_plans/{cls}/{subj}/{pushId} — плоска схема, без вкладеного /topics/,
// на відміну від v3-плану з Excel), тож рахуємо існуючі записи саме за ЦИМ шляхом.
window.addCurriculumTopic=async function(){
  const cls=getActiveClass();const subj=document.getElementById('t-subject').value;
  const title=document.getElementById('new-topic-title').value.trim();const hours=parseInt(document.getElementById('new-topic-hours').value)||1;
  if(!subj||!title){showToast("⚠️ Оберіть предмет і введіть тему!");return;}
  const existSnap=await get(ref(db,`curriculum_plans/${cls}/${subjKey(subj)}`));
  // Рахуємо САМЕ теми чекліста. Раніше бралися всі ключі вузла, тож
  // завантажений календарний план додавав до ліміту двійку зі своїх
  // службових ключів — і п'ять тем перетворювалися на три.
  const existCount=existSnap.exists()?legacyTopics(existSnap.val()).length:0;
  if(existCount>=5){showToast(`⚠️ Ліміт 5 тем на рік для "${subj}" вже досягнуто!`);return;}
  await push(ref(db,`curriculum_plans/${cls}/${subjKey(subj)}`),{title,hours,covered:false});
  document.getElementById('new-topic-title').value='';document.getElementById('new-topic-hours').value='';
  showToast("✅ Тему додано!");loadCurriculumTopics();
};
window.toggleTopicCovered=async function(cls,subj,key,val){
  await set(ref(db,`curriculum_plans/${cls}/${subjKey(subj)}/${key}/covered`),val);
  loadCurriculumTopics();
};
// ══════════ RETAKE REQUESTS (teacher review side) ══════════
// ЛИШЕ МОЇ ПРЕДМЕТИ. Заявки лежать по класу, а в класі вчать різні люди:
// раніше лічильник і список показували вчителю математики й заявки з
// англійської. Свої — за матрицею доступу (teacher_access); «Всі
// предмети» або порожній рядок (майстер-роль) — усі заявки класу. Решту
// можна відкрити кнопкою «Показати всі заявки класу».
export function isMyRetakeSubject(cls, subj, matrix = teacherAccessMatrix){
  const raw = matrix && matrix[cls];
  const list = (Array.isArray(raw) ? raw : Object.values(raw || {})).filter(v => typeof v === 'string');
  if(!list.length) return true;
  return list.some(v => v.trim() === 'Всі предмети' || sameSubj(v, subj));
}
window.isMyRetakeSubject = isMyRetakeSubject;
// [{subj, date, student, req}] заявок класу; pendingOnly — лише ті, що чекають
export function retakeRows(data, cls, { all = false, matrix } = {}){
  const out = [];
  for(const subj in (data || {})) for(const date in (data[subj] || {})) for(const student in (data[subj][date] || {})){
    const req = data[subj][date][student];
    if(!req || typeof req !== 'object') continue;
    if(!all && !isMyRetakeSubject(cls, subj, matrix)) continue;
    out.push({ subj, date, student, req });
  }
  // Спершу ті, що чекають, далі — новіші
  return out.sort((a, b) => (a.req.status === 'pending' ? 0 : 1) - (b.req.status === 'pending' ? 0 : 1)
    || (Number(b.req.ts) || 0) - (Number(a.req.ts) || 0) || b.date.localeCompare(a.date));
}
// Коли й де перездача: «24.10 о 10:00 (каб. 12)»
export function retakeWhen(req){
  if(!req || !/^\d{4}-\d{2}-\d{2}$/.test(String(req.retakeDate || ''))) return '';
  const d = req.retakeDate.split('-').reverse().slice(0, 2).join('.');
  return d + (req.retakeTime ? ` о ${req.retakeTime}` : '') + (req.retakeNote ? ` (${req.retakeNote})` : '');
}
let retakeAll = false, retakeView = [];
window.toggleRetakeAll = function(){ retakeAll = !retakeAll; window.openRetakeRequestsModal(true); };
window.openRetakeRequestsModal=async function(keep){
  if(keep !== true) retakeAll = false;
  document.getElementById('retake-modal').style.display='flex';
  const cls=getActiveClass();
  const list=document.getElementById('retake-list');
  list.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';
  let data={};
  // Довідник учнів — до показу: зі сповіщення клас щойно перемкнули, і без
  // нього в списку стояли б ідентифікатори замість імен
  try{ const [snap]=await Promise.all([get(ref(db,`retake_requests/${cls}`)), getStudentDir(cls).catch(()=>null)]); data=snap.exists()?snap.val():{}; }
  catch(e){ list.innerHTML=`<p class="empty-msg">Не вдалося завантажити: ${escHtml(e.message||'')}</p>`; return; }
  const mine=retakeRows(data,cls), all=retakeRows(data,cls,{all:true});
  const rows=retakeAll?all:mine;
  retakeView=rows.map(r=>({cls,...r}));
  const others=all.length-mine.length;
  // «Бачу» — лише для своїх предметів: у режимі «усі заявки класу» інакше
  // можна було б заглушити нагадування вчителю іншого предмета
  const unseen=rows.filter(r=>r.req.status==='pending'&&!r.req.seenTs&&isMyRetakeSubject(cls,r.subj)).length;
  const btn=(i,act,label,cls2)=>`<button type="button" class="rt-btn ${cls2}" onclick="retakeAct(${i},'${act}')">${label}</button>`;
  let html=unseen>1?`<button type="button" class="rt-btn rt-seen rt-seen-all" onclick="retakeSeenAll()">👁 Бачу всі (${unseen}) — більше не нагадувати</button>`:'';
  rows.forEach(({subj,date,student,req},i)=>{
    const st=req.status==='approved'?['var(--ok)','✅ Дозволено']:req.status==='rejected'?['var(--danger)','❌ Відхилено']
      :req.seenTs?['var(--warn)','👁 Переглянуто, чекає рішення']:['var(--warn)','⏳ Очікує'];
    const when=retakeWhen(req);
    html+=`<div class="rt-card" data-i="${i}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <div><b>${escHtml(stuName(cls,student))}</b> | ${escHtml(subj)} | ${String(date).startsWith('sem_')?'🎓 семестрова':escHtml(journalBaseDate(date).split('-').reverse().join('.'))+(journalSlot(date)>1?` · оцінка ${journalSlot(date)}`:'')}</div>
        <span style="color:${st[0]};font-size:.8rem;font-weight:700;text-align:right;">${st[1]}</span>
      </div>
      <div style="font-size:.8rem;color:var(--ink-3);margin-top:5px;">Поточна оцінка: <b>${escHtml(String(req.grade||'—'))}</b>${when?` · 📅 Перездача: <b>${escHtml(when)}</b>`:''}</div>
      ${req.status==='pending'?`<div class="rt-acts">${btn(i,'approve','✅ Дозволити','rt-ok')}${btn(i,'reject','❌ Відхилити','rt-no')}${req.seenTs||!isMyRetakeSubject(cls,subj)?'':btn(i,'seen','👁 Бачу','rt-seen')}</div>`
        :req.status==='approved'?`<div class="rt-acts">${btn(i,'date',when?'📅 Змінити дату':'📅 Призначити дату','rt-seen')}</div>`:''}
      <div class="rt-form" hidden>
        <label>Дата перездачі <small>необовʼязково — можна призначити пізніше</small>
          <input type="date" class="rt-d" min="${localDateString}" value="${escHtml(req.retakeDate||'')}"></label>
        <div class="rt-row"><label>Час <input type="time" class="rt-t" value="${escHtml(req.retakeTime||'')}"></label>
          <label>Де / примітка <input type="text" class="rt-n" maxlength="60" placeholder="напр. каб. 12" value="${escHtml(req.retakeNote||'')}"></label></div>
        <div class="rt-acts">${btn(i,req.status==='pending'?'approve-go':'date-go',req.status==='pending'?'✅ Дозволити':'💾 Зберегти дату','rt-ok')}${btn(i,'cancel','Скасувати','rt-seen')}</div>
      </div>
    </div>`;
  });
  const toggle=(others>0||retakeAll)?`<button type="button" class="retake-all" onclick="toggleRetakeAll()">${retakeAll?'Лише мої предмети':`Показати всі заявки класу (ще ${others})`}</button>`:'';
  list.innerHTML=(rows.length?html:`<p class="empty-msg">${retakeAll?'Запитів немає.':'Запитів з ваших предметів немає.'}</p>`)+toggle;
};
// Дата з форми картки: {retakeDate, retakeTime, retakeNote} або null (кривий ввід)
function retakeFormVal(card){
  const d=(card.querySelector('.rt-d')||{}).value||'', t=(card.querySelector('.rt-t')||{}).value||'', n=((card.querySelector('.rt-n')||{}).value||'').trim().slice(0,60);
  if(d&&!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  if(d&&d<localDateString){ showToast('⚠️ Дата перездачі вже минула'); return null; }
  if(!d&&(t||n)){ showToast('⚠️ Спершу оберіть дату'); return null; }
  return { retakeDate:d||null, retakeTime:d&&/^\d{2}:\d{2}$/.test(t)?t:null, retakeNote:d&&n?n:null };
}
let retakeBusy=false;
async function retakeSave(r,patch,event){
  if(retakeBusy) return false;
  retakeBusy=true;
  try{ await update(ref(db,`retake_requests/${r.cls}/${r.subj}/${r.date}/${r.student}`),patch); }
  catch(e){
    retakeBusy=false;
    // Найчастіше — заявку вже розглянув інший учитель (правила не дають
    // переписати рішення): кажемо про це й показуємо свіжий стан
    if(/permission/i.test(e.message||'')&&patch.status){ showToast('ℹ️ Заявку вже розглянули — список оновлено'); retakeRedraw(); }
    else showToast('❌ Не збережено: '+(e.message||''));
    return false;
  }
  retakeBusy=false;
  // Родині — push (текст складає сервер із бази; лише адреса заявки)
  if(event){ try{ notifyEvent(event,{class:r.cls,subject:r.subj,date:r.date,who:r.student}).catch(()=>{}); }catch(e){} }
  retakeRedraw();
  window.refreshRetakeCounter?.();
  return true;
}
// Перемалювати, лише якщо список ще відкритий (інакше закритий список
// вискакував би знову, коли збереження завершиться)
function retakeRedraw(){
  const m=document.getElementById('retake-modal');
  if(m&&m.style.display!=='none') window.openRetakeRequestsModal(true);
}
// Лише час: хто саме натиснув, родині (вона читає свою заявку) знати не треба
const seenPatch=()=>({ seenTs:Date.now() });
window.retakeAct=async function(i,act){
  const r=retakeView[i]; if(!r) return;
  const card=document.querySelector(`#retake-list .rt-card[data-i="${i}"]`);
  const form=card&&card.querySelector('.rt-form');
  if(act==='approve'||act==='date'){ if(form){ form.hidden=false; const d=form.querySelector('.rt-d'); d&&d.focus(); } return; }
  if(act==='cancel'){ if(form) form.hidden=true; return; }
  if(act==='reject'){
    // Рішення не скасувати (правила бази) — тож перепитуємо
    if(!confirm(`Відхилити заявку: ${stuName(r.cls,r.student)}, ${r.subj}? Родина отримає сповіщення, змінити рішення потім не вийде.`)) return;
    return window.processRetake(r.cls,r.subj,r.date,r.student,'rejected');
  }
  if(act==='seen'){ if(await retakeSave(r,seenPatch())) showToast('👁 Позначено — нагадувань про цю заявку більше не буде'); return; }
  if(act==='approve-go') return window.processRetake(r.cls,r.subj,r.date,r.student,'approved',card);
  if(act==='date-go'){
    const v=card&&retakeFormVal(card); if(!v) return;
    if(!v.retakeDate) return showToast('⚠️ Оберіть дату');
    if(await retakeSave(r,{...v,dateTs:Date.now()},'retake_date')) showToast(`📅 Перездачу призначено: ${retakeWhen(v)}`);
  }
};
window.retakeSeenAll=async function(){
  const todo=retakeView.filter(r=>r.req.status==='pending'&&!r.req.seenTs&&isMyRetakeSubject(r.cls,r.subj));
  if(!todo.length) return;
  const p=seenPatch(), upd={};
  todo.forEach(r=>{ upd[`retake_requests/${r.cls}/${r.subj}/${r.date}/${r.student}/seenTs`]=p.seenTs; });
  try{ await update(ref(db),upd); showToast(`👁 Позначено: ${todo.length} — нагадувань про них більше не буде`); }
  catch(e){ return showToast('❌ Не збережено: '+(e.message||'')); }
  retakeRedraw();
};
window.processRetake=async function(cls,subj,date,student,status,card){
  const patch={status,decidedTs:Date.now()};
  if(status==='approved'&&card){
    const v=retakeFormVal(card); if(!v) return;
    Object.assign(patch,v); if(v.retakeDate) patch.dateTs=Date.now();
  }
  const ok=await retakeSave({cls,subj,date,student},patch,'retake_reply');
  if(ok) showToast(status==='approved'?`✅ Перездачу дозволено: ${stuName(cls,student)}${patch.retakeDate?` · ${retakeWhen(patch)}`:''}`:`❌ Перездачу відхилено`);
};
// Лічильник на плитці «Перездачі» — лише заявки, що чекають, з моїх предметів
window.refreshRetakeCounter=function(){
  const cls=getActiveClass(), el=document.getElementById('t-retake-counter');
  if(!el||!cls) return;
  get(ref(db,`retake_requests/${cls}`)).then(snap=>{
    el.textContent=retakeRows(snap.exists()?snap.val():{},cls).filter(r=>r.req.status==='pending').length;
  }).catch(()=>{});
};
// Зі сповіщення чи дзвіночка: потрібний клас — і одразу список заявок
window.openRetakeFor=function(cls){
  const cs=document.getElementById('t-class-selector');
  // Класу вже немає серед моїх (доступ зняли, заміна скінчилася) — не
  // показуємо мовчки список іншого класу
  if(cls&&cs&&![...cs.options].some(o=>o.value===cls)){
    showToast(`ℹ️ ${String(cls).replace('class_','')} клас уже не серед ваших — заявки там розглядає інший учитель`);
    return;
  }
  if(cls&&cs&&cs.value!==cls&&[...cs.options].some(o=>o.value===cls)){
    cs.value=cls;
    try{ localStorage.setItem('push_school_class',cls); }catch(e){}
    if(window.handleClassChange) window.handleClassChange();
  }
  window.openRetakeRequestsModal();
};
window.closeRetakeModal=function(){document.getElementById('retake-modal').style.display='none';};
// ══════════ ATTENDANCE / CLASS MANAGEMENT ══════════
// ВІДМІТКА В СПИСКУ «УЧЕНЬ…» блоку відвідуваності: біля імені — що вже
// відмічено на обраний день («⛔ увесь день», «⛔ урок 2», «⏰ запізнення»),
// щоб не відмічати вдруге й одразу бачити, хто вже є в списку.
// day — attendance/{клас}/{дата}: {учень: {слот: {status}}}.
export function absentSuffix(slots){
  const parts = [];
  for(const sk in (slots || {})){
    const r = slots[sk];
    if(!r || !r.status) continue;
    const where = sk === 'all' ? 'увесь день' : (/^\d+$/.test(sk) ? `урок ${sk}` : sk);
    // Запізнення під ключем «all» — це батьки повідомили «запізниться на 20
    // хвилин»: «запізнення (увесь день)» читалося б як відсутність.
    parts.push(r.status === 'late' ? `⏰ запізнення (${sk === 'all' ? 'зранку' : where})` : `⛔ ${where}`);
  }
  if(!parts.length) return '';
  const all = parts.find(p => p === '⛔ увесь день');
  return ' — ' + (all || parts.slice(0, 2).join(', ') + (parts.length > 2 ? '…' : ''));
}
let attDayMarks = {};
export function annotateAbsentSelect(day){
  if(day !== undefined) attDayMarks = day || {};
  const el = document.getElementById('t-mark-absent-student');
  if(!el) return;
  [...el.options].forEach(o => {
    if(!o.value) return;
    if(o.dataset.base === undefined) o.dataset.base = o.textContent;
    const suf = absentSuffix(attDayMarks[o.value]);
    o.textContent = o.dataset.base + suf;
    o.classList.toggle('is-marked', !!suf);
  });
}
window.annotateAbsentSelect = annotateAbsentSelect;
window.loadStudentsList=function(){get(child(ref(db),`students_list/${getActiveClass()}`)).then(snap=>{const els=['t-student','t-mark-absent-student','t-sticker-student','t-behavior-student','t-student-for-parent'];els.forEach(id=>{const el=document.getElementById(id);if(el)el.innerHTML='<option value="">Учень...</option>';});if(snap.exists())Object.entries(snap.val()).sort((a,b)=>String(a[1]).localeCompare(String(b[1]),'uk')).forEach(([sid,nm])=>{els.forEach(id=>{const el=document.getElementById(id);if(el){const o=document.createElement('option');o.value=sid;o.innerText=nm;el.appendChild(o.cloneNode(true));}});});annotateAbsentSelect();});};
// Populates #t-mark-absent-lesson with this day's lessons (position in
// getTodayLessonsFlattened is the slotKey), so the teacher marks absence
// for their own lesson instead of the whole day. Falls back to the
// currently selected subject (or a generic "all") when no schedule is
// loaded for the date.
// ── ЧИЇ ЦЕ УРОКИ ────────────────────────────────────────────────
// Учитель математики бачив відсутніх з УСІХ уроків класу — і з читання, і
// з фізкультури. Це і зайве, і збиває: він відповідає за свій урок.
// Класний керівник, навпаки, має бачити весь день.

// Заміни на обрану дату: substitutions/{дата}/{клас}/{слот}. Тримаємо поруч,
// бо урок за заміною — це теж «мій урок», хоч у матриці доступу його немає.
let attSubs={};
async function loadAttSubs(cls,date){
  try{
    const s=await get(child(ref(db),`substitutions/${date}/${cls}`));
    attSubs=s.exists()?(s.val()||{}):{};
  }catch(e){ attSubs={}; }
}

// getTodayLessonsFlattened РОЗГОРТАЄ слоти, у яких кілька уроків (підгрупи),
// тому порядковий номер у пласкому списку не дорівнює номеру слота. Ключем
// відсутності служить перший, ключем заміни — другий. Тримаємо обидва.
function daySlotPairs(dayName){
  const out=[];
  const day=(window.schedule&&window.schedule[dayName])||[];
  day.forEach((slot,slotIdx)=>{
    const items=Array.isArray(slot)?slot:((slot&&Object.keys(slot).length>0)?[slot]:[]);
    items.forEach(item=>out.push({item,slotIdx,flatIdx:out.length}));
  });
  return out;
}

// Уроки цього дня, які веде САМЕ цей учитель, з урахуванням замін.
// Одне джерело правди на дві потреби: список для відміток відсутності
// (там потрібні ключі уроків) і сторінка ДЗ (там потрібні предмети).
// Раніше правило «чий це урок» існувало лише всередині myAttendanceSlots,
// і сторінці ДЗ довелося б його переписати — тобто завести другу копію.
//
// mine=false у результаті означає «веде хтось інший»: класному керівнику
// показуємо всі уроки, але позначаємо, які з них його власні.
// СВОЇ ДАТИ МІСЦЬ (date-pick.js). Кожне вікно запису має власний день:
//   'att' — блок відвідуваності; 'qj' — швидкий журнал; 'stu' — вікно учня.
// Поле в шапці кабінету на них більше не впливає.
export const attDate = () => pickedDate('att');
// Дата уроку на вкладці «Урок» (тема, ДЗ, копіювання ДЗ). Поки що — поле в шапці.
export const lessonDate = () => pickedDate('lesson');
export const hwDayDate = () => pickedDate('hwday');
window.lessonDate = lessonDate;
window.attDate = attDate;

export function myLessonsForDay(cls, dateArg){
  const role=currentUserData&&currentUserData.role;
  const seesAll=(role==='class_teacher'||isMasterTeacher(role));
  const dateStr=dateArg||lessonDate();
  const [y,m,d]=String(dateStr||'').split('-');
  if(!y) return [];
  const dn=dayKeys[new Date(y,m-1,d).getDay()];
  const me=String((currentUserData&&currentUserData.email)||'').toLowerCase();
  const anySub=attSubs.any;   // заміна «на предмет», без прив'язки до слота
  const out=[];
  daySlotPairs(dn).forEach(({item,slotIdx,flatIdx})=>{
    // Чергування розгортаємо: «Plastyka / Technika» — це два предмети, і
    // в базу має піти той, який учитель насправді веде. Комбінована назва
    // містить «/» і розірвала б шлях у Firebase (див. expandAltSubjects).
    const names=window.expandAltSubjects?window.expandAltSubjects(item)
                                        :[window.getValidSubjectName(item)].filter(Boolean);
    if(!names.length)return;                         // перерва
    // КЛЮЧ УРОКУ — ЦЕ ЙОГО НОМЕР У РОЗКЛАДІ, А НЕ МІСЦЕ В МАСИВІ.
    //
    // Тут стояло flatIdx+1 — порядкове місце в пласкому списку дня. Але в
    // тому списку разом з уроками лежать перерви й обіди, і кожне з них
    // це місце займає. При звичайному чергуванні «урок — перерва» другий
    // урок опинявся на місці 3, третій — на 5.
    //
    // Помітити було важко, бо у випадайці стояв ПРАВИЛЬНИЙ номер: підпис
    // брався з item.number, а значення — з індексу. Учитель обирав
    // «2. Математика», у базу йшло 3, і батько читав «Урок 3».
    //
    // У перерв number — пробіл, але сюди вони не доходять: вихід по
    // порожньому names стоїть рядком вище. Запасне flatIdx+1 лишається на
    // випадок розкладу без номерів — там зсув можливий, зате ключ буде.
    const key=String(item.number||(flatIdx+1));
    names.forEach(sn=>{
    const sub=attSubs[slotIdx];
    let mine, viaSub=false;
    if(sub){
      // Урок веде заміна: він у того, кого призначили, і НЕ у заміненого.
      mine=(String(sub.subEmail||'').toLowerCase()===me); viaSub=true;
    }else if(anySub&&String(anySub.subject||'').trim().toLowerCase()===sn.trim().toLowerCase()){
      mine=(String(anySub.subEmail||'').toLowerCase()===me); viaSub=true;
    }else{
      mine=!!window.isSubjectAllowed(cls,sn);
    }
      out.push({subject:sn, key, number:item.number||(flatIdx+1), time:item.time||'', mine, viaSub, seesAll});
    });
  });
  return out;
}
// curriculum.js рахує за цим, скільки уроків предмета в день (спарені
// уроки → тема на кожен урок). Імпортувати звідти не може: curriculum.js
// сам імпортується сюди, і коло імпортів зламало б завантаження.
window.myLessonsForDay=myLessonsForDay;

// Набір ключів уроків цього вчителя. null — обмежувати не треба.
function myAttendanceSlots(cls, date=attDate()){
  const role=currentUserData&&currentUserData.role;
  if(role==='class_teacher'||isMasterTeacher(role))return null;
  return new Set(myLessonsForDay(cls, date).filter(l=>l.mine).map(l=>l.key));
}

// Який з уроків іде просто зараз (або найближчий попереду). Час у розкладі
// лежить рядком «08:00-08:45»; на інший день, ніж сьогодні, не гадаємо.
function currentLessonKey(shown){
  const dateStr=attDate();
  if(dateStr!==localDateString) return '';
  const now=new Date().getHours()*60+new Date().getMinutes();
  const parsed=shown.map(l=>{
    const m=/(\d{1,2})[:.](\d{2})\s*[-–—]\s*(\d{1,2})[:.](\d{2})/.exec(l.time||'');
    if(!m) return null;
    return { key:l.key, from:+m[1]*60+ +m[2], to:+m[3]*60+ +m[4] };
  }).filter(Boolean);
  if(!parsed.length) return '';
  const inside=parsed.find(l=>now>=l.from&&now<=l.to);
  if(inside) return inside.key;
  const ahead=parsed.filter(l=>l.from>now).sort((a,b)=>a.from-b.from)[0];
  if(ahead) return ahead.key;
  return parsed.sort((a,b)=>b.to-a.to)[0].key;   // день скінчився — останній урок
}

function buildMarkAbsentLessonOptions(){
  const sel=document.getElementById('t-mark-absent-lesson');
  if(!sel)return;
  const dateStr=attDate();
  const [y,m,d]=dateStr.split('-');const dv=new Date(y,m-1,d);const dn=dayKeys[dv.getDay()];
  const flat=window.getTodayLessonsFlattened(dn);
  const mine=myAttendanceSlots(getActiveClass());
  sel.innerHTML='';
  if(flat.length>0){
    // «УВЕСЬ ДЕНЬ» — ПЕРШИМ ПУНКТОМ, і саме класному керівникові.
    //
    // Дитини часто немає не на уроці, а взагалі: захворіла, поїхала. Тоді
    // відмічати по одному уроку — безглузда робота. Раніше цей варіант
    // з'являвся, лише якщо на день немає розкладу, тож у звичайний день
    // його просто не існувало.
    //
    // Предметникові його не даємо: пропуск усього дня — це рішення про
    // весь день дитини, а він відповідає за свій урок. Він і бачить лише
    // свої уроки — див. myAttendanceSlots.
    if(!mine) sel.innerHTML='<option value="all">Увесь день</option>';

    // ПЕРЕРВИ У СПИСОК НЕ ЙДУТЬ. getValidSubjectName повертає для них null,
    // а запасне «Урок» перетворювало кожну перерву на пункт меню: між
    // математикою та читанням висіли «2. Урок», «4. Урок», ще й із чужими
    // номерами (у перерви свого номера немає, тож підставлявся порядковий).
    // Та сама умова стоїть у myAttendanceSlots — обидва місця мають
    // однаково розуміти, що таке урок.
    // НОМЕР УРОКУ ЛИШЕ З ОДНОГО ДЖЕРЕЛА.
    //
    // Раніше підпис брався з l.number, а значення — з індексу в масиві,
    // де перерви теж займають місця. Два різні числа під одним пунктом:
    // учитель бачив «2», у базу йшло «3». Тепер обидва з key, і розійтися
    // їм більше нема як. Та сама формула стоїть у myLessonsForDay —
    // звідки приходить mine, і порівнювати їх треба однаковими ключами.
    const shown=flat.map((l,i)=>({sn:window.getValidSubjectName(l),key:String(l.number||(i+1)),time:l.time||''}))
      .filter(({sn})=>!!sn)
      .filter(({key})=>!mine||mine.has(key));
    shown.forEach(({sn,key,time})=>{
      sel.innerHTML+=`<option value="${escHtml(key)}">${escHtml(key)}. ${escHtml(sn)}${time?` · ${escHtml(time)}`:''}</option>`;
    });
    // ВІДКРИВАЄМОСЯ НА ТОМУ УРОЦІ, ЩО ЙДЕ ЗАРАЗ.
    //
    // Список щоразу будується наново, тож браузер обирав ПЕРШИЙ пункт. У
    // вчительки з двома однаковими уроками поспіль це означало, що і на
    // другому уроці вікно відкривалося на першому — і відмітка лягала
    // вдруге в той самий ключ. Два уроки, один запис.
    const nowPick=currentLessonKey(shown);
    if(nowPick) sel.value=nowPick;
    if(!shown.length&&mine)
      sel.innerHTML='<option value="all">Увесь день (ваших уроків цього дня немає)</option>';
  } else {
    // Розкладу на цей день немає — відмічаємо ВЕСЬ день.
    //
    // Раніше сюди підставлявся предмет із вкладки «Журнал», і він ставав
    // ключем уроку в записі про відсутність. Тобто те, що вчитель обрав
    // на іншому екрані, мовчки визначало, до якого «уроку» прив'яжеться
    // пропуск. Вигадувати урок, якого немає в розкладі, ми не маємо права.
    sel.innerHTML = '<option value="all">Увесь день (розкладу на цей день немає)</option>';
  }
}
window.teacherMarkAbsent=function(){
  const st=document.getElementById('t-mark-absent-student').value;
  const rs=document.getElementById('t-mark-absent-reason').value;
  const slotKey=document.getElementById('t-mark-absent-lesson')?.value||'all';
  const date=attDate();
  if(!st)return alert('Оберіть учня!');
  if(!confirmAttendanceDate(date))return;
  const status=rs==='запізнення'?'late':'absent';
  // .catch обов'язковий: якщо відмітка не запишеться, учитель має це
  // побачити одразу — інакше він певен, що батьків уже сповістили.
  set(ref(db,`attendance/${getActiveClass()}/${date}/${st}/${slotKey}`),{status,reason:rs,markedBy:'teacher',by:(currentUserData&&currentUserData.email)||'',ts:Date.now()})
  .catch(e=>{alert('Не вдалося відмітити: '+e.message);throw e;})
  .then(()=>{
    showToast(`✅ ${stuName(getActiveClass(), st)} відмічений.`);
    // Сповіщення батькам — саме заради цього випадку push і потрібен:
    // дитина не дійшла до школи, а сім'я про це ще не знає
    // Предмет у сповіщенні беремо з обраного УРОКУ, а не з журналу:
  // інакше батько отримає «відсутній на Читанні» тільки тому, що вчитель
  // хвилину тому дивився Читання на іншій вкладці.
  const lessonSel=document.getElementById('t-mark-absent-lesson');
  const lessonLabel=lessonSel&&lessonSel.selectedIndex>=0
    ? (lessonSel.options[lessonSel.selectedIndex].text||'').replace(/^\d+\.\s*/,'') : '';
  notifyEvent(status==='late'?'late':'absence',{class:getActiveClass(),studentName:stuName(getActiveClass(),st),
    subject:(slotKey==='all'?'':lessonLabel)});
    logAction('attendance',{cls:getActiveClass(),target:stuName(getActiveClass(),st),date,value:status,reason:rs});
    document.getElementById('t-mark-absent-student').value='';
  });
};
window.addStudent=function(){const name=document.getElementById('new-student-name').value.trim();const emailEl=document.getElementById('new-student-email');const email=emailEl?emailKey(emailEl.value):'';if(name){push(ref(db,`students_list/${getActiveClass()}`),name).then(()=>{if(email)set(ref(db,`student_links/${email}`),{studentName:name,class:getActiveClass()});alert("Учня додано!");loadStudentsList();document.getElementById('new-student-name').value='';if(emailEl)emailEl.value='';});}};
// Прив'язка ДОДАЄ дитину до списку, а не замінює його: в одних батьків у школі
// може вчитися кілька дітей. Раніше другий виклик мовчки затирав першу дитину.
// ══════════════════════════════════════════════════════════════════
//  ПРИВʼЯЗКА ПОШТИ БАТЬКІВ ДО УЧНЯ
// ══════════════════════════════════════════════════════════════════
//
// ЩО ЗМІНИЛОСЯ. Раніше тут стояла транзакція на ВЕСЬ вузол
// parent_links/{пошта}: прочитати, дописати дитину, записати назад.
// Для директора це працювало, а для класного керівника — ні, і кнопка
// просто відмовляла в правах. Розширити право на цілий вузол не можна:
// поруч із дітьми там лежить profile — телефони й адреса родини, а в
// списку дітей можуть бути діти ІНШИХ класів.
//
// Тому пишемо не вузол, а ОДИН вільний слот у списку дітей. Правило бази
// дозволяє лише створення (!data.exists()), лише у свій клас і лише під
// тим імʼям, під яким учень записаний у списку класу.
//
// Побічна користь: транзакція більше не потрібна. Якщо два вчителі
// одночасно цілять у той самий слот, другий отримає відмову, а не тихо
// затре першого, — і ми просто спробуємо наступний вільний.
const MAX_KIDS = 6;          // стільки ж, скільки звіряє правило users

// Сирі ключі списку дітей — саме ключі, а не значення: нам потрібно
// знати, які індекси вже зайняті.
function rawKidKeys(node){
  const c = node && node.children;
  if(!c) return [];
  return Array.isArray(c) ? c.map((v,i)=>v?String(i):null).filter(Boolean)
                          : Object.keys(c);
}
function firstFreeSlot(node){
  const used = new Set(rawKidKeys(node));
  for(let i=0;i<MAX_KIDS;i++) if(!used.has(String(i))) return String(i);
  return null;
}

window.linkParent=async function(){
  const raw=document.getElementById('parent-email').value.trim().toLowerCase();
  const e=emailKey(raw);
  const st=document.getElementById('t-student-for-parent').value;
  const cls=getActiveClass();
  const role=document.getElementById('t-parent-role').value;
  if(!e||!st)return alert("Оберіть учня та Email");
  const stNm=stuName(cls,st);
  try{
    const snap=await get(ref(db,`parent_links/${e}`));
    const node=snap.exists()?(snap.val()||{}):{};

    // Старий формат: дитина лежить у корені вузла, списку children немає.
    // Перекласти її в список — означає записати чужий, можливо, клас, а на
    // це в класного керівника права немає (і не має бути). Кажемо прямо.
    if(!node.children && node.studentName){
      return alert('Цей запис зроблено в старому форматі, і додати до нього '
        + 'другу дитину може лише адміністрація школи.\n\nПередайте їй пошту '
        + `${raw} та імʼя учня.`);
    }

    const kids=normalizeChildren(node);
    if(kids.some(k=>k.studentId===st||(k.studentName===stNm&&k.class===cls)))
      return alert("Ця дитина вже привʼязана.");
    const slot=firstFreeSlot(node);
    if(slot===null)
      return alert(`До цієї пошти вже привʼязано ${MAX_KIDS} дітей — більше портал не веде.`);

    await set(ref(db,`parent_links/${e}/children/${slot}`),
      {studentId:st,studentName:stNm,class:cls,role});
    if(window.invalidateParentLinks) window.invalidateParentLinks();

    const total=kids.length+1;
    // Якщо батьки вже заходили — оновлюємо і їхній профіль.
    //
    // Читати users має право лише директор: там персональні дані всіх
    // людей школи. Привʼязку класний керівник зробити може, а оновити
    // чужий профіль — ні. Раніше ця відмова летіла нагору й привʼязка
    // виглядала як провал, хоча головне вже збереглося.
    let profileSynced = true;
    try{
      const us = await getUsersSnap();
      if(us.exists()){
        const u = us.val();
        for(const uid in u){
          if((u[uid].email||'').toLowerCase() === raw && u[uid].role === 'parent'){
            await update(ref(db, `users/${uid}`),
              { children: kids.concat([{studentId:st,studentName:stNm,class:cls,role}]) });
          }
        }
      }
    }catch(err){ profileSynced = false; }
    const syncNote = profileSynced ? ''
      : '\n\nПрофіль батьків оновиться, коли вони наступного разу зайдуть у портал.';
    // Лист батькам — одразу після привʼязки (common.js → inviteParent)
    const mailNote = typeof window.inviteParent==='function' ? '\n\n'+await window.inviteParent(raw) : '';
    alert((total>1
      ? `✅ Додано. Тепер до ${raw} привʼязано дітей: ${total}. Батьки зможуть перемикатися між ними у профілі.`
      : `✅ Email привʼязано!`) + syncNote + mailNote);
    document.getElementById('parent-email').value='';
  }catch(err){
    // Найімовірніша відмова — не свій клас. Кажемо це словами, а не кодом.
    const denied=/permission[_ ]denied/i.test(err&&err.message||'');
    alert(denied
      ? 'Немає прав на цю дію.\n\nПривʼязувати батьків можна лише до учнів '
        + 'СВОГО класу — і це має бути клас, де ви класний керівник. '
        + 'Якщо клас ваш, зверніться до адміністрації: можливо, призначення '
        + 'класного керівника ще не внесено в портал.'
      : 'Помилка: '+err.message);
  }
};
// Підпис над списком. Раніше тут завжди стояло «сьогодні», навіть коли
// вгорі обрано інший день, — учитель бачив чуже слово й вирішував, що
// минулу дату відмітити не можна. Тепер дата видно прямо в заголовку.
// Дата в блоці відвідуваності й дата вгорі сторінки — одна й та сама.
// Порожнє значення означає «поверни на сьогодні»: так кнопка повернення
// не мусить знати, яка сьогодні дата.
// Тепер це власна дата блоку (сфера 'att'), поле в шапці її не змінює.
window.setAttDate = function(value){
  const want = value || localDateString;
  setPickedDate('att', want, {silent:true});
  const el = document.getElementById('t-att-date');
  if(el) el.value = want;
  if(window.listenTeacherAttendance) window.listenTeacherAttendance();
};

// Питаємо ОДИН раз і лише тоді, коли день не сьогоднішній. На сьогодні —
// мовчки: це звичайна робота, і зайве питання її б лише сповільнило.
export function confirmAttendanceDate(date, today = localDateString){
  if(!date || date === today) return true;
  const human = String(date).split('-').reverse().join('.');
  if(date > today)
    return confirm(`Обрана дата — ${human}, це МАЙБУТНІЙ день, а не сьогодні.\n\n`
      + 'Відмітка за нього виглядатиме як справжня: батькам піде сповіщення, '
      + 'а кухня зніме харчування на той день.\n\nВсе одно відмітити на ' + human + '?');
  return confirm(`Обрана дата — ${human}, а не сьогодні.\n\nВідмітити за ${human}?`);
}
window.confirmAttendanceDate = confirmAttendanceDate;

function setAttHeader(limited){
  const h=document.getElementById('t-att-header');
  const hint=document.getElementById('t-att-hint');
  const d=attDate();
  const human=d?d.split('-').reverse().join('.'):'';
  const isToday=d===localDateString;   // це рядок дати, а не функція
  if(h)h.innerText=`🚨 Відвідуваність ${limited?'на ваших уроках':'класу'} — `
    +(isToday?`сьогодні, ${human}`:human);
  // ВІДСУТНІСТЬ ВІДМІЧАЮТЬ ЗАДНІМ ЧИСЛОМ І НАПЕРЕД — І ЦЕ РІЗНІ РЕЧІ.
  //
  // Поле дати вгорі сторінки живе окремо від цього блоку, і його легко
  // лишити на іншому дні. Раніше про це говорила лише ВІДСУТНІСТЬ слова
  // «сьогодні» в заголовку — цього ніхто не помічає.
  //
  // Так класний керівник 16 вересня відмітив чотирьох дітей, а відмітки
  // лягли на 17-те: наступного ранку діти прийшли до школи й були в
  // системі відсутні, батькам пішли push, а кухня зняла обіди. Дізналися
  // про це лише тому, що почали розбиратися вручну.
  // Поле дати поруч із кнопкою «Відмітити» — те саме, що й угорі сторінки.
  // Двох різних дат на одному екрані бути не може: інакше знову вийде, що
  // список показує один день, а відмітка лягає в інший.
  const dateEl = document.getElementById('t-att-date');
  if(dateEl){
    if(dateEl.value !== d) dateEl.value = d;
    dateEl.classList.toggle('other-day', !isToday);
    dateEl.classList.toggle('future-day', d > localDateString);
    dateEl.title = isToday ? 'Сьогодні' : `Ви відмічаєте ${human}, не сьогодні`;
  }
  if(hint){
    const warn = isToday ? ''
      : (d > localDateString
          ? `<b class="att-daywarn future">⚠️ Це МАЙБУТНІЙ день — ${human}. Відмітки за нього побачать як справжні: батькам піде сповіщення, кухня зніме харчування. <button type="button" class="att-today-btn" onclick="setAttDate('')">Повернутися на сьогодні</button></b>`
          : `<b class="att-daywarn past">📅 Ви відмічаєте минулий день — ${human}, не сьогодні. <button type="button" class="att-today-btn" onclick="setAttDate('')">Повернутися на сьогодні</button></b>`);
    hint.innerHTML = warn
      + 'День відмітки — у полі дати внизу блоку. Він же керує списком вище.'
      + (limited?' Показано лише ваші уроки; класний керівник бачить усі.':'');
  }
}

// ЛІЧИЛЬНИК ПОКОЛІНЬ. Стару підписку знімаємо на початку, а нову ставимо
// після await (читання замін). Учитель клацає стрілку дати двічі поспіль —
// виклики переплітаються: обидва знімають ту саму стару підписку, потім
// перший записує свою в teacherAttendanceListener, а другий її затирає.
// Підписка першого лишається живою назавжди — зняти її вже нічим.
//
// Для вчителя мистецької школи й директора це не одна підписка, а
// одинадцять (по класу на кожну), тож кожне таке переплетіння лишає
// одинадцять слухачів, які довічно перемальовують список.
let attGen = 0;
export async function listenTeacherAttendance(){
  const gen = ++attGen;
  const date=attDate();const list=document.getElementById('t-attendance-list');
  if(teacherAttendanceListener){teacherAttendanceListener();teacherAttendanceListener=null;}
  // Заміни читаємо ДО побудови списків: без них учитель, поставлений на
  // заміну, не побачив би уроку, який сьогодні веде саме він.
  await loadAttSubs(getActiveClass(),date);
  if(gen !== attGen) return;   // нас обігнав пізніший виклик
  buildMarkAbsentLessonOptions();
  if(currentUserData.role==='art_school_teacher'){
    document.getElementById('t-att-header').innerText="🚨 Відсутні (Вся школа):";
    // Раніше тут висів слухач на ВЕСЬ вузол attendance: кожна відмітка
    // будь-де в школі змушувала браузер перекачати всю історію. Тепер
    // 11 маленьких слухачів — по одному на клас, лише на обрану дату.
    const allDay = {};
    const unsubs = [];
    const renderAll = () => {
      let h = '';
      for(let i=1;i<=11;i++){
        const d = allDay[`class_${i}`];
        if(!d) continue;
        for(const st in d){
          const slots = d[st];
          for(const sk in slots){
            const r = slots[sk];
            if(!r?.status) continue;
            const bc = r.status==='late'?'badge-late':'badge-absent';
            const lb = r.status==='late'?'Запізнення':'Відсутність';
            const mi = r.markedBy==='teacher'?'👨‍🏫':(r.markedBy==='student'?'🎒':'👪');
            h += `<li style="margin-bottom:7px;border-bottom:1px dashed var(--line-soft);padding-bottom:4px;"><span style="font-size:.75rem;background:var(--brand-ink);color:var(--on-fill);padding:2px 5px;border-radius:4px;margin-right:4px;">${i} Кл</span> <b>${escHtml(stuName(`class_${i}`, st))}</b> <span class="badge ${bc}">${lb}</span> <span style="font-size:.75rem;color:var(--ink-3);">${escHtml(formatAttendanceSlotLabel(sk,r.status))} ${mi}</span></li>`;
          }
        }
      }
      list.innerHTML = h || '<li class="empty-msg">Усі на місці.</li>';
    };
    for(let i=1;i<=11;i++){
      const c = `class_${i}`;
      unsubs.push(onValue(ref(db,`attendance/${c}/${date}`), snap=>{
        allDay[c] = snap.exists() ? snap.val() : null;
        renderAll();
      }, err=>{
        list.innerHTML = `<li class="empty-msg" style="color:var(--danger);">Не вдалося прочитати відвідуваність: ${escHtml(err.message||'')}</li>`;
      }));
    }
    teacherAttendanceListener = () => unsubs.forEach(u=>u());
  }else{
    const cls=getActiveClass();
    const mine=myAttendanceSlots(cls);
    setAttHeader(!!mine);
    annotateAbsentSelect({});   // інший клас чи день — старі позначки прибираємо
    teacherAttendanceListener=onValue(ref(db,`attendance/${cls}/${date}`),snap=>{annotateAbsentSelect(snap.exists()?snap.val():{});list.innerHTML='';if(snap.exists()){const d=snap.val();let h='';for(let st in d){const slots=d[st];for(let sk in slots){const r=slots[sk];if(!r?.status)continue;
      // Чужий урок ховаємо. «all» лишаємо всім: це заявка батьків на цілий
      // день — дитини не буде і на вашому уроці теж.
      if(mine&&sk!=='all'&&!mine.has(String(sk)))continue;const bc=r.status==='late'?'badge-late':'badge-absent';const lb=r.status==='late'?'Запізнення':'Відсутність';const markerIcon=r.markedBy==='teacher'?'👨‍🏫':(r.markedBy==='student'?'🎒':'👪');
      // Зняти можна лише відмітку за ВЕСЬ день і лише класному керівнику
      // чи директору: пропуск окремого уроку лишається за тим, хто його веде.
      const undo=(sk==='all'&&canClearDayAbsence(currentUserData&&currentUserData.role))
        ? ` <button type="button" class="att-undo" onclick="clearDayAbsence('${escJs(cls)}','${escJs(st)}','${escJs(date)}')">Зняти</button>` : '';
      // РЯДОК — ДВІ КОЛОНКИ, А НЕ ПОТІК ТЕКСТУ.
      // Кнопка, вставлена всередину речення, на телефоні опинялася то під
      // іменем, то посеред причини: текст обтікав її як слово. Тепер зліва
      // все про учня, справа кнопка, і вони не залежать одне від одного.
      h+=`<li class="att-item">
        <div class="att-item-main">
          <div class="att-item-head"><b>${escHtml(stuName(cls, st))}</b> <span class="badge ${bc}">${lb}</span></div>
          <div class="att-item-sub">${escHtml(formatAttendanceSlotLabel(sk,r.status))} ${markerIcon}${r.reason?` · ${escHtml(r.reason)}`:''}</div>
          ${attendanceAuthor(r)?`<div class="att-item-who">поставив: ${escHtml(attendanceAuthor(r))}</div>`:''}
        </div>${undo}</li>`;}}list.innerHTML=h||'<li class="empty-msg">Усі на місці.</li>';}else list.innerHTML='<li class="empty-msg">Усі на місці.</li>';}, err=>{list.innerHTML=`<li class="empty-msg" style="color:var(--danger);">Не вдалося прочитати відвідуваність: ${escHtml(err.message||'')}</li>`;});
  }
}
window.listenTeacherAttendance=listenTeacherAttendance;
// ══════════ TEACHER DASHBOARD ══════════
export function loadTeacherDashboard(){
  // «Зараз» — свій урок у вибраному класі (staff-today.js)
  setTimeout(()=>window.renderTeacherNow?.(),0);
  if(window.refreshClassCardsBtn) window.refreshClassCardsBtn(getActiveClass());
  renderNewsFeed('t-news-feed');
  const cls=getActiveClass();const uid=auth.currentUser.uid;
  // Retake counter
  window.refreshRetakeCounter();
  if(window.refreshAltAttention) window.refreshAltAttention();   // «Потребує уваги»: чергування
  Promise.all([get(child(ref(db),`reactions/${cls}`)),get(child(ref(db),`authors/${cls}`)),get(child(ref(db),`comments/${cls}`)),get(child(ref(db),`comment_meta/${cls}`)).catch(()=>null)]).then(([rs,as,cs,ms])=>{
    let cnt=0;window.myDetailedReactions=[];
    // Мій коментар: автор записаний у comment_meta; для старих — за тим, хто вносив ДЗ уроку
    const meta=ms&&ms.exists()?ms.val():{};
    const mine=(d,s,st)=>{const m=meta[d]&&meta[d][s]&&meta[d][s][st];return m?m.by===uid:!!(as.exists()&&as.val()[d]&&as.val()[d][s]===uid);};
    if(rs.exists()){const reactions=rs.val();const comments=cs.exists()?cs.val():{};for(let d in reactions)for(let s in reactions[d])for(let st in reactions[d][s]){/* реакція під ідентифікатором, а старий коментар — під іменем */const ck=(comments[d]&&comments[d][s]&&comments[d][s][st]!==undefined)?st:(window.stuName?.(cls,st)||st);if(!mine(d,s,ck))continue;cnt++;let emoji=reactions[d][s][st];let cm=(comments[d]&&comments[d][s]&&comments[d][s][ck])?comments[d][s][ck]:'Без коментаря';window.myDetailedReactions.push({date:d,subject:s,student:st,emoji,comment:cm});}window.myDetailedReactions.sort((a,b)=>new Date(b.date)-new Date(a.date));}
    document.getElementById('t-karma-counter').innerText=cnt;
  });
  if(currentUserData.role!=='art_school_teacher'){
    const date=localDateString;   // блок так і підписаний: «ДЗ класу сьогодні»
    renderHwList(cls,date,'t-daily-hw-list');
    loadDailyHomeworkSubmissions(cls,date);
  }
  renderBirthdays('t-birthdays',cls,'');
  if(window.renderMonthEvents) window.renderMonthEvents('t-month-events',cls);
  // Запити батьків «💬 Хочу обговорити» — з усіх класів учителя, не лише вибраного
  if(window.renderTalkTeacher) window.renderTalkTeacher('t-talk');
  // Зведення по басейну й автобусу — справа класного керівника: він веде
  // клас. Предметникові воно ні до чого, та й правила бази його не пустять.
  const actCard=document.getElementById('t-activities-card');
  if(actCard){
    const isCT=currentUserData.role==='class_teacher'||isMasterTeacher(currentUserData.role);
    actCard.style.display=isCT?'block':'none';
    if(isCT&&window.renderActivitySummary)window.renderActivitySummary('t-activities','class');
  }
  listenTeacherAttendance();
}
window.loadTeacherDashboard=loadTeacherDashboard;
window.toggleStickerOther=function(){
  const other=document.getElementById('t-sticker-subject')?.value==='Інше',wrap=document.getElementById('t-sticker-other-wrap');
  if(wrap)wrap.style.display=other?'block':'none';
  if(!other){const input=document.getElementById('t-sticker-other');if(input)input.value='';}
};
export function stickerRecord(subject,reason,date,by='',now=Date.now(),batch=''){
  const subj=String(subject||'').trim(),text=String(reason||'').trim();
  if(!subj)throw Error('Оберіть предмет або «Інше»');
  if(subj==='Інше'&&!text)throw Error('Напишіть, за що видається наліпка');
  if(text.length>160)throw Error('Причина наліпки задовга');
  const rec={subject:subj,reason:subj==='Інше'?text:'',date,by,ts:now};
  // Мітка пачки потрібна лише там, де наліпок справді кілька: за нею
  // родина бачить «×4» одним рядком, а не чотири однакові.
  if(batch)rec.batch=String(batch);
  return rec;
}

// ── НАЛІПКИ ПАЧКОЮ ──
//
// Учитель майже ніколи не видає наліпку в момент, коли її заслужили: під
// час уроку не до телефона. Записує потім — «за тиждень назбиралося
// чотири». Клацати «Дати» чотири рази означає чотири окремі дії й шанс
// збитися з ліку, тому кількість вводиться числом.
//
// ЧОМУ ЗАПИСІВ УСЕ ОДНО N, А НЕ ОДИН ІЗ ЧИСЛОМ. Наліпки скрізь
// рахуються як кількість записів: стрічка до призу в кабінеті батьків,
// профіль у «Пушиках», звіти. Один запис із полем count довелося б
// навчитися читати в кожному з цих місць, і будь-яке пропущене показало б
// дитині «1 наліпка» замість пʼяти — рівно там, де вона рахує їх уголос.
export const STICKER_BATCH_MAX = 20;
export function stickerCount(raw){
  const text=String(raw==null?'':raw).trim();
  if(!text)return 1;                       // порожнє поле — звична одна наліпка
  if(!/^\d+$/.test(text))throw Error('Кількість наліпок — ціле число');
  const n=Number(text);
  if(n<1)throw Error('Наліпок має бути щонайменше одна');
  // Верхня межа — не бюрократія: на телефоні легко набрати «55» замість
  // «5», а пачка йде в стрічку до призу одразу вся й скасовується по
  // одній. Двадцять покриває будь-який реальний тиждень.
  if(n>STICKER_BATCH_MAX)throw Error(`За раз можна видати не більше ${STICKER_BATCH_MAX} наліпок`);
  return n;
}
export function stickerWord(n){
  const t=n%10, h=n%100;
  if(t===1&&h!==11)return 'наліпка';
  if(t>=2&&t<=4&&(h<12||h>14))return 'наліпки';
  return 'наліпок';
}
let stickerSaving=false;
// Хтось щойно добрав стрічку — кажемо вчителю окремим тостом, щоб приз
// не пройшов повз. added: {sid: скільки щойно видали}. Читаємо клас один
// раз ПІСЛЯ запису; наліпки під старим ключем-імʼям теж рахуємо.
export async function ribbonToasts(cls, added){
  try{
    const snap=await get(child(ref(db),`stickers/${cls}`));
    const all=snap.exists()?snap.val():{};
    const goal=stickerGoal(cls);
    const done=[];
    for(const [sid,n] of Object.entries(added)){
      if(!n) continue;
      const nm=stuName(cls,sid);
      const keys=new Set([...Object.keys(all[sid]||{}),...(nm&&nm!==sid?Object.keys(all[nm]||{}):[])]);
      const after=ribbonState(keys.size,goal).ribbons, before=ribbonState(keys.size-n,goal).ribbons;
      if(after>before) done.push(`${nm} — ${after}-а`);
    }
    if(done.length) setTimeout(()=>showToast(`🎗️ Зібрано стрічку: ${done.join(', ')}!`),1200);
  }catch(e){ /* тост — приємність, не обовʼязок */ }
}
window.ribbonToasts=ribbonToasts;
window.giveStickerToStudent=async function(){
  if(stickerSaving)return;
  const st=document.getElementById('t-sticker-student').value;
  // Наліпка живе на вкладці «Клас» і не має залежати від предмета, обраного
  // на вкладці «Урок»: це різні екрани, і людина не бачить того селектора.
  const subj=actionSubject('t-sticker-subject');
  const reason=document.getElementById('t-sticker-other')?.value||'';
  const date=pickedDate('stu');const cls=getActiveClass();
  if(!st){showToast('⚠️ Оберіть учня');return;}
  const countEl=document.getElementById('t-sticker-count');
  const btn=document.getElementById('btn-give-sticker');
  let n,record;
  try{
    n=stickerCount(countEl?countEl.value:'');
    const now=Date.now();
    record=stickerRecord(subj,reason,date,auth.currentUser?.uid||'',now,
      n>1?`${now.toString(36)}${Math.random().toString(36).slice(2,7)}`:'');
    // UID лишається для сумісності; ім'я потрібне в історії вчителя.
    record.byName=([currentUserData?.firstName,currentUserData?.lastName].filter(Boolean).join(' ').trim()
      || auth.currentUser?.displayName || currentUserData?.email || auth.currentUser?.email || 'Учитель').slice(0,120);
  }catch(e){showToast('⚠️ '+e.message);return;}
  // Питаємо лише про справді велику пачку: одна-дві наліпки — щоденна
  // дія, і підтвердження щоразу перетворилося б на рефлекс «ОК».
  if(n>=5&&!confirm(`Видати одразу ${n} ${stickerWord(n)} — ${stuName(cls,st)}?`))return;
  stickerSaving=true;if(btn){btn.disabled=true;btn.textContent='⏳';}
  try{
    // Пачка йде ОДНИМ записом у базу, хоч наліпок і кілька: якщо звʼязок
    // урветься посеред циклу з push(), дитина отримає половину пачки, і
    // ніхто про це не дізнається — учитель бачив би «готово».
    const updates={};
    for(let i=0;i<n;i++){
      const key=push(child(ref(db),`stickers/${cls}/${st}`)).key;
      updates[`stickers/${cls}/${st}/${key}`]=record;
    }
    await update(ref(db),updates);
    const other=document.getElementById('t-sticker-other');if(other)other.value='';
    if(countEl)countEl.value='';
    showToast(n>1?`🌟 ${n} ${stickerWord(n)}: ${stuName(cls,st)}!`:`🌟 Наліпка: ${stuName(cls,st)}!`);
    ribbonToasts(cls,{[st]:n});
  }
  catch(e){showToast('⚠️ '+e.message);}
  finally{stickerSaving=false;if(btn){btn.disabled=false;btn.textContent='🌟 Дати';}}
};
let commentSaving=false;
window.saveComment=async function(){
  if(commentSaving)return;
  const st=document.getElementById('t-student').value;
  const subj=document.getElementById('t-subject-for-comment').value;
  const area=document.getElementById('t-comment');
  const cm=area.value.trim(),date=pickedDate('stu'),cls=getActiveClass();
  if(!st||!subj){showToast('⚠️ Оберіть учня та предмет!');return;}
  if(!cm){showToast('⚠️ Введіть коментар!');return;}
  const btn=document.getElementById('btn-save-comment');
  commentSaving=true;if(btn){btn.disabled=true;btn.textContent='⏳ Збереження...';}
  try{
    // Разом із текстом — хто написав (comment_meta): за цим учитель
    // бачить свої коментарі й реакції на них, навіть у «Перерві» чи «ГПД».
    // Новий текст замість старого — стара реакція родини була на ІНШИЙ
    // коментар: прибираємо її, щоб 👍 не опинився під зауваженням.
    // («Переглянуто» вчитель прибрати не може — його відсіює comments-view
    // за часом правки, comment_meta.ts.) Той самий текст — нічого не чіпаємо.
    const prev=await get(child(ref(db),`comments/${cls}/${date}/${subj}/${st}`)).then(x=>x.exists()?x.val():null).catch(()=>null);
    const reset=(prev!==null&&prev!==cm)?{[`student_comments/${cls}/${st}/${date}/${subj}/r`]:null,[`reactions/${cls}/${date}/${subj}/${st}`]:null}:{};
    await update(ref(db),{
      ...reset,
      [`comments/${cls}/${date}/${subj}/${st}`]:cm,
      // Дзеркало для родини: клас цілком їй закритий (student_comments)
      [`student_comments/${cls}/${st}/${date}/${subj}/t`]:cm,
      // Коли написали — для центру сповіщень родини (notif-center.js)
      [`student_comments/${cls}/${st}/${date}/${subj}/ts`]:Date.now(),
      [`comment_meta/${cls}/${date}/${subj}/${st}`]:{by:auth.currentUser.uid,se:emailKey(auth.currentUser.email||''),
        name:[currentUserData?.firstName,currentUserData?.lastName].filter(Boolean).join(' ').slice(0,80)||String(auth.currentUser.email||'').slice(0,80),ts:Date.now()}
    });
  }catch(e){
    showToast('❌ Коментар не збережено: '+(e.message||e));
    return;
  }finally{
    commentSaving=false;if(btn){btn.disabled=false;btn.textContent='💬 Зберегти коментар';}
  }
  if(area.value.trim()===cm)area.value='';
  showToast(`💬 Коментар збережено: ${stuName(cls,st)}`);
  // Текст коментаря не кладемо в сповіщення на екрані блокування.
  notifyEvent('comment',{class:cls,studentName:stuName(cls,st),subject:subj});
  logAction('comment',{cls,target:stuName(cls,st),subject:subj,date});
};
// ══════════ EXAMS ══════════
window.openExamsCalendar=function(){document.getElementById('exams-modal').style.display='flex';document.getElementById('exam-class-label').innerText=document.getElementById('t-class-selector').options[document.getElementById('t-class-selector').selectedIndex].text;document.getElementById('exams-day-details').style.display='none';const mi=document.getElementById('exam-month-select');const dp=localDateString.split('-');mi.value=`${dp[0]}-${dp[1]}`;renderExamsCalendar();};
window.closeExamsModal=function(){document.getElementById('exams-modal').style.display='none';};
window.renderExamsCalendar=function(){const cls=getActiveClass();const ym=document.getElementById('exam-month-select').value;if(!ym)return;const[y,m]=ym.split('-');get(child(ref(db),`exams/${cls}/${y}-${m}`)).then(snap=>{const d=snap.exists()?snap.val():{};let h='<div class="cal-grid">';['Пн','Вт','Ср','Чт','Пт','Сб','Нд'].forEach(d2=>h+=`<div class="cal-header">${d2}</div>`);const dim=new Date(y,parseInt(m),0).getDate();let fd=new Date(y,parseInt(m)-1,1).getDay();if(fd===0)fd=7;for(let i=1;i<fd;i++)h+=`<div></div>`;for(let i=1;i<=dim;i++){const cd=`${y}-${m}-${String(i).padStart(2,'0')}`;const cnt=d[cd]?Object.keys(d[cd]).length:0;const cc=cnt===1?'has-1':cnt>=2?'has-2':'';h+=`<div class="cal-day ${cc}" role="button" tabindex="0" aria-label="Контрольні ${i}.${m}.${y}: ${cnt}" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();this.click()}" onclick="manageDayExams('${cd}')">${i}<br><small style="font-size:.75rem;">${cnt>0?cnt+' к.р.':''}</small></div>`;}h+='</div>';document.getElementById('exams-cal-container').innerHTML=h;});};
window.manageDayExams=function(ds){const cls=getActiveClass();const dd=document.getElementById('exams-day-details');dd.style.display='block';get(child(ref(db),`exams/${cls}/${ds.substring(0,7)}/${ds}`)).then(snap=>{let ex=snap.exists()?snap.val():{};let lh='';for(let s in ex){const me=ex[s]===auth.currentUser.uid;const db2=me?`<button aria-label="Видалити контрольну з ${escHtml(s)}" onclick="deleteExam('${ds}','${escJs(s)}')" style="background:none;border:none;color:var(--danger);cursor:pointer;font-weight:700;padding:0 4px;width:auto;margin:0;font-size:1.1rem;">✖</button>`:'';lh+=`<li style="margin-bottom:7px;display:flex;justify-content:space-between;align-items:center;background:var(--surface);padding:7px 11px;border-radius:8px;border:1px solid var(--line-soft);"><span><b>${escHtml(s)}</b></span>${db2}</li>`;}let h=`<h4 style="margin-top:0;color:var(--warn);border-bottom:1px dashed var(--warn);padding-bottom:9px;">Контрольні: ${ds.split('-').reverse().join('.')}</h4>`;h+=`<ul style="padding-left:0;list-style:none;margin-bottom:13px;">${lh||'<li class="empty-msg">Жодної</li>'}</ul>`;const[yy,mm,dd2]=ds.split('-');const dn=dayKeys[new Date(yy,mm-1,dd2).getDay()];let ds2=new Set();window.getTodayLessonsFlattened(dn).forEach(item=>{const sn=window.getValidSubjectName(item);if(sn)ds2.add(sn);});let fe=currentUserData.role==='teacher'?[...ds2].filter(s=>window.isSubjectAllowed(cls,s)).sort():[...ds2].sort();let so=fe.map(s=>`<option value="${escHtml(s)}">${escHtml(s)}</option>`).join('');if(!so){so='<option disabled>Немає предметів</option>';}h+=`<div style="display:flex;gap:9px;"><select id="exam-add-subj" style="flex:1;margin:0;">${so}</select><button style="background:var(--ok);color:var(--on-fill);width:auto;padding:9px 13px;margin:0;" onclick="addExam('${ds}')">Додати</button></div>`;dd.innerHTML=h;});};
window.addExam=function(ds){const s=document.getElementById('exam-add-subj').value;if(!s)return;const cls=getActiveClass();const ym=ds.substring(0,7);get(child(ref(db),`exams/${cls}/${ym}/${ds}`)).then(snap=>{let cnt=snap.exists()?Object.keys(snap.val()).length:0;if(cnt>=2)return alert('❌ Ліміт: більше 2 контрольних не можна!');set(ref(db,`exams/${cls}/${ym}/${ds}/${s}`),auth.currentUser.uid).then(()=>{renderExamsCalendar();manageDayExams(ds);});});};
window.deleteExam=function(ds,s){const cls=getActiveClass();const p=`exams/${cls}/${ds.substring(0,7)}/${ds}/${s}`;const after=()=>{renderExamsCalendar();manageDayExams(ds);};
  // «Видалено · Повернути» замість мовчазного видалення (undo.js)
  (window.deleteWithUndo?window.deleteWithUndo({paths:{[p]:null},label:`Контрольну прибрано: ${s}`,onUndo:after}):remove(ref(db,p))).then(after).catch(e=>showToast('❌ Не видалено: '+(e.message||'')));};
// ══════════ REACTIONS & WRAPPED (teacher side) ══════════
window.showReactionsDetails=async function(){
  document.getElementById('reactions-modal').style.display='flex';
  const list=document.getElementById('reactions-list');
  list.innerHTML='<p class="empty-msg" style="text-align:center;">⏳ Завантаження імен...</p>';
  if(!window.myDetailedReactions?.length){list.innerHTML='<p class="empty-msg" style="text-align:center;">Немає реакцій.</p>';return;}
  const cls=getActiveClass();
  try{await getStudentDir(cls,true);}
  catch(e){list.innerHTML='<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити імена учнів.</p>';return;}
  // Зведення зверху: скільки яких реакцій. «Засмучені» й «Є питання» —
  // першими: на них варто відповісти.
  const cnt={};window.myDetailedReactions.forEach(r=>cnt[r.emoji]=(cnt[r.emoji]||0)+1);
  const order=['😔','🤔',...COMMENT_REACTS.map(x=>x.e).filter(e=>e!=='😔'&&e!=='🤔')];
  let h=`<div class="cr-sum">${order.filter(e=>cnt[e]).map(e=>`<span class="cr-chip${e==='😔'||e==='🤔'?' warn':''}">${e} ${escHtml(commentReactLabel(e))}: <b>${cnt[e]}</b></span>`).join('')}</div>`;
  h+='<ul style="list-style:none;padding:0;margin:0;">';
  window.myDetailedReactions.forEach(r=>{
    const [y,m,d]=r.date.split('-');
    const resolved=stuName(cls,r.student);
    const name=resolved===r.student&&/^-[A-Za-z0-9_-]{15,}$/.test(r.student)
      ?'Учня немає у списку класу':resolved;
    h+=`<li style="background:var(--surface-2);border:1px solid var(--line-soft);border-radius:8px;padding:11px;margin-bottom:9px;">
      <div style="display:flex;justify-content:space-between;border-bottom:1px dashed var(--line);padding-bottom:4px;margin-bottom:7px;">
        <span style="font-weight:700;color:var(--brand-ink);">${escHtml(name)}</span><span style="font-size:1.3rem;" title="${escHtml(commentReactLabel(r.emoji))}">${escHtml(r.emoji)} <small style="font-size:.72rem;color:var(--ink-2);">${escHtml(commentReactLabel(r.emoji))}</small></span>
      </div>
      <div style="font-size:.78rem;color:var(--ink-3);margin-bottom:4px;">📅 ${d}.${m}.${y} | 📚 ${escHtml(r.subject)}</div>
      <div style="font-size:.88rem;color:var(--ink);background:var(--surface-2);padding:7px;border-radius:6px;font-style:italic;">"${escHtml(r.comment)}"</div>
    </li>`;
  });
  list.innerHTML=h+'</ul>';
};
window.closeReactionsModal=function(){document.getElementById('reactions-modal').style.display='none';};
window.showWeeklyWrapped=function(){confetti({particleCount:200,spread:90,origin:{y:0.6},zIndex:2000});document.getElementById('wrapped-modal').style.display='flex';document.body.style.overflow='hidden';const uid=auth.currentUser.uid;const cls=getActiveClass();Promise.all([get(child(ref(db),`homeworks/${cls}`)),get(child(ref(db),`comments/${cls}`)),get(child(ref(db),`stickers/${cls}`)),get(child(ref(db),`authors/${cls}`))]).then(([hs,cs,ss,as])=>{const a=as.exists()?as.val():{};let hw=0;if(hs.exists()){const d=hs.val();for(let dt in d)for(let s in d[dt])if(a[dt]&&a[dt][s]===uid)hw++;}document.getElementById('w-hw').innerText=hw;let com=0;if(cs.exists()){const d=cs.val();for(let dt in d)for(let s in d[dt])if(a[dt]&&a[dt][s]===uid)com+=Object.keys(d[dt][s]).length;}document.getElementById('w-com').innerText=com;let st=0;if(ss.exists()){const d=ss.val();for(let student in d)for(let k in d[student]){const rec=d[student][k];if(rec&&typeof rec==='object'){if(rec.by===uid)st++;continue;}const[dt,s]=k.split('_');if(a[dt]&&a[dt][s]===uid)st++;}}document.getElementById('w-st').innerText=st;});};
window.closeModal=function(){document.getElementById('wrapped-modal').style.display='none';document.body.style.overflow='';};
// ══════════ ІСТОРІЯ НАЛІПОК У СТАТИСТИЦІ ══════════
// Старі записи можуть бути рядком без автора. Їх не доповнюємо здогадками.
export function stickerStatsEntries(data, issuerNames={}, selfUid='', selfName=''){
  const entries=Object.entries(data||{}).map(([key,value])=>{
    const modern=value&&typeof value==='object';
    const rec=modern?value:{};
    const by=String(rec.by||'');
    const date=String(rec.date||key.slice(0,10));
    const ts=Number(rec.ts)||0;
    return {
      key,date,ts,subject:String(rec.subject||key.split('_').slice(1).join('_')||'Не зазначено'),
      reason:String(rec.reason||''),batch:String(rec.batch||''),
      issuer:String(rec.byName||issuerNames[by]||(by&&by===selfUid?selfName:'')||'Не зазначено в старому записі'),
      count:1,keys:[key]
    };
  });
  entries.sort((a,b)=>(b.ts-a.ts)||b.date.localeCompare(a.date)||b.key.localeCompare(a.key));
  const grouped=[],batches=new Map();
  for(const entry of entries){
    if(entry.batch&&batches.has(entry.batch)){const group=batches.get(entry.batch);group.count++;group.keys.push(entry.key);continue;}
    grouped.push(entry);
    if(entry.batch)batches.set(entry.batch,entry);
  }
  return grouped;
}
function stickerStatsDate(date){
  return /^\d{4}-\d{2}-\d{2}$/.test(date)?date.split('-').reverse().join('.'):'Дата не збережена';
}
function stickerStatsTime(ts){
  if(!Number.isFinite(ts)||ts<=0)return '';
  const d=new Date(ts);
  if(Number.isNaN(d.getTime()))return '';
  return new Intl.DateTimeFormat('uk-UA',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(d);
}
let stickerStatsCache=null;
function renderStickerStatsHistory(data,issuerNames,selfUid,selfName,sid,canManage){
  const entries=stickerStatsEntries(data,issuerNames,selfUid,selfName);
  if(!entries.length)return '<p class="sg-empty">Наліпок поки немає.</p>';
  return `<ol class="sg-history">${entries.map(entry=>`<li>
    <div class="sg-history-date">За дату: ${escHtml(stickerStatsDate(entry.date))}${entry.count>1?` · ×${entry.count}`:''}</div>
    <div><b>${escHtml(entry.subject)}</b>${entry.reason?` · ${escHtml(entry.reason)}`:''}</div>
    <div class="sg-history-meta">Видав: ${escHtml(entry.issuer)} · Видано: ${escHtml(stickerStatsTime(entry.ts)||'час не збережено')}</div>
    ${canManage?`<div class="sg-remove-actions"><button type="button" data-sticker-action="start" data-sid="${escHtml(sid)}" data-key="${escHtml(entry.key)}" data-scope="one">Прибрати 1</button>${entry.count>1?`<button type="button" data-sticker-action="start" data-sid="${escHtml(sid)}" data-key="${escHtml(entry.key)}" data-scope="all">Прибрати всю видачу (×${entry.count})</button>`:''}</div>
    <div class="sg-remove-panel" hidden><label>Причина<select><option value="mistake">Помилково видано</option><option value="behavior">За поведінку</option></select></label><label>Пояснення<input type="text" maxlength="160" placeholder="Обов'язково для поведінки"></label><div class="sg-remove-actions"><button type="button" data-sticker-action="confirm">Підтвердити</button><button type="button" data-sticker-action="cancel">Скасувати</button></div></div>`:''}
  </li>`).join('')}</ol>`;
}
window.openStickerStatsModal=async function(reopenSid=''){
  try{
  document.getElementById('sticker-stats-modal').style.display='flex';
  const list=document.getElementById('sticker-stats-list');
  list.innerHTML='<p class="empty-msg is-loading" style="text-align:center;">⏳ Завантаження...</p>';
  const cls = (currentUserData && (currentUserData.class || (currentUserData.role === 'parent' && (currentUserData.children?.[0]?.class || currentUserData.kids?.[0]?.class)))) || getActiveClass();
  // РОДИНА БАЧИТЬ ЛИШЕ СВОЮ ДИТИНУ. stickers/{клас} тепер читає лише
  // персонал (приватність, 09.10.2026), тож читання всього класу давало
  // батькам «Permission denied». Читаємо листки своєї дитини — під
  // ідентифікатором і під іменем (старі наліпки) — і показуємо одну картку.
  const family=currentUserData?.role==='parent'||currentUserData?.role==='student';
  let students, stickersData;
  if(family){
    const nm=String(currentUserData.studentName||'');
    const keys=[...new Set([window.stuId?.(cls,nm),currentUserData.studentId,nm].filter(Boolean))];
    const snaps=await Promise.all(keys.map(k=>get(child(ref(db),`stickers/${cls}/${k}`)).catch(()=>null)));
    const sid=keys[0]||nm;
    stickersData={};
    keys.forEach((k,i)=>{
      const v=snaps[i]&&snaps[i].exists()?snaps[i].val():null;
      if(!v||typeof v!=='object')return;
      const into=k===nm?nm:sid;                 // під іменем — окремо (так його показує історія)
      stickersData[into]={...(stickersData[into]||{}),...v};
    });
    students=nm||sid?[{sid,nm:nm||sid}]:[];
  }else{
    const [stuSnap,stSnap]=await Promise.all([
      get(child(ref(db),`students_list/${cls}`)),
      get(child(ref(db),`stickers/${cls}`))
    ]);
    students=stuSnap.exists()?Object.entries(stuSnap.val()).map(([sid,nm])=>({sid,nm:String(nm)})):[];
    stickersData=stSnap.exists()?stSnap.val():{};
  }
  if(students.length===0){list.innerHTML='<p class="empty-msg" style="text-align:center;">Учнів немає.</p>';return;}
  const goal=stickerGoal(cls);
  renderStickerGoalBox(cls, goal);
  const activeRole=currentUserData?.role;
  const canManageHistory=['teacher','class_teacher','master_class_teacher','art_school_teacher','music_teacher','director','administrator'].includes(activeRole);
  const canSeeHistory=canManageHistory||activeRole==='parent';
  const issuerNames={};
  if(activeRole==='director'||activeRole==='administrator'){
    try{
      const users=await getUsersSnap();
      if(users.exists())for(const [uid,user] of Object.entries(users.val()))
        issuerNames[uid]=[user.firstName,user.lastName].filter(Boolean).join(' ').trim()||user.email||'';
    }catch(e){/* Учителю глобальний список користувачів не доступний. */}
  }
  const selfName=[currentUserData?.firstName,currentUserData?.lastName].filter(Boolean).join(' ').trim()
    ||currentUserData?.email||'Учитель';
  const stats=students.map(({sid,nm})=>{
    const fromSid = (stickersData[sid] && typeof stickersData[sid] === 'object') ? stickersData[sid] : {};
    const fromNm = (stickersData[nm] && typeof stickersData[nm] === 'object') ? stickersData[nm] : {};
    const combined = { ...fromNm, ...fromSid };
    const origins={};
    Object.keys(fromNm).forEach(key=>origins[key]=nm);
    Object.keys(fromSid).forEach(key=>origins[key]=sid);
    return { sid,name: nm, count: Object.keys(combined).length, records:combined,origins };
  });
  stats.sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'uk'));
  stickerStatsCache={cls,students:Object.fromEntries(stats.map(s=>[s.sid,s]))};
  let h='<ul class="sg-stats-list">';
  stats.forEach((s,i)=>{
    // Стрічки: смужка — лише поточна, зібрані — значками біля лічильника
    const rbs=ribbonState(s.count,goal);
    const pct=rbs.pct;
    const medal=family?'':i===0?'🥇 ':i===1?'🥈 ':i===2?'🥉 ':'';
    const header=`<span class="sg-student-name">${medal}${escHtml(s.name)}</span><span class="sg-count">🌟 ${s.count}${rbs.ribbons?` <span class="sg-rb">${ribbonsHtml(rbs.ribbons)}</span>`:''}</span>`;
    h+=`<li class="sg-student">${canSeeHistory?`<details class="sg-student-details" data-student-sid="${escHtml(s.sid)}"><summary aria-label="Історія наліпок: ${escHtml(s.name)}">${header}</summary>${renderStickerStatsHistory(s.records,issuerNames,auth.currentUser?.uid||'',selfName,s.sid,canManageHistory)}</details>`:`<div class="sg-student-heading">${header}</div>`}
      <div class="sg-progress"><div style="width:${pct}%;"></div></div>
      <div class="sg-target">${rbs.rem}/${goal} до ${rbs.ribbons+1}-ї стрічки</div>
    </li>`;
  });
  h+='</ul>';
  list.innerHTML=h;
  list.onclick=stickerStatsListClick;
  list.onchange=event=>{if(event.target.matches('.sg-remove-panel select')){const panel=event.target.closest('.sg-remove-panel');panel.querySelector('input').required=event.target.value==='behavior';}};
  if(reopenSid)for(const details of list.querySelectorAll('.sg-student-details'))if(details.dataset.studentSid===reopenSid){details.open=true;break;}
  }catch(err){
    console.error('teacher.js → sticker-stats-list', err);
    const box=document.getElementById('sticker-stats-list');
    if(box)box.innerHTML='<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити: '+escHtml((err&&err.message)||'невідома помилка')+'</p>';
  }
};

function stickerStatsListClick(event){
  const button=event.target.closest('button[data-sticker-action]');
  const list=document.getElementById('sticker-stats-list');
  if(!button||!list.contains(button))return;
  event.preventDefault();
  const panel=button.closest('.sg-history li')?.querySelector('.sg-remove-panel');
  if(!panel)return;
  const action=button.dataset.stickerAction;
  if(action==='cancel'){panel.hidden=true;return;}
  if(action==='start'){
    panel.hidden=false;
    panel.dataset.sid=button.dataset.sid;
    panel.dataset.key=button.dataset.key;
    panel.dataset.scope=button.dataset.scope;
    panel.querySelector('select').value='mistake';
    const input=panel.querySelector('input');input.value='';input.required=false;
    panel.querySelector('select').focus();
    return;
  }
  if(action!=='confirm')return;
  const reason=panel.querySelector('select').value;
  const note=panel.querySelector('input').value.trim();
  if(reason==='behavior'&&!note){showToast('⚠️ Напишіть, за яку поведінку забираєте наліпку.');panel.querySelector('input').focus();return;}
  window.removeStickerFromStats(panel.dataset.sid,panel.dataset.key,panel.dataset.scope,reason,note,button);
}
let stickerRemoveSaving=false;
window.removeStickerFromStats=async function(sid,key,scope,reason,note,button){
  const role=currentUserData?.role;
  if(!['teacher','class_teacher','master_class_teacher','art_school_teacher','music_teacher','director','administrator'].includes(role))return;
  if(stickerRemoveSaving)return;
  const cache=stickerStatsCache,student=cache?.students?.[sid];
  if(!student||!['one','all'].includes(scope)||!['mistake','behavior'].includes(reason))return;
  if(reason==='behavior'&&!String(note||'').trim())return showToast('⚠️ Напишіть, за яку поведінку забираєте наліпку.');
  const entry=stickerStatsEntries(student.records).find(item=>item.keys.includes(key));
  if(!entry)return;
  const keys=scope==='all'?entry.keys:[entry.keys[0]];
  const sourceKeys=[...new Set(keys.map(k=>student.origins[k]))];
  if(sourceKeys.some(k=>!k))return;
  stickerRemoveSaving=true;
  if(button)button.disabled=true;
  try{
    // Читаємо поточні записи: поки вікно було відкритим, інший учитель
    // міг уже прибрати наліпку. Такий запис повторно не журналюємо.
    const current=Object.fromEntries(await Promise.all(sourceKeys.map(async sourceKey=>{
      const snap=await get(child(ref(db),`stickers/${cache.cls}/${sourceKey}`));
      return [sourceKey,snap.exists()?snap.val():{}];
    })));
    const removed=[];
    for(const recordKey of keys){
      const sourceKey=student.origins[recordKey];
      const value=current[sourceKey]?.[recordKey];
      if(value===undefined)continue;
      if(JSON.stringify(value)!==JSON.stringify(student.records[recordKey]))throw Error('Список наліпок змінився. Відкрийте його ще раз.');
      removed.push({sourceKey,key:recordKey,value});
    }
    if(!removed.length){showToast('ℹ️ Наліпку вже прибрано.');await window.openStickerStatsModal(sid);return;}
    const now=Date.now();
    const actor=[currentUserData?.firstName,currentUserData?.lastName].filter(Boolean).join(' ').trim()||currentUserData?.email||'Учитель';
    const auditKey=push(ref(db,`audit_log/${localDateString.slice(0,7)}`)).key;
    const patch={};
    removed.forEach(item=>{patch[`stickers/${cache.cls}/${item.sourceKey}/${item.key}`]=null;});
    patch[`audit_log/${localDateString.slice(0,7)}/${auditKey}`]={
      ts:now,uid:auth.currentUser?.uid||'',actor,role,dev:window.deviceId?.()||'',action:'sticker_remove',
      cls:cache.cls,studentId:sid,studentName:student.name,target:student.name,
      subject:entry.subject,date:entry.date,reason,
      note:String(note||'').trim().slice(0,160),count:removed.length,
      value:`${reason==='mistake'?'Помилкова видача':'За поведінку'} · ${removed.length} ${stickerWord(removed.length)}${note?` · ${String(note).trim().slice(0,160)}`:''}`,
      removed:removed.map(item=>({key:item.key,studentKey:item.sourceKey,record:item.value}))
    };
    await update(ref(db),patch);
    showToast(reason==='mistake'?`✅ Помилкову видачу скасовано: ${removed.length}`:`✅ Забрано ${removed.length} ${stickerWord(removed.length)}`);
    await window.openStickerStatsModal(sid);
  }catch(e){showToast('⚠️ Не вдалося прибрати наліпку: '+e.message);}
  finally{stickerRemoveSaving=false;if(button)button.disabled=false;}
};

// ── МЕТА НАЛІПОК ──────────────────────────────────────────────
// Скільки наліпок до призу — вирішує класний керівник свого класу.
// Раніше число 30 було зашите в коді на всю школу, хоча для першого
// й для дев'ятого класу «багато» — це різні числа.
//
// Хто змінює: класний керівник цього класу, директор, майстер-роль.
// Учитель-предметник бачить число, але не міняє: приз — справа класу.
function canSetStickerGoal(cls){
  const role = currentUserData && currentUserData.role;
  if(['director','administrator','master_class_teacher'].includes(role)) return true;
  return !!(window.__isClassTeacherOf && window.__isClassTeacherOf === cls);
}

window.renderStickerGoalBox = function(cls, goal){
  const box = document.getElementById('sticker-goal-box');
  const inp = document.getElementById('sticker-goal-input');
  const note = document.getElementById('sticker-goal-note');
  if(!box || !inp) return;
  const may = canSetStickerGoal(cls);
  box.style.display = may ? 'block' : 'none';
  inp.value = goal;
  inp.disabled = !may;
  const btn = box.querySelector('button');
  if(btn) btn.style.display = may ? '' : 'none';
  if(note) note.textContent = may
    ? 'Це число бачать учні та батьки на смужці прогресу. Змінюється лише для цього класу.'
    : 'Мету призу задає класний керівник цього класу.';
};

window.saveStickerGoal = async function(){
  const cls = getActiveClass();
  const inp = document.getElementById('sticker-goal-input');
  const n = parseInt(inp.value, 10);
  if(!Number.isFinite(n) || n < 1 || n > 500)
    return alert('Вкажіть число від 1 до 500.');
  try{
    await set(ref(db, `sticker_goal/${cls}`), n);
    logAction('settings', { value: `мета наліпок ${cls}: ${n}` });
    showToast(`✅ Мета: ${n} наліпок`);
    openStickerStatsModal();
  }catch(e){
    alert('Не вдалося зберегти: ' + e.message
      + '\n\nЯкщо тут «PERMISSION_DENIED» — перевірте, чи опубліковано правила бази: вузол sticker_goal новий.');
  }
};

window.closeStickerStatsModal=function(){document.getElementById('sticker-stats-modal').style.display='none';};

// ══════════════════════════════════════════════════════════════════
//  ДЗ НА ДЕНЬ: усі уроки вчителя одним екраном
// ══════════════════════════════════════════════════════════════════
//
// НАВІЩО. Учитель заповнює не «урок», а кінець дня: у нього чотири уроки,
// і він хоче пройти їх поспіль. Досі для кожного треба було перемикати
// предмет угорі, заповнювати, зберігати й перемикати знову — при чотирьох
// уроках це чотири кола по тій самій сторінці.
//
// Тут усі його уроки цього дня — згорнутими рядками. Заповнене позначено
// галочкою, після збереження рядок згортається сам. Тема уроку лишається
// на подробній сторінці: вона тягне за собою план і облік годин з
// лімітами, а це обережна операція, і мішати її зі швидким заповненням
// не варто.
//
// ЩО ТУТ НЕОЧЕВИДНОГО. Якщо відкрити три рядки, поправити всі три й
// зберегти один — два лишаться незбереженими. Тому кожен рядок стежить за
// змінами й показує «змінено, не збережено», а сторінка попереджає при
// спробі піти.

let hwDayState = {};   // {предмет: {saved:bool, dirty:bool}}

export async function renderTeacherHwDay(){
  const box=document.getElementById('t-hw-day');
  if(!box) return;
  const cls=getActiveClass();
  mountDatePicks(box.parentElement||undefined);
  const date=hwDayDate();
  hwDayShown=date;
  if(!cls||!date){ box.innerHTML='<p class="empty-msg">Оберіть клас і дату.</p>'; return; }
  box.innerHTML='<p class="empty-msg is-loading">Завантаження...</p>';

  try{
    // Заміни потрібні ДО побудови списку: учитель на заміні має бачити
    // урок, який сьогодні веде саме він.
    await loadAttSubs(cls,date);
    // СПАРЕНІ УРОКИ — ОДИН РЯДОК.
    //
    // Математика двічі поспіль — звична річ. Але завдання в базі лежить
    // за предметом і датою: homeworks/{клас}/{дата}/{предмет}, тобто
    // місце для нього ОДНЕ. Два рядки писали б у той самий вузол і тихо
    // затирали один одного, а вчитель бачив би два однакових бланки й не
    // розумів, чому зникає введене. Тому зводимо в один рядок і показуємо
    // обидва номери уроків.
    const byName=new Map();
    myLessonsForDay(cls, date).filter(l=>l.mine).forEach(l=>{   // уроки дня «ДЗ на день», не вкладки «Урок»
      const prev=byName.get(l.subject);
      if(prev){ prev.numbers.push(l.number); prev.viaSub=prev.viaSub||l.viaSub; }
      else byName.set(l.subject, {...l, numbers:[l.number]});
    });
    const lessons=[...byName.values()];
    if(!lessons.length){
      box.innerHTML='<p class="empty-msg">Цього дня у вас немає уроків у цьому класі.</p>';
      return;
    }
    // Одне читання на весь день і одне на підручники — замість читання
    // на кожен предмет окремо.
    const [hwSnap,tbSnap]=await Promise.all([
      get(child(ref(db),`homeworks/${cls}/${date}`)),
      get(child(ref(db),`textbooks/${cls}`)).catch(()=>null)
    ]);
    const saved=hwSnap.exists()?(hwSnap.val()||{}):{};
    const allBooks=(tbSnap&&tbSnap.exists())?tbSnap.val():{};

    clearAllHwAudioPreviews();
    hwDayState={};
    box.innerHTML=lessons.map((l,i)=>{
      const rec=saved[l.subject]||null;
      // Наявні вкладення тримаємо в стані рядка. Інакше при повторному
      // збереженні вони б зникли: запис іде цілком, і порожній список
      // фото затер би те, що вчитель приклав учора.
      const have=(rec&&Array.isArray(rec.images))?rec.images:[];
      hwDayState[l.subject]={saved:!!rec, dirty:false, images:have};
      const id=`hwd-${i}`;
      const books=(function(){
        const k=subjKey(l.subject);
        const node=allBooks[k]||{};
        return Object.entries(node).map(([key,b])=>({key,...b})).filter(b=>b.title);
      })();
      const bookOpts=['<option value="">— не вказувати —</option>']
        .concat(books.map(b=>`<option value="${escHtml(b.title)}" data-url="${escHtml(b.url||'')}"${
          rec&&rec.book&&rec.book.title===b.title?' selected':''}>${escHtml(b.title)}</option>`)).join('');

      return `
      <div class="hwd-row${rec?' done':''}" id="${id}-row" data-subject="${escHtml(l.subject)}">
        <button type="button" class="hwd-head" onclick="hwdToggle('${id}')">
          <span class="hwd-mark">${rec?'✓':'○'}</span>
          <span class="hwd-name">${escHtml(l.numbers.join(', '))}. ${escHtml(l.subject)}${
            l.numbers.length>1?' <span class="hwd-dbl">спарені</span>':''}</span>
          ${l.viaSub?'<span class="hwd-sub">заміна</span>':''}
          <span class="hwd-state" id="${id}-state">${rec?'задано':'не задано'}</span>
          <span class="hwd-donecnt" id="${id}-donecnt" hidden role="link" tabindex="0" title="Хто позначив виконаним"
                onclick="event.stopPropagation();openHwDoneView({cls:'${escJs(cls)}',date:'${escJs(date)}',subj:'${escJs(l.subject)}'})"
                onkeydown="if(event.key==='Enter'){event.preventDefault();event.stopPropagation();this.click();}"></span>
          <span class="hwd-chev">▾</span>
        </button>
        <div class="hwd-body" id="${id}-body" style="display:none;">
          <label>Домашнє завдання</label>
          <textarea id="${id}-text" rows="2" placeholder="Введіть ДЗ..."
                    oninput="hwdDirty('${id}')">${escHtml(rec?(rec.text||''):'')}</textarea>
          <label>📘 Підручник</label>
          <select id="${id}-book" onchange="hwdDirty('${id}')">${bookOpts}</select>
          <label>📄 Сторінки / вправи</label>
          <input type="text" id="${id}-pages" placeholder="напр. с. 45, вправи 3–5"
                 value="${escHtml(rec?(rec.pages||''):'')}" oninput="hwdDirty('${id}')">
          <label>🎯 Тренажери</label>
          <div class="tr-hw-row" style="margin-top:3px;">
            <div id="${id}-trainers" class="tr-hw-chips"></div>
            <button type="button" class="tr-hw-add" onclick="pickHwTrainer('${id}','${escJs(l.subject)}')">🎯 Додати тренажер</button>
          </div>
          <label>📎 Фото або файл</label>
          <!-- Нативну кнопку вибору файлу малює браузер, і напис на ній —
               мовою браузера. Тому input сховано, а видима кнопка — label. -->
          <input type="file" id="${id}-file" class="hw-file-input" multiple
                 accept="image/*,audio/*,.doc,.docx,.xls,.xlsx,.csv,.mp3,.m4a,.wav,.ogg,.oga,.aac,.flac,.webm,.opus"
                 onchange="hwdFilesPicked('${id}')">
          <div class="hw-file-row">
            <label for="${id}-file" class="hw-file-btn">📂 Обрати файли</label>
            <span id="${id}-fname" class="hw-file-name">Файл не обрано</span>
          </div>
          <div id="${id}-audio-preview" class="hw-audio-preview"></div>
          <div id="${id}-saved-files" class="hw-saved-list">${hwSavedAttachmentsHtml(have,'hwdRemoveAttachment',id)}</div>
          <p class="hw-file-hint">Фото, аудіо (MP3, M4A, WAV, OGG, AAC), документ
            (DOC, DOCX) або таблиця (XLS, XLSX, CSV). До ${HW_FILE_MAX_MB} МБ на файл (великі фото портал зменшить сам).
            Нові файли додаються до збережених; непотрібні видаляються кнопкою ✕.</p>
          <div class="hwd-actions">
            <span class="hwd-dirty" id="${id}-dirty"></span>
            <button type="button" class="qa-btn qa-save" id="${id}-save"
                    onclick="hwdSave('${id}')">💾 Зберегти</button>
          </div>
        </div>
      </div>`;
    }).join('') + `<p class="hwd-hint">Заповнене позначається галочкою й згортається.
        Тема уроку — на вкладці «Урок».</p>`;
    lessons.forEach((l,i)=>window.setHwTrainers?.(`hwd-${i}`,(saved[l.subject]&&saved[l.subject].trainers)||[]));
    // ✓ Скільки учнів позначили ДЗ виконаним (hw_done — пишуть родини).
    // Без очікування: рядки вже на екрані, число дописується, коли прийде.
    Promise.all([get(child(ref(db),`hw_done/${cls}/${date}`)).catch(()=>null),getStudentDir(cls).catch(()=>null)]).then(([ds,dir])=>{
      // Поки читали, учитель перейшов на інший день чи клас — числа чужі
      if(hwDayDate()!==date||getActiveClass()!==cls)return;
      const v=ds&&ds.exists()?(ds.val()||{}):{}, total=dir?Object.keys(dir.byId||{}).length:0;
      lessons.forEach((l,i)=>{
        const el=document.getElementById(`hwd-${i}-donecnt`);
        if(!el||!saved[l.subject])return;
        // Унікальні учні: позначка під імʼям і під ідентифікатором — одна дитина
        const n=new Set(Object.keys(v[subjKey(l.subject)]||{}).map(k=>window.canonSid?window.canonSid(dir,k):k)).size;
        el.textContent=`✓ ${n}${total?'/'+total:''}`;
        el.title=`Позначили «виконано»: ${n}${total?' з '+total:''} — натисніть, щоб побачити хто`;
        el.hidden=false;
      });
    });
  }catch(e){
    console.error('ДЗ на день:',e);
    box.innerHTML=`<p class="empty-msg" style="color:var(--danger);">Не вдалося завантажити: ${escHtml(e.message||'')}</p>`;
  }
}
window.renderTeacherHwDay=renderTeacherHwDay;

// ── ОНОВЛЕННЯ ПРИ ЗМІНІ ДАТИ ЧИ КЛАСУ ───────────────────────────
//
// Сторінка малювалася лише при натисканні на вкладку. Тож змінивши дату
// або клас, учитель лишався з уроками попереднього дня — і мусив піти на
// іншу вкладку й повернутися, щоб побачити правильні.
//
// Перемальовуємо тільки коли вкладку ВИДНО: інакше кожна зміна дати
// тягла б зайве читання в фоні. А якщо в рядках є незбережене —
// попереджаємо, бо перемальовування його втратить.
window.refreshHwDayIfOpen=function(){
  const box=document.getElementById('t-hw-day');
  if(!box||box.offsetParent===null) return;
  if(Object.values(hwDayState).some(v=>v&&v.dirty))
    showToast('⚠️ Незбережені зміни в ДЗ скинуто');
  renderTeacherHwDay();
};

window.hwdToggle=function(id){
  const b=document.getElementById(id+'-body');
  if(!b) return;
  b.style.display = b.style.display==='none' ? 'block' : 'none';
};

// Позначка «змінено, не збережено». Без неї відкриті рядки виглядають
// однаково, і людина йде зі сторінки, впевнена, що все записала.
window.hwdDirty=function(id){
  const row=document.getElementById(id+'-row');
  const mark=document.getElementById(id+'-dirty');
  if(mark) mark.textContent='● змінено, не збережено';
  if(row){ row.classList.add('dirty'); const s=row.dataset.subject;
           if(hwDayState[s]) hwDayState[s].dirty=true; }
};

function renderHwdSavedAttachments(id,urls){
  const box=document.getElementById(id+'-saved-files');
  if(box)box.innerHTML=hwSavedAttachmentsHtml(urls,'hwdRemoveAttachment',id);
}
window.hwdRemoveAttachment=function(id,index){
  const row=document.getElementById(id+'-row');if(!row)return;
  const state=hwDayState[row.dataset.subject];
  if(!state||index<0||index>=state.images.length)return;
  state.images.splice(index,1);renderHwdSavedAttachments(id,state.images);hwdDirty(id);
  const mark=document.getElementById(id+'-dirty');
  if(mark)mark.textContent='● вкладення буде видалено після збереження';
};

// Перевірка файлів одразу при виборі — щоб не дізнатися про неправильний
// формат уже після того, як завдання написане й натиснуто «Зберегти».
window.hwdFilesPicked=function(id){
  const input=document.getElementById(id+'-file');
  const lbl=document.getElementById(id+'-fname');
  const files=Array.from((input&&input.files)||[]);
  if(!files.length){ clearHwAudioPreview(id+'-audio-preview');if(lbl){lbl.textContent='Файл не обрано';lbl.style.color='var(--ink-3)';} return; }
  const bad=files.filter(f=>!HW_FILE_EXT.includes(fileExt(f.name)));
  // Фото стискаємо перед відправкою (uploadToCloudinary) — для них межа більша
  const big=files.filter(f=>f.size>(/^image\/(jpeg|png|webp|heic|heif)$/i.test(f.type||'')?40:HW_FILE_MAX_MB)*1024*1024);
  if(bad.length||big.length){
    input.value='';
    clearHwAudioPreview(id+'-audio-preview');
    if(lbl){ lbl.style.color='var(--danger)';
      lbl.textContent=bad.length
        ? `Не підходить: ${bad.map(f=>f.name).join(', ')}`
        : `Завеликий файл: ${big.map(f=>f.name).join(', ')} — понад ${HW_FILE_MAX_MB} МБ`; }
    return;
  }
  if(lbl){ lbl.style.color='var(--ok)';
    lbl.textContent=files.length===1?files[0].name:`Обрано файлів: ${files.length}`; }
  showHwAudioPreview(input,id+'-audio-preview');
  hwdDirty(id);
};

window.hwdSave=function(id){
  const row=document.getElementById(id+'-row');
  if(!row) return;
  const subject=row.dataset.subject;
  const cls=getActiveClass();
  const date=hwDayDate();
  const text=(document.getElementById(id+'-text')?.value||'').trim();
  const pages=(document.getElementById(id+'-pages')?.value||'').trim();
  const sel=document.getElementById(id+'-book');
  const opt=sel&&sel.selectedIndex>=0?sel.options[sel.selectedIndex]:null;
  const bookTitle=sel?sel.value:'';
  const bookUrl=opt?(opt.getAttribute('data-url')||''):'';

  return runSave(id+'-save','💾 Зберегти', null, async()=>{
    // Те саме правило, що й на подробній сторінці: якщо поле ДЗ порожнє,
    // а підручник зі сторінками вказані — вони і є завдання.
    let hwText=text;
    if(!hwText&&(bookTitle||pages))
      hwText=(bookUrl&&pages)?pages:[bookTitle,pages].filter(Boolean).join(' — ');

    // Нові вкладення ДОДАЮТЬСЯ до списку. Видалення вчитель робить окремою
    // кнопкою в картці файла й підтверджує звичайним збереженням ДЗ.
    const fileInput=document.getElementById(id+'-file');
    let images=(hwDayState[subject]&&hwDayState[subject].images)||[];
    if(fileInput&&fileInput.files.length>0){
      const dm=document.getElementById(id+'-dirty');
      if(dm) dm.textContent='⏳ Завантаження файлів...';
      let uploaded;
      try{ uploaded=await Promise.all(Array.from(fileInput.files).map(file=>uploadToCloudinary(file))); }
      catch(e){ if(dm) dm.textContent='❌ '+e.message; throw e; }   // не лишати «Завантаження...» назавжди
      images=[...images,...uploaded];
    }

    const hwRef=ref(db,`homeworks/${cls}/${date}/${subject}`);
    const existed=(await get(hwRef)).exists();
    const trainers=window.getHwTrainers?.(id)||[];
    if(!hwText&&images.length===0&&!trainers.length){
      if(!existed){showToast('⚠️ Завдання порожнє');return false;}
      const hwPaths={[`homeworks/${cls}/${date}/${subject}`]:null,[`authors/${cls}/${date}/${subject}`]:null};
      if(window.deleteWithUndo){
        // Перемальовуємо рядки дня: стан рядка (фото, «задано») — з бази
        await window.deleteWithUndo({paths:hwPaths,label:`ДЗ видалено: ${subject}`,onUndo:()=>{window.renderTeacherHwDay?.();loadTeacherDashboard();}});
      } else await update(ref(db),hwPaths);
      row.classList.remove('done','dirty');hwDayState[subject]={saved:false,dirty:false,images:[]};
      renderHwdSavedAttachments(id,[]);
      const mk=row.querySelector('.hwd-mark');if(mk)mk.textContent='○';
      const st=document.getElementById(id+'-state');if(st)st.textContent='не задано';
      const dm=document.getElementById(id+'-dirty');if(dm)dm.textContent='';
      if(!window.deleteWithUndo)showToast(`✅ ${subject}: порожнє ДЗ видалено`);return false;
    }
    const rec={text:hwText, images, ts:Date.now()};
    if(bookTitle&&bookUrl) rec.book={title:bookTitle,url:bookUrl};
    if(pages) rec.pages=pages;
    if(trainers.length) rec.trainers=trainers;
    await set(hwRef,rec);
    await set(ref(db,`authors/${cls}/${date}/${subject}`),auth.currentUser.uid);
    if(!existed) notifyEvent('homework',{class:cls,subject,date}).catch(()=>{});

    // Успіх: галочка, згортаємо, знімаємо позначку про зміни.
    row.classList.add('done'); row.classList.remove('dirty');
    hwDayState[subject]={saved:true, dirty:false, images};
    renderHwdSavedAttachments(id,images);
    // Поле вибору очищаємо, а підпис показує, скільки тепер прикріплено:
    // інакше при наступному збереженні ті самі файли завантажилися б удруге.
    if(fileInput) fileInput.value='';
    clearHwAudioPreview(id+'-audio-preview');
    const fn=document.getElementById(id+'-fname');
    if(fn){ fn.style.color='var(--ink-3)';fn.textContent='Файл не обрано'; }
    const mk=row.querySelector('.hwd-mark'); if(mk) mk.textContent='✓';
    const st=document.getElementById(id+'-state'); if(st) st.textContent='задано';
    const dm=document.getElementById(id+'-dirty'); if(dm) dm.textContent='';
    const body=document.getElementById(id+'-body'); if(body) body.style.display='none';
    showToast(`✅ ${subject}: ДЗ збережено`);
    return false;                     // власне повідомлення вже показали
  });
};

// Попередження при спробі піти з незбереженими змінами. Браузер показує
// своє вікно; текст задати не можна, але сам факт зупинки — головне.
window.addEventListener('beforeunload',(e)=>{
  if(Object.values(hwDayState).some(v=>v&&v.dirty)){ e.preventDefault(); e.returnValue=''; }
});

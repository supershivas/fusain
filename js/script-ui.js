// Mode scénario : liste des histoires et page d'écriture (une étape à la fois, minuteur de 10 minutes).
import { STEPS, STATUS, MAX_CASES, MAX_ACTIVE, stepOf, newScript, newCase, newLine, newScriptPage, normalizeScript, listScripts, getScript, updateScript, saveScript, scriptText } from './script-store.js';
import { linkedProject, createBoards, updateBoards, DEFAULT_CASES } from './script-bridge.js';
import { FORMATS } from './model.js';
import { getThumb } from './store.js';
import { openModal, confirmModal, promptModal, esc, icon, $, $$, formatDate } from './ui-core.js';
import { syncSoon, signedIn, deleteRemoteScript } from './sync.js';
import { toast } from './toast.js';

const SESSION_MS = 10 * 60000;
let box = null, doc = null, tab = 'graine', board = null, saveTimer = null, pending = false;
let timer = null;   // { id, step, start, end, tick } : une seule séance à la fois, elle survit au changement de page

const plural = (n, s, p = s + 's') => `${n} ${n > 1 ? p : s}`;
const openScript = id => { location.hash = '#/s/' + id; };

// ───────────────────────── Liste ─────────────────────────

export async function renderScripts(root) {
  const recs = (await listScripts()).sort((a, b) => b.updatedAt - a.updatedAt);
  const live = recs.filter(r => !r.doc.deleted), trash = recs.filter(r => r.doc.deleted);
  const group = st => {
    const list = live.filter(r => (r.doc.status || 'active') === st);
    return list.length ? `<h2 class="sc-group">${STATUS[st]}</h2><div class="sc-list">${list.map(row).join('')}</div>` : '';
  };
  root.onclick = null;
  root.innerHTML = `<div class="home"><div class="home-inner sc-inner">
    <h1>Mes scénarios</h1>
    <p class="lede">Dix minutes, un seul petit geste, et on s'arrête.</p>
    <div class="home-actions"><button class="btn primary" type="button" data-sc="new">${icon('plus')} Nouvelle histoire</button></div>
    ${live.length ? group('active') + group('pause') + group('done')
      : `<div class="empty">${icon('seeding')}<p>Aucune histoire pour l'instant.</p><p>Commence par une image et une question.</p></div>`}
    ${trash.length ? `<div class="trash-head">${icon('trash')} Corbeille (${trash.length})</div><div class="sc-list">${trash.map(r => `<div class="sc-row"><div class="sc-open"><b>${esc(r.doc.title)}</b></div>
      <button class="btn small" type="button" data-sc="restore" data-id="${r.id}">Restaurer</button><button class="btn small danger" type="button" data-sc="purge" data-id="${r.id}">Supprimer</button></div>`).join('')}</div>` : ''}
  </div></div>`;
  $('.home', root).onclick = async e => {
    const el = e.target.closest('[data-sc]');
    if (!el) return;
    const id = el.dataset.id, act = el.dataset.sc;
    if (act === 'new') newStory(live.filter(r => r.doc.status === 'active').length);
    else if (act === 'open') openScript(id);
    else if (act === 'menu') rowMenu(id, root);
    else if (act === 'restore') { await patch(id, { deleted: false }); toast('Histoire restaurée.'); renderScripts(root); }
    else if (act === 'purge' && await confirmModal({ title: 'Supprimer définitivement', message: 'Ce scénario sera effacé sur tous tes appareils. Les planches déjà créées restent dans « Dessin ».', confirm: 'Supprimer', danger: true })) {
      try { await deleteRemoteScript(id); await updateScript(id, () => false); } catch (err) { toast('Suppression impossible : ' + err.message, { type: 'error' }); }
      renderScripts(root);
    }
  };
}

function row(r) {
  const d = r.doc, i = STEPS.findIndex(s => s.id === stepOf(d.step).id), st = STEPS[i], n = (d.sessions || []).length;
  return `<div class="sc-row">
    <button class="sc-open" type="button" data-sc="open" data-id="${r.id}" aria-label="Ouvrir ${esc(d.title)}">
      <b>${esc(d.title)}</b>
      <span class="sc-prog" aria-hidden="true">${STEPS.map((s, j) => `<i class="${d.status === 'done' || j < i ? 'ok' : j === i ? 'on' : ''}"></i>`).join('')}</span>
      <span class="sc-sub">${d.status === 'done' ? 'Finie' : `${icon(st.icon)} ${st.name}`} · ${n ? plural(n, 'séance') : 'pas encore commencée'} · ${formatDate(d.updatedAt)}</span>
      ${d.next ? `<span class="sc-next">${icon('arrow-right')} ${esc(d.next)}</span>` : ''}
    </button>
    <button class="icon-btn icon-only" type="button" data-sc="menu" data-id="${r.id}" aria-label="Options de ${esc(d.title)}">${icon('dots')}</button>
  </div>`;
}

async function newStory(active) {
  const title = await promptModal({ title: 'Nouvelle histoire', label: 'Titre provisoire', confirm: 'Commencer' });
  if (title === null) return;
  const d = newScript(title);
  await saveScript(d); syncSoon();
  if (active >= MAX_ACTIVE) toast(`Tu as déjà ${active} histoires en cours : mets-en une en pause pour ne pas te disperser.`, { duration: 7000 });
  openScript(d.id);
}

// Change quelques champs d'un scénario enregistré (liste, menus).
async function patch(id, fields) {
  const rec = await getScript(id);
  if (!rec) return;
  await saveScript({ ...normalizeScript(rec.doc), ...fields }); syncSoon();
}

async function rowMenu(id, root) {
  const rec = await getScript(id);
  if (!rec) return;
  const st = rec.doc.status || 'active';
  const m = openModal({ title: rec.doc.title, narrow: true, body: `<div class="sc-menu">
    <button class="btn" type="button" data-m="rename">${icon('pencil')} Renommer</button>
    ${st !== 'active' ? `<button class="btn" type="button" data-m="active">${icon('player-play')} Reprendre</button>` : ''}
    ${st === 'active' ? `<button class="btn" type="button" data-m="pause">${icon('player-pause')} Mettre en pause</button>` : ''}
    ${st !== 'done' ? `<button class="btn" type="button" data-m="done">${icon('check')} Marquer comme finie</button>` : ''}
    <button class="btn danger" type="button" data-m="trash">${icon('trash')} Mettre à la corbeille</button></div>` });
  m.el.addEventListener('click', async e => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    const act = b.dataset.m;
    m.close();
    if (act === 'rename') {
      const title = await promptModal({ title: 'Renommer l\'histoire', label: 'Titre', value: rec.doc.title });
      if (title) await patch(id, { title });
    } else if (act === 'trash') {
      await patch(id, { deleted: true });
      toast('Histoire placée dans la corbeille.', { actionLabel: 'Annuler', duration: 8000, onAction: async () => { await patch(id, { deleted: false }); if ($('.sc-inner', root)) renderScripts(root); } });
    } else await patch(id, { status: act });
    renderScripts(root);
  });
}

// ───────────────────────── Page d'écriture ─────────────────────────

export const currentScript = () => doc;
export const scriptPending = () => pending;

export async function mountScript(root, id) {
  const rec = await getScript(id);
  if (!rec || rec.doc.deleted) return false;
  const again = doc && doc.id === id;
  doc = normalizeScript(JSON.parse(JSON.stringify(rec.doc)));
  if (!again) tab = stepOf(doc.step).id;
  board = await linkedProject(doc);
  root.onclick = null;
  root.innerHTML = `<div class="home sc-page"><div class="sc-inner">
    <input class="sc-title" type="text" data-f="title" value="${esc(doc.title)}" maxlength="120" aria-label="Titre de l'histoire" placeholder="Sans titre">
    <div class="sc-session" id="sc-session"></div>
    <nav class="sc-steps" id="sc-steps" aria-label="Étapes"></nav>
    <div class="sc-cols"><section class="sc-body" id="sc-body"></section><aside class="sc-memo" id="sc-memo"></aside></div>
  </div></div>`;
  box = $('.sc-page', root);
  // pas « change » : il part aussi quand un champ actif est retiré de la page, et écrirait l'ancien texte dans la version relue
  box.addEventListener('input', onInput);
  box.addEventListener('click', onClick);
  box.addEventListener('keydown', onKey);
  render();
  if (timer) timer.tick = setInterval(renderSession, 1000);
  return true;
}

export async function unmountScript({ save = true } = {}) {
  if (timer) clearInterval(timer.tick);
  if (save) await flushScript();
  clearTimeout(saveTimer); pending = false; doc = null; box = null;
}

// Les planches liées viennent d'arriver ou de changer (synchronisation).
export async function refreshBoard(projectId) {
  if (!doc || doc.projectId !== projectId) return;
  board = await linkedProject(doc);
  const el = box && $('#sc-board', box);
  if (el) { el.outerHTML = boardBlock(); showThumb(); }
}

function changed() {
  pending = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushScript, 500);
}
export async function flushScript() {
  clearTimeout(saveTimer);
  if (!pending || !doc) return;
  pending = false;
  await saveScript(doc); syncSoon(1500);
}

function render() { renderSession(); renderSteps(); renderBody(); renderMemo(); }

function renderSteps() {
  const cur = STEPS.findIndex(s => s.id === doc.step);
  $('#sc-steps', box).innerHTML = STEPS.map((s, i) => `<button type="button" data-tab="${s.id}" class="${s.id === tab ? 'on' : ''}${i < cur ? ' ok' : ''}${i === cur ? ' cur' : ''}" ${s.id === tab ? 'aria-current="step"' : ''}>${icon(i < cur ? 'check' : s.icon)}<span>${s.name}</span></button>`).join('');
  const on = $('#sc-steps .on', box);
  if (on) on.scrollIntoView({ block: 'nearest', inline: 'center' });
}

function renderSession() {
  const el = box && $('#sc-session', box);
  if (!el) return;
  const mine = timer && timer.id === doc.id, st = stepOf(tab);
  if (mine) {
    const left = Math.max(0, timer.end - Date.now()), over = left === 0, mm = Math.floor(left / 60000), ss = Math.floor(left / 1000) % 60;
    const html = `<span class="sc-clock" role="timer">${over ? icon('bell') : `${mm}:${String(ss).padStart(2, '0')}`}</span>
      <p>${over ? 'Dix minutes. Finis ta phrase, puis note la suite.' : esc(st.hint)}</p>
      <button class="btn ${over ? 'primary' : ''}" type="button" data-do="finish">Terminer</button>`;
    el.classList.toggle('over', over); el.classList.add('run');
    if (el._html !== html) { el.innerHTML = html; el._html = html; }
    return;
  }
  el.classList.remove('run', 'over'); el._html = null;
  el.innerHTML = `<p>${doc.next && tab === doc.step ? `<b>${esc(doc.next)}</b><br>` : ''}${esc(st.hint)}</p>
    <button class="btn primary" type="button" data-do="start">${icon('player-play')} 10 minutes</button>`;
}

const area = (path, label, ph = '', rows = 2) => `<label class="field"><span>${label}</span><textarea data-f="${path}" rows="${rows}" placeholder="${esc(ph)}">${esc(get(path))}</textarea></label>`;
const get = path => path.split('.').reduce((o, k) => (o == null ? o : o[k]), doc) ?? '';

const BODY = {
  graine: () => area('graine.image', 'Une image', 'Ce que tu vois en premier : un lieu, un geste, une lumière.', 4) + area('graine.question', 'Une question', 'Ce que cette image te donne envie de savoir.', 3),
  phrases: () => area('phrases.situation', '1. Situation', 'Qui, où, dans quel ordinaire ?') + area('phrases.developpement', '2. Développement', 'Ce qui se met en route.')
    + area('phrases.imprevu', '3. Imprévu', 'Ce qui change le sens de tout ce qui précède.') + area('phrases.consequence', '4. Conséquence', 'Ce qui reste après.'),
  perso: () => `<label class="field"><span>Nom</span><input type="text" data-f="perso.nom" value="${esc(get('perso.nom'))}" placeholder="Même provisoire"></label>`
    + area('perso.objectif', 'Ce qu\'il veut') + area('perso.obstacle', 'Ce qui l\'en empêche') + area('perso.notes', 'Le reste', 'Une manie, un objet, une façon de parler.', 3),
  sequencier: () => `<div class="sc-seq">${doc.pages.map((p, i) => `<div class="sc-line"><span class="sc-num">${i + 1}</span>
      <textarea data-f="pages.${i}.resume" data-seq="${i}" rows="1" aria-label="Page ${i + 1}" placeholder="Ce qui se passe sur cette page">${esc(p.resume)}</textarea>
      ${iconBtn('page-up', 'arrow-up', `Monter la page ${i + 1}`, i, i === 0)}${iconBtn('page-del', 'trash', `Supprimer la page ${i + 1}`, i)}</div>`).join('')}</div>
    <div class="row"><button class="btn" type="button" data-do="page-add">${icon('plus')} Page</button>${doc.pages.length ? '' : `<button class="btn" type="button" data-do="page-six">Six pages vides</button>`}</div>
    <small class="note">Entrée ajoute une page juste après.</small>`,
  vignettes: () => needPages() || boardBlock() + doc.pages.map((p, i) => pageBlock(p, i, false)).join(''),
  dialogues: () => needPages() || doc.pages.map((p, i) => pageBlock(p, i, true)).join('') + boardBlock(),
  relecture: () => `<pre class="sc-read">${esc(scriptText(doc))}</pre>
    <div class="row"><button class="btn" type="button" data-do="copy">${icon('copy')} Copier le texte</button></div><br>${area('relecture', 'À reprendre', 'Ce qui t\'arrête, ce qui est dit deux fois, la page dont on peut se passer.', 5)}`,
};

const iconBtn = (act, ic, label, i, off = false, j = '', k = '') => `<button class="icon-btn icon-only" type="button" data-do="${act}" data-i="${i}" data-j="${j}" data-k="${k}" aria-label="${label}" title="${label}" ${off ? 'disabled' : ''}>${icon(ic)}</button>`;
const needPages = () => doc.pages.length ? '' : `<div class="empty">${icon('list-details')}<p>Il faut d'abord un séquencier : une phrase par page.</p><br><button class="btn" type="button" data-tab="sequencier">Ouvrir le séquencier</button></div>`;

function pageBlock(p, i, dialogues) {
  return `<section class="sc-pg"><h3>Page ${i + 1}${p.resume.trim() ? ` <span>${esc(p.resume)}</span>` : ''}</h3>
    ${p.cases.map((c, j) => `<div class="sc-case"><div class="sc-case-head"><span class="sc-num">${j + 1}</span>
      ${dialogues ? `<p>${esc([c.plan, c.description].map(s => s.trim()).filter(Boolean).join('. ') || 'Case sans description')}</p>`
        : `<input type="text" data-f="pages.${i}.cases.${j}.plan" value="${esc(c.plan)}" list="sc-plans" placeholder="Plan" aria-label="Page ${i + 1}, case ${j + 1} : plan">${iconBtn('case-del', 'trash', `Supprimer la case ${j + 1}`, i, false, j)}`}</div>
      ${dialogues ? c.dialogues.map((l, k) => lineRow(l, i, j, k)).join('') + `<button class="btn small" type="button" data-do="line-add" data-i="${i}" data-j="${j}">${icon('plus')} Réplique</button>`
        : `<textarea data-f="pages.${i}.cases.${j}.description" rows="1" placeholder="Ce qu'on voit" aria-label="Page ${i + 1}, case ${j + 1} : description">${esc(c.description)}</textarea>`}</div>`).join('')}
    ${p.cases.length < MAX_CASES ? `<button class="btn small" type="button" data-do="case-add" data-i="${i}">${icon('plus')} Case</button>` : ''}</section>`;
}

function lineRow(l, i, j, k) {
  const f = `pages.${i}.cases.${j}.dialogues.${k}`, silent = l.type === 'narration' || l.type === 'texte';
  return `<div class="sc-dial"><select data-f="${f}.type" data-redraw aria-label="Type">${[['parole', 'Parole'], ['pensee', 'Pensée'], ['narration', 'Narration'], ['texte', 'Texte']].map(([v, n]) => `<option value="${v}" ${l.type === v ? 'selected' : ''}>${n}</option>`).join('')}</select>
    ${silent ? '' : `<input type="text" data-f="${f}.personnage" value="${esc(l.personnage)}" placeholder="Qui" aria-label="Personnage">`}
    ${iconBtn('line-del', 'trash', 'Supprimer la réplique', i, false, j, k)}
    <textarea data-f="${f}.texte" rows="1" placeholder="Réplique" aria-label="Texte de la réplique">${esc(l.texte)}</textarea></div>`;
}

function boardBlock() {
  return `<div class="sc-board" id="sc-board">${board
    ? `<div class="sc-thumb" id="sc-thumb">${icon('layout-grid')}</div><div><b>Planches : ${plural(board.meta.pages.length, 'page')}</b>
       <p>Le scénario ajoute ce qui manque : pages, notes et bulles. Il ne retire rien du dessin, et une bulle corrigée dans le dessin ne remonte pas ici.</p>
       <div class="row"><button class="btn primary" type="button" data-do="draw">${icon('brush')} Ouvrir les planches</button><button class="btn" type="button" data-do="send">${icon('refresh')} Mettre à jour</button></div></div>`
    : doc.projectId ? `<div class="sc-thumb">${icon('cloud-question')}</div><div><b>Planches introuvables sur cet appareil</b>
       <p>Elles arrivent peut-être encore d'un autre appareil, ou sont dans la corbeille du mode Dessin.</p>
       <button class="btn" type="button" data-do="create">${icon('brush')} En créer de nouvelles</button></div>`
    : `<div class="sc-thumb">${icon('brush')}</div><div><b>Passer au dessin</b>
       <p>Fusain crée ${plural(doc.pages.length, 'planche')} à partir du séquencier. Une page sans case en reçoit ${DEFAULT_CASES}.</p>
       <button class="btn primary" type="button" data-do="create">${icon('brush')} Créer les planches</button></div>`}</div>`;
}

const PLANS = ['Plan d\'ensemble', 'Plan large', 'Plan moyen', 'Plan rapproché', 'Gros plan', 'Très gros plan', 'Plongée', 'Contre-plongée'];

function renderBody() {
  const st = stepOf(tab), i = STEPS.indexOf(st), next = STEPS[i + 1];
  $('#sc-body', box).innerHTML = `<h2 class="sc-h">${esc(st.name)}</h2>${BODY[tab]()}
    <datalist id="sc-plans">${PLANS.map(p => `<option value="${esc(p)}">`).join('')}</datalist>
    ${tab === doc.step && doc.status !== 'done' ? `<div class="sc-end"><button class="btn" type="button" data-do="advance">${next ? `Passer à « ${next.name} » ${icon('arrow-right')}` : `${icon('check')} Marquer l'histoire comme finie`}</button></div>` : ''}`;
  $$('textarea', box).forEach(grow);
  showThumb();
}
function showThumb() {
  const th = $('#sc-thumb', box);
  if (th && board) getThumb(board.id).then(t => { if (t) th.innerHTML = `<img src="${t}" alt="">`; });
}

// Rappel des étapes précédentes, pour écrire sans changer d'onglet.
function renderMemo() {
  const i = STEPS.findIndex(s => s.id === tab), out = [], p = (label, v) => { if (v && v.trim()) out.push(`<dt>${label}</dt><dd>${esc(v)}</dd>`); };
  if (i > 0 && tab !== 'relecture') {
    p('Image', doc.graine.image); p('Question', doc.graine.question);
    if (i > 1) { p('Situation', doc.phrases.situation); p('Développement', doc.phrases.developpement); p('Imprévu', doc.phrases.imprevu); p('Conséquence', doc.phrases.consequence); }
    if (i > 2) { p('Personnage', doc.perso.nom); p('Il veut', doc.perso.objectif); p('Mais', doc.perso.obstacle); }
  }
  const el = $('#sc-memo', box);
  el.hidden = !out.length;
  el.innerHTML = out.length ? `<details ${window.matchMedia('(min-width: 1000px)').matches ? 'open' : ''}><summary>Rappel</summary><dl>${out.join('')}</dl></details>` : '';
}

const grow = t => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; };

function onInput(e) {
  const t = e.target, path = t.dataset.f;
  if (!path) return;
  if (t.tagName === 'TEXTAREA') grow(t);
  const keys = path.split('.'), last = keys.pop(), o = keys.reduce((x, k) => x[k], doc);
  if (o[last] === t.value) return;
  o[last] = t.value;
  changed();
  if (path === 'title') window.dispatchEvent(new Event('fusain:script-title'));
  if (t.hasAttribute('data-redraw')) renderBody();
}

function onKey(e) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target.dataset.seq !== undefined) {
    e.preventDefault(); addPage(+e.target.dataset.seq + 1);
  }
}

function addPage(at = doc.pages.length) {
  doc.pages.splice(at, 0, newScriptPage()); changed(); renderBody();
  const f = $(`[data-seq="${at}"]`, box); if (f) f.focus();
}

// Retire un élément, avec Annuler quand il contenait du texte.
function removeFrom(list, idx, what, hasText) {
  const [item] = list.splice(idx, 1), d = doc;
  changed(); renderBody();
  if (hasText) toast(what, { actionLabel: 'Annuler', duration: 8000, onAction: () => { if (doc !== d) return; list.splice(idx, 0, item); changed(); renderBody(); } });
}
const caseText = c => !!(c.plan.trim() || c.description.trim() || c.dialogues.some(l => l.texte.trim()));

async function onClick(e) {
  const tb = e.target.closest('[data-tab]');
  if (tb) { tab = tb.dataset.tab; render(); box.scrollTop = 0; return; }
  const b = e.target.closest('[data-do]');
  if (!b || b.disabled) return;
  const i = +b.dataset.i, j = +b.dataset.j, k = +b.dataset.k, act = b.dataset.do;
  if (act === 'start') startTimer();
  else if (act === 'finish') finishSession();
  else if (act === 'advance') advance();
  else if (act === 'page-add') addPage();
  else if (act === 'page-six') { for (let n = 0; n < 6; n++) doc.pages.push(newScriptPage()); changed(); renderBody(); $('[data-seq="0"]', box).focus(); }
  else if (act === 'page-up') { doc.pages.splice(i - 1, 0, doc.pages.splice(i, 1)[0]); changed(); renderBody(); }
  else if (act === 'page-del') { const p = doc.pages[i]; removeFrom(doc.pages, i, `Page ${i + 1} supprimée.`, !!p.resume.trim() || p.cases.some(caseText)); }
  else if (act === 'case-add') { doc.pages[i].cases.push(newCase()); changed(); renderBody(); focusLast(i, '.sc-case:last-of-type input, .sc-case:last-of-type button'); }
  else if (act === 'case-del') { const l = doc.pages[i].cases; removeFrom(l, j, `Case ${j + 1} supprimée.`, caseText(l[j])); }
  else if (act === 'line-add') { const l = doc.pages[i].cases[j].dialogues; l.push(newLine()); changed(); renderBody(); $(`[data-f="pages.${i}.cases.${j}.dialogues.${l.length - 1}.texte"]`, box).focus(); }
  else if (act === 'line-del') { const l = doc.pages[i].cases[j].dialogues; removeFrom(l, k, 'Réplique supprimée.', !!l[k].texte.trim()); }
  else if (act === 'copy') { try { await navigator.clipboard.writeText(scriptText(doc)); toast('Texte copié.'); } catch { toast('Copie impossible dans ce navigateur.', { type: 'error' }); } }
  else if (act === 'draw') location.hash = '#/p/' + board.id;
  else if (act === 'create') createModal();
  else if (act === 'send') sendToBoards(b);
}
const focusLast = (i, sel) => { const f = $$('.sc-pg', box)[i]; const t = f && $(sel, f); if (t) t.focus(); };

async function advance() {
  const i = STEPS.findIndex(s => s.id === doc.step);
  if (i === STEPS.length - 1) { doc.status = 'done'; changed(); await flushScript(); toast('Histoire finie. Bravo !'); location.hash = '#/scenarios'; return; }
  doc.step = tab = STEPS[i + 1].id; doc.next = '';
  changed(); render(); box.scrollTop = 0;
}

// ───────────────────────── Séance ─────────────────────────

function startTimer() {
  if (timer) clearInterval(timer.tick);
  const now = Date.now();
  timer = { id: doc.id, step: tab, start: now, end: now + SESSION_MS };
  timer.tick = setInterval(renderSession, 1000);
  renderSession();
  const f = $('#sc-body textarea, #sc-body input', box); if (f) f.focus();
}

function finishSession() {
  const t = timer, i = STEPS.findIndex(s => s.id === doc.step), next = STEPS[i + 1];
  openModal({
    title: 'Séance terminée', narrow: true,
    body: `<label class="field"><span>Par où reprendre la prochaine fois ?</span><textarea id="sc-next" rows="3" placeholder="Une question suffit.">${esc(doc.next)}</textarea></label>
      ${next ? `<label class="check"><input type="checkbox" id="sc-adv"> L'étape « ${stepOf(doc.step).name} » est finie</label>` : ''}`,
    actions: [
      { label: 'Continuer' },
      { label: 'Enregistrer', kind: 'primary', onClick: async (close, el) => {
        if (!doc || !t || doc.id !== t.id) return;
        doc.sessions.push({ at: new Date(t.start).toISOString(), step: t.step, minutes: Math.max(1, Math.round((Date.now() - t.start) / 60000)) });
        doc.next = $('#sc-next', el).value.trim();
        if ($('#sc-adv', el)?.checked) doc.step = next.id;
        if (doc.status !== 'done') doc.status = 'active';
        clearInterval(t.tick); timer = null;
        changed(); await flushScript();
        toast('Séance enregistrée. À la prochaine !');
        location.hash = '#/scenarios';
      } },
    ],
  });
}

// ───────────────────────── Planches ─────────────────────────

function createModal() {
  openModal({
    title: 'Créer les planches', narrow: true,
    body: `<label class="field"><span>Format de la page</span><select id="sc-format">${FORMATS.map(f => `<option value="${f.id}">${esc(f.name)}</option>`).join('')}</select></label>
      <p>Tu pourras changer la disposition des cases dans le dessin.</p>`,
    actions: [{ label: 'Annuler' }, { label: 'Créer', kind: 'primary', onClick: async (close, el) => {
      try {
        await createBoards(doc, { formatId: $('#sc-format', el).value });
        changed(); await flushScript();
        board = await linkedProject(doc);
        renderBody();
        toast(`${plural(doc.pages.length, 'planche créée', 'planches créées')}.${signedIn() ? ' Tu les retrouveras sur l\'iPad.' : ''}`, { actionLabel: 'Ouvrir', duration: 8000, onAction: () => { if (board) location.hash = '#/p/' + board.id; } });
      } catch (err) { console.error(err); toast('Création impossible : ' + err.message, { type: 'error' }); }
    } }],
  });
}

async function sendToBoards(btn) {
  btn.disabled = true;
  const d = doc;
  try {
    await flushScript();
    const n = await updateBoards(d);
    if (doc !== d) return;
    board = await linkedProject(doc);
    if (!n) { toast('Ces planches n\'existent plus.'); renderBody(); return; }
    if (n.pages) { changed(); await flushScript(); }   // les nouvelles pages ont pu recevoir des cases
    const parts = [n.pages && plural(n.pages, 'page ajoutée', 'pages ajoutées'), n.added && plural(n.added, 'bulle ajoutée', 'bulles ajoutées'), n.changed && plural(n.changed, 'bulle corrigée', 'bulles corrigées'), n.notes && plural(n.notes, 'note mise à jour', 'notes mises à jour')].filter(Boolean);
    toast((parts.length ? parts.join(', ') + '.' : 'Les planches sont déjà à jour.') + (n.orphans ? ` ${plural(n.orphans, 'case', 'cases')} du scénario sans place dans le dessin : ajoute-les sur la planche.` : ''), { duration: n.orphans ? 9000 : 5000 });
    syncSoon(500); renderBody();
  } catch (err) { console.error(err); toast(err.message, { type: 'error' }); } finally { btn.disabled = false; }
}

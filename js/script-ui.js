// Mode scénario : liste des histoires et outil d'écriture (synopsis, bible, vue d'ensemble, scénario paginé).
import { STATUS, MAX_CASES, newScript, newCase, newLine, newScriptPage, newPerso, newLieu, newObjet, newRelation, newFait, newScene, newRenvoi, normalizeScript, listScripts, getScript, updateScript, saveScript, scriptText, castOf, onPage, sceneOf, sceneName, IMAGE_BOX, renvoisOf, movePage, moveItem, moveScene, snapScene, copyPage, copyCase, wordsOf } from './script-store.js';
import { snap, withContent, trailOf, record, step, saveVersion, localVersions, diffLines, AUTO_EVERY } from './script-history.js';
import { startDrag, gripKey } from './script-drag.js';
import { scriptPrintModal } from './script-print.js';
import { linkedProject, createBoards, updateBoards, DEFAULT_CASES } from './script-bridge.js';
import { FORMATS, uid } from './model.js';
import { getThumb, getLayerRec, putLayerRec } from './store.js';
import { openModal, modalOpen, confirmModal, promptModal, esc, icon, $, $$, formatDate } from './ui-core.js';
import { syncSoon, signedIn, deleteRemoteScript, listVersions, readVersion } from './sync.js';
import { toast } from './toast.js';

const TABS = [['synopsis', 'Synopsis', 'file-text'], ['bible', 'Bible', 'books'], ['ensemble', 'Vue d\'ensemble', 'layout-grid'], ['scenario', 'Scénario', 'script']];
let box = null, doc = null, tab = 'synopsis', rub = 'personnages', board = null, saveTimer = null, pending = false;
let focusCast = '';    // fiche mise en avant dans la vue d'ensemble
let trail = null, lastAuto = Infinity;   // annuler / rétablir ; date de la dernière version automatique
let renamed = null;    // répliques du personnage dont on modifie le nom

const plural = (n, s, p = s + 's') => `${n} ${n > 1 ? p : s}`;
const openScript = id => { location.hash = '#/s/' + id; };

// ───────────────────────── Liste ─────────────────────────

export async function renderScripts(root) {
  const recs = (await listScripts()).map(r => ({ ...r, doc: normalizeScript(r.doc) })).sort((a, b) => b.updatedAt - a.updatedAt);
  const live = recs.filter(r => !r.doc.deleted), trash = recs.filter(r => r.doc.deleted);
  const group = st => {
    const list = live.filter(r => (r.doc.status || 'active') === st);
    return list.length ? `<h2 class="sc-group">${STATUS[st]}</h2><div class="sc-list">${list.map(row).join('')}</div>` : '';
  };
  root.onclick = null;
  root.innerHTML = `<div class="home"><div class="home-inner sc-inner">
    <h1>Mes scénarios</h1>
    <p class="lede">Synopsis, personnages, pages et dialogues, puis le passage au dessin.</p>
    <div class="home-actions"><button class="btn primary" type="button" data-sc="new">${icon('plus')} Nouvelle histoire</button></div>
    ${live.length ? group('active') + group('pause') + group('done')
      : `<div class="empty">${icon('script')}<p>Aucune histoire pour l'instant.</p><p>Commence où tu veux : une note, un personnage ou directement la page 1.</p></div>`}
    ${trash.length ? `<div class="trash-head">${icon('trash')} Corbeille (${trash.length})</div><div class="sc-list">${trash.map(r => `<div class="sc-row"><div class="sc-open"><b>${esc(r.doc.title)}</b></div>
      <button class="btn small" type="button" data-sc="restore" data-id="${r.id}">Restaurer</button><button class="btn small danger" type="button" data-sc="purge" data-id="${r.id}">Supprimer</button></div>`).join('')}</div>` : ''}
  </div></div>`;
  $('.home', root).onclick = async e => {
    const el = e.target.closest('[data-sc]');
    if (!el) return;
    const id = el.dataset.id, act = el.dataset.sc;
    if (act === 'new') newStory();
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
  const d = r.doc, about = (d.synopsis || d.notes).trim();
  return `<div class="sc-row">
    <button class="sc-open" type="button" data-sc="open" data-id="${r.id}" aria-label="Ouvrir ${esc(d.title)}">
      <b>${esc(d.title)}</b>
      ${about ? `<span class="sc-about">${esc(about)}</span>` : ''}
      <span class="sc-sub">${[d.pages.length ? plural(d.pages.length, 'page') : 'pas encore de page', d.personnages.length && plural(d.personnages.length, 'personnage'), formatDate(d.updatedAt)].filter(Boolean).join(' · ')}</span>
    </button>
    <button class="icon-btn icon-only" type="button" data-sc="menu" data-id="${r.id}" aria-label="Options de ${esc(d.title)}">${icon('dots')}</button>
  </div>`;
}

async function newStory() {
  const title = await promptModal({ title: 'Nouvelle histoire', label: 'Titre provisoire', confirm: 'Créer' });
  if (title === null) return;
  const d = newScript(title);
  await saveScript(d); syncSoon();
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
    <button class="btn" type="button" data-m="copy">${icon('copy')} Dupliquer</button>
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
    } else if (act === 'copy') { await duplicateStory(normalizeScript(rec.doc)); toast('Histoire dupliquée.'); }
    else await patch(id, { status: act });
    renderScripts(root);
  });
}

// Une copie repart sans planches ; ses images sont les mêmes fichiers.
async function duplicateStory(d, title = d.title + ' (copie)') {
  const now = Date.now(), copy = { ...JSON.parse(JSON.stringify(d)), id: uid(), title, projectId: null, deleted: false, createdAt: now, updatedAt: now };
  await saveScript(copy); syncSoon();
  return copy;
}

// ───────────────────────── Page d'écriture ─────────────────────────

export const currentScript = () => doc;
export const scriptPending = () => pending;

export async function mountScript(root, id) {
  const rec = await getScript(id);
  if (!rec || rec.doc.deleted) return false;
  const again = box === null && mountScript.last === id, top = again ? mountScript.top || 0 : 0;
  doc = normalizeScript(JSON.parse(JSON.stringify(rec.doc)));
  if (!again) { tab = doc.pages.length ? 'scenario' : 'synopsis'; focusCast = ''; rub = 'personnages'; }
  mountScript.last = id;
  trail = trailOf(doc); lastAuto = Infinity;
  localVersions(id).then(l => { if (doc && doc.id === id) lastAuto = l.length ? l[0].at : 0; });
  board = await linkedProject(doc);
  root.onclick = null;
  root.innerHTML = `<div class="home sc-page"><div class="sc-inner">
    <div class="sc-top"><input class="sc-title" type="text" data-f="title" value="${esc(doc.title)}" maxlength="120" aria-label="Titre de l'histoire" placeholder="Sans titre">
      <div class="sc-tools"><button class="icon-btn icon-only" type="button" data-do="find" aria-label="Rechercher" data-tip="Rechercher|Dans toute l'histoire, bible comprise (Ctrl+K)">${icon('search')}</button>
      <button class="icon-btn icon-only" type="button" data-do="read" aria-label="Relire" data-tip="Relire|Toute l'histoire d'une traite, à copier si besoin.">${icon('eyeglass')}</button>
      <button class="icon-btn icon-only" type="button" data-do="history" aria-label="Historique" data-tip="Historique|Les versions précédentes, à comparer ou à restaurer. Ctrl+S garde une version nommée.">${icon('history')}</button>
      <button class="icon-btn icon-only" type="button" data-do="print" aria-label="Imprimer" data-tip="Imprimer|Tout ou partie du scénario et de la bible, mis en page (Ctrl+P)">${icon('printer')}</button></div></div>
    <div class="sc-bar"><nav class="sc-tabs" id="sc-tabs" aria-label="Parties du scénario"></nav>
      <button class="icon-btn icon-only" type="button" id="sc-undo" data-do="undo" aria-label="Annuler" data-tip="Annuler|Revient au changement précédent (Ctrl+Z)">${icon('arrow-back-up')}</button>
      <button class="icon-btn icon-only" type="button" id="sc-redo" data-do="redo" aria-label="Rétablir" data-tip="Rétablir|Refait ce qui vient d'être annulé (Ctrl+Maj+Z)">${icon('arrow-forward-up')}</button></div>
    <div id="sc-body"></div>
    <datalist id="sc-plans">${PLANS.map(p => `<option value="${esc(p)}">`).join('')}</datalist><datalist id="sc-names"></datalist>
  </div></div>`;
  box = $('.sc-page', root);
  // pas « change » : il part aussi quand un champ actif est retiré de la page, et écrirait l'ancien texte dans la version relue
  box.addEventListener('input', onInput);
  box.addEventListener('click', onClick);
  box.addEventListener('focusin', onFocus);
  box.addEventListener('pointerdown', e => startDrag(e, dragOpts()));
  box.addEventListener('keydown', e => gripKey(e, dragOpts()));
  // « annuler » du système (menu contextuel, geste à trois doigts, secousse) : même pile que le bouton
  box.addEventListener('beforeinput', e => { const from = { historyUndo: 'undo', historyRedo: 'redo' }[e.inputType]; if (from) { e.preventDefault(); travel(from); } });
  window.removeEventListener('keydown', onShortcut); window.addEventListener('keydown', onShortcut);
  render();
  box.scrollTop = top;
  return true;
}

export async function unmountScript({ save = true } = {}) {
  if (box) mountScript.top = box.scrollTop;
  window.removeEventListener('keydown', onShortcut);
  if (save) await flushScript();
  clearTimeout(saveTimer); pending = false; doc = null; box = null; renamed = null;
}

// Les planches liées viennent d'arriver ou de changer (synchronisation).
export async function refreshBoard(projectId) {
  if (!doc || doc.projectId !== projectId) return;
  board = await linkedProject(doc);
  const el = box && $('#sc-board', box);
  if (el) { el.outerHTML = boardBlock(); showThumb(); }
}

// À appeler après tout changement du document. `group` : champ en cours de frappe, pour n'en faire qu'une étape à annuler.
function changed(group = '') {
  const wrote = doc.updatedAt, before = record(trail, doc, group, { tab, rub, path: group, top: box ? box.scrollTop : 0 });
  if (before && Date.now() - lastAuto > AUTO_EVERY) {
    lastAuto = Date.now();   // l'état d'avant la reprise du travail, daté de sa dernière modification
    if (hasText(JSON.parse(before))) saveVersion(doc.id, before, { at: wrote }).catch(err => console.warn(err));
  }
  renderTrail();
  touch();
}
const hasText = d => Object.entries(d).some(([k, v]) => k !== 'title' && (Array.isArray(v) ? v.length : String(v || '').trim()));
function renderTrail() {
  if (!box) return;
  $('#sc-undo', box).disabled = !trail.undo.length; $('#sc-redo', box).disabled = !trail.redo.length;
}
function touch() {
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

// Annule ou rétablit, puis montre l'endroit concerné.
function travel(from) {
  const s = step(trail, from);
  if (!s) return;
  const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || '');
  doc = normalizeScript(withContent(doc, s.json)); renamed = null;
  tab = s.where.tab; rub = s.where.rub;
  const top = box.scrollTop, title = $('.sc-title', box);
  if (title.value !== doc.title) { title.value = doc.title; window.dispatchEvent(new Event('fusain:script-title')); }
  render(); renderTrail(); touch();
  box.scrollTop = s.where.path ? top : s.where.top;
  const f = s.where.path && $(`[data-f="${s.where.path}"]`, box);
  if (f) show(f, typing);
}
// Amène un champ à l'écran et le signale ; `focus` : y remettre le curseur (pas au doigt, le clavier s'ouvrirait).
function show(f, focus) {
  if (focus) { f.focus({ preventScroll: true }); try { f.setSelectionRange(f.value.length, f.value.length); } catch { /* liste déroulante */ } }
  const r = f.getBoundingClientRect(), b = box.getBoundingClientRect();
  if (r.top < b.top + 70 || r.bottom > b.bottom - 20) f.scrollIntoView({ block: 'center' });
  f.classList.add('sc-flash'); setTimeout(() => f.classList.remove('sc-flash'), 900);
}

function onShortcut(e) {
  if (!box || modalOpen()) return;
  const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
  if (!mod || e.altKey) return;
  const act = k === 'z' ? (e.shiftKey ? 'redo' : 'undo') : k === 'y' ? 'redo' : k === 'p' ? 'print' : k === 'k' ? 'find' : k === 's' ? 'keep' : k === 'enter' ? 'next' : '';
  if (!act) return;
  e.preventDefault();
  if (act === 'undo' || act === 'redo') travel(act);
  else if (act === 'print') scriptPrintModal(doc);
  else if (act === 'find') findModal();
  else if (act === 'keep') keepVersion();
  else nextField(e.target.dataset?.f || '');
}
// Ctrl+Entrée : l'élément suivant du même genre (réplique, case ou page), sans quitter le clavier.
function nextField(path) {
  const p = path.split('.');
  if (p[0] !== 'pages') return;
  const i = +p[1], j = +p[3];
  if (p[4] === 'dialogues') addLine(i, j, +p[5] + 1);
  else if (p[2] === 'cases') { if (doc.pages[i].cases.length < MAX_CASES) addCase(i, j + 1); }
  else addPage(i + 1);
}

function render() {
  $('#sc-tabs', box).innerHTML = TABS.map(([id, name, ic]) => `<button type="button" data-tab="${id}" class="${id === tab ? 'on' : ''}" ${id === tab ? 'aria-current="page"' : ''}>${icon(ic)}<span>${name}</span></button>`).join('');
  $('#sc-tabs .on', box).scrollIntoView({ block: 'nearest', inline: 'center' });
  renderBody();
}

const get = path => path.split('.').reduce((o, k) => (o == null ? o : o[k]), doc) ?? '';
const area = (path, label, ph = '', rows = 2) => `<label class="field"><span>${label}</span><textarea data-f="${path}" rows="${rows}" placeholder="${esc(ph)}">${esc(get(path))}</textarea></label>`;
const line = (path, label, ph = '') => `<label class="field"><span>${label}</span><input type="text" data-f="${path}" value="${esc(get(path))}" placeholder="${esc(ph)}"></label>`;
const iconBtn = (act, ic, label, i, j = '', k = '') => `<button class="icon-btn icon-only" type="button" data-do="${act}" data-i="${i}" data-j="${j}" data-k="${k}" aria-label="${esc(label)}">${icon(ic)}</button>`;
const jump = (i, text, cls = '', tip = '') => `<button class="sc-chip ${cls}" type="button" data-do="goto" data-i="${i}" ${tip ? `data-tip="${esc(tip)}"` : ''}>${text}</button>`;
const PLANS = ['Plan d\'ensemble', 'Plan large', 'Plan moyen', 'Plan rapproché', 'Gros plan', 'Très gros plan', 'Plongée', 'Contre-plongée'];

const BODY = {
  synopsis: () => `<div class="sc-text">${area('synopsis', 'Synopsis', 'L\'histoire racontée en quelques lignes, fin comprise.', 8)}${area('notes', 'Notes', 'Idées, images, questions, documentation, ce qui reste à décider.', 6)}</div>`,
  bible: () => `<div class="sc-chips sc-rubs" role="group" aria-label="Rubriques de la bible">${RUBS.map(([id, name, ic]) => `<button class="sc-chip${id === rub ? ' on' : ''}" type="button" data-rub="${id}" aria-pressed="${id === rub}">${icon(ic)} ${name}${doc[id].length ? ` <small>${doc[id].length}</small>` : ''}</button>`).join('')}</div>${RUBRIC[rub]()}`,
  ensemble: () => doc.pages.length ? overview() : noPage(),
  scenario: () => doc.pages.length ? `<div class="sc-cols"><section class="sc-script"><p class="sc-sub sc-total" id="sc-total">${esc(totals())}</p><div data-list="pages">${doc.pages.map(pageBlock).join('')}</div>
      <div class="row sc-add"><button class="btn" type="button" data-do="page-add">${icon('plus')} Page</button></div>${boardBlock()}</section>
    <nav class="sc-index" aria-label="Pages" data-list="pages">${doc.pages.map((p, i) => `<div data-item data-label="Page ${i + 1}">${grip('pages', `Déplacer la page ${i + 1}`)}<button type="button" data-do="goto" data-i="${i}"><span class="sc-num">${i + 1}</span><span class="sc-ix" data-ix="${i}">${esc(p.resume.trim() || 'Sans résumé')}</span></button></div>`).join('')}</nav></div>` : noPage(),
};
const noPage = () => `<div class="empty">${icon('file-plus')}<p>Ton scénario n'a pas encore de page.</p><br><button class="btn primary" type="button" data-do="page-add">${icon('plus')} Écrire la page 1</button></div>`;

function renderBody() {
  $('#sc-body', box).innerHTML = BODY[tab]();
  $('#sc-names', box).innerHTML = doc.personnages.filter(c => c.nom.trim()).map(c => `<option value="${esc(c.nom.trim())}">`).join('');
  $$('textarea', box).forEach(grow);
  showThumb(); showImages(); renderTrail();
}
const grip = (kind, label) => `<button class="grip sc-grip" type="button" data-grip="${kind}" aria-label="${esc(label)} (flèches du clavier)">${icon('grip-vertical')}</button>`;

// ── Bible ──

const RUBS = [['personnages', 'Personnages', 'users'], ['relations', 'Relations', 'arrows-left-right'], ['lieux', 'Lieux', 'map-pin'], ['objets', 'Objets et motifs', 'key'], ['chronologie', 'Chronologie', 'timeline-event']];
// Fiches : champs [clé, libellé, invite, lignes] ; 0 ligne = champ d'une ligne.
const FICHES = {
  personnages: { make: newPerso, add: 'Personnage', none: 'Aucun personnage pour l\'instant.', one: 'ce personnage', nom: 'Nom du personnage', fields: [['role', 'Rôle dans l\'histoire', '', 0], ['objectif', 'Ce qu\'il ou elle veut', '', 1], ['obstacle', 'Ce qui l\'en empêche', '', 1], ['notes', 'Notes', 'Allure, manies, façon de parler, passé.', 2]] },
  lieux: { make: newLieu, add: 'Lieu', none: 'Aucun lieu pour l\'instant.', one: 'ce lieu', nom: 'Nom du lieu', fields: [['description', 'Description', 'Où l\'on est, ce qu\'on y fait.', 2], ['ambiance', 'Ambiance, lumière', 'Heure, météo, bruits, odeurs.', 1], ['details', 'Détails à dessiner', 'Ce qui fait qu\'on reconnaît l\'endroit d\'une case à l\'autre.', 2]] },
  objets: { make: newObjet, add: 'Objet ou motif', none: 'Aucun objet ni motif pour l\'instant.', one: 'cet objet', nom: 'Nom de l\'objet ou du motif', fields: [['description', 'Description', 'Un objet, un geste, une couleur, une phrase qui revient.', 2], ['sens', 'Ce que ça raconte', 'Ce qui change chaque fois qu\'on le revoit.', 2]] },
};
const addRow = (kind, name) => `<div class="row sc-add"><button class="btn" type="button" data-do="add" data-k="${kind}">${icon('plus')} ${name}</button></div>`;
const none = (ic, text) => `<div class="empty">${icon(ic)}<p>${text}</p></div>`;
const ficheList = kind => {
  const f = FICHES[kind], ic = RUBS.find(r => r[0] === kind)[2];
  return (doc[kind].length ? `<div class="sc-people" data-list="${kind}" data-flow="grid">${doc[kind].map((c, i) => ficheCard(kind, c, i)).join('')}</div>` : none(ic, f.none)) + addRow(kind, f.add);
};
const RUBRIC = {
  personnages: () => ficheList('personnages'), lieux: () => ficheList('lieux'), objets: () => ficheList('objets'),
  relations: () => (doc.personnages.length < 2 ? none('arrows-left-right', 'Il faut au moins deux personnages pour décrire une relation.')
    : (doc.relations.length ? `<div class="sc-people" data-list="relations" data-flow="grid">${doc.relations.map(relationCard).join('')}</div>` : none('arrows-left-right', 'Ce qu\'un personnage veut, cache ou ignore d\'un autre.')) + addRow('relations', 'Relation')),
  chronologie: () => (doc.chronologie.length ? `<ol class="sc-time" data-list="chronologie">${doc.chronologie.map(faitRow).join('')}</ol>` : none('timeline-event', 'Les faits dans l\'ordre où ils arrivent, même ceux qu\'on ne montre pas.')) + addRow('chronologie', 'Fait'),
};

function ficheCard(kind, c, i) {
  const f = FICHES[kind], at = `${kind}.${i}`, on = doc.pages.flatMap((p, n) => (onPage(doc, p, c) ? [n] : []));
  const links = kind === 'personnages' ? doc.relations.filter(r => r.de === c.id || r.vers === c.id) : [];
  return `<section class="sc-card" data-item data-label="${esc(c.nom.trim() || 'Fiche sans nom')}"><div class="sc-card-head">${grip(kind, `Déplacer ${c.nom.trim() || 'cette fiche'}`)}<input type="text" data-f="${at}.nom" ${kind === 'personnages' ? `data-name="${i}"` : ''} value="${esc(c.nom)}" placeholder="Nom" aria-label="${esc(f.nom)}">${iconBtn('del', 'trash', `Supprimer ${c.nom || f.one}`, i, '', kind)}</div>
    <div class="sc-imgs" data-list="images" data-at="${at}" data-flow="grid">${c.images.map((m, n) => `<button class="sc-img" type="button" data-item data-grip="images" data-label="${esc(m.legende || `Image ${n + 1}`)}" data-do="img" data-i="${i}" data-j="${n}" data-k="${kind}" aria-label="${esc(m.legende || `Image ${n + 1}`)}"><img data-img="${m.id}" alt="" hidden>${icon('photo')}</button>`).join('')}<button class="sc-img add" type="button" data-do="img-add" data-i="${i}" data-k="${kind}" aria-label="Ajouter des images" data-tip="Ajouter des images|Croquis, photos de repérage. Elles suivent sur tes autres appareils.">${icon('photo-plus')}</button></div>
    ${f.fields.map(([key, label, ph, rows]) => (rows ? area(`${at}.${key}`, label, ph, rows) : line(`${at}.${key}`, label, ph))).join('')}
    <div class="sc-chips"><span class="sc-sub">${on.length ? 'Pages' : `Sur aucune page : ${kind === 'lieux' ? 'choisis ce lieu dans une scène ou écris son nom' : 'le nom doit y être écrit'}.`}</span>${on.map(n => jump(n, n + 1)).join('')}</div>
    ${links.length ? `<div class="sc-chips">${links.map(r => `<button class="sc-chip" type="button" data-rub="relations">${icon('arrows-left-right')} ${esc((doc.personnages.find(x => x.id === (r.de === c.id ? r.vers : r.de)) || { nom: '' }).nom.trim() || 'À choisir')}</button>`).join('')}</div>` : ''}</section>`;
}

const persoPick = (path, label) => `<select data-f="${path}" data-redraw aria-label="${label}"><option value="">Choisir</option>${doc.personnages.map(c => `<option value="${c.id}" ${c.id === get(path) ? 'selected' : ''}>${esc(c.nom.trim() || 'Sans nom')}</option>`).join('')}</select>`;
function relationCard(r, i) {
  const at = `relations.${i}`, who = id => esc((doc.personnages.find(c => c.id === id) || { nom: '' }).nom.trim()), a = who(r.de) || 'Le premier', b = who(r.vers) || 'l\'autre';
  return `<section class="sc-card" data-item data-label="Relation"><div class="sc-card-head sc-pair">${grip('relations', `Déplacer la relation ${i + 1}`)}${persoPick(at + '.de', 'Personnage')}${icon('arrow-right')}${persoPick(at + '.vers', 'Autre personnage')}${iconBtn('del', 'trash', 'Supprimer la relation', i, '', 'relations')}</div>
    ${area(at + '.veut', `Ce que ${a} veut de ${b}`, '', 1)}${area(at + '.cache', `Ce que ${a} cache à ${b}`, '', 1)}${area(at + '.ignore', `Ce que ${a} ignore de ${b}`, '', 1)}</section>`;
}

function faitRow(f, i) {
  const at = `chronologie.${i}`;
  return `<li data-item data-label="${esc(f.quand.trim() || f.texte.trim().slice(0, 40) || `Fait ${i + 1}`)}">${grip('chronologie', `Déplacer le fait ${i + 1}`)}<input type="text" data-f="${at}.quand" value="${esc(f.quand)}" placeholder="Quand" aria-label="Fait ${i + 1} : quand">
    <select data-f="${at}.page" aria-label="Fait ${i + 1} : page"><option value="">Hors des pages</option>${doc.pages.map((p, n) => `<option value="${p.id}" ${p.id === f.page ? 'selected' : ''}>Page ${n + 1}${p.resume.trim() ? ' : ' + esc(p.resume.trim().slice(0, 40)) : ''}</option>`).join('')}</select>
    ${iconBtn('fait-menu', 'dots', `Options du fait ${i + 1}`, i)}
    <textarea data-f="${at}.texte" rows="1" placeholder="Ce qui arrive" aria-label="Fait ${i + 1} : ce qui arrive">${esc(f.texte)}</textarea></li>`;
}

function addItem(kind, at = doc[kind].length) {
  doc[kind].splice(at, 0, kind === 'relations' ? newRelation() : kind === 'chronologie' ? newFait() : FICHES[kind].make());
  changed(); renderBody();
  focusField(`${kind}.${at}.${kind === 'relations' ? 'de' : kind === 'chronologie' ? 'quand' : 'nom'}`);
}
const filled = o => Object.entries(o).some(([k, v]) => k !== 'id' && (Array.isArray(v) ? v.length : String(v || '').trim()));
const delItem = (kind, i) => removeFrom(doc[kind], i, `${{ relations: 'Relation supprimée', chronologie: 'Fait supprimé' }[kind] || `${doc[kind][i].nom.trim() || 'Sans nom'} : fiche supprimée`}.`, filled(doc[kind][i]));

function faitMenu(i) {
  const l = doc.chronologie, move = to => { l.splice(to, 0, l.splice(i, 1)[0]); changed(); renderBody(); }, n = doc.pages.findIndex(p => p.id === l[i].page);
  menuModal(l[i].quand.trim() || `Fait ${i + 1}`, [
    n >= 0 && ['script', `Aller à la page ${n + 1}`, () => goTo(n)],
    ['plus', 'Insérer un fait après', () => addItem('chronologie', i + 1)],
    i > 0 && ['arrow-up', 'Monter', () => move(i - 1)],
    i < l.length - 1 && ['arrow-down', 'Descendre', () => move(i + 1)],
    ['trash', 'Supprimer', () => delItem('chronologie', i), { danger: true }],
  ]);
}

// ── Images des fiches ──

const IMG_MAX = 1600, urls = new Map();   // urls : adresse locale de chaque image déjà lue
async function imageUrl(id) {
  if (!urls.has(id)) {
    const rec = await getLayerRec(IMAGE_BOX, id);
    if (!rec) return null;   // pas encore arrivée d'un autre appareil
    if (!urls.has(id)) urls.set(id, URL.createObjectURL(new Blob([rec.jpg], { type: 'image/jpeg' })));
  }
  return urls.get(id);
}
function showImages(root = box) {
  if (root) $$('img[data-img]', root).forEach(async el => { const u = await imageUrl(el.dataset.img); if (u) { el.src = u; el.hidden = false; } });
}
window.addEventListener('fusain:script-images', () => showImages());

// Réduit une image à 1600 px au plus, en JPEG sur fond blanc.
async function shrink(file) {
  const src = URL.createObjectURL(file);
  try {
    const im = new Image(); im.src = src; await im.decode();
    const k = Math.min(1, IMG_MAX / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k));
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(im, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .85));
    c.width = c.height = 0;   // Safari garde sinon la mémoire du canevas
    return await blob.arrayBuffer();
  } finally { URL.revokeObjectURL(src); }
}

function addImages(kind, i) {
  const story = doc.id, fiche = doc[kind][i].id, input = document.createElement('input');
  input.type = 'file'; input.accept = 'image/*'; input.multiple = true; input.hidden = true;
  document.body.appendChild(input);
  input.addEventListener('cancel', () => input.remove());
  input.addEventListener('change', async () => {
    const added = []; let bad = 0;
    for (const file of input.files) {
      try { const id = uid(); await putLayerRec(IMAGE_BOX, id, { jpg: await shrink(file), pushed: false }); added.push({ id, legende: '' }); } catch (err) { console.warn(err); bad++; }
    }
    input.remove();
    if (bad) toast(`${plural(bad, 'image illisible', 'images illisibles')}.`, { type: 'error' });
    // l'histoire a pu être relue, ou quittée, pendant la préparation
    const target = doc && doc.id === story && doc[kind].find(f => f.id === fiche);
    if (!added.length) return;
    if (!target) { toast('Histoire fermée avant la fin : ajoute à nouveau les images.', { type: 'error' }); return; }
    target.images.push(...added); changed(); renderBody();
  });
  input.click();
}

function imageModal(kind, i, n) {
  const d = doc, fiche = doc[kind][i], img = fiche.images[n];
  const m = openModal({
    title: fiche.nom.trim() || 'Image', wide: true, noFocus: true,
    body: `<div class="sc-view"><img data-img="${img.id}" alt="${esc(img.legende)}" hidden><p class="sc-sub">Cette image arrive d'un autre appareil.</p></div><label class="field"><span>Légende</span><input type="text" id="im-text" maxlength="160" value="${esc(img.legende)}"></label>`,
    actions: [{ label: 'Supprimer', kind: 'danger', onClick: () => stale(d) || void removeFrom(fiche.images, fiche.images.indexOf(img), 'Image retirée.', true) },
      { label: 'Enregistrer', kind: 'primary', onClick: (close, el) => { if (stale(d)) return; img.legende = $('#im-text', el).value.trim(); changed(); renderBody(); } }],
  });
  showImages(m.el);
}

// ── Vue d'ensemble : les pages en vis-à-vis, comme dans l'album (la page 1 est seule, à droite) ──

function overview() {
  const spreads = [];
  doc.pages.forEach((p, i) => { if (i === 0 || i % 2 === 1) spreads.push([]); spreads[spreads.length - 1].push(i); });
  const items = RUBS.filter(([k]) => FICHES[k]).flatMap(([k, , ic]) => doc[k].filter(c => c.nom.trim()).map(c => [c, k === 'personnages' ? 'user' : ic]));
  return `${items.length ? `<div class="sc-chips sc-filter">${items.map(([c, ic]) => `<button class="sc-chip${c.id === focusCast ? ' on' : ''}" type="button" data-do="cast" data-k="${c.id}" aria-pressed="${c.id === focusCast}" data-tip="${esc(c.nom.replace(/\|/g, '/'))}|Met en avant les pages concernées.">${icon(ic)} ${esc(c.nom)}</button>`).join('')}</div>` : ''}
    <div class="sc-spreads" data-list="pages" data-flow="grid">${spreads.map((s, n) => `<div class="sc-spread">${n === 0 ? '<span></span>' : ''}${s.map(sheet).join('')}</div>`).join('')}</div>
    <div class="row sc-add"><button class="btn" type="button" data-do="page-add">${icon('plus')} Page</button></div>`;
}

function sheet(i) {
  const p = doc.pages[i], sc = sceneOf(doc, p), cast = castOf(p, doc.personnages);
  const focus = focusCast && [...doc.personnages, ...doc.lieux, ...doc.objets].find(c => c.id === focusCast), dim = focus && !onPage(doc, p, focus);
  const when = doc.chronologie.filter(f => f.page === p.id && f.quand.trim()).map(f => f.quand.trim()).join(', ');
  return `<article class="sc-sheet${dim ? ' dim' : ''}" data-item data-label="Page ${i + 1}">
    <div class="sc-sheet-head">${grip('pages', `Déplacer la page ${i + 1}`)}<b>${i + 1}</b>${iconBtn('page-menu', 'dots', `Options de la page ${i + 1}`, i)}</div>
    <button class="sc-sheet-body" type="button" data-do="goto" data-i="${i}" aria-label="Écrire la page ${i + 1}">
      ${sc ? `<span class="sc-scene">${esc(sceneName(doc, sc))}</span>` : ''}${when ? `<span class="sc-sub">${esc(when)}</span>` : ''}
      <span class="sc-sheet-text${p.resume.trim() ? '' : ' none'}">${esc(p.resume.trim() || 'Sans résumé')}</span>
      <span class="sc-sub">${[p.cases.length && plural(p.cases.length, 'case'), ...cast.map(c => c.nom.trim())].filter(Boolean).map(esc).join(' · ')}</span></button>
    ${linkChips(p)}</article>`;
}

// ── Scénario ──

const linkChips = p => {
  const l = renvoisOf(doc, p);
  return l.length ? `<div class="sc-chips">${l.map(({ renvoi, page }) => `<button class="sc-chip link" type="button" data-do="link" data-k="${renvoi.id}" data-i="${doc.pages.indexOf(p)}" data-tip="Renvoi vers la page ${page + 1}|${esc(renvoi.texte.replace(/\|/g, '/'))}">${icon('link')} p. ${page + 1}${renvoi.texte.trim() ? ` <span>${esc(renvoi.texte)}</span>` : ''}</button>`).join('')}</div>` : '';
};
const castLine = p => [wordsOf(p) && plural(wordsOf(p), 'mot'), ...castOf(p, doc.personnages).map(c => c.nom.trim())].filter(Boolean).join(', ');
const totals = () => { const n = doc.pages.reduce((s, p) => s + p.cases.length, 0), w = doc.pages.reduce((s, p) => s + wordsOf(p), 0); return [plural(doc.pages.length, 'page'), n && plural(n, 'case'), w && `${plural(w, 'mot')} dans les répliques`].filter(Boolean).join(', '); };

function pageBlock(p, i) {
  const sc = sceneOf(doc, p), first = sc && sc !== sceneOf(doc, doc.pages[i - 1]);
  return `${first ? `<div class="sc-scene-head" data-scene="${i}" data-label="${esc(sceneName(doc, sc))}"><button class="grip sc-grip" type="button" data-grip="scene" aria-label="Déplacer la scène et ses pages">${icon('grip-vertical')}</button><button type="button" data-do="scene" data-i="${i}" data-tip="Scène|Touche pour changer le titre, le lieu ou les pages de la scène.">${icon('map-pin')} <span>${esc(sceneName(doc, sc))}</span></button></div>` : ''}
    <section class="sc-pg" data-page="${i}" data-item data-label="Page ${i + 1}"><div class="sc-pg-head">${grip('pages', `Déplacer la page ${i + 1}`)}<h3>Page ${i + 1}</h3><span class="sc-sub sc-cast" data-cast="${i}">${esc(castLine(p))}</span>${iconBtn('page-menu', 'dots', `Options de la page ${i + 1}`, i)}</div>
    <textarea class="sc-resume" data-f="pages.${i}.resume" rows="1" aria-label="Page ${i + 1} : résumé" placeholder="Ce qui se passe sur cette page">${esc(p.resume)}</textarea>
    ${linkChips(p)}
    <div class="sc-cases" data-list="cases" data-at="${i}">${p.cases.map((c, j) => caseBlock(c, i, j)).join('')}</div>
    ${p.cases.length < MAX_CASES ? `<button class="btn small" type="button" data-do="case-add" data-i="${i}">${icon('plus')} Case</button>` : ''}</section>`;
}

function caseBlock(c, i, j) {
  const at = `Page ${i + 1}, case ${j + 1}`;
  return `<div class="sc-case" data-item data-label="Case ${j + 1}"><div class="sc-case-head">${grip('cases', `Déplacer la case ${j + 1}`)}<span class="sc-num">${j + 1}</span>
      <input type="text" data-f="pages.${i}.cases.${j}.plan" value="${esc(c.plan)}" list="sc-plans" placeholder="Plan" aria-label="${at} : plan">${iconBtn('case-menu', 'dots', `Options de la case ${j + 1}`, i, j)}</div>
    <textarea data-f="pages.${i}.cases.${j}.description" rows="1" placeholder="Ce qu'on voit" aria-label="${at} : description">${esc(c.description)}</textarea>
    <div class="sc-lines" data-list="lines" data-at="${i}.${j}">${c.dialogues.map((l, k) => lineRow(l, i, j, k)).join('')}</div>
    <button class="btn small" type="button" data-do="line-add" data-i="${i}" data-j="${j}">${icon('plus')} Réplique</button></div>`;
}

function lineRow(l, i, j, k) {
  const f = `pages.${i}.cases.${j}.dialogues.${k}`, silent = l.type === 'narration' || l.type === 'texte';
  return `<div class="sc-dial" data-item data-label="${esc(l.texte.trim().slice(0, 40) || 'Réplique')}">${grip('lines', `Déplacer la réplique ${k + 1}`)}<select data-f="${f}.type" data-redraw aria-label="Type">${[['parole', 'Parole'], ['pensee', 'Pensée'], ['narration', 'Narration'], ['texte', 'Texte']].map(([v, n]) => `<option value="${v}" ${l.type === v ? 'selected' : ''}>${n}</option>`).join('')}</select>
    ${silent ? '' : `<input type="text" data-f="${f}.personnage" value="${esc(l.personnage)}" list="sc-names" placeholder="Qui" aria-label="Personnage">`}
    ${iconBtn('line-del', 'trash', 'Supprimer la réplique', i, j, k)}
    <textarea data-f="${f}.texte" rows="1" placeholder="Réplique" aria-label="Texte de la réplique">${esc(l.texte)}</textarea></div>`;
}

function boardBlock() {
  return `<div class="sc-board" id="sc-board">${board
    ? `<div class="sc-thumb" id="sc-thumb">${icon('layout-grid')}</div><div><b>Planches : ${plural(board.meta.pages.length, 'page')}</b>
       <p>Le scénario ajoute ce qui manque : pages, notes et bulles. Il ne retire rien du dessin, ne change pas l'ordre des planches, et une bulle corrigée dans le dessin ne remonte pas ici.</p>
       <div class="row"><button class="btn primary" type="button" data-do="draw">${icon('brush')} Ouvrir les planches</button><button class="btn" type="button" data-do="send">${icon('refresh')} Mettre à jour</button></div></div>`
    : doc.projectId ? `<div class="sc-thumb">${icon('cloud-question')}</div><div><b>Planches introuvables sur cet appareil</b>
       <p>Elles arrivent peut-être encore d'un autre appareil, ou sont dans la corbeille du mode Dessin.</p>
       <button class="btn" type="button" data-do="create">${icon('brush')} En créer de nouvelles</button></div>`
    : `<div class="sc-thumb">${icon('brush')}</div><div><b>Passer au dessin</b>
       <p>Fusain crée ${plural(doc.pages.length, 'planche')} à partir du scénario. Une page sans case en reçoit ${DEFAULT_CASES}.</p>
       <button class="btn primary" type="button" data-do="create">${icon('brush')} Créer les planches</button></div>`}</div>`;
}

function showThumb() {
  const th = $('#sc-thumb', box);
  if (th && board) getThumb(board.id).then(t => { if (t) th.innerHTML = `<img src="${t}" alt="">`; });
}


const grow = t => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; };

// ───────────────────────── Saisie ─────────────────────────

// Changer le nom d'un personnage change aussi ses répliques : on les retient en entrant dans le champ.
function onFocus(e) {
  const i = e.target.dataset.name;
  renamed = null;
  if (i === undefined) return;
  const nom = doc.personnages[i].nom.trim();
  renamed = nom ? doc.pages.flatMap(p => p.cases.flatMap(c => c.dialogues.filter(l => l.personnage.trim() === nom))) : [];
}

function onInput(e) {
  const t = e.target, path = t.dataset.f;
  if (!path) return;
  if (t.tagName === 'TEXTAREA') grow(t);
  const keys = path.split('.'), last = keys.pop(), o = keys.reduce((x, k) => x[k], doc);
  if (o[last] === t.value) return;
  o[last] = t.value;
  if (t.dataset.name !== undefined && renamed && t.value.trim()) for (const l of renamed) l.personnage = t.value.trim();
  changed(t.tagName === 'SELECT' ? '' : path);
  if (path === 'title') window.dispatchEvent(new Event('fusain:script-title'));
  if (t.hasAttribute('data-redraw')) renderBody();
  else if (keys[0] === 'pages') {
    const i = keys[1], p = doc.pages[i], cast = $(`[data-cast="${i}"]`, box), ix = $(`[data-ix="${i}"]`, box);
    if (cast) cast.textContent = castLine(p);
    const total = $('#sc-total', box); if (total) total.textContent = totals();
    if (ix && last === 'resume') ix.textContent = p.resume.trim() || 'Sans résumé';
  }
}

const focusField = path => { const f = $(`[data-f="${path}"]`, box); if (f) f.focus(); };

function goTo(i) {
  if (tab !== 'scenario') { tab = 'scenario'; render(); }
  const el = $(`[data-page="${i}"]`, box);
  if (el) el.scrollIntoView({ block: 'start' });
}

function addPage(at = doc.pages.length) {
  const prev = doc.pages[at - 1], next = doc.pages[at];
  // au milieu d'une scène, la nouvelle page en fait partie
  doc.pages.splice(at, 0, newScriptPage('', prev && next && prev.scene === next.scene ? prev.scene : ''));
  changed();
  if (tab !== 'scenario') { tab = 'scenario'; render(); } else renderBody();
  focusField(`pages.${at}.resume`);
}

// Retire un élément, avec Annuler quand il contenait du texte.
function removeFrom(list, idx, what, hasText) {
  const [item] = list.splice(idx, 1), d = doc;
  changed(); renderBody();
  if (hasText) toast(what, { actionLabel: 'Annuler', duration: 8000, onAction: () => { if (doc !== d) { toast('Utilise le bouton Annuler, en haut à droite.'); return; } list.splice(Math.min(idx, list.length), 0, item); changed(); renderBody(); } });
}
const caseText = c => !!(c.plan.trim() || c.description.trim() || c.dialogues.some(l => l.texte.trim()));

async function onClick(e) {
  const tb = e.target.closest('[data-tab]');
  if (tb) { tab = tb.dataset.tab; render(); box.scrollTop = 0; return; }
  const rb = e.target.closest('[data-rub]');
  if (rb) { rub = rb.dataset.rub; renderBody(); box.scrollTop = 0; return; }
  const b = e.target.closest('[data-do]');
  if (!b || b.disabled) return;
  const i = +b.dataset.i, j = +b.dataset.j, k = +b.dataset.k, act = b.dataset.do;
  if (act === 'read') readModal();
  else if (act === 'undo' || act === 'redo') travel(act);
  else if (act === 'find') findModal();
  else if (act === 'history') historyModal();
  else if (act === 'print') scriptPrintModal(doc);
  else if (act === 'goto') goTo(i);
  else if (act === 'cast') { focusCast = focusCast === b.dataset.k ? '' : b.dataset.k; renderBody(); }
  else if (act === 'scene') sceneModal(i);
  else if (act === 'link') linkModal(i, doc.renvois.find(r => r.id === b.dataset.k));
  else if (act === 'add') addItem(b.dataset.k);
  else if (act === 'del') delItem(b.dataset.k, i);
  else if (act === 'fait-menu') faitMenu(i);
  else if (act === 'img-add') addImages(b.dataset.k, i);
  else if (act === 'img') imageModal(b.dataset.k, i, j);
  else if (act === 'page-add') addPage();
  else if (act === 'page-menu') pageMenu(i);
  else if (act === 'case-add') addCase(i);
  else if (act === 'case-menu') caseMenu(i, j);
  else if (act === 'line-add') addLine(i, j);
  else if (act === 'line-del') { const l = doc.pages[i].cases[j].dialogues; removeFrom(l, k, 'Réplique supprimée.', !!l[k].texte.trim()); }
  else if (act === 'draw') location.hash = '#/p/' + board.id;
  else if (act === 'create') createModal();
  else if (act === 'send') sendToBoards(b);
}

function addCase(i, at = doc.pages[i].cases.length) {
  doc.pages[i].cases.splice(at, 0, newCase()); changed(); renderBody();
  focusField(`pages.${i}.cases.${at}.description`);
}

function addLine(i, j, at = doc.pages[i].cases[j].dialogues.length) {
  doc.pages[i].cases[j].dialogues.splice(at, 0, newLine()); changed(); renderBody();
  focusField(`pages.${i}.cases.${j}.dialogues.${at}.personnage`);
}

// ── Menus ──

// Une fenêtre ouverte sur une version relue entre-temps (autre appareil) ne doit pas écrire dans l'ancienne.
const stale = d => { if (doc === d) return false; toast('L\'histoire vient de changer ailleurs : recommence.'); return true; };

// items : [icône, libellé, action, { danger }], les entrées fausses sont ignorées.
function menuModal(title, items) {
  const list = items.filter(Boolean), d = doc;
  const m = openModal({ title, narrow: true, body: `<div class="sc-menu">${list.map(([ic, name, , o], n) => `<button class="btn${o && o.danger ? ' danger' : ''}" type="button" data-n="${n}">${icon(ic)} ${esc(name)}</button>`).join('')}</div>` });
  m.el.addEventListener('click', e => { const b = e.target.closest('[data-n]'); if (b) { m.close(); if (!stale(d)) list[+b.dataset.n][2](); } });
}

function shiftPage(i, to) { movePage(doc, i, to); changed(); renderBody(); if (tab === 'scenario') goTo(to); }

function pageMenu(i) {
  const p = doc.pages[i], n = doc.pages.length;
  menuModal(`Page ${i + 1}`, [
    ['map-pin', 'Scène…', () => sceneModal(i)],
    n > 1 && ['link', 'Renvoi vers une autre page…', () => linkModal(i)],
    ['file-plus', 'Insérer une page après', () => addPage(i + 1)],
    ['copy', 'Dupliquer la page', () => { doc.pages.splice(i + 1, 0, copyPage(p)); changed(); renderBody(); if (tab === 'scenario') goTo(i + 1); }],
    ['printer', 'Imprimer la page…', () => scriptPrintModal(doc, i)],
    i > 0 && ['arrow-up', 'Monter d\'une page', () => shiftPage(i, i - 1)],
    i < n - 1 && ['arrow-down', 'Descendre d\'une page', () => shiftPage(i, i + 1)],
    ['trash', 'Supprimer la page', () => removeFrom(doc.pages, i, `Page ${i + 1} supprimée.`, !!p.resume.trim() || p.cases.some(caseText)), { danger: true }],
  ]);
}

function caseMenu(i, j) {
  const l = doc.pages[i].cases, move = to => { l.splice(to, 0, l.splice(j, 1)[0]); changed(); renderBody(); };
  menuModal(`Page ${i + 1}, case ${j + 1}`, [
    l.length < MAX_CASES && ['plus', 'Insérer une case après', () => addCase(i, j + 1)],
    l.length < MAX_CASES && ['copy', 'Dupliquer la case', () => { l.splice(j + 1, 0, copyCase(l[j])); changed(); renderBody(); }],
    j > 0 && ['arrow-up', 'Monter', () => move(j - 1)],
    j < l.length - 1 && ['arrow-down', 'Descendre', () => move(j + 1)],
    ['trash', 'Supprimer la case', () => removeFrom(l, j, `Case ${j + 1} supprimée.`, caseText(l[j])), { danger: true }],
  ]);
}

// Scène de la page `i` : choisir, créer ou renommer, et dire jusqu'où elle va.
function sceneModal(i) {
  const d = doc, cur = sceneOf(doc, doc.pages[i]);
  let end = i;
  while (cur && doc.pages[end + 1] && doc.pages[end + 1].scene === cur.id) end++;
  const m = openModal({
    title: `Scène de la page ${i + 1}`, narrow: true, noFocus: true,
    body: `<label class="field"><span>Scène</span><select id="sn-pick"><option value="">Aucune</option>${doc.scenes.map(s => `<option value="${s.id}" ${s === cur ? 'selected' : ''}>${esc(sceneName(doc, s))}</option>`).join('')}<option value="new" ${doc.scenes.length ? '' : 'selected'}>Nouvelle scène</option></select></label>
      <div id="sn-edit"><label class="field"><span>Titre</span><input type="text" id="sn-title" maxlength="120"></label><label class="field"><span>Lieu</span><select id="sn-lieu"><option value="">${doc.lieux.length ? 'Aucun' : 'Aucune fiche de lieu dans la bible'}</option>${doc.lieux.map(l => `<option value="${l.id}">${esc(l.nom.trim() || 'Sans nom')}</option>`).join('')}</select></label><label class="field"><span>Précision, moment</span><input type="text" id="sn-place" maxlength="120" placeholder="Intérieur, nuit"></label></div>
      <label class="field"><span>Jusqu'à la page</span><select id="sn-end">${doc.pages.slice(i).map((_, n) => `<option value="${i + n}" ${i + n === end ? 'selected' : ''}>${i + n + 1}</option>`).join('')}</select></label>`,
    actions: [{ label: 'Annuler' }, { label: 'Enregistrer', kind: 'primary', onClick: (close, el) => {
      if (stale(d)) return;
      const v = $('#sn-pick', el).value, to = +$('#sn-end', el).value;
      let sc = doc.scenes.find(s => s.id === v);
      if (v === 'new') doc.scenes.push(sc = newScene());
      if (sc) { sc.titre = $('#sn-title', el).value.trim(); sc.lieu = $('#sn-place', el).value.trim(); sc.lieuId = $('#sn-lieu', el).value; }
      doc.pages.forEach((p, n) => {
        if (n >= i && n <= to) p.scene = sc ? sc.id : '';
        else if (n > to && n <= end && sc === cur) p.scene = '';   // scène raccourcie
      });
      doc.scenes = doc.scenes.filter(s => doc.pages.some(p => p.scene === s.id));
      changed(); renderBody();
    } }],
  });
  const pick = $('#sn-pick', m.el), fill = () => {
    const s = doc.scenes.find(x => x.id === pick.value) || { titre: '', lieu: '', lieuId: '' };
    $('#sn-edit', m.el).hidden = !pick.value; $('#sn-title', m.el).value = s.titre; $('#sn-place', m.el).value = s.lieu; $('#sn-lieu', m.el).value = s.lieuId;
    if ($('#sn-lieu', m.el).selectedIndex < 0) $('#sn-lieu', m.el).value = '';   // fiche supprimée
  };
  pick.addEventListener('input', fill); fill();
}

// Renvoi : deux pages qui se répondent (un indice et sa révélation, un motif qui revient).
function linkModal(i, renvoi = null) {
  const d = doc, here = doc.pages[i], other = renvoi && (renvoi.de === here.id ? renvoi.vers : renvoi.de);
  openModal({
    title: renvoi ? 'Renvoi' : `Renvoi depuis la page ${i + 1}`, narrow: true, noFocus: true,
    body: `<label class="field"><span>Vers la page</span><select id="rv-page">${doc.pages.map((p, n) => (n === i ? '' : `<option value="${p.id}" ${p.id === other ? 'selected' : ''}>${n + 1}${p.resume.trim() ? ' : ' + esc(p.resume.trim().slice(0, 60)) : ''}</option>`)).join('')}</select></label>
      <label class="field"><span>Ce qui les relie</span><input type="text" id="rv-text" maxlength="160" value="${esc(renvoi ? renvoi.texte : '')}" placeholder="Un indice, un objet, un geste qui revient"></label>`,
    actions: [
      renvoi ? { label: 'Supprimer', kind: 'danger', onClick: () => stale(d) || void removeFrom(doc.renvois, doc.renvois.indexOf(renvoi), 'Renvoi supprimé.', true) } : { label: 'Annuler' },
      renvoi && { label: `Aller à la page ${doc.pages.findIndex(p => p.id === other) + 1}`, onClick: () => stale(d) || goTo(doc.pages.findIndex(p => p.id === other)) },
      { label: 'Enregistrer', kind: 'primary', onClick: (close, el) => {
        if (stale(d)) return;
        const vers = $('#rv-page', el).value, texte = $('#rv-text', el).value.trim();
        if (!renvoi) doc.renvois.push(newRenvoi(here.id, vers, texte));
        else { renvoi[renvoi.de === here.id ? 'vers' : 'de'] = vers; renvoi.texte = texte; }
        changed(); renderBody();
      } },
    ].filter(Boolean),
  });
}

function readModal() {
  const text = scriptText(doc);
  openModal({ title: 'Relire', wide: true, body: `<pre class="sc-read">${esc(text)}</pre>`, actions: [{ label: 'Copier le texte', kind: 'primary', keepOpen: true, onClick: async () => {
    try { await navigator.clipboard.writeText(text); toast('Texte copié.'); } catch { toast('Copie impossible dans ce navigateur.', { type: 'error' }); }
  } }] });
}

// ── Réordonner à la poignée ──

const dragOpts = () => ({
  box, doc: () => doc, snapScene: i => snapScene(doc, i),
  label: g => (g.closest('[data-grip="scene"]') ? g.closest('[data-scene]') : g.closest('[data-item]')).dataset.label,
  drop: (kind, from, to) => {
    const done = kind === 'scene' ? moveScene(doc, from.i, to.i) : moveItem(doc, kind, from, to);
    if (done === 'full') { toast(`Cette page a déjà ${MAX_CASES} cases, le maximum.`); return false; }
    if (!done) return false;
    changed(); renderBody();
    return true;
  },
});

// ── Rechercher dans l'histoire ──

// Tous les textes du document : [{ path, where, text, tab, rub }]
function fields() {
  const out = [], add = (path, where, t, r = '') => { const text = String(get(path)); if (text.trim()) out.push({ path, where, text, tab: t, rub: r }); };
  add('synopsis', 'Synopsis', 'synopsis'); add('notes', 'Notes', 'synopsis');
  for (const [key, name] of RUBS) doc[key].forEach((c, i) => {
    const keys = FICHES[key] ? ['nom', ...FICHES[key].fields.map(f => f[0])] : key === 'relations' ? ['veut', 'cache', 'ignore'] : ['quand', 'texte'];
    keys.forEach(k => add(`${key}.${i}.${k}`, FICHES[key] && k !== 'nom' && c.nom.trim() ? `${name}, ${c.nom.trim()}` : name, 'bible', key));
  });
  doc.pages.forEach((p, i) => {
    add(`pages.${i}.resume`, `Page ${i + 1}`, 'scenario');
    p.cases.forEach((c, j) => {
      const at = `Page ${i + 1}, case ${j + 1}`;
      ['plan', 'description'].forEach(k => add(`pages.${i}.cases.${j}.${k}`, at, 'scenario'));
      c.dialogues.forEach((l, k) => { if (l.type === 'parole' || l.type === 'pensee') add(`pages.${i}.cases.${j}.dialogues.${k}.personnage`, at, 'scenario'); add(`pages.${i}.cases.${j}.dialogues.${k}.texte`, at + (l.personnage.trim() ? `, ${l.personnage.trim()}` : ''), 'scenario'); });
    });
  });
  return out;
}
const plain = s => [...s].map(c => { const b = c.normalize('NFD')[0].toLowerCase(); return b.length === c.length ? b : c; }).join('');   // même longueur que `s`

function findModal() {
  const d = doc, all = fields().map(f => ({ ...f, flat: plain(f.text) }));
  let hits = [];
  const m = openModal({ title: 'Rechercher', body: `<label class="field"><span>Dans « ${esc(doc.title || 'Sans titre')} »</span><input type="search" id="fd-q" autocomplete="off" placeholder="Un nom, un mot, un lieu"></label><p class="sc-sub" id="fd-n" role="status"></p><div class="sc-hits" id="fd-list"></div>` });
  const q = $('#fd-q', m.el), list = $('#fd-list', m.el);
  q.focus();   // tout de suite : les premières lettres tapées iraient sinon dans le scénario
  const open = h => {
    m.close();
    if (stale(d)) return;
    tab = h.tab; if (h.rub) rub = h.rub;
    render();
    const f = $(`[data-f="${h.path}"]`, box);
    if (!f) return;
    f.focus({ preventScroll: true }); try { f.setSelectionRange(h.at, h.at + h.len); } catch { /* */ }
    show(f, false);
  };
  q.addEventListener('input', () => {
    const needle = plain(q.value.trim());
    hits = needle ? all.flatMap(f => { const at = f.flat.indexOf(needle); return at < 0 ? [] : [{ ...f, at, len: needle.length }]; }) : [];
    $('#fd-n', m.el).textContent = needle ? (hits.length ? plural(hits.length, 'passage') : 'Rien trouvé.') : '';
    list.innerHTML = hits.slice(0, 100).map((h, n) => { const a = Math.max(0, h.at - 40); return `<button type="button" data-n="${n}"><span class="sc-sub">${esc(h.where)}</span><span>${a ? '… ' : ''}${esc(h.text.slice(a, h.at))}<mark>${esc(h.text.slice(h.at, h.at + h.len))}</mark>${esc(h.text.slice(h.at + h.len, h.at + h.len + 80))}</span></button>`; }).join('');
  });
  q.addEventListener('keydown', e => { if (e.key === 'Enter' && hits[0]) { e.preventDefault(); open(hits[0]); } });
  list.addEventListener('click', e => { const b = e.target.closest('[data-n]'); if (b) open(hits[+b.dataset.n]); });
}

// ── Historique ──

async function keepVersion() {
  const d = doc, label = await promptModal({ title: 'Garder cette version', label: 'Nom de la version', value: '', confirm: 'Garder' });
  if (label === null || !doc || doc.id !== d.id) return false;
  await saveVersion(doc.id, snap(doc), { kind: 'nom', label: label || 'Version gardée' }); syncSoon(1500);
  lastAuto = Date.now();
  toast('Version gardée dans l\'historique.');
  return true;
}

const dayName = at => {
  const day = t => new Date(t).toDateString(), now = Date.now();
  return day(at) === day(now) ? 'Aujourd\'hui' : day(at) === day(now - 86400000) ? 'Hier' : new Date(at).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
};

async function historyModal() {
  const id = doc.id, d = doc;
  const m = openModal({ title: 'Historique', wide: true, noFocus: true, body: `<div class="sc-hist"><div class="sc-hist-list"><button class="btn" type="button" id="hs-keep">${icon('bookmark')} Garder la version actuelle</button><div id="hs-list"><p class="sc-sub">Chargement…</p></div></div><div class="sc-hist-view" id="hs-view"></div></div>` });
  const view = $('#hs-view', m.el), listEl = $('#hs-list', m.el);
  $('#hs-keep', m.el).addEventListener('click', async () => { m.close(); if (!stale(d) && await keepVersion()) historyModal(); });
  const { list, partial } = await listVersions(id);
  if (!m.el.isConnected) return;
  const kinds = { auto: 'Automatique', avant: 'Avant une restauration' };
  let day = '';
  listEl.innerHTML = list.length ? list.map(v => { const n = dayName(v.at), head = n !== day ? `<h3>${esc(n)}</h3>` : ''; day = n;
    return `${head}<button type="button" data-v="${v.name}"><b>${new Date(v.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</b><span>${v.kind === 'nom' ? `${icon('bookmark')} ${esc(v.label)}` : kinds[v.kind]}</span></button>`; }).join('')
    : '<p class="sc-sub">Aucune version pour l\'instant. Fusain en garde une quand tu reprends le travail après une pause, puis toutes les demi-heures.</p>';
  if (partial) listEl.insertAdjacentHTML('beforeend', '<p class="sc-sub">Hors ligne : les versions des autres appareils ne sont pas toutes là.</p>');
  let run = 0;
  const open = async name => {
    const mine = ++run, v = list.find(x => x.name === name);
    $$('[data-v]', listEl).forEach(b => b.classList.toggle('on', b.dataset.v === name));
    view.innerHTML = '<p class="sc-sub">Chargement…</p>';
    let old;
    try { old = normalizeScript(withContent(d, await readVersion(id, name))); } catch { if (mine === run) view.innerHTML = '<p class="sc-sub">Version illisible pour l\'instant : vérifie la connexion.</p>'; return; }
    if (mine !== run || !m.el.isConnected) return;
    const same = snap(old) === snap(d), diff = diffLines(scriptText(old), scriptText(d)), add = diff.filter(l => l.t === '+' && l.s.trim()).length, del = diff.filter(l => l.t === '-' && l.s.trim()).length;
    // les passages inchangés sont repliés, sauf une ligne de part et d'autre d'un changement
    let gap = false; const near = i => [-1, 0, 1].some(k => diff[i + k] && diff[i + k].t !== ' ');
    const body = diff.map((l, i) => { if (l.t === ' ' && !near(i)) { if (gap) return ''; gap = true; return '<i>…</i>'; } gap = false; return `<span class="${l.t === '+' ? 'add' : l.t === '-' ? 'del' : ''}">${esc(l.s) || ' '}</span>`; }).join('');
    view.innerHTML = `<div class="row sc-hist-do"><button class="btn primary" type="button" id="hs-back" ${same ? 'disabled' : ''}>${icon('restore')} Restaurer</button><button class="btn" type="button" id="hs-copy">${icon('copy')} Ouvrir une copie</button></div>
      <p class="sc-sub">${same ? 'Identique à la version actuelle.' : add || del ? `Depuis cette version : ${[add && plural(add, 'ligne ajoutée', 'lignes ajoutées'), del && plural(del, 'ligne retirée', 'lignes retirées')].filter(Boolean).join(', ')}.` : 'Seuls l\'ordre, les images ou les liens ont changé.'}</p>
      ${add || del ? `<div class="sc-diff">${body}</div>` : ''}`;
    $('#hs-back', view).addEventListener('click', async () => {
      m.close();
      if (stale(d)) return;
      await saveVersion(id, snap(doc), { kind: 'avant' });
      if (stale(d)) return;
      doc = normalizeScript(withContent(doc, snap(old))); renamed = null;
      changed(); $('.sc-title', box).value = doc.title; window.dispatchEvent(new Event('fusain:script-title')); render();
      toast(`Version du ${formatDate(v.at)} restaurée.`, { actionLabel: 'Annuler', duration: 8000, onAction: () => { if (doc && doc.id === id && trail.undo.length) travel('undo'); } });
    });
    $('#hs-copy', view).addEventListener('click', async () => { m.close(); const c = await duplicateStory(old, `${old.title} (${formatDate(v.at)})`); openScript(c.id); });
  };
  listEl.addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) open(b.dataset.v); });
  if (list.length) open(list[0].name);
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

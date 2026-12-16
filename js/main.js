// Point d'entrée : en-tête, routage (accueil / éditeur), mise à jour automatique, synchronisation.
import { initTips } from './tips.js';
import { startUpdateCheck, isBusyDefault } from './app-update.js';
import { openProject as loadProjectRecord } from './store.js';
import { onBroadcast } from './store.js';
import { ed, openInEditor, closeEditor, hasPendingSave, subscribe, saveNow } from './editor.js';
import { mountEditor, unmountEditor, projectMenu, loadPrefs, savePrefs } from './editor-ui.js';
import { stampLibrary, libraryDoc, mergeLibrary, sameLibrary, applyLibrary } from './library.js';
import { renderHome, setOpenProject } from './home.js';
import { openSettings, syncDotClass } from './settings.js';
import * as sync from './sync.js';
import * as tools from './tools.js';
import { closeAllModals, esc, icon, $ } from './ui-core.js';
import { toast } from './toast.js';
import { loadImportedFonts } from './fonts.js';
import { linkedProject } from './script-bridge.js';
import { getScript } from './script-store.js';
import { loadTramaLibrary } from './tramas.js';
import { initMenus, setVisible as setMenus } from './menus.js';
import { renderScripts, mountScript, unmountScript, currentScript, scriptPending, flushScript, refreshBoard } from './script-ui.js';
import { defaultMode, setMode, installGuards, shouldSuggestInstall, markInstallTipSeen } from './shell.js';

const root = document.getElementById('app');
const SYNC_WAIT_MS = 12000;
let inEditor = false;
let view = '';   // home, editor, scripts (liste), script (une histoire)

// ───────────────────────── En-tête ─────────────────────────

function renderCrumb() {
  const c = $('#crumb');
  c.innerHTML = inEditor && ed.project
    ? `<button type="button" id="crumb-btn" aria-label="Menu du projet ${esc(ed.project.title)}">${esc(ed.project.title)}</button>`
    : '';
  renderModes();
  const b = $('#crumb-btn');
  if (b) b.onclick = projectMenu;
}

// Bascule Scénario / Dessin. Entre une histoire et ses planches, elle passe de l'une à l'autre ;
// ailleurs elle ouvre la liste du mode et devient le choix retenu par cet appareil.
function renderModes() {
  const on = view === 'home' || view === 'editor' ? 'dessin' : 'scenario';
  $('#modes').innerHTML = [['scenario', 'Scénario', 'writing', 'Les histoires : texte, séquencier, dialogues.'], ['dessin', 'Dessin', 'brush', 'Les planches.']].map(([id, label, ic, tip]) =>
    `<button type="button" data-mode="${id}" data-tip="${label}|${tip}" aria-label="${label}" class="${on === id ? 'on' : ''}" aria-pressed="${on === id}">${icon(ic)}<span>${label}</span></button>`).join('');
}
$('#modes').addEventListener('click', e => {
  const b = e.target.closest('[data-mode]');
  if (!b) return;
  closeAllModals();
  const m = b.dataset.mode, script = currentScript();
  if (m === 'dessin' && view === 'script' && script.projectId) {
    linkedProject(script).then(rec => { location.hash = rec ? '#/p/' + rec.id : '#/dessins'; });
    return;
  }
  if (m === 'scenario' && view === 'editor' && ed.project.scriptId) {
    getScript(ed.project.scriptId).then(rec => { location.hash = rec && !rec.doc.deleted ? '#/s/' + rec.id : '#/scenarios'; });
    return;
  }
  if (view === 'home' || view === 'scripts') setMode(m);
  location.hash = m === 'dessin' ? '#/dessins' : '#/scenarios';
});

function renderSyncDot() {
  const st = sync.getStatus(), dot = $('#sync-dot');
  dot.className = 'sync-dot ' + syncDotClass(st);
  dot.hidden = st.status === 'off';
}

$('#home').addEventListener('click', e => {
  e.preventDefault();
  closeAllModals();
  if (location.hash) location.hash = ''; else route();
});
$('#settings').addEventListener('click', () => openSettings({ onImported: () => refreshList() }));
sync.onStatus(renderSyncDot);

// ───────────────────────── Routage ─────────────────────────

setOpenProject(id => { location.hash = '#/p/' + id; });

async function leaveEditor({ save = true } = {}) {
  if (!inEditor) return;
  inEditor = false;
  document.body.classList.remove('editing');
  setMenus(false);
  unmountEditor();
  await closeEditor({ save });
}

async function leaveScript({ save = true } = {}) { if (view === 'script') await unmountScript({ save }); }

async function showHome() {
  await leaveEditor(); await leaveScript();
  view = 'home';
  renderCrumb();
  document.title = 'Fusain';
  await renderHome(root);
}

async function showScripts() {
  await leaveEditor(); await leaveScript();
  view = 'scripts';
  renderCrumb();
  document.title = 'Scénarios — Fusain';
  await renderScripts(root);
}

async function showScript(id, { reload = false } = {}) {
  await leaveEditor(); await leaveScript({ save: !reload });
  if (!await mountScript(root, id)) { toast('Histoire introuvable.', { type: 'error' }); view = ''; location.hash = '#/scenarios'; return; }
  view = 'script';
  renderCrumb();
  document.title = currentScript().title + ' — Fusain';
}

// Redessine la liste affichée ; ne touche pas à une histoire ou à un dessin ouverts.
const refreshList = () => (view === 'home' ? renderHome(root) : view === 'scripts' ? renderScripts(root) : null);

// reload : la version enregistrée a changé ailleurs (autre appareil, autre onglet) ; on la relit sans réenregistrer la nôtre.
async function showEditor(id, { reload = false } = {}) {
  await leaveEditor({ save: !(reload && !hasPendingSave()) }); await leaveScript();
  const opened = await loadProjectRecord(id);
  if (!opened) { toast('Projet introuvable.', { type: 'error' }); location.hash = ''; return; }
  await openInEditor(opened.project, 0);
  inEditor = true; view = 'editor';
  mountEditor(root);
  if (shouldSuggestInstall()) {
    markInstallTipSeen();
    toast('Astuce : installe Fusain sur l\'écran d\'accueil pour masquer la barre de Safari.', { actionLabel: 'Comment ?', duration: 12000, onAction: () => openSettings() });
  }
  document.body.classList.add('editing');
  setMenus(true);
  renderCrumb();
  document.title = opened.project.title + ' — Fusain';
}

async function route() {
  const m = location.hash.match(/^#\/p\/([\w-]+)/);
  const s = location.hash.match(/^#\/s\/([\w-]+)/);
  if (m) await showEditor(m[1]);
  else if (s) await showScript(s[1]);
  else if (location.hash === '#/scenarios' || (location.hash !== '#/dessins' && defaultMode() === 'scenario')) await showScripts();
  else await showHome();
}
window.addEventListener('hashchange', route);

subscribe(what => { if (what === 'title' || what === 'project') { renderCrumb(); if (ed.project) document.title = ed.project.title + ' — Fusain'; } });

// ───────────────────────── Onglets et appareils ─────────────────────────

// Une histoire a changé dans un autre onglet ou sur un autre appareil : relue si rien n'est en attente ici.
function scriptChanged(id) {
  if (view === 'scripts') renderScripts(root);
  else if (view === 'script' && currentScript().id === id && !scriptPending()) showScript(id, { reload: true });
}
window.addEventListener('fusain:script-remote', e => scriptChanged(e.detail.id));
window.addEventListener('fusain:script-title', () => { document.title = (currentScript().title || 'Sans titre') + ' — Fusain'; });

onBroadcast(msg => {
  if (msg.type === 'script-saved') { scriptChanged(msg.id); return; }
  if (msg.type !== 'saved') return;
  if (!inEditor) { if (view === 'home') renderHome(root); return; }
  if (ed.project && msg.id === ed.project.id) {
    toast('Ce projet a été modifié dans un autre onglet.', { actionLabel: 'Recharger', duration: 10000, onAction: () => showEditor(ed.project.id, { reload: true }) });
  }
});

window.addEventListener('fusain:remote-updated', e => {
  const { id, gone } = e.detail;
  refreshBoard(id);
  if (!inEditor) { if (view === 'home') renderHome(root); return; }
  if (ed.project && id === ed.project.id) {
    if (gone) { toast('Ce projet a été supprimé sur un autre appareil.'); location.hash = ''; }
    else if (!hasPendingSave()) { toast('Mis à jour depuis un autre appareil.'); showEditor(id, { reload: true }); }
  }
});
window.addEventListener('fusain:thumbs', () => { if (view === 'home') renderHome(root); });
window.addEventListener('fusain:conflict', e => toast('Modifié sur deux appareils : ta version est gardée dans « copie locale ».', { duration: 9000 }));

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { saveNow(); flushScript(); } });
window.addEventListener('pagehide', () => { saveNow(); flushScript(); });

// ───────────────────────── Démarrage ─────────────────────────

installGuards();
loadPrefs();
stampLibrary(ed);
sync.registerLibrary({
  get: () => libraryDoc(ed), merge: mergeLibrary, same: sameLibrary,
  set: doc => { applyLibrary(ed, doc); savePrefs(); window.dispatchEvent(new Event('fusain:library')); },
});
initMenus();
initTips();
startUpdateCheck({
  onUpdated: v => toast(`Mis à jour en v${v}`),
  isBusy: () => isBusyDefault() || tools.busy() || hasPendingSave() || scriptPending(),
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* hors ligne désactivé, l'app marche quand même */ });
}

(async () => {
  try { const mail = await sync.handleAuthRedirect(); if (mail) toast('Connecté : ' + mail); }
  catch (err) { toast(err.message, { type: 'error' }); }
  renderSyncDot();
  loadImportedFonts().catch(() => {});
  loadTramaLibrary().catch(() => {});
  // Connecté et en ligne : l'écran de chargement attend une première synchronisation, pour que l'accueil montre
  // d'emblée les projets à jour des autres appareils (au plus SYNC_WAIT_MS ; elle continue ensuite si elle est longue).
  if (sync.signedIn() && navigator.onLine) {
    window.fusainBootMsg?.('Synchronisation avec tes autres appareils…');
    const first = sync.syncAll();
    sync.startAutoSync({ initial: false });
    const late = await Promise.race([first.then(() => false), new Promise(r => setTimeout(() => r(true), SYNC_WAIT_MS))]);
    if (late) toast('La synchronisation continue en arrière-plan.', { duration: 3000 });
  } else sync.startAutoSync();
  window.fusainBootMsg?.('Chargement…');
  await route();
  // l'écran de chargement attend aussi les polices de l'interface (icônes), sans dépasser 3 s
  if (document.fonts) await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 3000))]);
  window.fusainBootDone?.();
})().catch(err => { console.error(err); window.fusainBootFail?.(); });

window.fusain = { ed };   // aide au débogage et aux tests

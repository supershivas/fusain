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
import { loadTramaLibrary } from './tramas.js';
import { initMenus, setVisible as setMenus } from './menus.js';
import { installGuards, shouldSuggestInstall, markInstallTipSeen } from './shell.js';

const root = document.getElementById('app');
const SYNC_WAIT_MS = 12000;
let inEditor = false;

// ───────────────────────── En-tête ─────────────────────────

function renderCrumb() {
  const c = $('#crumb');
  c.innerHTML = inEditor && ed.project
    ? `<button type="button" id="crumb-btn" aria-label="Menu du projet ${esc(ed.project.title)}">${esc(ed.project.title)}</button>`
    : '';
  const b = $('#crumb-btn');
  if (b) b.onclick = projectMenu;
}

function renderSyncDot() {
  const st = sync.getStatus(), dot = $('#sync-dot');
  dot.className = 'sync-dot ' + syncDotClass(st);
  dot.hidden = st.status === 'off';
}

$('#home').addEventListener('click', e => {
  e.preventDefault();
  closeAllModals();
  if (location.hash) location.hash = ''; else showHome();
});
$('#settings').addEventListener('click', () => openSettings({ onImported: () => { if (!inEditor) showHome(); } }));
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

async function showHome() {
  await leaveEditor();
  renderCrumb();
  document.title = 'Fusain';
  await renderHome(root);
}

// reload : la version enregistrée a changé ailleurs (autre appareil, autre onglet) ; on la relit sans réenregistrer la nôtre.
async function showEditor(id, { reload = false } = {}) {
  await leaveEditor({ save: !(reload && !hasPendingSave()) });
  const opened = await loadProjectRecord(id);
  if (!opened) { toast('Projet introuvable.', { type: 'error' }); location.hash = ''; return; }
  await openInEditor(opened.project, 0);
  inEditor = true;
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
  if (m) await showEditor(m[1]); else await showHome();
}
window.addEventListener('hashchange', route);

subscribe(what => { if (what === 'title' || what === 'project') { renderCrumb(); if (ed.project) document.title = ed.project.title + ' — Fusain'; } });

// ───────────────────────── Onglets et appareils ─────────────────────────

onBroadcast(msg => {
  if (msg.type !== 'saved') return;
  if (!inEditor) { renderHome(root); return; }
  if (ed.project && msg.id === ed.project.id) {
    toast('Ce projet a été modifié dans un autre onglet.', { actionLabel: 'Recharger', duration: 10000, onAction: () => showEditor(ed.project.id, { reload: true }) });
  }
});

window.addEventListener('fusain:remote-updated', e => {
  const { id, gone } = e.detail;
  if (!inEditor) { renderHome(root); return; }
  if (ed.project && id === ed.project.id) {
    if (gone) { toast('Ce projet a été supprimé sur un autre appareil.'); location.hash = ''; }
    else if (!hasPendingSave()) { toast('Mis à jour depuis un autre appareil.'); showEditor(id, { reload: true }); }
  }
});
window.addEventListener('fusain:thumbs', () => { if (!inEditor) renderHome(root); });
window.addEventListener('fusain:conflict', e => toast('Modifié sur deux appareils : ta version est gardée dans « copie locale ».', { duration: 9000 }));

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNow(); });
window.addEventListener('pagehide', () => saveNow());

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
  isBusy: () => isBusyDefault() || tools.busy() || hasPendingSave(),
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

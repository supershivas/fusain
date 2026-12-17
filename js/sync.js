// Synchronisation Supabase : authentification par lien magique, table `fusain_projects`
// (description du projet), bucket Storage `fusain` (un PNG par calque). Aucune bibliothèque :
// des appels `fetch` vers l'API REST. L'URL et la clé anon sont saisies dans les Réglages et gardées
// dans ce navigateur (jamais dans le dépôt).
import { listRecords, putRecord, updateRecord, getLayerRec, putLayerRec, deleteProjectHard, newRev, getThumb, setThumb, layerIds, delLayerRec } from './store.js';
import { projectFromMeta, allLayers } from './model.js';
import { listScripts, updateScript, normalizeScript, imagesOf, IMAGE_BOX } from './script-store.js';
import { VERSION_BOX, localVersions, parseVersion, staleVersions, dropVersion } from './script-history.js';

const CFG = 'fusain:supabase', SES = 'fusain:session', BUCKET = 'fusain';

const read = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const write = (key, v) => { try { v == null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(v)); } catch { /* stockage indisponible */ } };

export const getConfig = () => { const c = read(CFG); return c && c.url ? { ...c, url: normalizeUrl(c.url) } : c; };
// Ramène ce qu'on a collé à l'adresse du projet : « …supabase.co/rest/v1/ » (page Data API) ou
// « supabase.com/dashboard/project/<ref> » (barre d'adresse du tableau de bord) → « https://<ref>.supabase.co ».
export function normalizeUrl(url) {
  url = (url || '').trim();
  if (!url) return '';
  const dash = url.match(/supabase\.com\/dashboard\/project\/([a-z0-9]+)/i);
  if (dash) return 'https://' + dash[1].toLowerCase() + '.supabase.co';
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  try { return new URL(url).origin; } catch { return url.replace(/\/+$/, ''); }
}

export function setConfig(url, key) {
  url = normalizeUrl(url);
  key = (key || '').trim();
  write(CFG, url && key ? { url, key } : null);
  emit();
}
export const getSession = () => read(SES);
export const configured = () => !!getConfig();
export const signedIn = () => !!(getConfig() && getSession());
export const userEmail = () => (getSession() && getSession().user && getSession().user.email) || '';
const userId = () => getSession().user.id;

// ───────────────────────── État ─────────────────────────

let status = 'off', lastError = '', lastSync = 0;
const listeners = new Set();
export const onStatus = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export const getStatus = () => ({ status, lastError, lastSync });
function setStatus(s, err = '') { status = s; lastError = err; if (s === 'idle') lastSync = Date.now(); emit(); }
function emit() {
  if (!configured()) status = 'off';
  else if (!signedIn() && status !== 'error') status = 'signedout';
  else if (status === 'off' || status === 'signedout') status = 'idle';
  listeners.forEach(fn => fn(getStatus()));
}

// ───────────────────────── Authentification ─────────────────────────

async function authCall(path, body, query = '') {
  const cfg = getConfig();
  if (!cfg) throw new Error('Supabase n\'est pas configuré.');
  const res = await fetch(cfg.url + '/auth/v1/' + path + query, {
    method: 'POST', headers: { apikey: cfg.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.msg || json.error_description || json.message || 'Erreur ' + res.status);
  return json;
}

export const sendMagicLink = email => authCall('otp', { email, create_user: true },
  '?redirect_to=' + encodeURIComponent(location.origin + location.pathname));

function keepSession(s) {
  write(SES, { access_token: s.access_token, refresh_token: s.refresh_token,
    expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (s.expires_in || 3600), user: s.user });
  emit();
}

// Accepte le code à 6 chiffres, ou le lien de l'email collé tel quel (utile quand le modèle d'email
// n'affiche pas le code : sur iPad, appui long sur le lien → Copier). Le lien porte `token` (le jeton haché)
// et `type` ; il peut être enveloppé par la messagerie (« …?q=<lien encodé> »), d'où le décodage.
export async function verifyCode(email, input) {
  const text = String(input || '').trim();
  let link = text;
  try { link = decodeURIComponent(text); } catch { /* lien déjà décodé */ }
  const hash = link.match(/[?&]token=([^&#\s]+)/);
  if (hash) {
    const type = (link.match(/[?&]type=([a-z_]+)/) || [])[1] || 'magiclink';
    keepSession(await authCall('verify', { type, token_hash: hash[1] }));
    return;
  }
  const code = text.replace(/\s+/g, '');
  if (!/^\d{6,10}$/.test(code)) throw new Error('Saisis le code à 6 chiffres, ou colle le lien reçu par email.');
  if (!email) throw new Error('Saisis ton adresse email.');
  keepSession(await authCall('verify', { type: 'email', email, token: code }));
}

// Au retour du lien magique, les jetons arrivent dans le fragment de l'adresse.
export async function handleAuthRedirect() {
  const h = location.hash;
  if (!/access_token=|error_description=/.test(h)) return null;
  const q = new URLSearchParams(h.replace(/^#\/?/, ''));
  history.replaceState(null, '', location.pathname + location.search);
  if (q.get('error_description')) throw new Error(q.get('error_description').replace(/\+/g, ' '));
  const cfg = getConfig();
  if (!cfg) return null;
  const res = await fetch(cfg.url + '/auth/v1/user', { headers: { apikey: cfg.key, Authorization: 'Bearer ' + q.get('access_token') } });
  if (!res.ok) throw new Error('Lien de connexion invalide ou expiré.');
  keepSession({ access_token: q.get('access_token'), refresh_token: q.get('refresh_token'),
    expires_in: +q.get('expires_in') || 3600, user: await res.json() });
  return userEmail();
}

async function refresh() {
  const s = getSession();
  if (!s) throw new Error('Non connecté');
  const r = await authCall('token', { refresh_token: s.refresh_token }, '?grant_type=refresh_token');
  keepSession({ ...r, user: r.user || s.user });
}

export function signOut() { write(SES, null); status = 'signedout'; emit(); }

// Appel authentifié : renouvelle le jeton s'il expire, et une fois si le serveur répond 401.
async function api(path, opts = {}, retry = true) {
  const cfg = getConfig(), s = getSession();
  if (!cfg || !s) throw new Error('Non connecté');
  if (s.expires_at - 60 < Date.now() / 1000) await refresh();
  const res = await fetch(cfg.url + path, {
    ...opts, headers: { apikey: cfg.key, Authorization: 'Bearer ' + getSession().access_token, ...(opts.headers || {}) },
  });
  if (res.status === 401 && retry) { await refresh(); return api(path, opts, false); }
  return res;
}

async function check(res, what) {
  if (res.ok) return res;
  const t = await res.text().catch(() => '');
  throw new Error(what + ' : ' + res.status + ' ' + t.slice(0, 160));
}

// ───────────────────────── Bibliothèque personnelle (table fusain_library) ─────────────────────────
// Le fournisseur (main.js) donne la bibliothèque locale et sait installer la version fusionnée.

let library = null, libraryMissing = false;
export const registerLibrary = provider => { library = provider; };
export const libraryTableMissing = () => libraryMissing;

async function syncLibrary() {
  if (!library) return;
  const res = await api('/rest/v1/fusain_library?select=data,updated_at');
  // table absente (supabase/fusain.sql pas encore exécuté) : la bibliothèque reste sur l'appareil, sans erreur
  if (res.status === 404 || res.status === 400) { libraryMissing = true; return; }
  const rows = await (await check(res, 'Lecture de la bibliothèque')).json();
  libraryMissing = false;
  const local = library.get(), remote = rows[0] ? rows[0].data : null, merged = library.merge(local, remote);
  if (!library.same(merged, local)) library.set(merged);
  if (remote && library.same(merged, remote)) return;
  await check(await api('/rest/v1/fusain_library', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ owner: userId(), data: merged, updated_at: new Date().toISOString() }),
  }), 'Envoi de la bibliothèque');
}

// ───────────────────────── Scénarios (table fusain_scripts) ─────────────────────────
// Une ligne par histoire. Un envoi ne remplace que la version qu'on connaissait (`updated_at` = base) : si un autre
// appareil est passé entre-temps, rien n'est écrit et le passage suivant tranche.

let scriptsMissing = false;
export const scriptsTableMissing = () => scriptsMissing;
const ROW = { 'Content-Type': 'application/json' };
const remoteScript = id => window.dispatchEvent(new CustomEvent('fusain:script-remote', { detail: { id } }));

async function pushScript(rec, row) {
  const body = { title: rec.doc.title, data: rec.doc, deleted: !!rec.doc.deleted, updated_at: new Date(rec.updatedAt).toISOString() };
  if (row) {
    const res = await check(await api(`/rest/v1/fusain_scripts?id=eq.${rec.id}&updated_at=eq.${encodeURIComponent(row.updated_at)}&select=id`, {
      method: 'PATCH', headers: { ...ROW, Prefer: 'return=representation' }, body: JSON.stringify(body) }), 'Envoi du scénario');
    if (!(await res.json()).length) { again = true; return; }
  } else {
    const res = await api('/rest/v1/fusain_scripts', { method: 'POST', headers: { ...ROW, Prefer: 'return=minimal' }, body: JSON.stringify({ id: rec.id, ...body }) });
    if (res.status === 409) { again = true; return; }
    await check(res, 'Envoi du scénario');
  }
  await updateScript(rec.id, cur => cur && ({ ...cur, base: rec.updatedAt, dirty: cur.updatedAt !== rec.updatedAt }));
}

// `rec` : l'état local lu avant l'appel ; s'il a bougé depuis (frappe en cours), on ne l'écrase pas.
async function pullScript(rec, row) {
  const doc = normalizeScript(row.data), ms = Date.parse(row.updated_at);
  let done = false;
  await updateScript(row.id, cur => {
    if (cur && (!rec || cur.updatedAt !== rec.updatedAt)) return null;
    done = true;
    return { id: row.id, doc, updatedAt: ms, dirty: false, base: ms };
  });
  if (done) remoteScript(row.id);
}

async function syncScripts() {
  const res = await api('/rest/v1/fusain_scripts?select=id,data,updated_at');
  if (res.status === 404 || res.status === 400) { scriptsMissing = true; return; }
  const rows = await (await check(res, 'Lecture des scénarios')).json(), byId = new Map(rows.map(r => [r.id, r]));
  scriptsMissing = false;
  const locals = await listScripts(), have = new Set(locals.map(r => r.id));
  for (const row of rows) if (!have.has(row.id)) await pullScript(null, row);
  for (const rec of locals) {
    const row = byId.get(rec.id);
    if (!row) {
      if (rec.base > 0 && !rec.dirty) { await updateScript(rec.id, cur => (cur && cur.dirty ? null : false)); remoteScript(rec.id); }
      else await pushScript(rec, null);
      continue;
    }
    const moved = Date.parse(row.updated_at) !== rec.base;
    if (!rec.dirty) { if (moved) await pullScript(rec, row); continue; }
    if (moved && JSON.stringify(normalizeScript(row.data)) !== JSON.stringify(normalizeScript(rec.doc))) {
      // modifié des deux côtés : notre version devient une copie, puis on prend celle du serveur
      const id = crypto.randomUUID(), now = Date.now();
      await updateScript(id, () => ({ id, doc: { ...rec.doc, id, title: rec.doc.title + ' (copie locale)', updatedAt: now }, updatedAt: now, dirty: true, base: 0 }));
      await pullScript(rec, row);
      window.dispatchEvent(new CustomEvent('fusain:conflict', { detail: { id: rec.id, copyId: id } }));
      again = true;
    } else await pushScript(rec, row);
  }
}

// Historique : un fichier par version, `<uid>/versions/<histoire>/<nom>.json`. Les versions d'ici partent à chaque passage ;
// celles des autres appareils ne sont listées qu'à l'ouverture de l'historique, et lues une à une quand on les regarde.
const verPath = (id, name) => `${userId()}/${VERSION_BOX}/${id}/${name}.json`;
const removeFiles = async (prefixes, what) => { if (prefixes.length) await check(await api(`/storage/v1/object/${BUCKET}`, { method: 'DELETE', headers: ROW, body: JSON.stringify({ prefixes }) }), what); };
async function pushVersions() {
  const live = new Set((await listScripts()).map(r => r.id));
  await pool(await layerIds(VERSION_BOX), 3, async key => {
    const id = key.slice(0, key.indexOf('/')), rec = await getLayerRec(VERSION_BOX, key);
    if (!rec || rec.pushed) return;
    if (!live.has(id)) { await delLayerRec(VERSION_BOX, key); return; }   // histoire supprimée pour de bon
    await check(await api(`/storage/v1/object/${BUCKET}/${verPath(id, key.slice(id.length + 1))}`, { method: 'POST', headers: { ...ROW, 'x-upsert': 'true' }, body: rec.json }), 'Envoi d\'une version');
    await putLayerRec(VERSION_BOX, key, { ...rec, pushed: true });
  });
}
async function remoteVersions(id) {
  const out = [];
  for (let offset = 0; ; offset += 500) {
    const res = await check(await api(`/storage/v1/object/list/${BUCKET}`, { method: 'POST', headers: ROW, body: JSON.stringify({ prefix: `${userId()}/${VERSION_BOX}/${id}`, limit: 500, offset }) }), 'Lecture de l\'historique');
    const rows = await res.json();
    out.push(...rows.map(r => parseVersion(r.name.replace(/\.json$/, ''))).filter(Boolean));
    if (rows.length < 500) return out;
  }
}
// Toutes les versions d'une histoire, d'ici et des autres appareils ; range au passage celles qui sont de trop.
export async function listVersions(id) {
  const local = await localVersions(id);
  if (!signedIn()) return { list: local, partial: false };
  let remote;
  try { remote = await remoteVersions(id); } catch { return { list: local, partial: true }; }
  const all = new Map([...remote, ...local].map(v => [v.name, v])), gone = staleVersions([...all.values()]), far = new Set(remote.map(v => v.name));
  for (const v of gone) { all.delete(v.name); await dropVersion(id, v.name); }
  removeFiles(gone.filter(v => far.has(v.name)).map(v => verPath(id, v.name)), '').catch(() => {});
  return { list: [...all.values()].sort((a, b) => b.at - a.at), partial: false };
}
export async function readVersion(id, name) {
  const rec = await getLayerRec(VERSION_BOX, `${id}/${name}`);
  if (rec) return rec.json;
  const json = await (await check(await api(`/storage/v1/object/authenticated/${BUCKET}/${verPath(id, name)}`), 'Lecture de la version')).text();
  await putLayerRec(VERSION_BOX, `${id}/${name}`, { json, pushed: true });
  return json;
}
async function deleteVersions(id) {
  for (const v of await localVersions(id)) await dropVersion(id, v.name);
  if (signedIn()) await removeFiles((await remoteVersions(id)).map(v => verPath(id, v.name)), 'Suppression de l\'historique');
}

// Corbeille vidée : la ligne distante d'abord, sinon l'histoire reviendrait au passage suivant.
export async function deleteRemoteScript(id) {
  if (!signedIn()) { await deleteVersions(id); return; }
  const res = await api('/rest/v1/fusain_scripts?id=eq.' + id, { method: 'DELETE' });
  if (res.status !== 404) await check(res, 'Suppression du scénario');
  await deleteVersions(id).catch(() => {});
}

// Images de la bible : `<uid>/bible/<image>.jpg`. Elles ne changent jamais, on envoie donc ce qui ne l'a pas été et on
// télécharge ce qui manque. Une image que plus aucune histoire ne cite est effacée après 30 jours (annuler reste possible).
const IMAGE_KEEP = 30 * 86400000;
const imgPath = id => `${userId()}/${IMAGE_BOX}/${id}.jpg`;
async function syncImages() {
  const used = new Set((await listScripts()).flatMap(r => imagesOf(normalizeScript(r.doc)).map(i => i.id))), have = new Set(await layerIds(IMAGE_BOX));
  let got = 0;
  await pool([...used], 3, async id => {
    const rec = have.has(id) ? await getLayerRec(IMAGE_BOX, id) : null;
    if (rec) {
      if (!rec.pushed) await check(await api(`/storage/v1/object/${BUCKET}/${imgPath(id)}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg', 'x-upsert': 'true' }, body: new Blob([rec.jpg], { type: 'image/jpeg' }) }), 'Envoi d\'une image');
      if (!rec.pushed || rec.lost) await putLayerRec(IMAGE_BOX, id, { jpg: rec.jpg, pushed: true });
      return;
    }
    const res = await api(`/storage/v1/object/authenticated/${BUCKET}/${imgPath(id)}`);
    if (res.status === 404 || res.status === 400) return;   // l'autre appareil ne l'a pas encore envoyée
    await putLayerRec(IMAGE_BOX, id, { jpg: await (await check(res, 'Téléchargement d\'une image')).arrayBuffer(), pushed: true });
    got++;
  });
  for (const id of have) if (!used.has(id)) {
    const rec = await getLayerRec(IMAGE_BOX, id);
    if (!rec) continue;
    if (!rec.lost) await putLayerRec(IMAGE_BOX, id, { ...rec, lost: Date.now() });
    else if (Date.now() - rec.lost > IMAGE_KEEP) {
      if (rec.pushed) await check(await api(`/storage/v1/object/${BUCKET}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [imgPath(id)] }) }), 'Suppression d\'une image');
      await delLayerRec(IMAGE_BOX, id);
    }
  }
  if (got) window.dispatchEvent(new CustomEvent('fusain:script-images'));
}

// ───────────────────────── Projets distants ─────────────────────────

const objPath = (pid, lid) => `${userId()}/${pid}/${lid}.png`;

async function listRemote() {
  const res = await check(await api('/rest/v1/fusain_projects?select=id,title,data,updated_at,deleted&order=updated_at.desc'), 'Lecture des projets');
  return res.json();
}

async function uploadLayer(pid, lid, png) {
  await check(await api(`/storage/v1/object/${BUCKET}/${objPath(pid, lid)}`, {
    method: 'POST', headers: { 'Content-Type': 'image/png', 'x-upsert': 'true' }, body: new Blob([png], { type: 'image/png' }),
  }), 'Envoi du calque');
}
async function removeLayer(pid, lid) {
  await api(`/storage/v1/object/${BUCKET}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: [objPath(pid, lid)] }) });
}
async function downloadLayer(pid, lid) {
  const res = await api(`/storage/v1/object/authenticated/${BUCKET}/${objPath(pid, lid)}`);
  if (res.status === 404 || res.status === 400) return null;   // calque vide : rien d'envoyé
  return (await check(res, 'Téléchargement du calque')).arrayBuffer();
}

const layerMetas = meta => meta.pages.flatMap(p => p.panels.flatMap(c => [...c.layers, ...(c.mask ? [c.mask] : [])]));

async function pool(items, size, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

async function push(rec) {
  const meta = rec.meta;
  await pool(layerMetas(meta), 4, async l => {
    const lr = await getLayerRec(meta.id, l.id);
    if (!lr) return;                                   // jamais dessiné : vide des deux côtés
    if (lr.pushed === lr.rev) return;
    if (lr.png) await uploadLayer(meta.id, l.id, lr.png);
    else if (lr.pushed) await removeLayer(meta.id, l.id);   // effacé depuis le dernier envoi
    await putLayerRec(meta.id, l.id, { ...lr, pushed: lr.rev });
  });
  await check(await api('/rest/v1/fusain_projects', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: meta.id, title: meta.title, data: await withThumb(meta), deleted: !!meta.deleted, updated_at: new Date(meta.updatedAt).toISOString() }),
  }), 'Envoi du projet');
  // l'éditeur a pu enregistrer pendant l'envoi : le projet reste « à envoyer » s'il a changé depuis
  await updateRecord(meta.id, fresh => fresh && ({ ...fresh, base: meta.updatedAt, dirty: fresh.updatedAt !== meta.updatedAt }));
}

// La vignette de l'accueil voyage avec le projet, dans `data.thumb` (JPEG 240 px en data URL, ~15 ko) ;
// elle n'est jamais rangée dans `meta` : chaque appareil la garde à part (`setThumb`).
async function pull(rec, row) {
  const { thumb, ...meta } = row.data;
  if (thumb) await setThumb(meta.id, thumb);
  await pool(layerMetas(meta), 4, async l => {
    if (!l.rev) return;
    const lr = await getLayerRec(meta.id, l.id);
    if (lr && lr.rev === l.rev) return;
    const png = await downloadLayer(meta.id, l.id);
    await putLayerRec(meta.id, l.id, { rev: l.rev, png, pushed: l.rev });
  });
  const ms = Date.parse(row.updated_at);
  // si le projet a changé ici pendant le téléchargement, on ne l'écrase pas : le prochain passage tranchera
  await updateRecord(meta.id, cur => (cur && rec && cur.updatedAt !== rec.updatedAt) ? null
    : { id: meta.id, meta, title: meta.title, updatedAt: meta.updatedAt, deleted: !!meta.deleted, dirty: false, base: ms });
  window.dispatchEvent(new CustomEvent('fusain:remote-updated', { detail: { id: meta.id } }));
}

// Les deux côtés ont changé : on garde la version locale comme copie, puis on prend la version distante.
async function conflict(rec, row) {
  const copyId = crypto.randomUUID();
  const meta = { ...rec.meta, id: copyId, title: rec.meta.title + ' (copie locale)', updatedAt: Date.now() };
  for (const l of allLayers(projectFromMeta(rec.meta))) {
    const lr = await getLayerRec(rec.id, l.id);
    if (lr) await putLayerRec(copyId, l.id, { ...lr, pushed: null });
  }
  await putRecord({ id: copyId, meta, title: meta.title, updatedAt: meta.updatedAt, deleted: false, dirty: true, base: 0 });
  await pull(rec, row);
  window.dispatchEvent(new CustomEvent('fusain:conflict', { detail: { id: rec.id, copyId } }));
}

async function withThumb(meta) {
  const thumb = await getThumb(meta.id).catch(() => null);
  return thumb ? { ...meta, thumb } : meta;
}

// Vignettes des projets déjà synchronisés avant qu'elles ne voyagent : on récupère celle qui manque ici,
// et on envoie la nôtre si le serveur n'en a pas (sans changer la date du projet).
async function syncThumb(rec, row) {
  const mine = await getThumb(rec.id).catch(() => null);
  if (row.data.thumb && !mine) { await setThumb(rec.id, row.data.thumb); return true; }
  if (!row.data.thumb && mine) {
    await check(await api('/rest/v1/fusain_projects?id=eq.' + rec.id, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ data: { ...row.data, thumb: mine } }),
    }), 'Envoi de la vignette');
  }
  return false;
}

async function syncOne(rec, row) {
  const remoteMs = row ? Date.parse(row.updated_at) : 0;
  if (row && !rec.dirty && remoteMs <= rec.base && await syncThumb(rec, row)) window.dispatchEvent(new CustomEvent('fusain:thumbs'));
  if (!row) {
    if (rec.base > 0 && !rec.dirty) { await deleteProjectHard(projectFromMeta(rec.meta)); window.dispatchEvent(new CustomEvent('fusain:remote-updated', { detail: { id: rec.id, gone: true } })); }
    else await push(rec);
  } else if (rec.dirty) {
    if (remoteMs > rec.base && remoteMs !== rec.updatedAt) await conflict(rec, row); else await push(rec);
  } else if (remoteMs > rec.base) await pull(rec, row);
}

let running = false, again = false;
export async function syncAll() {
  if (!signedIn()) return;
  if (running) { again = true; return; }
  running = true;
  try {
    setStatus('syncing');
    await syncScripts();   // en premier : quelques lignes de texte, sans attendre les images
    const rows = await listRemote(), byId = new Map(rows.map(r => [r.id, r]));
    const locals = await listRecords(), localIds = new Set(locals.map(r => r.id));
    for (const row of rows) if (!localIds.has(row.id)) await pull(null, row);
    for (const rec of locals) await syncOne(rec, byId.get(rec.id));
    await syncImages();
    await pushVersions();
    await syncLibrary();
    setStatus('idle');
  } catch (e) {
    setStatus(navigator.onLine ? 'error' : 'offline', e.message || String(e));
  } finally {
    running = false;
    if (again) { again = false; syncSoon(500); }
  }
}

let timer = null;
export function syncSoon(ms = 4000) {
  if (!signedIn()) return;
  clearTimeout(timer);
  timer = setTimeout(syncAll, ms);
}

// Suppression définitive (corbeille vidée) : ligne et images distantes.
export async function deleteRemote(project) {
  if (!signedIn()) return;
  try {
    await api(`/rest/v1/fusain_projects?id=eq.${project.id}`, { method: 'DELETE' });
    await api(`/storage/v1/object/${BUCKET}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: allLayers(project).map(l => objPath(project.id, l.id)) }) });
  } catch { /* le prochain passage nettoiera */ }
}

// Passage régulier (au retour au premier plan, toutes les minutes) : appareils et onglets à jour.
// initial = false : la première synchronisation a déjà été lancée (au démarrage, pendant l'écran de chargement).
export function startAutoSync({ initial = true } = {}) {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncAll(); });
  window.addEventListener('online', () => syncAll());
  setInterval(() => { if (document.visibilityState === 'visible') syncAll(); }, 60000);
  if (initial) syncAll();
}

export { newRev };

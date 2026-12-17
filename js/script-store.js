// Scénarios : un document de texte par histoire (synopsis, bible, scènes, pages, cases, dialogues, renvois).
// Rangés à part des projets de dessin (clé « scripts » du magasin kv, table Supabase `fusain_scripts`) : écrire sur
// l'ordinateur pendant que l'iPad dessine ne crée donc jamais de « copie locale » du dessin.
import { kvGet, kvUpdate, broadcast } from './store.js';
import { uid } from './model.js';

// 1 : parcours en sept étapes (graine, phrases, perso, relecture, sessions) ; 2 : outil d'écriture libre ; 3 : bible (lieux, objets,
// chronologie, relations, images des fiches), champs ajoutés sans rien déplacer.
export const SCRIPT_SCHEMA = 3;
const KEY = 'scripts';

export const STATUS = { active: 'En cours', pause: 'En pause', done: 'Finies' };
export const MAX_CASES = 9;

export const newCase = () => ({ id: uid(), plan: '', description: '', dialogues: [] });
export const newLine = (type = 'parole') => ({ id: uid(), type, personnage: '', texte: '' });
// `scene` : identifiant d'une scène du document, ou '' (page hors scène).
export const newScriptPage = (resume = '', scene = '') => ({ id: uid(), resume, scene, cases: [] });
export const newPerso = (nom = '') => ({ id: uid(), nom, role: '', objectif: '', obstacle: '', notes: '', images: [] });
export const newLieu = () => ({ id: uid(), nom: '', description: '', ambiance: '', details: '', images: [] });
export const newObjet = () => ({ id: uid(), nom: '', description: '', sens: '', images: [] });
// Ce qu'un personnage veut, cache ou ignore d'un autre (`de` / `vers` : identifiants de personnages).
export const newRelation = () => ({ id: uid(), de: '', vers: '', veut: '', cache: '', ignore: '' });
// Un fait de l'histoire, dans l'ordre où il arrive ; `page` : où on le montre, ou '' (hors des pages).
export const newFait = () => ({ id: uid(), quand: '', texte: '', page: '' });
// `lieuId` : fiche de lieu ; `lieu` : précision libre (moment, intérieur ou extérieur).
export const newScene = () => ({ id: uid(), titre: '', lieu: '', lieuId: '' });
// Renvoi entre deux pages qui se répondent (identifiants de pages).
export const newRenvoi = (de, vers, texte = '') => ({ id: uid(), de, vers, texte });

export function newScript(title) {
  const now = Date.now();
  return {
    schemaVersion: SCRIPT_SCHEMA, id: uid(), title: title || 'Sans titre', createdAt: now, updatedAt: now, deleted: false,
    status: 'active', projectId: null, synopsis: '', notes: '',
    personnages: [], lieux: [], objets: [], relations: [], chronologie: [],
    scenes: [], pages: [], renvois: [],
  };
}

// Ancien format (schéma 1) : les textes rejoignent le synopsis, les notes et les personnages. Les identifiants créés ici
// sont déduits de l'histoire : deux appareils qui migrent chacun de leur côté doivent obtenir le même document.
function migrate(d) {
  const { graine = {}, phrases = {}, perso = {}, relecture = '', next = '', step, sessions, ...rest } = d;
  const t = v => String(v || '').trim(), join = l => l.filter(Boolean).join('\n');
  const label = (name, v) => (t(v) ? `${name} : ${t(v)}` : '');
  const synopsis = join([phrases.situation, phrases.developpement, phrases.imprevu, phrases.consequence].map(t));
  const notes = join([label('Image', graine.image), label('Question', graine.question), label('À reprendre', next), label('Relecture', relecture)]);
  const out = { ...rest, synopsis: join([t(rest.synopsis), synopsis]), notes: join([t(rest.notes), notes]), personnages: [...(rest.personnages || [])] };
  if ([perso.nom, perso.objectif, perso.obstacle, perso.notes].some(t)) {
    out.personnages.push({ ...newPerso(), id: `${d.id}-perso${out.personnages.length || ''}`, nom: t(perso.nom), objectif: t(perso.objectif), obstacle: t(perso.obstacle), notes: t(perso.notes) });
  }
  return out;
}

// Complète un document venu d'ailleurs (autre appareil, sauvegarde) ; tout champ inconnu est gardé.
export function normalizeScript(d) {
  // sur la présence des anciens champs, pas sur le numéro : un appareil resté sur l'ancienne version peut les rajouter
  if (['graine', 'phrases', 'perso', 'step', 'sessions', 'relecture', 'next'].some(k => k in d)) d = migrate(d);
  const b = newScript(d.title), all = (list, make) => (list || []).map(x => ({ ...make(), ...x }));
  return {
    ...b, ...d, schemaVersion: Math.max(SCRIPT_SCHEMA, d.schemaVersion || 0),
    personnages: all(d.personnages, newPerso), lieux: all(d.lieux, newLieu), objets: all(d.objets, newObjet),
    relations: all(d.relations, newRelation), chronologie: all(d.chronologie, newFait), scenes: all(d.scenes, newScene), renvois: all(d.renvois, newRenvoi),
    pages: all(d.pages, newScriptPage).map(p => ({ ...p, cases: all(p.cases, newCase).map(c => ({ ...c, dialogues: all(c.dialogues, newLine) })) })),
  };
}

// ───────────────────────── Enregistrements ─────────────────────────
// { id, doc, updatedAt, dirty, base } ; base = date de la dernière version connue du serveur (0 : jamais envoyée).

export const listScripts = async () => Object.values((await kvGet(KEY)) || {});
export const getScript = async id => ((await kvGet(KEY)) || {})[id] || null;
// `mutate(actuel)` renvoie le nouvel enregistrement, null pour ne rien changer, false pour supprimer.
export async function updateScript(id, mutate) {
  let out = null;
  await kvUpdate(KEY, all => {
    all = all || {};
    const next = mutate(all[id] || null);
    if (next === null || next === undefined) { out = all[id] || null; return undefined; }
    if (next === false) delete all[id]; else { all[id] = next; out = next; }
    return all;
  });
  return out;
}

export async function saveScript(doc) {
  doc.updatedAt = Math.max(Date.now(), (doc.updatedAt || 0) + 1);
  const copy = JSON.parse(JSON.stringify(doc));
  const rec = await updateScript(doc.id, prev => ({ id: doc.id, doc: copy, updatedAt: copy.updatedAt, dirty: true, base: prev ? prev.base || 0 : 0 }));
  broadcast({ type: 'script-saved', id: doc.id });
  return rec;
}

// Restaure les scénarios d'une sauvegarde ; un identifiant déjà présent donne une copie.
export async function importScripts(list) {
  const have = new Set((await listScripts()).map(r => r.id));
  for (const d of list || []) {
    const doc = normalizeScript(JSON.parse(JSON.stringify(d)));
    if (have.has(doc.id)) { doc.id = uid(); doc.title += ' (restauré)'; doc.projectId = null; }
    await saveScript(doc);
  }
  return (list || []).length;
}

// ───────────────────────── Lecture du document ─────────────────────────

const flat = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const pageText = p => flat([p.resume, ...p.cases.flatMap(c => [c.plan, c.description, ...c.dialogues.flatMap(l => [l.personnage, l.texte])])].join('\n'));
// Fiches (personnages, lieux, objets) d'une page : celles dont le nom y est écrit (texte, case ou réplique), sans tenir compte des accents ni des majuscules.
export function castOf(page, personnages) {
  const text = pageText(page);
  return personnages.filter(c => {
    const name = flat(c.nom);
    return name && new RegExp(`(^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(text);
  });
}
export const sceneOf = (d, page) => (page && page.scene && d.scenes.find(s => s.id === page.scene)) || null;
export const lieuOf = (d, scene) => (scene && scene.lieuId && d.lieux.find(l => l.id === scene.lieuId)) || null;
export const sceneName = (d, s) => { const l = lieuOf(d, s); return [s.titre.trim() || (l ? '' : 'Scène sans titre'), l && (l.nom.trim() || 'Lieu sans nom'), s.lieu.trim()].filter(Boolean).join(', '); };
// Une fiche est sur une page si son nom y est écrit ; un lieu, aussi si la scène de la page s'y passe.
export const onPage = (d, page, fiche) => castOf(page, [fiche]).length > 0 || (sceneOf(d, page)?.lieuId || '') === fiche.id;

// ───────────────────────── Images des fiches ─────────────────────────
// Dans le document : { id, legende }. Les octets (JPEG) sont à part, dans le magasin des calques (clé « bible/<id> »),
// et voyagent par Storage (`sync.js`). Une image ne change jamais : en remplacer une, c'est en créer une autre.
export const IMAGE_BOX = 'bible';
export const imagesOf = d => [...d.personnages, ...d.lieux, ...d.objets].flatMap(f => f.images || []);
// Renvois d'une page, dans les deux sens : [{ renvoi, page (index de l'autre page) }]
export const renvoisOf = (d, page) => d.renvois.filter(r => r.de === page.id || r.vers === page.id)
  .map(renvoi => ({ renvoi, page: d.pages.findIndex(p => p.id === (renvoi.de === page.id ? renvoi.vers : renvoi.de)) })).filter(x => x.page >= 0);

// Copies avec de nouveaux identifiants : une copie ne partage ni ses bulles ni ses cases avec l'original.
const copyLine = l => ({ ...l, id: uid() });
export const copyCase = c => ({ ...c, id: uid(), dialogues: c.dialogues.map(copyLine) });
export const copyPage = p => ({ ...p, id: uid(), cases: p.cases.map(copyCase) });

// Liste du document visée par une poignée (`script-drag.js`) : sorte, et parent dans le document.
export function listOf(d, kind, at) {
  const [a, b] = String(at).split('.');
  if (kind === 'cases') return d.pages[+a].cases;
  if (kind === 'lines') return d.pages[+a].cases[+b].dialogues;
  if (kind === 'images') return d[a][+b].images;
  return d[kind];
}
// Déplace un élément ; `to.i` = rang d'insertion avant retrait. Renvoie false si rien ne bouge, 'full' si la page est pleine.
export function moveItem(d, kind, from, to) {
  if (kind === 'pages') { const i = to.i > from.i ? to.i - 1 : to.i; if (i === from.i) return false; movePage(d, from.i, i); return true; }
  const a = listOf(d, kind, from.at), b = listOf(d, kind, to.at), i = a === b && to.i > from.i ? to.i - 1 : to.i;
  if (a === b && i === from.i) return false;
  if (kind === 'cases' && a !== b && b.length >= MAX_CASES) return 'full';
  b.splice(i, 0, a.splice(from.i, 1)[0]);
  return true;
}
// Pages qui se suivent dans la scène de la page `i` : [première, dernière]
export function sceneRun(d, i) {
  const s = d.pages[i].scene; let a = i, b = i;
  while (a > 0 && d.pages[a - 1].scene === s) a--;
  while (b < d.pages.length - 1 && d.pages[b + 1].scene === s) b++;
  return [a, b];
}
// Une scène ne se pose pas au milieu d'une autre : rang ramené au bord le plus proche.
export function snapScene(d, i) {
  const p = d.pages[i - 1], n = d.pages[i];
  if (!p || !n || !p.scene || p.scene !== n.scene) return i;
  const [a, b] = sceneRun(d, i);
  return i - a <= b + 1 - i ? a : b + 1;
}
export function moveScene(d, i, to) {
  const [a, b] = sceneRun(d, i), n = b - a + 1;
  if (to >= a && to <= b + 1) return false;
  d.pages.splice(to > b ? to - n : to, 0, ...d.pages.splice(a, n));
  return true;
}

// Compte : pages, cases, répliques, mots (répliques seulement : ce qui prendra de la place dans les bulles).
export const wordsOf = p => p.cases.reduce((s, c) => s + c.dialogues.reduce((w, l) => w + (l.texte.trim() ? l.texte.trim().split(/\s+/).filter(x => /[\p{L}\p{N}]/u.test(x)).length : 0), 0), 0);

// Déplace une page ; posée au milieu d'une scène, elle en fait partie.
export function movePage(d, from, to) {
  if (from === to || !d.pages[from]) return;
  const [p] = d.pages.splice(from, 1);
  d.pages.splice(to, 0, p);
  const a = d.pages[to - 1], b = d.pages[to + 1];
  if (a && b && a.scene === b.scene) p.scene = a.scene;
}

// ───────────────────────── Texte ─────────────────────────

const TYPE_LABEL = { parole: '', pensee: ' (pensée)', narration: 'Narration', texte: 'Texte' };
export function scriptText(d) {
  const out = [d.title];
  const add = (label, v) => { if (v && v.trim()) out.push(`${label} : ${v.trim()}`); };
  if (d.synopsis.trim()) out.push('', 'SYNOPSIS', d.synopsis.trim());
  const name = id => d.personnages.find(c => c.id === id)?.nom.trim() || 'Sans nom';
  const part = (title, list, each) => { if (list.length) { out.push('', title); list.forEach(each); } };
  part('PERSONNAGES', d.personnages, c => { out.push('', c.nom.trim() || 'Sans nom'); add('Rôle', c.role); add('Ce qu\'il ou elle veut', c.objectif); add('Ce qui l\'en empêche', c.obstacle); add('Notes', c.notes); });
  part('RELATIONS', d.relations.filter(r => r.de && r.vers), r => { out.push('', `${name(r.de)} et ${name(r.vers)}`); add('Veut', r.veut); add('Cache', r.cache); add('Ignore', r.ignore); });
  part('LIEUX', d.lieux, l => { out.push('', l.nom.trim() || 'Sans nom'); add('Description', l.description); add('Ambiance, lumière', l.ambiance); add('Détails à dessiner', l.details); });
  part('OBJETS ET MOTIFS', d.objets, o => { out.push('', o.nom.trim() || 'Sans nom'); add('Description', o.description); add('Ce que ça raconte', o.sens); });
  part('CHRONOLOGIE', d.chronologie, f => { const n = d.pages.findIndex(p => p.id === f.page); out.push(`${f.quand.trim() ? f.quand.trim() + ' : ' : ''}${f.texte.trim()}${n >= 0 ? ` (page ${n + 1})` : ''}`); });
  d.pages.forEach((p, i) => {
    const sc = sceneOf(d, p);
    if (sc && sc !== sceneOf(d, d.pages[i - 1])) out.push('', `— ${sceneName(d, sc)} —`);
    out.push('', `PAGE ${i + 1}${p.resume.trim() ? ' : ' + p.resume.trim() : ''}`);
    p.cases.forEach((c, j) => {
      const head = [c.plan, c.description].map(s => s.trim()).filter(Boolean).join('. ');
      out.push(`  Case ${j + 1}${head ? ' : ' + head : ''}`);
      for (const l of c.dialogues) if (l.texte.trim()) {
        const who = l.type === 'narration' || l.type === 'texte' ? TYPE_LABEL[l.type] : (l.personnage.trim() || 'Voix') + (TYPE_LABEL[l.type] || '');
        out.push(`    ${who} : ${l.texte.trim()}`);
      }
    });
  });
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

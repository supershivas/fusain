// Scénarios : un document de texte par histoire (synopsis, notes, personnages, scènes, pages, cases, dialogues, renvois).
// Rangés à part des projets de dessin (clé « scripts » du magasin kv, table Supabase `fusain_scripts`) : écrire sur
// l'ordinateur pendant que l'iPad dessine ne crée donc jamais de « copie locale » du dessin.
import { kvGet, kvUpdate, broadcast } from './store.js';
import { uid } from './model.js';

// 1 : parcours en sept étapes (graine, phrases, perso, relecture, sessions) ; 2 : outil d'écriture libre.
export const SCRIPT_SCHEMA = 2;
const KEY = 'scripts';

export const STATUS = { active: 'En cours', pause: 'En pause', done: 'Finies' };
export const MAX_CASES = 9;

export const newCase = () => ({ id: uid(), plan: '', description: '', dialogues: [] });
export const newLine = (type = 'parole') => ({ id: uid(), type, personnage: '', texte: '' });
// `scene` : identifiant d'une scène du document, ou '' (page hors scène).
export const newScriptPage = (resume = '', scene = '') => ({ id: uid(), resume, scene, cases: [] });
export const newPerso = (nom = '') => ({ id: uid(), nom, role: '', objectif: '', obstacle: '', notes: '' });
export const newScene = () => ({ id: uid(), titre: '', lieu: '' });
// Renvoi entre deux pages qui se répondent (identifiants de pages).
export const newRenvoi = (de, vers, texte = '') => ({ id: uid(), de, vers, texte });

export function newScript(title) {
  const now = Date.now();
  return {
    schemaVersion: SCRIPT_SCHEMA, id: uid(), title: title || 'Sans titre', createdAt: now, updatedAt: now, deleted: false,
    status: 'active', projectId: null, synopsis: '', notes: '',
    personnages: [], scenes: [], pages: [], renvois: [],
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
    personnages: all(d.personnages, newPerso), scenes: all(d.scenes, newScene), renvois: all(d.renvois, newRenvoi),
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
// Personnages d'une page : ceux dont le nom y est écrit (texte, case ou réplique), sans tenir compte des accents ni des majuscules.
export function castOf(page, personnages) {
  const text = pageText(page);
  return personnages.filter(c => {
    const name = flat(c.nom);
    return name && new RegExp(`(^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(text);
  });
}
export const sceneOf = (d, page) => (page && page.scene && d.scenes.find(s => s.id === page.scene)) || null;
export const sceneName = s => [s.titre.trim() || 'Scène sans titre', s.lieu.trim()].filter(Boolean).join(', ');
// Renvois d'une page, dans les deux sens : [{ renvoi, page (index de l'autre page) }]
export const renvoisOf = (d, page) => d.renvois.filter(r => r.de === page.id || r.vers === page.id)
  .map(renvoi => ({ renvoi, page: d.pages.findIndex(p => p.id === (renvoi.de === page.id ? renvoi.vers : renvoi.de)) })).filter(x => x.page >= 0);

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
  if (d.personnages.length) out.push('', 'PERSONNAGES');
  for (const c of d.personnages) {
    out.push('', c.nom.trim() || 'Sans nom');
    add('Rôle', c.role); add('Ce qu\'il ou elle veut', c.objectif); add('Ce qui l\'en empêche', c.obstacle); add('Notes', c.notes);
  }
  d.pages.forEach((p, i) => {
    const sc = sceneOf(d, p);
    if (sc && sc !== sceneOf(d, d.pages[i - 1])) out.push('', `— ${sceneName(sc)} —`);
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

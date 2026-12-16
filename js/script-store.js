// Scénarios : un document de texte par histoire (graine, quatre phrases, personnage, séquencier, cases, dialogues).
// Rangés à part des projets de dessin (clé « scripts » du magasin kv, table Supabase `fusain_scripts`) : écrire sur
// l'ordinateur pendant que l'iPad dessine ne crée donc jamais de « copie locale » du dessin.
import { kvGet, kvUpdate, broadcast } from './store.js';
import { uid } from './model.js';

export const SCRIPT_SCHEMA = 1;
const KEY = 'scripts';

// Les étapes, dans l'ordre de la méthode. `sessions` : nombre de séances de 10 minutes prévues.
export const STEPS = [
  { id: 'graine', name: 'Graine', icon: 'seeding', sessions: 1, hint: 'Une image et une question. Rien de plus aujourd\'hui.' },
  { id: 'phrases', name: 'Quatre phrases', icon: 'list-numbers', sessions: 2, hint: 'Toute l\'histoire en quatre phrases. Commence par l\'imprévu si tu sèches.' },
  { id: 'perso', name: 'Personnage', icon: 'user', sessions: 2, hint: 'Ce qu\'il veut, et ce qui l\'en empêche.' },
  { id: 'sequencier', name: 'Séquencier', icon: 'list-details', sessions: 2, hint: 'Une phrase par page, pas davantage.' },
  { id: 'vignettes', name: 'Vignettes', icon: 'layout-grid', sessions: 6, hint: 'Une page par séance, en bonshommes bâtons. Le dessin se fait de préférence sur l\'iPad.' },
  { id: 'dialogues', name: 'Dialogues', icon: 'message-circle', sessions: 3, hint: 'Écris, puis coupe tout ce que l\'image dit déjà.' },
  { id: 'relecture', name: 'Relecture', icon: 'eyeglass', sessions: 2, hint: 'Relis d\'une traite, comme si l\'histoire était de quelqu\'un d\'autre.' },
];
export const stepOf = id => STEPS.find(s => s.id === id) || STEPS[0];
export const STATUS = { active: 'En cours', pause: 'En pause', done: 'Finies' };
export const MAX_CASES = 9, MAX_ACTIVE = 3;

export const newCase = () => ({ id: uid(), plan: '', description: '', dialogues: [] });
export const newLine = (type = 'parole') => ({ id: uid(), type, personnage: '', texte: '' });
export const newScriptPage = (resume = '') => ({ id: uid(), resume, cases: [] });

export function newScript(title) {
  const now = Date.now();
  return {
    schemaVersion: SCRIPT_SCHEMA, id: uid(), title: title || 'Sans titre', createdAt: now, updatedAt: now, deleted: false,
    status: 'active', step: 'graine', next: '', projectId: null,
    graine: { image: '', question: '' },
    phrases: { situation: '', developpement: '', imprevu: '', consequence: '' },
    perso: { nom: '', objectif: '', obstacle: '', notes: '' },
    pages: [], relecture: '', sessions: [],
  };
}

// Complète un document venu d'ailleurs (autre appareil, sauvegarde) ; tout champ inconnu est gardé.
export function normalizeScript(d) {
  const b = newScript(d && d.title);
  return {
    ...b, ...d, schemaVersion: Math.max(SCRIPT_SCHEMA, (d && d.schemaVersion) || 0),
    graine: { ...b.graine, ...d.graine }, phrases: { ...b.phrases, ...d.phrases }, perso: { ...b.perso, ...d.perso },
    pages: (d.pages || []).map(p => ({ ...newScriptPage(), ...p, cases: (p.cases || []).map(c => ({ ...newCase(), ...c, dialogues: (c.dialogues || []).map(l => ({ ...newLine(), ...l })) })) })),
    sessions: d.sessions || [],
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

// ───────────────────────── Texte ─────────────────────────

const TYPE_LABEL = { parole: '', pensee: ' (pensée)', narration: 'Narration', texte: 'Texte' };
export function scriptText(d) {
  const out = [d.title, ''];
  const add = (label, v) => { if (v && v.trim()) out.push(`${label} : ${v.trim()}`); };
  add('Image', d.graine.image); add('Question', d.graine.question); out.push('');
  add('Situation', d.phrases.situation); add('Développement', d.phrases.developpement); add('Imprévu', d.phrases.imprevu); add('Conséquence', d.phrases.consequence); out.push('');
  add('Personnage', d.perso.nom); add('Il veut', d.perso.objectif); add('Mais', d.perso.obstacle); add('Notes', d.perso.notes);
  d.pages.forEach((p, i) => {
    out.push('', `PAGE ${i + 1}${p.resume.trim() ? ' — ' + p.resume.trim() : ''}`);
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

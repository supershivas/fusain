// Annuler / rétablir (en mémoire, par histoire) et historique des versions (gardé, partagé entre appareils).
import { getLayerRec, putLayerRec, delLayerRec, layerIds } from './store.js';

// Ce qui n'est pas du texte écrit : jamais annulé ni restauré.
const META = ['id', 'schemaVersion', 'createdAt', 'updatedAt', 'deleted', 'status', 'projectId'];
export const snap = doc => JSON.stringify(Object.fromEntries(Object.entries(doc).filter(([k]) => !META.includes(k)).sort(([a], [b]) => (a < b ? -1 : 1))));
export const withContent = (doc, json) => ({ ...Object.fromEntries(Object.entries(doc).filter(([k]) => META.includes(k))), ...JSON.parse(json) });

// ───────────────────────── Annuler / rétablir ─────────────────────────
// Une étape = l'état d'avant et l'endroit du changement. La frappe dans un même champ ne fait qu'une étape, jusqu'à une pause.

const LIMIT = 200, PAUSE = 1500, LONG = 12000, stacks = new Map();

export function trailOf(doc) {
  const head = snap(doc), old = stacks.get(doc.id);
  if (old && old.head === head) return old;
  // relue après un changement venu d'ailleurs : annuler effacerait le travail de l'autre appareil
  const t = { undo: [], redo: [], head };
  stacks.set(doc.id, t);
  return t;
}

// Enregistre un changement déjà fait dans `doc`. Renvoie l'état d'avant, ou null si rien n'a changé.
export function record(t, doc, group, where) {
  const now = snap(doc), before = t.head, time = Date.now(), top = t.undo[t.undo.length - 1];
  if (now === before) return null;
  t.head = now; t.redo = [];
  if (group && top && top.group === group && time - top.last < PAUSE && time - top.first < LONG) { top.last = time; return before; }
  t.undo.push({ json: before, where, group, first: time, last: time });
  if (t.undo.length > LIMIT) t.undo.shift();
  return before;
}

// Un pas en arrière (`undo`) ou en avant (`redo`) : { json, where }, ou null.
export function step(t, from) {
  const s = t[from].pop();
  if (!s) return null;
  t[from === 'undo' ? 'redo' : 'undo'].push({ json: t.head, where: s.where, group: '', first: 0, last: 0 });
  t.head = s.json;
  return s;
}

// ───────────────────────── Versions ─────────────────────────
// Une version ne change jamais : un enregistrement `versions/<histoire>/<nom>` du magasin des calques ({ json, pushed }), et un
// fichier du même nom dans Storage (`sync.js`). Le nom dit tout ce que montre la liste : <date en ms>-<sorte>-<titre encodé>.

export const VERSION_BOX = 'versions';
export const AUTO_EVERY = 30 * 60000;
const DAY = 86400000;
const b64 = s => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => { try { return new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))); } catch { return ''; } };

export function parseVersion(name) {
  const m = name.match(/^(\d+)-(auto|nom|avant)-(.*)$/);
  return m ? { name, at: +m[1], kind: m[2], label: unb64(m[3]) } : null;
}
export const localVersions = async id => (await layerIds(VERSION_BOX)).filter(k => k.startsWith(id + '/')).map(k => parseVersion(k.slice(id.length + 1))).filter(Boolean).sort((a, b) => b.at - a.at);

// kind : auto (avant une reprise du travail), nom (gardée exprès), avant (juste avant une restauration)
export async function saveVersion(id, json, { kind = 'auto', label = '', at = Date.now() } = {}) {
  const last = (await localVersions(id))[0];
  if (kind === 'auto' && last && (await getLayerRec(VERSION_BOX, `${id}/${last.name}`))?.json === json) return null;
  const name = `${at}-${kind}-${b64(label.slice(0, 60))}`;
  await putLayerRec(VERSION_BOX, `${id}/${name}`, { json, pushed: false });
  return name;
}

// Versions automatiques de trop : toutes pendant 7 jours, puis une par jour jusqu'à 90 jours, puis une par semaine.
// Une version nommée n'est jamais effacée.
export function staleVersions(list, now = Date.now()) {
  const seen = new Set();
  return list.filter(v => v.kind !== 'nom').sort((a, b) => b.at - a.at).filter(v => {
    const age = now - v.at;
    if (age < 7 * DAY) return false;
    const slot = age < 90 * DAY ? 'd' + Math.floor(v.at / DAY) : 'w' + Math.floor(v.at / (7 * DAY));
    return seen.has(slot) || !seen.add(slot);
  });
}
export const dropVersion = (id, name) => delLayerRec(VERSION_BOX, `${id}/${name}`);

// ───────────────────────── Différences ─────────────────────────

// Comparaison ligne à ligne de deux textes : [{ t: ' ' | '-' | '+', s }]
export function diffLines(a, b) {
  a = a.split('\n'); b = b.split('\n');
  let s = 0, e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e), y = b.slice(s, b.length - e), out = a.slice(0, s).map(l => ({ t: ' ', s: l }));
  if (x.length * y.length > 4e6) out.push(...x.map(l => ({ t: '-', s: l })), ...y.map(l => ({ t: '+', s: l })));
  else {
    const w = y.length + 1, L = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i * w + j] = x[i] === y[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { out.push({ t: ' ', s: x[i] }); i++; j++; }
      else if (i < x.length && (j >= y.length || L[(i + 1) * w + j] >= L[i * w + j + 1])) out.push({ t: '-', s: x[i++] });
      else out.push({ t: '+', s: y[j++] });
    }
  }
  return out.concat(a.slice(a.length - e).map(l => ({ t: ' ', s: l })));
}

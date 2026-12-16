// Passage du scénario au dessin, dans un seul sens : le scénario crée les planches, puis y ajoute ce qui manque.
// Le lien est porté par le projet de dessin : page.scriptPage, panel.scriptCase et bubble.line (identifiants du scénario).
// Rien n'est jamais retiré d'une planche : un dialogue effacé dans le scénario reste dans le dessin.
import { getRecord, updateRecord, saveProject, broadcast } from './store.js';
import { FORMATS, projectFromMeta, projectMeta } from './model.js';
import { projectFromDecoupage, placeDialogues, loadBubbleFonts } from './portable.js';
import { autoSize } from './bubbles.js';
import { syncAll, signedIn } from './sync.js';
import { newCase } from './script-store.js';

export const DEFAULT_CASES = 4;
const lines = c => c.dialogues.filter(l => l.texte.trim());

function bubbleStyles() {
  try { return (JSON.parse(localStorage.getItem('fusain:prefs')) || {}).bubbleDefaults || {}; } catch { return {}; }
}

// Les planches liées à ce scénario, ou null (jamais créées, supprimées ou à la corbeille).
export async function linkedProject(script) {
  const rec = script.projectId ? await getRecord(script.projectId) : null;
  return rec && !rec.deleted ? rec : null;
}

async function buildPages(script, pages, opts) {
  for (const p of pages) if (!p.cases.length) p.cases = Array.from({ length: DEFAULT_CASES }, newCase);
  const project = await projectFromDecoupage({
    titre: script.title,
    pages: pages.map(p => ({
      disposition: p.cases.length === 4 ? '2x2' : p.cases.length === 6 ? '2x3' : undefined,
      cases: p.cases.map((c, i) => ({ plan: c.plan, description: c.description.trim() || (i === 0 ? p.resume.trim() : ''), dialogues: lines(c) })),
    })),
  }, opts);
  project.pages.forEach((pg, i) => {
    pg.scriptPage = pages[i].id;
    pg.panels.forEach((panel, j) => {
      const c = pages[i].cases[j]; panel.scriptCase = c.id;
      pg.bubbles.filter(b => b.panel === panel.id).forEach((b, k) => { b.line = lines(c)[k].id; });
    });
  });
  return project;
}

export async function createBoards(script, { formatId, dpi = 300 }) {
  const format = FORMATS.find(f => f.id === formatId) || FORMATS[0];
  const project = await buildPages(script, script.pages, { format, dpi, styles: bubbleStyles() });
  project.scriptId = script.id;
  await saveProject(project, { changed: true });
  script.projectId = project.id;
  return project;
}

// Met à jour des planches existantes. Renvoie le décompte de ce qui a changé.
export async function updateBoards(script) {
  if (signedIn()) await syncAll();   // part de la dernière version dessinée sur un autre appareil
  const rec = await linkedProject(script);
  if (!rec) return null;
  const project = projectFromMeta(JSON.parse(JSON.stringify(rec.meta))), styles = bubbleStyles(), n = { pages: 0, added: 0, changed: 0, notes: 0, orphans: 0 };
  await loadBubbleFonts(styles);
  const measure = document.createElement('canvas').getContext('2d');
  const boardOf = p => project.pages.find(pg => pg.scriptPage === p.id);
  for (const p of script.pages) {
    const pg = boardOf(p);
    if (!pg) continue;
    for (const [i, c] of p.cases.entries()) {
      const panel = pg.panels.find(x => x.scriptCase === c.id), want = lines(c);
      if (!panel) { if (want.length || c.description.trim() || c.plan.trim()) n.orphans++; continue; }
      const description = c.description.trim() || (i === 0 ? p.resume.trim() : ''), plan = c.plan.trim();
      if ((description && description !== panel.note.description) || (plan && plan !== panel.note.plan)) {
        panel.note = { plan: plan || panel.note.plan, description: description || panel.note.description }; n.notes++;
      }
      let placed = null;
      for (const [k, l] of want.entries()) {
        const same = pg.bubbles.filter(b => b.line === l.id);
        if (!same.length) {
          placed = placed || placeDialogues(panel, want, project.dpi, styles, measure);
          pg.bubbles.push({ ...placed[k], line: l.id }); n.added++;
        }
        for (const b of same) if (b.text !== l.texte.trim()) { b.text = l.texte.trim(); if (b.auto) autoSize(measure, b, project.dpi); n.changed++; }
      }
    }
  }
  const missing = script.pages.filter(p => !boardOf(p));
  if (missing.length) {
    const extra = await buildPages(script, missing, { format: project.format, dpi: project.dpi, styles });
    for (const pg of extra.pages) {
      const before = script.pages.slice(0, script.pages.findIndex(p => p.id === pg.scriptPage)).reverse().map(boardOf).find(Boolean);
      project.pages.splice(before ? project.pages.indexOf(before) + 1 : project.pages.filter(x => x.cover).length, 0, pg);
      n.pages++;
    }
  }
  n.total = n.pages + n.added + n.changed + n.notes;
  if (n.total) {
    project.updatedAt = Date.now();
    const meta = projectMeta(project);
    const saved = await updateRecord(project.id, cur => cur && cur.updatedAt === rec.updatedAt
      ? { ...cur, meta, title: meta.title, updatedAt: meta.updatedAt, dirty: true } : null);
    if (!saved) throw new Error('Les planches viennent de changer ailleurs : réessaie.');
    broadcast({ type: 'saved', id: project.id });
  }
  return n;
}

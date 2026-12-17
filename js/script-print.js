// Impression du scénario : choix des parties et des pages, aperçu, feuilles composées par l'app (en-tête, folio, coupures propres)
// plutôt que par le navigateur, pour un résultat identique sur ordinateur et sur iPad.
import { castOf, sceneOf, sceneName, onPage, IMAGE_BOX } from './script-store.js';
import { getLayerRec } from './store.js';
import { parsePageRange, printSheets } from './export.js';
import { openModal, esc, icon, $, $$ } from './ui-core.js';
import { toast } from './toast.js';

const PAPERS = { a4: { name: 'A4', w: 210, h: 297 }, a5: { name: 'A5', w: 148, h: 210 } };
const KEY = 'fusain:script-print';
const DEFAULTS = { titre: true, synopsis: true, notes: false, personnages: true, relations: true, lieux: true, objets: true, chronologie: true, ensemble: false, scenario: true, images: true, sketch: false, perSheet: false, paper: 'a4', pages: 'all', range: '' };
const prefs = () => { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULTS }; } };
const t = v => String(v || '').trim();

const PARTS = [['titre', 'Page de titre'], ['synopsis', 'Synopsis'], ['notes', 'Notes'], ['personnages', 'Personnages'], ['relations', 'Relations'], ['lieux', 'Lieux'], ['objets', 'Objets et motifs'], ['chronologie', 'Chronologie'], ['ensemble', 'Vue d\'ensemble'], ['scenario', 'Scénario']];
const has = (d, k) => (k === 'titre' ? true : k === 'ensemble' || k === 'scenario' ? d.pages.length > 0 : k === 'synopsis' || k === 'notes' ? !!t(d[k])
  : k === 'relations' ? d.relations.some(r => r.de && r.vers) : k === 'chronologie' ? d.chronologie.some(f => t(f.quand) || t(f.texte)) : d[k].some(c => Object.entries(c).some(([n, v]) => n !== 'id' && (Array.isArray(v) ? v.length : t(v)))));

// ───────────────────────── Contenu ─────────────────────────
// Un bloc : { html, next (garder avec le suivant), page (commence une feuille), parts (blocs de repli s'il dépasse une feuille),
// cont (rappel en haut de la feuille suivante) }

const paras = v => t(v).split(/\n+/).map(t).filter(Boolean);
const textBlocks = v => paras(v).map(p => ({ html: `<p>${esc(p)}</p>`, text: p }));
const field = (label, v) => paras(v).map((p, i) => ({ html: `<p>${i ? '' : `<b>${label}</b> `}${esc(p)}</p>`, text: p, lead: i ? '' : label }));

async function blocksOf(d, o, pages) {
  const out = [], name = id => t(d.personnages.find(c => c.id === id)?.nom) || 'Sans nom';
  let fresh = true;   // la première partie suit la page de titre ou ouvre le document
  // une grande partie ouvre une feuille ; les rubriques de la bible se suivent
  let bible = false;
  const part = (title, rub = false) => { out.push({ html: `<h2>${title}</h2>`, next: true, page: !fresh && !(rub && bible) }); fresh = false; bible = rub; };
  if (o.titre) {
    const n = d.pages.length, cases = d.pages.reduce((s, p) => s + p.cases.length, 0);
    out.push({ html: `<div class="pt-title"><h1>${esc(t(d.title) || 'Sans titre')}</h1><p>${[n && `${n} page${n > 1 ? 's' : ''}`, cases && `${cases} case${cases > 1 ? 's' : ''}`].filter(Boolean).join(', ')}</p><p>${new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}</p></div>`, bare: true });
    fresh = false;
  }
  if (o.synopsis && has(d, 'synopsis')) { part('Synopsis'); out.push(...textBlocks(d.synopsis)); }
  if (o.notes && has(d, 'notes')) { part('Notes'); out.push(...textBlocks(d.notes)); }
  const fiches = async (key, title, fields) => {
    if (!o[key] || !has(d, key)) return;
    part(title, true);
    for (const c of d[key]) {
      const where = d.pages.flatMap((p, i) => (onPage(d, p, c) ? [i + 1] : [])), body = fields.flatMap(([k, label]) => field(label, c[k]));
      const imgs = o.images ? (await Promise.all(c.images.map(async m => [await dataUrl(m.id), m]))).filter(([u]) => u) : [];
      const head = { html: `<h3>${esc(t(c.nom) || 'Sans nom')}${where.length ? ` <small>p. ${where.join(', ')}</small>` : ''}</h3>`, next: true };
      const strip = imgs.length ? [{ html: `<div class="pt-imgs">${imgs.map(([u, m]) => `<figure><img src="${u}" alt="">${t(m.legende) ? `<figcaption>${esc(t(m.legende))}</figcaption>` : ''}</figure>`).join('')}</div>`, next: body.length > 0 }] : [];
      if (body.length || strip.length || t(c.nom)) out.push({ html: `<section>${[head, ...strip, ...body].map(b => b.html).join('')}</section>`, parts: [head, ...strip, ...body] });
    }
  };
  await fiches('personnages', 'Personnages', [['role', 'Rôle'], ['objectif', 'Veut'], ['obstacle', 'Empêché par'], ['notes', 'Notes']]);
  if (o.relations && has(d, 'relations')) {
    part('Relations', true);
    for (const r of d.relations.filter(x => x.de && x.vers)) {
      const parts = [{ html: `<h3>${esc(name(r.de))} et ${esc(name(r.vers))}</h3>`, next: true }, ...field('Veut', r.veut), ...field('Cache', r.cache), ...field('Ignore', r.ignore)];
      out.push({ html: `<section>${parts.map(b => b.html).join('')}</section>`, parts });
    }
  }
  await fiches('lieux', 'Lieux', [['description', ''], ['ambiance', 'Ambiance, lumière'], ['details', 'À dessiner']]);
  await fiches('objets', 'Objets et motifs', [['description', ''], ['sens', 'Ce que ça raconte']]);
  if (o.chronologie && has(d, 'chronologie')) {
    part('Chronologie', true);
    for (const f of d.chronologie) if (t(f.quand) || t(f.texte)) {
      const n = d.pages.findIndex(p => p.id === f.page);
      out.push({ html: `<div class="pt-fait"><b>${esc(t(f.quand))}</b><p>${esc(t(f.texte))}</p><small>${n >= 0 ? `p. ${n + 1}` : ''}</small></div>` });
    }
  }
  if (o.ensemble && has(d, 'ensemble')) {
    part('Vue d\'ensemble');
    const spreads = [];
    d.pages.forEach((p, i) => { if (i === 0 || i % 2 === 1) spreads.push([]); spreads[spreads.length - 1].push(i); });
    const sheet = i => { const p = d.pages[i], sc = sceneOf(d, p), off = !pages.includes(i); return `<div class="pt-mini${off ? ' off' : ''}"><b>${i + 1}</b>${sc ? `<em>${esc(sceneName(d, sc))}</em>` : ''}<p>${esc(t(p.resume))}</p></div>`; };
    const pair = (s, n) => `<div class="pt-spread">${n === 0 ? '<span></span>' : ''}${s.map(sheet).join('')}${n && s.length < 2 ? '<span></span>' : ''}</div>`;
    for (let n = 0; n < spreads.length; n += 2) out.push({ html: `<div class="pt-row">${pair(spreads[n], n)}${spreads[n + 1] ? pair(spreads[n + 1], n + 1) : '<div></div>'}</div>` });
  }
  if (o.scenario && has(d, 'scenario')) {
    part('Scénario');
    pages.forEach((i, k) => out.push(...pageBlocks(d, i, pages[k - 1], o, k > 0 && o.perSheet)));
  }
  return out;
}

const WHO = { narration: 'Narration', texte: 'Texte' };
const lineHtml = l => `<p class="pt-line"><b>${esc(WHO[l.type] || t(l.personnage) || 'Voix')}${l.type === 'pensee' ? ' <i>(pensée)</i>' : ''}</b><span>${esc(t(l.texte))}</span></p>`;

function pageBlocks(d, i, prev, o, page) {
  const p = d.pages[i], sc = sceneOf(d, p), out = [], who = castOf(p, d.personnages).map(c => t(c.nom)).join(', ');
  if (sc && (prev === undefined || sc !== sceneOf(d, d.pages[prev]))) { out.push({ html: `<p class="pt-scene">${esc(sceneName(d, sc))}</p>`, next: true, page }); page = false; }
  const cases = p.cases.filter(c => o.sketch || t(c.plan) || t(c.description) || c.dialogues.some(l => t(l.texte)));
  out.push({ html: `<h3 class="pt-page">Page ${i + 1}${who ? ` <small>${esc(who)}</small>` : ''}</h3>`, next: !!(t(p.resume) || cases.length), page });
  if (t(p.resume)) out.push({ html: `<p class="pt-resume">${esc(t(p.resume))}</p>`, text: t(p.resume), cls: 'pt-resume', next: cases.length > 0 });
  cases.forEach(c => {
    const n = p.cases.indexOf(c) + 1, lines = c.dialogues.filter(l => t(l.texte));
    const head = `<p class="pt-desc"><b class="pt-n">${n}</b>${t(c.plan) ? `<em>${esc(t(c.plan))}</em> ` : ''}${esc(t(c.description))}</p>`;
    out.push({
      html: `<div class="pt-case${o.sketch ? ' sketch' : ''}">${o.sketch ? '<div class="pt-box"></div>' : ''}<div>${head}${lines.map(lineHtml).join('')}</div></div>`,
      parts: [{ html: `<div class="pt-case">${head}</div>`, next: lines.length > 0 }, ...lines.map(l => ({ html: `<div class="pt-case">${lineHtml(l)}</div>` }))],
      cont: n > 1 ? `Page ${i + 1}, suite` : '',
    });
  });
  return out;
}

const pics = new Map();
async function dataUrl(id) {
  if (pics.has(id)) return pics.get(id);
  const rec = await getLayerRec(IMAGE_BOX, id);
  if (!rec) return null;
  const url = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.onerror = () => r(null); f.readAsDataURL(new Blob([rec.jpg], { type: 'image/jpeg' })); });
  pics.set(id, url);
  return url;
}

// ───────────────────────── Mise en feuilles ─────────────────────────

async function layout(d, o, pages) {
  const paper = PAPERS[o.paper] || PAPERS.a4, host = document.createElement('div'), sheets = [];
  host.className = 'pt-measure'; document.body.appendChild(host);
  if (document.fonts) await Promise.all(['400 12px Inter', '600 12px Inter', '700 20px "Playfair Display"'].map(f => document.fonts.load(f).catch(() => {})));
  const blocks = await blocksOf(d, o, pages);
  let body = null, kept = [];   // kept : blocs posés en fin de feuille qui ne doivent pas rester seuls
  const open = () => {
    const el = document.createElement('div');
    el.className = `pt-sheet pt-${o.paper}`; el.style.cssText = `width:${paper.w}mm;height:${paper.h}mm`;
    el.innerHTML = '<div class="pt-body"></div>'; host.appendChild(el); sheets.push(el); body = el.firstChild; kept = [];
  };
  const over = () => body.scrollHeight > body.clientHeight + 1;
  const make = html => { const x = document.createElement('div'); x.innerHTML = html; return x.firstElementChild; };
  const put = async b => {
    if (!body || (b.page && body.childElementCount)) open();
    const el = make(b.html);
    body.appendChild(el);
    await Promise.all($$('img', el).map(im => im.decode().catch(() => {})));
    if (over()) {
      el.remove();
      const moved = kept, alone = body.childElementCount === moved.length;
      if (!alone && !(b.text && !moved.length && splitText(b))) {   // on ouvre une feuille, avec les titres restés en bas
        open(); moved.forEach(k => body.appendChild(k)); kept = [...moved];
        if (b.cont) body.appendChild(make(`<p class="pt-cont">${b.cont}</p>`));
        body.appendChild(el);
        if (!over()) { kept = b.next ? [...kept, el] : []; return; }
        el.remove();
      } else if (!alone) return;
      // plus haut qu'une feuille entière : on le découpe
      if (b.parts) { for (const p of b.parts) await put(p); return; }
      if (b.text && splitText(b)) return;
      body.appendChild(el);
    }
    kept = b.next ? [...kept, el] : [];
  };
  // Remplit la feuille avec le début du paragraphe, puis pose la suite. Renvoie false s'il n'y tient pas au moins deux lignes.
  const splitText = b => {
    const words = b.text.split(/\s+/), cls = b.cls ? ` class="${b.cls}"` : '', html = (s, first) => `<p${cls}>${first && b.lead ? `<b>${b.lead}</b> ` : ''}${esc(s)}</p>`;
    let start = 0, placed = false;
    while (start < words.length) {
      const el = make(html('', start === 0)), tail = el.appendChild(document.createTextNode('')); body.appendChild(el);
      let lo = 0, hi = words.length - start;
      while (lo < hi) { const m = Math.ceil((lo + hi) / 2); tail.data = words.slice(start, start + m).join(' '); if (over()) hi = m - 1; else lo = m; }
      if (!placed && lo < 24 && lo < words.length - start) { el.remove(); return false; }
      lo = Math.max(1, lo); tail.data = words.slice(start, start + lo).join(' ');
      placed = true; start += lo;
      if (start < words.length) open();
    }
    kept = [];
    return true;
  };
  for (const b of blocks) {
    await put(b);
    if (b.bare) { sheets[sheets.length - 1].classList.add('bare'); body = null; }
  }
  const total = sheets.length;
  sheets.forEach((s, i) => { if (!s.classList.contains('bare')) s.insertAdjacentHTML('beforeend', `<div class="pt-foot"><span>${esc(t(d.title) || 'Sans titre')}</span><span>${i + 1} / ${total}</span></div>`); });
  host.remove();
  return { sheets, paper };
}

// ───────────────────────── Fenêtre ─────────────────────────

// only : index de la page à imprimer (menu d'une page), sinon le dernier choix.
export function scriptPrintModal(d, only = null) {
  const o = prefs(), count = d.pages.length;
  if (only !== null) { o.pages = 'range'; o.range = String(only + 1); PARTS.forEach(([k]) => { o[k] = k === 'scenario'; }); }
  const opt = (k, label, off = false) => `<label class="check"><input type="checkbox" data-o="${k}" ${o[k] && !off ? 'checked' : ''} ${off ? 'disabled' : ''}> ${label}</label>`;
  const seg = (key, items) => `<div class="seg" role="group" data-seg="${key}">${items.map(([v, label]) => `<button type="button" data-v="${v}" class="${o[key] === v ? 'on' : ''}">${label}</button>`).join('')}</div>`;
  const m = openModal({
    title: 'Imprimer', wide: true, noFocus: true,
    body: `<div class="pt-modal"><div class="pt-opts">
        <div class="pt-parts"><span class="sec-title">Contenu</span>${PARTS.map(([k, label]) => opt(k, label, !has(d, k))).join('')}</div>
        ${count ? `<div class="field"><span>Pages du scénario</span>${seg('pages', [['all', `Toutes (${count})`], ['range', 'Choisir']])}<input type="text" id="pt-range" placeholder="Ex. : 1-3, 5" value="${esc(o.range)}" autocomplete="off" aria-label="Pages à imprimer" ${o.pages === 'range' ? '' : 'hidden'}></div>
        ${opt('perSheet', 'Chaque page sur sa feuille')}${opt('sketch', 'Un cadre à croquis par case')}` : ''}
        ${opt('images', 'Images de la bible')}
        <div class="field"><span>Papier</span>${seg('paper', Object.entries(PAPERS).map(([k, p]) => [k, p.name]))}</div>
      </div><div class="pt-prev" aria-label="Aperçu"><p class="sc-sub" id="pt-count" role="status"></p><div id="pt-sheets"></div></div></div>
      <div class="pt-go"><small class="sc-sub">Pour un PDF, choisis « Enregistrer au format PDF » dans la fenêtre d'impression.</small><button type="button" class="btn primary" id="pt-print">${icon('printer')} Imprimer</button></div>`,
  });
  const box = m.el, range = $('#pt-range', box), go = $('#pt-print', box);
  let made = null, run = 0, timer = 0;
  const chosen = () => (o.pages === 'range' ? parsePageRange(o.range, count) : d.pages.map((_, i) => i));
  const refresh = async () => {
    const id = ++run, pages = count ? chosen() : [], label = $('#pt-count', box);
    made = null; go.disabled = true;
    if (!pages) { label.textContent = `Pages entre 1 et ${count}, par exemple « 1-3, 5 ».`; $('#pt-sheets', box).innerHTML = ''; return; }
    const res = await layout(d, o, pages);
    if (id !== run || !box.isConnected) return;
    const n = res.sheets.length, wrap = $('#pt-sheets', box), w = Math.min(340, wrap.clientWidth || 300), k = w / (res.paper.w * 96 / 25.4);
    label.textContent = n ? `${n} feuille${n > 1 ? 's' : ''}` : 'Rien à imprimer : coche au moins une partie.';
    wrap.innerHTML = '';
    for (const s of res.sheets) {
      const f = document.createElement('div'); f.className = 'pt-frame'; f.style.cssText = `width:${w}px;height:${w * res.paper.h / res.paper.w}px`;
      const c = s.cloneNode(true); c.style.transform = `scale(${k})`; f.appendChild(c); wrap.appendChild(f);
    }
    made = n ? res : null; go.disabled = !n;
  };
  const later = ms => { clearTimeout(timer); go.disabled = true; timer = setTimeout(refresh, ms); };
  box.addEventListener('input', e => {
    if (e.target.dataset.o) { o[e.target.dataset.o] = e.target.checked; later(60); }
    else if (e.target === range) { o.range = range.value.trim(); later(350); }
  });
  box.addEventListener('click', e => {
    const b = e.target.closest('[data-seg] button');
    if (!b) return;
    const key = b.parentElement.dataset.seg;
    o[key] = b.dataset.v; $$('button', b.parentElement).forEach(x => x.classList.toggle('on', x === b));
    if (key === 'pages') { range.hidden = o.pages !== 'range'; if (!range.hidden) range.focus(); }
    later(0);
  });
  go.addEventListener('click', async () => {
    if (!made) return;
    if (only === null) try { localStorage.setItem(KEY, JSON.stringify(o)); } catch { /* préférence d'appareil */ }
    const { sheets, paper } = made, host = document.createElement('div');
    host.append(...sheets);
    m.close();
    try { await printSheets(host, `@page { size: ${paper.w}mm ${paper.h}mm; margin: 0; }`); } catch (err) { console.error(err); toast('L\'impression n\'a pas pu être préparée.', { type: 'error' }); }
  });
  refresh();
}

// Réordonner à la poignée, au doigt, au stylet, à la souris ou au clavier (flèches sur la poignée).
// Une liste : [data-list="<sorte>"] (data-at : son parent dans le document ; data-flow="grid" si les éléments se suivent en lignes).
// Un élément : [data-item]. Une poignée : [data-grip="<sorte>"], dans l'élément, ou l'élément lui-même (vignettes d'images).
import { $$ } from './ui-core.js';

const EDGE = 60, SLOP = 5;
export const itemsOf = list => $$('[data-item]', list).filter(n => n.closest('[data-list]') === list);

// opts : { box, label(grip), pack (sortes dont on replie les éléments pendant le geste), drop(kind, from, to) }
// from / to : { at, i } ; `to.i` = rang d'insertion dans la liste d'arrivée, avant tout retrait.
export function startDrag(e, opts) {
  const grip = e.target.closest('[data-grip]');
  if (!grip || e.button > 0) return;
  const kind = grip.dataset.grip, listKind = kind === 'scene' ? 'pages' : kind, { box } = opts;
  const item = kind === 'scene' ? grip.closest('[data-scene]') : grip.closest('[data-item]'), home = item.closest('[data-list]');
  const from = { at: home.dataset.at || '', i: kind === 'scene' ? +item.dataset.scene : itemsOf(home).indexOf(item) };
  const isThumb = grip === item;
  if (!isThumb) e.preventDefault();
  let x = e.clientX, y = e.clientY, on = false, to = null, frame = 0, mark = null, ghost = null;
  const x0 = x, y0 = y, d = opts.doc();

  const begin = () => {
    on = true;
    const top = grip.getBoundingClientRect().top;
    box.classList.add('sc-dragging', 'pack-' + listKind); item.classList.add('drag');
    box.scrollTop += grip.getBoundingClientRect().top - top;   // replier les éléments ne doit pas faire filer celui qu'on tient
    mark = document.createElement('div'); mark.className = 'sc-mark'; mark.hidden = true;
    ghost = document.createElement('div'); ghost.className = 'sc-ghost'; ghost.textContent = opts.label(grip);
    document.body.append(mark, ghost);
    frame = requestAnimationFrame(roll);
  };

  // La liste sous le pointeur, sinon la plus proche ; une page ne quitte pas la liste d'où elle part (sommaire ou vue d'ensemble).
  const pickList = () => {
    if (listKind === 'pages') return home;
    const dist = r => Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
    return $$(`[data-list="${listKind}"]`, box).map(l => [dist(l.getBoundingClientRect()), l]).sort((a, b) => a[0] - b[0])[0][1];
  };
  const place = () => {
    ghost.style.transform = `translate(${x + 14}px, ${y + 10}px)`;
    const list = pickList(), els = itemsOf(list), grid = list.dataset.flow === 'grid';
    let i = els.length, r, side = 'after';
    if (els.length) {
      const rects = els.map(n => n.getBoundingClientRect());
      if (grid) {
        const near = rects.map((q, n) => [Math.hypot(Math.max(q.left - x, 0, x - q.right), Math.max(q.top - y, 0, y - q.bottom)), n]).sort((a, b) => a[0] - b[0])[0][1];
        r = rects[near]; side = x < r.left + r.width / 2 ? 'before' : 'after'; i = near + (side === 'after' ? 1 : 0);
      } else {
        const n = rects.findIndex(q => y < q.top + q.height / 2);
        i = n < 0 ? els.length : n; r = rects[n < 0 ? els.length - 1 : n]; side = n < 0 ? 'after' : 'before';
      }
      if (kind === 'scene') { const s = opts.snapScene(i); if (s !== i) { i = s; r = rects[Math.min(s, els.length - 1)]; side = s < els.length ? 'before' : 'after'; } }
    } else r = list.getBoundingClientRect();
    to = { at: list.dataset.at || '', i };
    const b = box.getBoundingClientRect(), yy = side === 'before' ? r.top - 3 : r.bottom + 1;
    mark.hidden = grid ? r.bottom < b.top || r.top > b.bottom : yy < b.top || yy > b.bottom;
    Object.assign(mark.style, grid && els.length ? { left: (side === 'before' ? r.left - 4 : r.right + 1) + 'px', top: r.top + 'px', width: '3px', height: r.height + 'px' }
      : { left: r.left + 'px', top: yy + 'px', width: r.width + 'px', height: '3px' });
  };
  // Près d'un bord, la page défile, d'autant plus vite qu'on en est proche.
  const roll = () => {
    const r = box.getBoundingClientRect(), up = r.top + EDGE - y, down = y - (r.bottom - EDGE);
    if (up > 0 || down > 0) box.scrollTop += up > 0 ? -Math.min(16, up / 4) : Math.min(16, down / 4);
    place();
    frame = requestAnimationFrame(roll);
  };
  const move = ev => {
    if (ev.pointerId !== e.pointerId) return;
    x = ev.clientX; y = ev.clientY;
    if (!on && Math.hypot(x - x0, y - y0) > SLOP) begin();
  };
  const end = (ev, cancel = false) => {
    if (ev.pointerId !== undefined && ev.pointerId !== e.pointerId) return;
    cancelAnimationFrame(frame);
    ['pointermove', 'pointerup', 'pointercancel'].forEach((n, k) => window.removeEventListener(n, [move, end, stop][k]));
    window.removeEventListener('keydown', esc, true);
    if (!on) return;
    const top = grip.getBoundingClientRect().top;
    box.classList.remove('sc-dragging', 'pack-' + listKind); item.classList.remove('drag');
    box.scrollTop += grip.getBoundingClientRect().top - top;
    mark.remove(); ghost.remove();
    // le relâchement produit un clic : il n'ouvre ni la page ni l'image qu'on vient de poser
    const eat = c => { c.stopPropagation(); c.preventDefault(); };
    window.addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', eat, true), 50);
    if (!cancel && to && opts.doc() === d) opts.drop(kind, from, to);
  };
  const stop = ev => end(ev, true);
  const esc = ev => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end({}, true); } };
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', stop);
  window.addEventListener('keydown', esc, true);
}

// Flèches sur une poignée : un cran ; au bout d'une liste, l'élément passe dans la voisine (case vers la page d'à côté).
export function gripKey(e, opts) {
  const grip = e.target.closest('[data-grip]'), dir = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
  if (!grip || !dir || grip.dataset.grip === 'scene') return false;
  e.preventDefault();
  const kind = grip.dataset.grip, home = grip.closest('[data-list]'), els = itemsOf(home), i = els.indexOf(grip.closest('[data-item]'));
  const lists = kind === 'pages' ? [home] : $$(`[data-list="${kind}"]`, opts.box), n = lists.indexOf(home), inside = i + dir >= 0 && i + dir < els.length;
  const dest = inside ? home : lists[n + dir];
  if (!dest) return true;
  const to = { at: dest.dataset.at || '', i: inside ? (dir > 0 ? i + 2 : i - 1) : dir > 0 ? 0 : itemsOf(dest).length };
  const rank = inside ? i + dir : to.i, all = $$(`[data-list="${kind}"]`, opts.box).indexOf(dest);
  if (opts.drop(kind, { at: home.dataset.at || '', i }, to) !== false) {
    const list = $$(`[data-list="${kind}"]`, opts.box)[all], el = list && itemsOf(list)[rank], g = el && (el.matches('[data-grip]') ? el : el.querySelector(`[data-grip="${kind}"]`));
    if (g) { g.focus(); g.scrollIntoView({ block: 'nearest' }); }
  }
  return true;
}

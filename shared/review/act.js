// Click handlers and the bottom sheet, for MxReview's pages and the phone IDE. A render registers a handler with on(fn), which gives the
// attribute to put on the element; one delegated listener calls it.
let acts = new Map(), seq = 0;
export const on = (fn) => { const k = 'a' + (++seq); acts.set(k, fn); return `data-a="${k}"`; };

// Every redraw registers its handlers anew, so the ones no longer reachable are dropped: those on
// the page, and those in markup kept for later (kept(): elements and HTML strings, such as a
// closed card's cached diff or a kept picture). Run after each redraw, once there are enough.
export function sweepActs(kept = () => []) {
  if (acts.size < 400) return;
  const live = new Set();
  const keep = (root) => { for (const el of root.querySelectorAll('[data-a]')) live.add(el.dataset.a); };
  keep(document);
  for (const x of kept()) {
    if (x?.querySelectorAll) keep(x);
    else for (const m of String(x || '').matchAll(/data-a="(a\d+)"/g)) live.add(m[1]);
  }
  for (const k of acts.keys()) if (!live.has(k)) acts.delete(k);
}
// every handler dropped: the page is about to be drawn anew
export const resetActs = () => { acts = new Map(); };
export const handlerCount = () => acts.size;

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (!el || !acts.has(el.dataset.a)) return;
  e.preventDefault();
  acts.get(el.dataset.a)(el, e);
});

const $sheet = () => document.getElementById('sheet');
export function openSheet(html) {
  const s = $sheet();
  s.innerHTML = `<div class="scrim" ${on(dismiss)}></div><div class="panel" role="dialog" aria-modal="true"><div class="grip"></div>${html}</div>`;
  s.hidden = false;
  s.querySelector('textarea, input')?.focus({ preventScroll: true });
}
// a click beside the sheet, or Escape: not while a note is being written in it
const dismiss = () => { if (![...$sheet().querySelectorAll('textarea')].some((x) => x.value.trim())) closeSheet(); };
export function closeSheet() { const s = $sheet(); s.hidden = true; s.innerHTML = ''; }
export const sheetOpen = () => !$sheet().hidden;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheetOpen()) dismiss(); });

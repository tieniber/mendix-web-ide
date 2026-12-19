// The bottom panels (which one shows) and the project's types.
import { $, api, ui, store } from './core.js';
import { docs, renderDiagram } from './documents.js';
import { setHash } from './workspace.js';

// ------------------------------------------------------------ changes panel

function showPanel(name) {
  if (name === 'flags') {
    const area = document.querySelector('.editor-area');
    const cur = parseInt(getComputedStyle(area).getPropertyValue('--bottom-h')) || 200;
    if (cur < area.clientHeight / 2) bottomHeight(area.clientHeight / 2);
  }
  document.querySelectorAll('.bottom-tabs button[data-panel]').forEach((b) => b.classList.toggle('active', b.dataset.panel === name));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + name));
  setBottomMin(false);
  setHash();
}
// Collapsed to its tab strip until something is wanted there: a tab click, an error, a flag
// opened. Clicking the tab that is already open collapses it again. Kept per browser.
function setBottomMin(min) {
  const area = document.querySelector('.editor-area');
  if (area.classList.contains('bmin') === min) return;
  area.classList.toggle('bmin', min);
  if (min) setBottom(false);
  store.set('bottomMin', min ? '1' : '0');
  const b = document.querySelector('.bt-min');
  b.textContent = min ? '▴' : '▾';
  b.title = min ? 'Open the panel' : 'Collapse the panel to its tabs';
  if (ui.booted) setHash();
}
document.querySelectorAll('.bottom-tabs button[data-panel]').forEach((b) => {
  b.addEventListener('click', () => {
    const area = document.querySelector('.editor-area');
    if (b.classList.contains('active') && !area.classList.contains('bmin') && !area.classList.contains('bmax')) return setBottomMin(true);
    showPanel(b.dataset.panel);
  });
  b.addEventListener('dblclick', () => setBottom(!document.querySelector('.editor-area').classList.contains('bmax')));
});

// The bottom panel's size: dragged by its top edge (kept per browser), or maximized over the
// documents. Flags open it at least half the height, since each one carries a thread and a picture.
const BOTTOM_MIN = 120;
function bottomHeight(h) {
  const area = document.querySelector('.editor-area');
  const max = area.clientHeight - 34 - 80;
  h = Math.max(BOTTOM_MIN, Math.min(max, Math.round(h)));
  area.style.setProperty('--bottom-h', h + 'px');
  return h;
}
function setBottom(max) {
  if (max) setBottomMin(false);
  document.querySelector('.editor-area').classList.toggle('bmax', max);
  const b = document.querySelector('.bt-size');
  b.textContent = max ? '⤡' : '⤢';
  b.title = max ? 'Restore the panel (or double-click a tab)' : 'Maximize the panel (or double-click a tab)';
}
bottomHeight(+store.get('bottomH') || 200);
document.querySelector('.bt-min').addEventListener('click', () => setBottomMin(!document.querySelector('.editor-area').classList.contains('bmin')));
setBottomMin(store.get('bottomMin') !== '0');
document.querySelector('.bt-size').addEventListener('click', () => setBottom(!document.querySelector('.editor-area').classList.contains('bmax')));
document.querySelector('.bt-grip').addEventListener('pointerdown', (e) => {
  const grip = e.currentTarget, area = document.querySelector('.editor-area');
  const bottom = area.getBoundingClientRect().bottom;
  grip.setPointerCapture(e.pointerId); grip.classList.add('drag');
  const move = (ev) => store.set('bottomH', bottomHeight(bottom - ev.clientY));
  const up = () => { grip.classList.remove('drag'); grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); };
  grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up);
});








// Flow return types, attribute types and associations, for typing activity outputs.
let projectTypes = {};
async function loadTypes() {
  try { projectTypes = await api('/api/types'); } catch { projectTypes = {}; }
  for (const x of docs.values()) if (x.ek === 'mf' && x.canvas && x.unit) renderDiagram(x);
}

// ------------------------------------------------------------ top bar: Check / Run

// In a narrow window the App Explorer and Properties slide over the document (style.css).
const drawer = (name, other) => () => { document.body.classList.remove(other); document.body.classList.toggle(name); };
$('#btnExplorer').addEventListener('click', drawer('show-explorer', 'show-props'));
$('#btnProps').addEventListener('click', drawer('show-props', 'show-explorer'));
// a click on the document puts them away
$('.editor-area').addEventListener('pointerdown', () => document.body.classList.remove('show-explorer', 'show-props'));

export { showPanel, projectTypes, loadTypes };

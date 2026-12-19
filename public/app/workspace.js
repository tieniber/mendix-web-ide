// What is open (the address, the tabs) kept across reloads, and the watch for model changes.
import { isClosed } from '../../shared/flag-state.js';
import { $, api, ui, store } from './core.js';
import { loadTree } from './explorer.js';
import { docs, active, activeDoc, openDoc, reloadDoc, activate } from './documents.js';
import { showPanel, loadTypes } from './panels.js';
import { flags, openFlag, markRead, renderFlags, findNode } from './flags.js';
import { loadProblems } from './problems.js';
import { toast } from './notify.js';

// ------------------------------------------------------------ model watch
//
// The agent (or Studio Pro, or git) changes the model behind the IDE's back. Every 4 s the IDE
// compares the model's write stamp; once it has settled (unchanged for one more tick, so a
// guarded exec that rolls back is not caught halfway), each open tab whose unit changed is
// reloaded in place. A tab with pending edits is not touched: it gets a banner instead.

let modelStamp = null, settling = null;

async function watchModel() {
  let s;
  try { s = (await api('/api/stamp')).stamp; } catch { return; }
  if (modelStamp === null) { modelStamp = s; return; }
  if (s === modelStamp) { settling = null; return; }
  if (settling !== s) { settling = s; return; }
  settling = null;
  // only a change that was taken in counts as seen: if the server does not answer now, the next
  // tick finds the stamp still different and tries again
  try { await modelChanged(); modelStamp = s; } catch { /* next tick */ }
}

async function modelChanged() {
  loadProblems();
  loadTree().catch(() => {});
  loadTypes();
  const open = [...docs.values()];
  const ids = open.map((d) => d.unit?.id).filter(Boolean);
  const hashes = ids.length ? await api('/api/hashes', { ids }) : {};
  const changed = [];
  for (const d of open) {
    let gone = false, diff;
    if (d.unit) { diff = hashes[d.unit.id] !== d.unit.hash; gone = hashes[d.unit.id] === null; }
    else if (d.loaded.mdl && d.editor) {
      const n = d.node;
      const r = await api(`/api/describe?kind=${n.type}&qn=${encodeURIComponent(n.qualifiedName || '')}`).catch(() => null);
      diff = r && r.text !== d.editor.value;
    }
    if (!diff) continue;
    changed.push(d.node.label);
    if (gone) { staleBanner(d, gone); continue; }
    await reloadDoc(d, { force: true });
    d.tab.classList.add('fresh');
    setTimeout(() => d.tab.classList.remove('fresh'), 8000);
  }
  if (changed.length) $('#panel-output').textContent += `\n[${new Date().toLocaleTimeString()}] The model changed outside the IDE; refreshed: ${changed.join(', ')}`;
}

function staleBanner(d, gone) {
  if (d.el.querySelector('.stale')) return;
  const b = document.createElement('div');
  b.className = 'stale';
  b.innerHTML = 'This document is no longer in the model (deleted or renamed outside the IDE).';
  d.el.querySelector('.doc-bar').after(b);
}

// ------------------------------------------------------------ workspace
//
// The open tabs (and each one's view) survive a reload, kept per browser. The address names what
// is in front: #/doc/<type>/<qualified name>, or #/flag/<id> while a flag is open in the Flags
// tab, so a link opens the IDE on that document or flag.

const enc = encodeURIComponent;
function setHash() {
  if (ui.restoring) return;
  const d = activeDoc();
  const flagUp = ui.openFlagLast && openFlag.has(ui.openFlagLast) && $('#panel-flags').classList.contains('active') && !document.querySelector('.editor-area').classList.contains('bmin');
  const h = flagUp ? `#/flag/${enc(ui.openFlagLast)}` : d ? `#/doc/${enc(d.node.type)}/${enc(d.node.qualifiedName || d.node.label)}` : '';
  if (h !== location.hash) history.replaceState(null, '', h || location.pathname);
}
function saveTabs() {
  if (ui.restoring) return;
  store.set('tabs', JSON.stringify({ tabs: [...docs.values()].map((d) => ({ type: d.node.type, qn: d.node.qualifiedName || d.node.label, view: d.view })), active }));
  setHash();
}
async function openFromHash() {
  const m = location.hash.match(/^#\/(doc|flag)\/([^/]+)(?:\/(.+))?$/);
  if (!m) return false;
  if (m[1] === 'doc') {
    const n = findNode(decodeURIComponent(m[2]), decodeURIComponent(m[3] || ''));
    if (n) await openDoc(n);
    return !!n;
  }
  const id = decodeURIComponent(m[2]);
  for (let i = 0; i < 30 && !flags.length; i++) await new Promise((r) => setTimeout(r, 100));
  const f = flags.find((x) => x.id === id);
  if (!f) { toast(`Flag ${id} is not in docs/flags/ any more.`); return false; }
  if (isClosed(f)) ui.flagFilter = 'all';
  openFlag.add(id); ui.openFlagLast = id;
  showPanel('flags');
  renderFlags(id);
  if (markRead(f)) renderFlags(id);
  return true;
}
async function restoreWorkspace() {
  let saved = null;
  try { saved = JSON.parse(store.get('tabs')); } catch { /* none */ }
  ui.restoring = true;
  try {
    for (const t of saved?.tabs || []) { const n = findNode(t.type, t.qn); if (n) await openDoc(n, t.view); }
    if (saved?.active && docs.has(saved.active)) activate(saved.active);
  } finally { ui.restoring = false; }
  if (!(await openFromHash())) saveTabs();
}
window.addEventListener('hashchange', () => openFromHash());

export { watchModel, setHash, saveTabs, restoreWorkspace };

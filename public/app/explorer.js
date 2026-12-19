// The App Explorer (the tree on the left) and quick open (⌘G).
import { esc } from '../../shared/util.js';
import { $, api, ui, store } from './core.js';
import { openDoc } from './documents.js';
import { navStack } from './links.js';

// ------------------------------------------------------------ explorer

const ICON = {
  module: ['M', '#475467'], folder: ['', '#f5b301'], domainmodel: ['DM', '#2563eb'], entity: ['E', '#3b82f6'],
  association: ['A', '#60a5fa'], microflow: ['MF', '#0ea5e9'], nanoflow: ['NF', '#14b8a6'], page: ['P', '#16a34a'],
  snippet: ['S', '#22c55e'], layout: ['L', '#65a30d'], enumeration: ['En', '#a855f7'], constant: ['C', '#9333ea'],
  javaaction: ['J', '#b45309'], javascriptaction: ['JS', '#ca8a04'], security: ['🔒', '#64748b'], modulerole: ['R', '#64748b'],
  navigation: ['N', '#0f766e'], settings: ['⚙', '#475467'], projectsecurity: ['🔒', '#b42318'], systemoverview: ['i', '#475467'],
  userrole: ['UR', '#d92d20'], demouser: ['DU', '#f04438'], navprofile: ['N', '#14b8a6'], buildingblock: ['BB', '#4d7c0f'], pagetemplate: ['PT', '#4d7c0f'],
};
const PREVIEWABLE = new Set(['page', 'snippet', 'layout']);
const FLOWS = new Set(['microflow', 'nanoflow']);
const DIAGRAM = new Set(['microflow', 'nanoflow', 'domainmodel', 'entity', 'association', 'page', 'snippet', 'layout']);

let treeData = [];
const expanded = new Set(store.json('expanded', []));
let selectedKey = null;

const keyOf = (n, path) => (n.qualifiedName ? n.type + ':' + n.qualifiedName : path);
const openable = (n) => n.describable || DIAGRAM.has(n.type);

function renderTree() {
  const f = $('#filter').value.trim().toLowerCase();
  const words = f.split(/\s+/).filter(Boolean);
  const out = [];
  const walk = (nodes, depth, path) => {
    for (const n of nodes) {
      const p = path + '/' + n.label;
      const k = keyOf(n, p);
      const kids = n.children || [];
      const hay = `${n.qualifiedName || ''} ${n.label}`.toLowerCase();
      const match = !f || words.every((w) => hay.includes(w));
      const sub = [];
      if (kids.length && (f || expanded.has(p))) {
        const before = out.length;
        walk(kids, depth + 1, p);
        sub.push(...out.splice(before));
      }
      if (f && !match && !sub.length) continue;
      let [ic, col] = ICON[n.type] || [n.type.slice(0, 2).toUpperCase(), '#94a3b8'];
      if (n.marketplace) col = '#7a5af8';
      if (n.project) [ic, col] = ['⚙', '#475467'];
      const isOpen = f ? true : expanded.has(p);
      out.push(`<div class="node${selectedKey === k ? ' sel' : ''}" role="treeitem" style="padding-left:${8 + depth * 14}px" data-path="${esc(p)}" data-k="${esc(k)}">
        <span class="tw">${kids.length ? (isOpen ? '▾' : '▸') : ''}</span>
        <span class="ic" style="background:${col}">${n.type === 'folder' && !n.project ? '' : esc(ic)}</span>
        <span class="lbl" title="${esc(n.qualifiedName || n.label)}${n.marketplace ? ` · Marketplace v${esc(n.marketplace)}` : ''}">${esc(n.label)}${n.marketplace ? ` <span class="muted">v${esc(n.marketplace)}</span>` : ''}</span></div>`);
      out.push(...sub);
    }
  };
  walk(treeData, 0, '');
  // a short filter matches most of a large model: draw the first rows, and say there are more
  const more = f && out.length > FILTER_ROWS ? out.length - FILTER_ROWS : 0;
  if (more) out.length = FILTER_ROWS;
  $('#tree').innerHTML = (out.join('') || '<p class="muted" style="padding:0 12px">No matches.</p>')
    + (more ? `<p class="muted" style="padding:6px 12px">${more.toLocaleString()} more. Keep typing to narrow it down.</p>` : '');
}
const FILTER_ROWS = 400;

const nodeByPath = new Map();
const nodeByQn = new Map();
function indexTree() {
  nodeByPath.clear();
  nodeByQn.clear();
  const walk = (nodes, path) => nodes.forEach((n) => { const p = path + '/' + n.label; nodeByPath.set(p, n); if (n.qualifiedName && openable(n) && !nodeByQn.has(n.qualifiedName)) nodeByQn.set(n.qualifiedName, n); walk(n.children || [], p); });
  walk(treeData, '');
}

$('#tree').addEventListener('click', (e) => {
  const row = e.target.closest('.node');
  if (!row) return;
  const n = nodeByPath.get(row.dataset.path);
  if ((n.children || []).length && (e.target.closest('.tw') || !openable(n))) {
    expanded.has(row.dataset.path) ? expanded.delete(row.dataset.path) : expanded.add(row.dataset.path);
    store.set('expanded', JSON.stringify([...expanded]));
  }
  selectedKey = row.dataset.k;
  renderTree();
  // one click opens a document (the twisty only expands or collapses)
  if (openable(n) && !e.target.closest('.tw')) openDoc(n);
});
$('#tree').addEventListener('dblclick', (e) => {
  const row = e.target.closest('.node');
  const n = row && nodeByPath.get(row.dataset.path);
  if (n && openable(n)) openDoc(n);
});
// typing: one redraw once the keys pause for a moment (a timer, not a frame: frames stop while
// the page is not showing)
let filterTimer = 0;
$('#filter').addEventListener('input', () => { clearTimeout(filterTimer); filterTimer = setTimeout(renderTree, 40); });

// Laid out like Studio Pro's App Explorer: the project-level documents in an App folder on
// top, then System, then the Marketplace modules in a folder of their own, then your own modules.
// The two folders exist only here (type 'folder', no qualified name, so a click only expands).
const PROJECT_LEVEL = ['settings', 'projectsecurity', 'navigation', 'systemoverview']; // Studio Pro's order under App
// Studio Pro's order: each module's NewSortIndex (the server sends it as sortIndex), then the name
const byName = (a, b) => (a.sortIndex ?? 1e9) - (b.sortIndex ?? 1e9) || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
function groupTree(roots) {
  const proj = roots.filter((n) => PROJECT_LEVEL.includes(n.type)).sort((a, b) => PROJECT_LEVEL.indexOf(a.type) - PROJECT_LEVEL.indexOf(b.type));
  const mods = roots.filter((n) => n.type === 'module');
  const own = mods.filter((n) => !n.marketplace).sort((a, b) => (b.label === 'System') - (a.label === 'System') || byName(a, b));
  const market = mods.filter((n) => n.marketplace).sort(byName);
  const rest = roots.filter((n) => !proj.includes(n) && !mods.includes(n));
  const sys = own.filter((n) => n.label === 'System');
  return [
    ...(proj.length ? [{ type: 'folder', label: 'App', project: true, children: proj }] : []),
    ...sys,
    ...(market.length ? [{ type: 'folder', label: 'Marketplace Modules', children: market }] : []),
    ...own.filter((n) => !sys.includes(n)), ...rest,
  ];
}

async function loadTree() {
  treeData = groupTree(await api('/api/tree'));
  indexTree();
  renderTree();
}

// ------------------------------------------------------------ quick open (⌘G)
//
// Jump to any document by name. Words are matched anywhere in the qualified name, path and
// kind ("sales domain", "order page"); a single word also matches as letters in order
// by word starts first (dslb finds DS_Leaderboard), then anywhere. With nothing typed, the
// documents opened most recently.

function quickOpen() {
  if (document.querySelector('dialog.qo')) return;
  const all = [...nodeByPath].filter(([, n]) => openable(n) && n.type !== 'folder' && n.type !== 'module').map(([path, n]) => {
    const name = n.label;
    const where = path.split('/').slice(1, -1).join(' / ');
    return { n, name, where, hay: `${n.qualifiedName || ''} ${n.label} ${path} ${n.type}`.toLowerCase(), own: `${n.qualifiedName || ''} ${n.label}`.toLowerCase(), nm: name.toLowerCase() };
  });
  const recent = [...new Set(navStack.map((e) => e.node).reverse())];
  const subseq = (q, t) => { let i = 0; for (const c of t) if (c === q[i]) i++; return i === q.length; };
  // each word of the name (split at _, spaces and camelCase) gives the next few letters of q
  const segsOf = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const bySegs = (q, segs, i = 0) => !q || segs.slice(i).some((sg, j) => { for (let k = Math.min(sg.length, q.length); k > 0; k--) if (sg.startsWith(q.slice(0, k)) && bySegs(q.slice(k), segs, i + j + 1)) return true; return false; });
  const find = (q) => {
    q = q.trim().toLowerCase();
    if (!q) return [...recent, ...all.map((x) => x.n).filter((n) => !recent.includes(n))].slice(0, 40).map((n) => all.find((x) => x.n === n)).filter(Boolean);
    const words = q.split(/\s+/);
    const scored = [];
    for (const x of all) {
      let sc = -1;
      if (words.length > 1) { if (words.every((w) => x.own.includes(w))) sc = 2.5; else if (words.every((w) => x.hay.includes(w))) sc = 3; }
      else if (x.nm === q) sc = 0;
      else if (x.nm.startsWith(q)) sc = 1;
      else if (x.nm.includes(q)) sc = 2;
      else if (x.hay.includes(q)) sc = 3;
      else if (bySegs(q, segsOf(x.name))) sc = 3.6;
      else if (subseq(q, x.nm.replace(/[^a-z0-9]/g, ''))) sc = 4;
      if (sc >= 0) scored.push([sc + (recent.includes(x.n) ? -0.5 : 0), x]);
    }
    return scored.sort((a, b) => a[0] - b[0] || a[1].name.length - b[1].name.length || a[1].name.localeCompare(b[1].name)).slice(0, 60).map(([, x]) => x);
  };
  const dlg = document.createElement('dialog');
  dlg.className = 'qo';
  dlg.innerHTML = `<input type="search" placeholder="Go to a document by name…  (↑↓ to pick, Enter to open)" autocomplete="off" spellcheck="false"><ul class="qo-list" role="listbox"></ul>`;
  document.body.appendChild(dlg);
  const input = dlg.querySelector('input'), ul = dlg.querySelector('ul');
  let hits = [], cur = 0;
  const draw = () => {
    hits = find(input.value);
    cur = Math.min(cur, Math.max(0, hits.length - 1));
    ul.innerHTML = hits.length ? hits.map((x, i) => { const [ic, col] = ICON[x.n.type] || [x.n.type.slice(0, 2).toUpperCase(), '#94a3b8'];
      return `<li role="option" data-i="${i}" class="${i === cur ? 'on' : ''}"><span class="ic" style="background:${col}">${esc(ic)}</span><b>${esc(x.name)}</b><span class="muted">${esc(x.where)}</span></li>`; }).join('')
      : '<li class="muted">No document by that name.</li>';
    ul.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  };
  const close = () => { dlg.close(); dlg.remove(); };
  const go = (i) => { const x = hits[i]; close(); if (x) openDoc(x.n); };
  input.addEventListener('input', () => { cur = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); cur = (cur + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % Math.max(1, hits.length); draw(); }
    if (e.key === 'Enter') { e.preventDefault(); go(cur); }
  });
  ul.addEventListener('click', (e) => { const li = e.target.closest('li[data-i]'); if (li) go(+li.dataset.i); });
  dlg.addEventListener('cancel', close);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  dlg.showModal();
  draw();
  input.focus();
}
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'g') { e.preventDefault(); quickOpen(); }
});

export { ICON, PREVIEWABLE, FLOWS, DIAGRAM, treeData, nodeByQn, loadTree };

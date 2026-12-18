import { renderMicroflow, renderDomainModel, renderPage, activityOutputs } from './diagrams.js';
import { mountPreview, mountCompare } from './preview.js';
import { canon } from './m/canon.js';
import { buildSteps, diffSteps, KINDS as STEP_KINDS, oneLine } from './m/steps.js';
import { parsePageMdl, unquote } from './pages.js';
import { createEditor } from './editor.js';
import { parseHandles, handleMap } from './handles.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const pt = (s) => (typeof s === 'string' && s.includes(';') ? s.split(';').map(Number) : [0, 0]);
const api = async (url, body) => {
  const r = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
};

// ------------------------------------------------------------ small form dialog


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
const expanded = new Set(JSON.parse(localStorage.getItem('mxide.expanded') || '[]'));
let selectedKey = null;
let restoring = false, openFlagLast = null, booted = false; // workspace state, see restoreWorkspace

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
  $('#tree').innerHTML = out.join('') || '<p class="muted" style="padding:0 12px">No matches.</p>';
}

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
    localStorage.setItem('mxide.expanded', JSON.stringify([...expanded]));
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
$('#filter').addEventListener('input', renderTree);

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

// ------------------------------------------------------------ documents

const docs = new Map();
let active = null;
const activeDoc = () => docs.get(active);

const diagramKind = (n) => (n.type === 'entity' || n.type === 'association' ? 'domainmodel' : n.type);
const editKind = (n) => (n.type === 'microflow' || n.type === 'nanoflow' ? 'mf' : diagramKind(n) === 'domainmodel' ? 'dm' : n.type === 'page' || n.type === 'snippet' ? 'pg' : null);
const moduleOf = (d) => (d.node.qualifiedName || d.node.label).split('.')[0];

const viewsOf = (n) => [...(PREVIEWABLE.has(n.type) ? ['preview'] : []), ...(DIAGRAM.has(n.type) ? ['diagram'] : []), ...(FLOWS.has(n.type) ? ['steps'] : []), 'mdl', 'json'];
async function openDoc(n, view = null) {
  const key = n.type + ':' + (n.qualifiedName || n.label);
  if (docs.has(key)) return activate(key);
  const ek = editKind(n);
  const d = { key, node: n, ek, view: view && viewsOf(n).includes(view) ? view : viewsOf(n)[0], editor: null, loaded: {}, sel: null, mode: null };
  docs.set(key, d);

  d.tab = document.createElement('div');
  d.tab.className = 'tab';
  d.tab.innerHTML = `<span class="ic" style="background:${(ICON[n.type] || [, '#94a3b8'])[1]};width:8px;height:8px;border-radius:2px;display:inline-block"></span><span class="name">${esc(n.label)}</span><button class="x" title="Close" aria-label="Close tab">×</button>`;
  d.tab.addEventListener('click', (e) => (e.target.classList.contains('x') ? closeDoc(key) : activate(key)));
  $('#tabs').appendChild(d.tab);

  const tools = '';
  d.el = document.createElement('div');
  d.el.className = 'doc';
  d.el.innerHTML = `<div class="doc-bar">
      <span class="qn">${esc(n.qualifiedName || n.label)}</span><span class="src"></span>${tools}
      <span class="seg">${PREVIEWABLE.has(n.type) ? '<button data-v="preview" title="Design view: the page in the app\'s theme">Preview</button>' : ''}${DIAGRAM.has(n.type) ? '<button data-v="diagram">Diagram</button>' : ''}${FLOWS.has(n.type) ? '<button data-v="steps" title="The flow as a list of steps, top to bottom, with branches indented">Steps</button>' : ''}<button data-v="mdl">MDL</button><button data-v="json">Model JSON</button></span>
      ${n.type === 'page' ? '<button data-a="inapp" title="Open this page in the running app">↗ In app</button>' : ''}
      <button data-a="flag" class="flagbtn" title="Flag the selected element, or the whole document, for an agent to change (F)">⚑ Flag<span class="fc"></span></button>
      <button data-a="reload" title="Reload from the model">Reload</button>
    </div>
    <div class="view" data-view="diagram"></div><div class="view" data-view="preview"></div><div class="view" data-view="steps"></div><div class="view" data-view="mdl"></div><div class="view" data-view="json"></div>`;
  d.el.querySelector('.seg').addEventListener('click', (e) => { const v = e.target.dataset.v; if (v) showView(d, v); });
  d.el.querySelector('[data-a=reload]').addEventListener('click', () => reloadDoc(d));
  d.el.querySelector('[data-a=flag]').addEventListener('click', () => flagSelected(d));
  d.el.querySelector('[data-a=inapp]')?.addEventListener('click', () => openInApp(d));
  $('#docs').appendChild(d.el);
  activate(key);
  showView(d, d.view);
}

// ------------------------------------------------------------ steps (the phone's view of a flow)
//
// The flow read top to bottom, one row per activity, branches indented under their condition,
// built by m/steps.js like the phone's Steps tab. A click selects the activity, as on the diagram:
// the Properties panel shows it, and ⚑ Flag anchors to it.

function objectsOf(doc) {
  const m = new Map();
  const walk = (v) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { if (v.$ID) m.set(v.$ID, v); Object.values(v).forEach(walk); } };
  walk(doc.ObjectCollection);
  return m;
}

// one row of a Steps list; st.op ('+', '-', '~') marks a step added, removed or changed in a comparison
function stepRowHtml(st, { sel = null, pins = null } = {}) {
  const pad = 12 + st.depth * 22;
  const guide = st.depth ? ` style="padding-left:${pad}px;--g:${pad - 12}px"` : ` style="padding-left:${pad}px"`;
  if (st.label) return `<div class="st-lab${st.depth ? ' g' : ''}"${guide}>${esc(st.label)}</div>`;
  const [t, bg, fg] = STEP_KINDS[st.kind] || STEP_KINDS.other;
  const n = pins?.get(st.id);
  const op = { '+': ' op-add', '-': ' op-del', '~': ' op-chg' }[st.op] || '';
  const opWord = { '+': 'added', '-': 'removed', '~': 'changed' }[st.op];
  return `<div class="st-row${st.depth ? ' g' : ''}${st.disabled ? ' off' : ''}${op}${sel === st.id ? ' sel' : ''}" data-id="${esc(st.id)}"${st.bid ? ` data-bid="${esc(st.bid)}"` : ''}${guide} title="${esc(st.title)}${opWord ? ` (${opWord})` : ''}">
    <span class="st-b" style="background:${bg};color:${fg}">${esc(t)}</span>
    <span class="st-t">${esc(oneLine(st.title, 140))}${st.disabled ? ' <i>(disabled)</i>' : ''}</span>
    ${st.detail ? `<span class="st-d">${esc(oneLine(st.detail, 200))}</span>` : ''}
    ${st.op === '~' && st.was ? `<span class="st-was">${esc(oneLine(st.was, 200))}</span>` : st.op === '~' && st.changedProps?.length ? `<span class="st-d st-chg">changed: ${esc(oneLine(st.changedProps.join(', '), 200))}</span>` : ''}
    ${n ? `<span class="st-f" title="${n} open flag${n === 1 ? '' : 's'} here">⚑ ${n}</span>` : opWord ? `<span class="st-op">${opWord}</span>` : ''}</div>`;
}

async function mountSteps(d, host) {
  const u = await getUnit(d);
  const doc = u.doc;
  if (!d.objects) d.objects = objectsOf(doc);
  const pins = new Map();
  for (const f of flags.filter((f) => flagOnDoc(f, d) && LIVE.has(f.status))) {
    for (const a of [f.anchor, ...(f.also || [])]) if (a?.element?.id) pins.set(a.element.id, (pins.get(a.element.id) || 0) + 1);
  }
  const row = (st) => stepRowHtml(st, { sel: d.sel, pins });
  const steps = buildSteps(doc);
  const docText = doc.Documentation ? `<div class="st-doc">${esc(oneLine(doc.Documentation, 600))}</div>` : '';
  host.innerHTML = `<div class="steps-view">${docText}${steps.length ? steps.map(row).join('') : '<div class="empty">No steps: the flow is empty.</div>'}</div>`;
  host.querySelector('.steps-view').addEventListener('click', (e) => {
    const r = e.target.closest('.st-row');
    if (!r) return;
    host.querySelectorAll('.st-row.sel').forEach((x) => x.classList.remove('sel'));
    r.classList.add('sel');
    select(d, r.dataset.id);
  });
  host.querySelector('.steps-view').addEventListener('dblclick', (e) => {
    const r = e.target.closest('.st-row');
    if (r) { d.sel = r.dataset.id; showView(d, 'diagram').then(() => select(d, r.dataset.id)); }
  });
}

function scrollOf(d) {
  const el = d.ek === 'pg' ? d.pview?.querySelector('.structure') : d.canvas;
  return el ? [el.scrollLeft, el.scrollTop] : null;
}
function restoreScroll(d, sc) {
  if (!sc) return;
  requestAnimationFrame(() => { const el = d.ek === 'pg' ? d.pview?.querySelector('.structure') : d.canvas; if (el) [el.scrollLeft, el.scrollTop] = sc; });
}

async function reloadDoc(d, { force = false } = {}) {
  const sc = scrollOf(d);
  d.unit = null; d.loaded = {}; d.editor = null; d.canvas = null; d.preview = null; d.objects = null;
  d.el.querySelector('.stale')?.remove();
  d.el.querySelectorAll('.view').forEach((v) => (v.innerHTML = ''));
  await showView(d, d.view);
  restoreScroll(d, sc);
}

async function getUnit(d) {
  if (d.unit) return d.unit;
  const n = d.node;
  d.unit = await api(`/api/unit?kind=${diagramKind(n)}&qn=${encodeURIComponent(n.qualifiedName || n.label)}`);
  d.el.querySelector('.src').textContent = d.unit.file;
  return d.unit;
}

async function showView(d, v) {
  d.view = v;
  saveTabs();
  d.el.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  d.el.querySelectorAll('.view').forEach((x) => x.classList.toggle('on', x.dataset.view === v));
  const hint = d.el.querySelector('.tools.hint');
  if (hint) hint.hidden = v === 'steps';
  const host = d.el.querySelector(`[data-view=${v}]`);
  if (d.loaded[v]) return;
  d.loaded[v] = true;
  host.innerHTML = '<div class="empty spin">Loading</div>';
  try {
    const n = d.node;
    if (v === 'diagram') {
      const u = await getUnit(d);
      if (d.ek === 'pg') await mountPage(d, host);
      else if (d.ek) {
        mountDiagram(d, host);
        if (n.type === 'entity') focusEntity(d, n.label);
      } else host.replaceChildren(renderPage(u.doc, (o) => showProps(o)));
      if (d.key === active && d.ek && !(n.type === 'entity')) select(d, d.sel || null);
    } else if (v === 'preview') {
      const u = await getUnit(d);
      const current = () => u.doc;
      if (!d.objects) d.objects = renderPage(current(), () => {}, { editable: false }).objects;
      d.preview = mountPreview(host, { getDoc: current, kind: n.type, api, onSelect: (id, ev) => { if ((ev?.metaKey || ev?.ctrlKey) && id) { const o = d.objects?.get(id); const t = o && targetsOf(d, o)[0]; if (t) return openAt(t.node, t.via.split('.').length === 3 ? t.via : null); } select(d, id); } });
      d.preview.select(d.sel || null);
      if (d.key === active) linksInProps(d);
    } else if (v === 'mdl') {
      const r = await api(`/api/describe?kind=${n.type === 'domainmodel' ? '' : n.type}&qn=${encodeURIComponent(n.qualifiedName || '')}`);
      d.editor = createEditor(n.type === 'domainmodel' ? '-- A domain model has no single MDL document; open an entity or association.\n' : r.text, null, { readOnly: true });
      host.replaceChildren(d.editor.el);
    } else if (v === 'steps') {
      await mountSteps(d, host);
      d.loaded.steps = false; // always rebuild: it reflects new flags
    } else if (v === 'json') {
      const u = await getUnit(d);
      const pre = document.createElement('pre');
      pre.style.cssText = 'margin:0;padding:10px;overflow:auto;height:100%;font:12px/1.45 var(--mono)';
      pre.textContent = JSON.stringify(u.doc, null, 2);
      host.replaceChildren(pre);
    }
  } catch (e) {
    d.loaded[v] = false;
    host.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

function activate(key) {
  if (key && key !== active) recordNav(key);
  active = key;
  for (const [k, d] of docs) { d.tab.classList.toggle('active', k === key); d.el.classList.toggle('active', k === key); }
  $('.empty', $('#docs')).style.display = docs.size ? 'none' : '';
  renderFlags();
  renderProblems();
  saveTabs();
  const d = activeDoc();
  if (d?.sel && d.finalDoc) select(d, d.sel); else { showProps(null); if (d) { linksInProps(d); infoInProps(d); problemsInProps(d); flagsInProps(d); } }
}

function closeDoc(key) {
  const d = docs.get(key);
  d.tab.remove(); d.el.remove(); docs.delete(key);
  openFlagLast = null;
  activate(docs.size ? [...docs.keys()].pop() : null);
}

// ------------------------------------------------------------ diagrams

function mountDiagram(d, host) {
  const c = document.createElement('div');
  c.className = 'canvas';
  c.tabIndex = 0;
  d.canvas = c;
  host.replaceChildren(c);
  c.addEventListener('pointerdown', (e) => onPointerDown(d, e));
  renderDiagram(d);
  if (d.ek === 'mf' && !d.handles) loadHandles(d).catch(() => {});
}

function renderDiagram(d) {
  if (d.ek === 'pg') return renderPageView(d);
  const doc = d.unit.doc;
  d.finalDoc = doc;
  const r = d.ek === 'mf' ? renderMicroflow(doc, activityOutputs(doc, projectTypes)) : renderDomainModel(doc);
  const c = d.canvas;
  if (d.offset) { c.scrollLeft += r.offset[0] - d.offset[0]; c.scrollTop += r.offset[1] - d.offset[1]; }
  const sl = c.scrollLeft, st = c.scrollTop;
  c.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${r.w}" height="${r.h}" viewBox="0 0 ${r.w} ${r.h}">
    <defs>
      <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#5b6675"/></marker>
      <marker id="arrErr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#d92d20"/></marker>
    </defs>${r.markup}</svg>${r.empty ? `<div class="canvas-note">${esc(r.empty)}</div>` : ''}`;
  c.scrollLeft = sl; c.scrollTop = st;
  d.offset = r.offset;
  d.objects = r.objects;
  if (d.sel) c.querySelector(`[data-id="${CSS.escape(d.sel)}"]`)?.classList.add('sel');
  drawPins(d);
}

// canvas pixel → model coordinate
function modelPoint(d, e) {
  const r = d.canvas.getBoundingClientRect();
  return [e.clientX - r.left + d.canvas.scrollLeft - d.offset[0], e.clientY - r.top + d.canvas.scrollTop - d.offset[1]];
}

function focusEntity(d, name) {
  const e = (d.finalDoc.Entities || []).find((x) => x.Name === name);
  if (!e) return;
  const [x, y] = pt(e.Location);
  requestAnimationFrame(() => { d.canvas.scrollLeft = x + d.offset[0] - 200; d.canvas.scrollTop = y + d.offset[1] - 120; });
  select(d, e.$ID);
}

function select(d, id) {
  selectPanel(d, id);
  linksInProps(d);
  infoInProps(d);
  problemsInProps(d);
  flagsInProps(d);
}

function selectPanel(d, id) {
  d.sel = id;
  d.preview?.select(id);
  d.canvas?.querySelectorAll('.sel').forEach((n) => n.classList.remove('sel'));
  if (id) d.canvas?.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.add('sel');
  const o = id ? d.objects?.get(id) : null;
  if (d.ek === 'dm' && o?.$Type === 'DomainModels$EntityImpl') return entityForm(d, o);
  if (d.ek === 'dm' && o?.$Type === 'DomainModels$Association') return assocForm(d, o);
  if (d.ek === 'mf' && o) return activityPanel(d, o);
  if (d.ek === 'pg') return o ? widgetPanel(d, o) : pagePanel(d);
  showProps(o);
}


function onPointerDown(d, e) {
  if (e.button !== 0) return;
  const g = e.target.closest('[data-id]');
  select(d, g ? g.dataset.id : null);
}








// removing a pending "add" also removes every later edit that depends on it




// ------------------------------------------------------------ microflow activities

// statements typed into a branch or body field, one per line, indented

// Each palette entry: fields for the dialog, and a builder that turns them into one MDL statement.

async function loadHandles(d) {
  const r = await api(`/api/describe?kind=${d.node.type}&qn=${encodeURIComponent(d.node.qualifiedName)}&handles=1`);
  const records = r.ok ? parseHandles(r.text) : [];
  d.handles = { ok: records.length > 0, map: handleMap(d.unit.doc, records), types: varTypes(r.text), vars: [...new Set((r.text.match(/\$[A-Za-z_]\w*/g) || []).map((v) => v.slice(1)))].sort() };
  return d.handles;
}


// Where on a flow mxcli can insert: after its origin when that is a plain activity with one way
// out, else before its destination when that has one way in. Decisions and merges are refused by
// ALTER, so they are refused here first, with the reason.



// the loop whose body holds this object, if any




function activityPanel(d, o) {
  const h = d.handles?.map.get(o.$ID);
  const isLoop = h && (h.kind === 'loop' || h.kind === 'while');
  const stmt = (isLoop ? h.body : h?.kind === 'activity' ? h.stmt : h?.block) ?? '';
  $('#props').innerHTML = `<h4>${esc(String(o.$Type || '').replace('$', ' › '))}</h4>
    ${stmt ? `<div class="muted" style="font-size:11px">${isLoop ? 'Loop body' : 'MDL'}</div><div class="stmt-pre">${esc(stmt)}</div>` : ''}
    <details style="margin-top:12px"><summary>All properties</summary>${rawProps(o)}</details>`;
}

// ------------------------------------------------------------ properties

// the variables a flow has, with their type where describe says it (declare / create / parameter)
function varTypes(text) {
  const t = {};
  for (const m of text.matchAll(/\$(\w+)\s*:\s*([\w.]+)/g)) t[m[1]] ??= m[2];
  for (const m of text.matchAll(/\$(\w+) = create ([\w.]+)/g)) t[m[1]] ??= m[2];
  for (const m of text.matchAll(/declare \$(\w+) ([\w.]+\.[\w.]+)/g)) t[m[1]] ??= m[2];
  for (const m of text.matchAll(/retrieve \$(\w+) from ([A-Z]\w*\.\w+)/g)) t[m[1]] ??= m[2];
  return t;
}

// ------------------------------------------------------------ pages and snippets



// A free name like ctnName3: from the toolbox prefix (plus a word from the caption or attribute),
// unused on the page as stored and as pending.

async function mountPage(d, host) {
  await getUnit(d);
  const r = await api(`/api/describe?kind=${d.node.type}&qn=${encodeURIComponent(d.node.qualifiedName)}`);
  d.pmdl = r.ok ? parsePageMdl(r.text) : { widgets: new Map(), header: '' };
  d.pmdlText = r.ok ? r.text : '';
  d.params = [...(r.text.match(/Params:\s*\(([^)]*)\)/)?.[1].matchAll(/\$(\w+)\s*:/g) || [])].map((m) => '$' + m[1]);
  const wrap = document.createElement('div');
  wrap.className = 'pagecanvas';
  d.canvas = wrap;
  host.replaceChildren(wrap);
  const view = document.createElement('div');
  view.className = 'pview';
  wrap.appendChild(view);
  d.pview = view;
  renderPageView(d);
}

function renderPageView(d) {
  const doc = d.unit.doc;
  d.finalDoc = doc;
  if (d.preview && d.view === 'preview') d.preview.reload(); else if (d.preview) d.loaded.preview = false;
  const st = d.pview.querySelector('.structure');
  const scroll = st ? st.scrollTop : 0;
  const box = renderPage(doc, (o) => select(d, o ? o.$ID : null), { editable: false });
  d.objects = box.objects;
  d.pview.replaceChildren(box);
  box.scrollTop = scroll;
  if (d.sel) box.querySelector(`[data-id="${CSS.escape(d.sel)}"]`)?.classList.add('sel');
  drawPins(d);
}

// Attributes of the entity a new widget would sit in: the target's own context for INTO, else
// its parent's.





// Undo a pending insert, and every later edit aimed at a widget it declared.


// Which simple properties a widget kind has: [MDL key, label, kind of value]
const PROP_SETS = {
  button: [['Caption', 'Caption', 's'], ['ButtonStyle', 'Button style', ['Default', 'Primary', 'Success', 'Info', 'Warning', 'Danger']]],
  text: [['Content', 'Text', 's'], ['RenderMode', 'Render as', ['Text', 'Paragraph', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']]],
  input: [['Label', 'Label', 's']],
};

function widgetPanel(d, o) {
  const body = $('#props');
  const name = o.Name;
  const w = name ? d.pmdl.widgets.get(name) : null;
  body.innerHTML = `<h4>${esc(w?.kind || o.__kind || String(o.$Type).split('$').pop())} ${esc(name || '')}</h4>
    ${w ? `<div class="sub">MDL</div><pre class="mdlsnip">${esc(w.text)}</pre>` : ''}
    ${w?.entity ? `<p class="muted" style="font-size:11px">In context: ${esc(w.entity)}</p>` : ''}
    <details${w ? '' : ' open'}><summary>All properties</summary>${rawProps(o)}</details>`;
}

function pagePanel(d) {
  const title = /^\s*Title:\s*('(?:[^']|'')*')/m.exec(d.pmdl.header)?.[1];
  $('#props').innerHTML = `<h4>${d.node.type === 'snippet' ? 'Snippet' : 'Page'}</h4>
    ${title ? `<table><tr><td>Title</td><td>${esc(unquote(title))}</td></tr></table>` : ''}
    <p class="muted">${d.params.length ? 'Parameters: ' + esc(d.params.join(', ')) : 'No parameters.'}</p>
    <p class="muted">Select a widget to see its MDL and properties.</p>`;
}

function rawProps(o, depth = 0) {
  const row = (k, v) => `<tr><td>${esc(k)}</td><td>${esc(typeof v === 'string' ? v : JSON.stringify(v))}</td></tr>`;
  const scal = [], nest = [];
  for (const [k, v] of Object.entries(o)) {
    if (k === '$Type' || k === '$ID') continue;
    if (v && typeof v === 'object') nest.push([k, v]); else scal.push(row(k, v));
  }
  let h = `<table>${scal.join('')}</table>`;
  if (depth < 4) {
    for (const [k, v] of nest) {
      if (Array.isArray(v) && !v.length) continue;
      const label = Array.isArray(v) ? `${k} [${v.length}]` : `${k} · ${String(v.$Type || '').split('$').pop()}`;
      h += `<details><summary>${esc(label)}</summary><div style="padding-left:8px">${
        Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' ? `<details><summary>${esc(String(x.$Type || '').split('$').pop())} ${esc(x.Name || '')}</summary>${rawProps(x, depth + 1)}</details>` : esc(x))).join('') : rawProps(v, depth + 1)
      }</div></details>`;
    }
  }
  return h;
}

function showProps(o) {
  const body = $('#props');
  if (!o) { body.innerHTML = '<p class="muted">Select an element in a diagram.</p>'; return; }
  body.innerHTML = `<h4>${esc(String(o.$Type || '').replace('$', ' › '))}</h4><div class="muted" style="font-size:11px;margin-bottom:6px">${esc(o.$ID)}</div>${rawProps(o)}`;
}

function attrTypeLabel(a) {
  const t = a.NewType || a.Type || {};
  const k = String(t.$Type || '').split('$').pop().replace(/AttributeType$/, '');
  if (k === 'String') return t.Length ? `String(${t.Length})` : 'String';
  if (k === 'Enumeration') return 'Enum ' + String(t.Enumeration).split('.').pop();
  return k;
}

function entityForm(d, e) {
  $('#props').innerHTML = `<h4>Entity ${esc(e.Name)}</h4>
    <div class="sub">Attributes</div>
    <table class="attrs">${(e.Attributes || []).map((a) => `<tr><td>${esc(a.Name)}</td><td class="muted">${esc(attrTypeLabel(a))}</td></tr>`).join('') || '<tr><td class="muted">none</td></tr>'}</table>
    <details style="margin-top:12px"><summary>All properties</summary>${rawProps(e)}</details>`;
}

function assocForm(d, a) {
  const name = (id) => d.finalDoc.Entities.find((e) => e.$ID === id)?.Name ?? '?';
  $('#props').innerHTML = `<h4>Association ${esc(a.Name)}</h4>
    <table><tr><td>From (owner)</td><td>${esc(name(a.ParentPointer))}</td></tr><tr><td>To</td><td>${esc(name(a.ChildPointer))}</td></tr>
    <tr><td>Type</td><td>${esc(a.Type)}</td></tr><tr><td>Owner</td><td>${esc(a.Owner)}</td></tr></table>
    <details style="margin-top:12px"><summary>All properties</summary>${rawProps(a)}</details>`;
}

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
  localStorage.setItem('mxide.bottomMin', min ? '1' : '0');
  const b = document.querySelector('.bt-min');
  b.textContent = min ? '▴' : '▾';
  b.title = min ? 'Open the panel' : 'Collapse the panel to its tabs';
  if (booted) setHash();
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
bottomHeight(+localStorage.getItem('mxide.bottomH') || 200);
document.querySelector('.bt-min').addEventListener('click', () => setBottomMin(!document.querySelector('.editor-area').classList.contains('bmin')));
setBottomMin(localStorage.getItem('mxide.bottomMin') !== '0');
document.querySelector('.bt-size').addEventListener('click', () => setBottom(!document.querySelector('.editor-area').classList.contains('bmax')));
document.querySelector('.bt-grip').addEventListener('pointerdown', (e) => {
  const grip = e.currentTarget, area = document.querySelector('.editor-area');
  const bottom = area.getBoundingClientRect().bottom;
  grip.setPointerCapture(e.pointerId); grip.classList.add('drag');
  const move = (ev) => localStorage.setItem('mxide.bottomH', bottomHeight(bottom - ev.clientY));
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





// ------------------------------------------------------------ flags (notes for an agent)
//
// A flag pins a note to a document or one element in it and queues it in docs/flags/ for the
// /work-flags skill. Elements are anchored the way ALTER addresses them: entities, attributes and
// associations by name, widgets by name, activities by handle (and their model id while it lasts).

let flags = [];
let flagSig = '';
let flagFilter = 'open';
const openFlag = new Set();
const LIVE = new Set(['open', 'in-progress', 'needs-info']);
const STATUS_LABEL = { open: 'Open', 'in-progress': 'Agent working', 'needs-info': 'Needs you', done: 'Done', wontfix: "Won't fix" };
// The review model, shared with the phone: a done flag waits in To review until you say Looks good
// (the server stamps f.reviewed) or Not quite (it reopens with your note). Closed = approved or won't fix.
const toReview = (f) => f.status === 'done' && !f.reviewed;
const isClosed = (f) => (f.status === 'done' && !!f.reviewed) || f.status === 'wontfix';
// committed (a Flag: trailer) more than 10 minutes ago, but the agent never closed it
const notClosed = (f) => f.status === 'in-progress' && !!f.commit?.at && Date.now() - Date.parse(f.commit.at) > 10 * 60000;
const attention = (list) => list.filter((f) => f.status === 'needs-info' || toReview(f) || notClosed(f)).length;
const stateOf = (f) => notClosed(f) ? ['notclosed', 'Not closed'] : toReview(f) ? ['review', 'To review'] : f.status === 'done' ? ['reviewed', 'Approved'] : stalled(f) ? ['stalled', 'Stalled'] : [f.status, STATUS_LABEL[f.status]];
const DM_TYPES = new Set(['domainmodel', 'entity', 'association']);
let projectName = '', appName = 'the app';
const projectAnchor = () => ({ type: 'project', qn: projectName.replace(/\.mpr$/, ''), module: '' });

// "In progress" is only what the flag file says: a terminal session can claim a flag and stop.
// With no IDE run on it and nothing written for 20 minutes, it may be stalled (as on the phone).
const STALL_MS = 20 * 60000;
const agentOnFlag = (f) => agent.running && (!agent.ids?.length || agent.ids.includes(f.id));
const stalled = (f) => f.status === 'in-progress' && !notClosed(f) && !agentOnFlag(f) && Date.now() - Date.parse(f.updated || f.created) > STALL_MS;
// unread agent messages: how many each flag had when you last opened it here
const agentCount = (f) => (f.thread || []).filter((m) => m.by === 'agent').length;
const seenMsgs = (() => { try { return JSON.parse(localStorage.getItem('mxide.seenMsgs')) || null; } catch { return null; } })() || {};
const unread = (f) => f.id in seenMsgs && agentCount(f) > seenMsgs[f.id];
function seedSeen(list) {
  const first = !localStorage.getItem('mxide.seenMsgs');
  let changed = first;
  for (const f of list) if (!(f.id in seenMsgs)) { seenMsgs[f.id] = first ? agentCount(f) : 0; changed = true; }
  if (changed) localStorage.setItem('mxide.seenMsgs', JSON.stringify(seenMsgs));
}
function markRead(f) {
  if (seenMsgs[f.id] === agentCount(f)) return false;
  seenMsgs[f.id] = agentCount(f);
  localStorage.setItem('mxide.seenMsgs', JSON.stringify(seenMsgs));
  return true;
}

async function pollFlags() {
  try {
    const list = await api('/api/flags');
    const sig = JSON.stringify(list.map((f) => [f.id, f.updated, f.commit?.hash]));
    if (sig === flagSig) return;
    flagSig = sig;
    notifyFlagChanges(flags, list);
    seedSeen(list);
    flags = list;
    renderFlags();
    for (const d of docs.values()) drawPins(d);
    const d = activeDoc();
    if (d && d.view === 'diagram' && d.finalDoc) flagsInProps(d);
  } catch { /* server restarting */ }
}

function docAnchor(d) {
  const n = d.node;
  return { type: n.type, qn: n.qualifiedName || n.label, module: moduleOf(d) };
}

function flagOnDoc(f, d) {
  const a = f.anchor.doc;
  if (d.ek === 'dm') return DM_TYPES.has(a.type) && a.module === moduleOf(d) && (f.anchor.element || a.type === d.node.type && a.qn === (d.node.qualifiedName || d.node.label));
  return a.type === d.node.type && a.qn === (d.node.qualifiedName || d.node.label);
}

const firstLine = (s) => String(s || '').trim().split('\n')[0].slice(0, 80);

// The selected element as an anchor, with its current MDL where the IDE already has it.
function selectedElement(d) {
  if ((d.view !== 'diagram' && d.view !== 'steps') || !d.sel) return null;
  const o = d.objects?.get(d.sel);
  if (!o || String(o.$ID).startsWith('new-') || o.__pending === 'new') return null;
  const t = String(o.$Type || '');
  if (d.ek === 'dm') {
    if (t === 'DomainModels$EntityImpl') return { element: { kind: 'entity', name: o.Name, id: o.$ID }, attrs: (o.Attributes || []).map((a) => a.Name) };
    if (/Association$/.test(t)) return { element: { kind: 'association', name: o.Name, id: o.$ID } };
    return null;
  }
  if (d.ek === 'mf') {
    const h = d.handles?.map.get(o.$ID);
    const stmt = h ? (h.kind === 'activity' ? h.stmt : h.block || h.body) : '';
    return { element: { kind: 'activity', id: o.$ID, handle: h?.handle, label: firstLine(stmt) || t.split('$').pop() }, snapshot: stmt || '' };
  }
  if (d.ek === 'pg') {
    const w = o.Name ? d.pmdl?.widgets.get(o.Name) : null;
    return { element: { kind: 'widget', name: o.Name || undefined, id: o.Name ? undefined : o.$ID, label: w?.kind || t.split('$').pop() }, snapshot: w?.text || '' };
  }
  return null;
}

function flagSelected(d) {
  const sel = selectedElement(d);
  return flagDialog(d, sel);
}

function flagDialog(d, sel, prefill = {}) {
  const doc = docAnchor(d);
  const basket = (d.basket || []).filter((x) => !sel || anchorKey(x.element) !== anchorKey(sel.element));
  if (!sel && basket.length) sel = basket.shift();
  const where = sel ? `${sel.element.kind} ${sel.element.name || sel.element.handle || sel.element.label} in ${doc.qn}${basket.length ? ` + ${basket.length} more` : ''}` : `${d.node.type} ${doc.qn} (the whole document)`;
  return flagDialogCore({ doc, where, sel, also: basket.map((x) => x.element), prefill, attrs: basket.length ? null : sel?.attrs })
    .then((flag) => { if (flag && d.basket?.length) { d.basket = []; markBasket(d); } return flag; });
}

const anchorKey = (e) => (e ? `${e.kind}:${e.name || ''}:${e.id || ''}:${e.handle || ''}` : '');

// The dialog itself: `doc` and `sel` (the main element, with its snapshot) make the anchor;
// `also` adds more elements; `context` says where it was raised from (a review, a problem).
function flagDialogCore({ doc, where, sel, also = [], context = null, snapshot = null, prefill = {}, attrs = null }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'ask flagdlg';
    dlg.innerHTML = `<form><h3>⚑ Flag for the agent</h3>
      <p class="where">${esc(where)}</p>
      ${attrs?.length ? `<label>Attribute <select name="attr"><option value="">(the entity as a whole)</option>${attrs.map((a) => `<option>${esc(a)}</option>`).join('')}</select></label>` : ''}
      <label>Kind <select name="kind"><option value="change">Change: make it do something different</option><option value="bug">Bug: it is wrong</option><option value="question">Question: explain or advise</option></select></label>
      <label>Note <textarea name="note" rows="6" required placeholder="What should change, and why. Write it as you would to a colleague.">${esc(prefill.note || '')}</textarea></label>
      <p class="hint">${context ? 'The review context (commits, before and after) is attached.' : sel ? 'The element’s current MDL is attached, so the agent sees what you saw.' : 'Select an element on the diagram first to flag just that; Shift+F adds more elements to one flag.'} Run /work-flags in Claude Code, or use Send to agent in the Flags tab.</p>
      <menu><button type="button" data-a="cancel">Cancel</button><button class="primary">Flag</button></menu></form>`;
    document.body.appendChild(dlg);
    let done = false;
    const finish = (v) => { if (done) return; done = true; dlg.close(); dlg.remove(); resolve(v); };
    dlg.querySelector('[data-a=cancel]').addEventListener('click', () => finish(null));
    dlg.addEventListener('cancel', () => finish(null));
    dlg.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      let element = sel?.element || null;
      if (f.attr) element = { kind: 'attribute', entity: element.name, name: f.attr, id: element.id };
      try {
        const flag = await api('/api/flags', { kind: f.kind, note: f.note, anchor: { doc, element }, also, context, snapshot: snapshot ?? (f.attr ? '' : sel?.snapshot || '') });
        finish(flag);
        flagSig = '';
        await pollFlags();
        showPanel('flags');
      } catch (err) { alert(err.message); }
    });
    if (prefill.kind) dlg.querySelector('[name=kind]').value = prefill.kind;
    dlg.showModal();
    dlg.querySelector('textarea').focus();
  });
}

// Shift+F puts the selected element in this document's flag group; F then flags them together.
function toggleBasket(d) {
  const sel = selectedElement(d);
  if (!sel) return;
  d.basket = d.basket || [];
  const k = anchorKey(sel.element);
  const i = d.basket.findIndex((x) => anchorKey(x.element) === k);
  if (i >= 0) d.basket.splice(i, 1); else d.basket.push(sel);
  markBasket(d);
}
function markBasket(d) {
  d.canvas?.querySelectorAll('.in-basket').forEach((x) => x.classList.remove('in-basket'));
  for (const x of d.basket || []) {
    const id = anchorObjectId(d, x.element);
    if (id) d.canvas?.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.add('in-basket');
  }
  const b = d.el.querySelector('.flagbtn');
  if (b) b.dataset.basket = d.basket?.length ? `${d.basket.length} grouped` : '';
}

// the diagram object an anchored element is drawn as, or null if it is not on this diagram
function anchorObjectId(d, e) {
  if (!e || !d.finalDoc) return null;
  if (d.ek === 'dm') {
    if (e.kind === 'entity' || e.kind === 'attribute') return (d.finalDoc.Entities || []).find((x) => x.Name === (e.entity || e.name))?.$ID ?? null;
    if (e.kind === 'association') return [...(d.finalDoc.Associations || []), ...(d.finalDoc.CrossAssociations || [])].find((x) => x.Name === e.name)?.$ID ?? null;
    return null;
  }
  if (d.ek === 'mf') {
    if (e.id && d.objects?.has(e.id)) return e.id;
    if (e.handle && d.handles?.map) for (const [id, h] of d.handles.map) if (h.handle === e.handle) return id;
    return null;
  }
  if (d.ek === 'pg') {
    if (e.name) return d.pview?.querySelector(`[data-name="${CSS.escape(e.name)}"]`)?.dataset.id ?? null;
    return e.id && d.objects?.has(e.id) ? e.id : null;
  }
  return null;
}

function drawPins(d) {
  if (!d.el) return;
  const mine = flags.filter((f) => flagOnDoc(f, d));
  const live = mine.filter((f) => LIVE.has(f.status));
  const fc = d.el.querySelector('.flagbtn .fc');
  if (fc) fc.textContent = live.length ? ` ${live.length}` : '';
  if (!d.canvas || d.view !== 'diagram' && !d.canvas.isConnected) return;
  d.canvas.querySelectorAll('.pin').forEach((p) => p.remove());
  d.canvas.querySelectorAll('.flagged').forEach((p) => p.classList.remove('flagged'));
  const byObj = new Map();
  for (const f of mine) {
    if (!f.anchor.element) continue;
    if (!LIVE.has(f.status) && !(f.status === 'done' && Date.now() - Date.parse(f.updated) < 7 * 864e5)) continue;
    for (const e of [f.anchor.element, ...(f.also || [])]) {
      const id = anchorObjectId(d, e);
      if (id && !(byObj.get(id) || []).includes(f)) (byObj.get(id) || byObj.set(id, []).get(id)).push(f);
    }
  }
  for (const [id, fl] of byObj) {
    const el = d.canvas.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (!el) continue;
    const st = fl.some((f) => f.status === 'needs-info') ? 'needs-info' : fl.some((f) => LIVE.has(f.status)) ? 'open' : 'done';
    const pin = document.createElement('button');
    pin.className = `pin s-${st}`;
    pin.textContent = '⚑' + (fl.length > 1 ? fl.length : '');
    pin.title = fl.map((f) => `${stateOf(f)[1]}: ${firstLine(f.note)}`).join('\n');
    pin.addEventListener('pointerdown', (e) => e.stopPropagation());
    pin.addEventListener('click', (e) => { e.stopPropagation(); fl.forEach((f) => openFlag.add(f.id)); flagFilter = fl.some((f) => !isClosed(f)) ? 'open' : 'all'; showPanel('flags'); renderFlags(fl[0].id); });
    if (d.ek === 'pg') {
      el.classList.add('flagged');
      (el.querySelector(':scope > .wh') || el).appendChild(pin);
    } else {
      const b = el.getBoundingClientRect(), c = d.canvas.getBoundingClientRect();
      pin.style.left = `${b.right - c.left + d.canvas.scrollLeft - 9}px`;
      pin.style.top = `${b.top - c.top + d.canvas.scrollTop - 11}px`;
      d.canvas.appendChild(pin);
    }
  }
  drawProblemPins(d);
  if (d.basket?.length) markBasket(d);
}

// flags on the selected element (or the document) at the foot of the Properties pane
function flagsInProps(d) {
  if (!d || d.key !== active) return;
  const body = $('#props');
  body.querySelector('.flagbox')?.remove();
  const sel = selectedElement(d);
  const id = sel ? anchorObjectId(d, sel.element) : null;
  const here = flags.filter((f) => flagOnDoc(f, d) && (sel ? f.anchor.element && anchorObjectId(d, f.anchor.element) === id : !f.anchor.element));
  const box = document.createElement('div');
  box.className = 'flagbox';
  box.innerHTML = `<div class="sub">Flags</div>${here.map((f) => `<div class="fl s-${f.status}" data-id="${f.id}"><span class="chip">${esc(stateOf(f)[1])}</span> ${esc(firstLine(f.note))}</div>`).join('') || '<p class="muted" style="margin:2px 0 6px">None.</p>'}
    <button data-a="flag">⚑ Flag ${sel ? 'this ' + esc(sel.element.kind) : 'this document'}…</button>`;
  box.querySelector('[data-a=flag]').addEventListener('click', () => flagDialog(d, sel));
  box.querySelectorAll('.fl').forEach((x) => x.addEventListener('click', () => { openFlag.add(x.dataset.id); flagFilter = 'all'; showPanel('flags'); renderFlags(x.dataset.id); }));
  body.appendChild(box);
}

const anchorLabel = (a) => {
  const e = a.element;
  const doc = a.doc.qn;
  if (a.doc.type === 'project') return `${doc} (the whole app)`;
  if (!e) return doc;
  const what = e.kind === 'attribute' ? `${e.entity}.${e.name}` : e.kind === 'activity' ? (e.label || e.handle) : e.name || e.label;
  return `${doc} › ${e.kind} ${what}`;
};
const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};

function renderFlags(focusId) {
  const live = flags.filter((f) => !isClosed(f));
  const waiting = attention(flags);
  $('#flagCount').textContent = live.length;
  $('#flagCount').classList.toggle('pending', live.length > 0 && !waiting);
  $('#flagCount').classList.toggle('bad', waiting > 0);
  $('#flagCount').title = waiting ? `${waiting} waiting on you (an answer or a review)` : '';
  // Open is grouped as the phone's Inbox is, in the order you act on them; the others newest first
  const newest = (a, b) => (b.updated || '').localeCompare(a.updated || '');
  const GROUPS = [['Waiting on you', (f) => f.status === 'needs-info'], ['To review', toReview], ['Fix committed, not closed', notClosed],
    ['Stalled', stalled], ['Agent working', (f) => f.status === 'in-progress' && !notClosed(f) && !stalled(f)], ['Open', (f) => f.status === 'open']];
  const grouped = flagFilter === 'open' ? GROUPS.map(([h, t]) => [h, live.filter(t).sort(newest)]).filter(([, l]) => l.length)
    : [[null, flags.filter((f) => flagFilter === 'all' || isClosed(f)).sort(newest)]];
  const shown = grouped.flatMap(([, l]) => l);
  const heads = new Map(grouped.filter(([h]) => h).map(([h, l]) => [l[0].id, `${h} (${l.length})`]));
  const p = $('#panel-flags');
  const keepScroll = p.scrollTop;
  p.innerHTML = `<div class="chg-bar"><span class="seg">${[['open', `Open (${live.length})`], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => `<button data-filter="${k}" class="${flagFilter === k ? 'on' : ''}">${l}</button>`).join('')}</span>
      <button data-a="flag-app" title="A flag on the app as a whole, not on one document">⚑ Flag the app</button>
      <button data-a="notify" title="Desktop notifications when the agent asks something or finishes a flag">${notifyOn() ? '🔔 On' : '🔕 Notify me'}</button>
      <span class="muted" style="align-self:center">F flags the selection; Shift+F groups.</span></div>
    ${shown.length ? `<ul class="flags">${shown.map((f) => `${heads.has(f.id) ? `<li class="fgroup">${esc(heads.get(f.id))}</li>` : ''}<li class="flag s-${f.status} st-${stateOf(f)[0]}${openFlag.has(f.id) ? ' open' : ''}" data-id="${f.id}">
      <div class="fh"><span class="chip">${esc(stateOf(f)[1])}</span>${unread(f) ? '<span class="chip unread">New reply</span>' : ''}<span class="kind">${esc(f.kind)}</span>
        <a href="#" data-a="goto" title="Open it">${esc(anchorLabel(f.anchor))}</a><span class="note1">${esc(firstLine(f.note))}</span><span class="muted when">${ago(f.updated)}</span></div>
      <div class="fb">
        ${stalled(f) ? `<div class="stallbar">It says in progress, but nothing has been written for ${ago(f.updated || f.created).replace(' ago', '')}. A terminal session may have claimed it and stopped. <button data-s="open">Put back to open</button></div>` : ''}
        <div class="note">${esc(f.note)}</div>${f.screenshot ? `<a href="/api/flags/${f.id}/screenshot" target="_blank" title="What the tester saw"><img src="/api/flags/${f.id}/screenshot" alt="Screenshot from the app" style="max-width:100%;max-height:220px;border:1px solid #d0d5dd;border-radius:6px;margin:4px 0"></a>` : ''}${f.context?.via === 'feedback button' ? `<div class="muted">From the in-app Feedback button${f.context.user ? ` · ${esc(f.context.user)}` : ''}${f.context.title ? ` · on “${esc(f.context.title)}”` : ''}</div>` : ''}
        ${f.thread.map((m) => `<div class="msg ${m.by}"><b>${m.by === 'agent' ? 'Agent' : 'You'}</b> <span class="muted">${ago(m.at)}</span><div>${esc(m.text)}</div></div>`).join('')}
        ${f.resolution?.summary ? `<div class="msg agent fix"><b>The fix</b> <span class="muted">${ago(f.resolution.at)}</span><div>${esc(f.resolution.summary)}</div></div>` : ''}
        ${f.commit ? `<div class="msg agent"><b>Commit</b> <code>${esc(f.commit.hash)}</code> ${esc(f.commit.subject)}</div>` : ''}
        ${f.snapshot ? `<details><summary>MDL when flagged</summary><pre class="mdlsnip">${esc(f.snapshot)}</pre></details>` : ''}
        <form class="reply"><textarea name="t" rows="2" placeholder="${f.status === 'needs-info' ? 'Answer the agent’s question…' : 'Add a note…'}"></textarea><button>${f.status === 'needs-info' ? 'Answer' : 'Add'}</button></form>
        ${f.reviewed ? `<div class="muted">You approved this ${ago(f.reviewed)}.</div>` : ''}
        ${toReview(f) ? `<div class="verdict"><span>${f.commit || wantsPending(f) ? 'Check the change, then:' : 'Done, with no commit naming it. Then:'}</span><button data-a="cmp" class="primary">Review the change</button><button data-a="good" class="ok">✓ Looks good</button><button data-a="nq">Not quite…</button></div>` : ''}
        <div class="btns">${toReview(f) ? '' : `<button data-a="cmp">${f.commit || wantsPending(f) ? 'Review the change' : 'Before / after'}</button>`}${LIVE.has(f.status) ? '<button data-s="done">Mark done</button><button data-s="wontfix">Won’t fix</button>' : toReview(f) ? '<button data-s="wontfix">Won’t fix</button>' : '<button data-s="open">Reopen</button>'}<button data-a="del" class="danger">Delete</button><span class="muted">${esc(f.id)}</span></div>
      </div></li>`).join('')}</ul>` : `<div class="ok muted">${flagFilter === 'open' ? 'Nothing open and nothing to review.' : 'Nothing here.'}</div>`}`;
  p.scrollTop = keepScroll;
  p.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => { flagFilter = b.dataset.filter; renderFlags(); }));
  p.querySelector('[data-a=notify]').addEventListener('click', toggleNotify);
  p.querySelector('[data-a=flag-app]').addEventListener('click', () => flagDialogCore({ doc: projectAnchor(), where: `${projectAnchor().qn} (the whole app)`, sel: null }));
  p.querySelectorAll('li.flag').forEach((li) => {
    const id = li.dataset.id, f = flags.find((x) => x.id === id);
    li.querySelector('.fh').addEventListener('click', (e) => {
      if (e.target.closest('[data-a=goto]')) return;
      openFlag.has(id) ? openFlag.delete(id) : openFlag.add(id);
      li.classList.toggle('open');
      if (openFlag.has(id) && markRead(f)) li.querySelector('.chip.unread')?.remove();
      openFlagLast = openFlag.has(id) ? id : null;
      setHash();
    });
    li.querySelector('[data-a=goto]').addEventListener('click', (e) => { e.preventDefault(); gotoFlag(f); });
    li.querySelectorAll('[data-a=cmp]').forEach((b) => b.addEventListener('click', () => compareFlag(f)));
    li.querySelector('[data-a=good]')?.addEventListener('click', () => looksGood(f));
    li.querySelector('[data-a=nq]')?.addEventListener('click', () => notQuite(f));
    const upd = async (body) => { try { await api(`/api/flags/${id}`, body); flagSig = ''; await pollFlags(); } catch (err) { alert(err.message); } };
    li.querySelector('form.reply').addEventListener('submit', (e) => { e.preventDefault(); const t = new FormData(e.target).get('t'); if (String(t).trim()) upd({ reply: t }); });
    li.querySelectorAll('[data-s]').forEach((b) => b.addEventListener('click', () => upd({ status: b.dataset.s })));
    li.querySelector('[data-a=del]').addEventListener('click', () => { if (confirm('Delete this flag? Its file in docs/flags/ is removed (git still has it if it was committed).')) upd({ delete: true }); });
  });
  if (focusId) p.querySelector(`li[data-id="${CSS.escape(focusId)}"]`)?.scrollIntoView({ block: 'nearest' });
}

function findNode(type, qn) {
  let hit = null;
  const walk = (ns) => ns.forEach((n) => { if (!hit && n.type === type && (n.qualifiedName || n.label) === qn) hit = n; else if (!hit) walk(n.children || []); });
  walk(treeData);
  return hit;
}

async function gotoFlag(f) {
  const a = f.anchor, e = a.element;
  if (a.doc.type === 'project') { openFlag.add(f.id); showPanel('flags'); return renderFlags(f.id); }
  let n = null;
  if (DM_TYPES.has(a.doc.type)) {
    const ent = e && (e.kind === 'entity' || e.kind === 'attribute') ? `${a.doc.module}.${e.entity || e.name}` : null;
    n = (ent && findNode('entity', ent)) || findNode(a.doc.type, a.doc.qn) || findNode('domainmodel', a.doc.module);
  } else n = findNode(a.doc.type, a.doc.qn);
  if (!n) return alert(`${a.doc.qn} is no longer in the project.`);
  const existing = [...docs.values()].find((d) => d.node === n || (DM_TYPES.has(n.type) && d.ek === 'dm' && moduleOf(d) === a.doc.module));
  if (existing) { activate(existing.key); if (existing.view !== 'diagram' && DIAGRAM.has(n.type)) await showView(existing, 'diagram'); }
  else await openDoc(n);
  const d = existing || activeDoc();
  if (!e) return;
  for (let i = 0; i < 50 && (!d.finalDoc || (d.ek === 'mf' && !d.handles)); i++) await new Promise((r) => setTimeout(r, 100));
  const id = anchorObjectId(d, e);
  if (!id) return alert('The flagged element is not on the diagram any more: it may have been renamed or removed. The flag’s MDL snapshot shows what it was.');
  select(d, id);
  d.canvas?.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', inline: 'center' });
}

// ------------------------------------------------------------ before / after
//
// What changed since a flag was made. Before = the document at the parent of the commit that
// resolved the flag, or, with no such commit yet, at the last commit before the flag was made.
// After = the model now. Diagrams are drawn side by side with added, removed and changed
// objects marked; the MDL tab diffs the element's MDL when flagged against its MDL now.

function lineDiff(a, b) {
  const A = String(a || '').replace(/\s+$/, '').split('\n'), B = String(b || '').replace(/\s+$/, '').split('\n');
  const n = A.length, m = B.length;
  if (n * m > 4e6) return [...A.map((x) => ({ t: 'del', a: x })), ...B.map((x) => ({ t: 'add', b: x }))];
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i].trim() === B[j].trim() ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const rows = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[i].trim() === B[j].trim()) { rows.push({ t: 'same', a: A[i++], b: B[j++] }); }
    else if (j < m && (i >= n || L[i][j + 1] > L[i + 1][j])) rows.push({ t: 'add', b: B[j++] }); // ties: deletions first, so they pair with the additions after them
    else rows.push({ t: 'del', a: A[i++] });
  }
  // pair a run of deletions with the additions that follow it, so a changed line sits on one row
  const out = [];
  for (let k = 0; k < rows.length;) {
    if (rows[k].t !== 'del') { out.push(rows[k++]); continue; }
    const dels = [], adds = [];
    while (k < rows.length && rows[k].t === 'del') dels.push(rows[k++].a);
    while (k < rows.length && rows[k].t === 'add') adds.push(rows[k++].b);
    for (let x = 0; x < Math.max(dels.length, adds.length); x++) out.push({ t: x < dels.length && x < adds.length ? 'chg' : x < dels.length ? 'del' : 'add', a: dels[x], b: adds[x] });
  }
  return out;
}

function diffTable(a, b) {
  const rows = lineDiff(a, b);
  const changed = rows.filter((r) => r.t !== 'same').length;
  return `<p class="muted">${changed ? `${changed} line${changed > 1 ? 's' : ''} differ.` : 'No difference.'}</p>
    <table class="difft"><tr><th>When flagged</th><th>Now</th></tr>${rows.map((r) => `<tr class="${r.t}"><td>${r.a == null ? '' : esc(r.a)}</td><td>${r.b == null ? '' : esc(r.b)}</td></tr>`).join('')}</table>`;
}

function flagNode(f) {
  const a = f.anchor, e = a.element;
  if (DM_TYPES.has(a.doc.type)) {
    const ent = e && (e.kind === 'entity' || e.kind === 'attribute') ? `${a.doc.module}.${e.entity || e.name}` : null;
    return (ent && findNode('entity', ent)) || findNode(a.doc.type, a.doc.qn) || findNode('domainmodel', a.doc.module);
  }
  return findNode(a.doc.type, a.doc.qn);
}

// the anchored element's MDL as the model has it now
async function currentMdl(f) {
  const a = f.anchor, e = a.element;
  const describe = async (kind, qn, handles = false) => (await api(`/api/describe?kind=${kind}&qn=${encodeURIComponent(qn)}${handles ? '&handles=1' : ''}`)).text;
  if (!e) return DM_TYPES.has(a.doc.type) && a.doc.type === 'domainmodel' ? '' : describe(a.doc.type, a.doc.qn);
  if (e.kind === 'entity' || e.kind === 'attribute') return describe('entity', `${a.doc.module}.${e.entity || e.name}`);
  if (e.kind === 'association') return describe('association', `${a.doc.module}.${e.name}`);
  if (e.kind === 'activity') {
    const rec = parseHandles(await describe(a.doc.type, a.doc.qn, true)).find((r) => r.handle === e.handle);
    return rec ? (rec.kind === 'activity' || rec.kind === 'return' ? rec.stmt : rec.block) : '-- not found: the activity was removed, or its handle changed (see the diagram)';
  }
  if (e.kind === 'widget') {
    const w = e.name && parsePageMdl(await describe(a.doc.type, a.doc.qn)).widgets.get(e.name);
    return w ? w.text : '-- not found: the widget was removed or renamed (see the diagram)';
  }
  return '';
}

function drawReadOnly(kind, doc) {
  const host = document.createElement('div');
  host.className = 'canvas cmp-canvas';
  if (kind === 'page' || kind === 'snippet') {
    const box = renderPage(doc, () => {}, { editable: false });
    host.appendChild(box);
    return { host, objects: box.objects };
  }
  const r = kind === 'microflow' || kind === 'nanoflow' ? renderMicroflow(doc, activityOutputs(doc, projectTypes)) : renderDomainModel(doc);
  host.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${r.w}" height="${r.h}" viewBox="0 0 ${r.w} ${r.h}"><defs>
    <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#5b6675"/></marker>
    <marker id="arrErr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#d92d20"/></marker></defs>${r.markup}</svg>`;
  return { host, objects: r.objects };
}

const POSITIONAL = new Set(['RelativeMiddlePoint', 'Location', 'Size', 'OriginBezierVector', 'DestinationBezierVector', 'OriginConnectionIndex', 'DestinationConnectionIndex', 'Line']);
// Same content, whatever order the fields are stored in and whatever $IDs nested parts got (see
// m/canon.js); other drawn elements are compared on their own.
function sameObject(x, y, drawn) {
  const skip = (k, v) => POSITIONAL.has(k) || (v && typeof v === 'object' && v.$ID && drawn.has(v.$ID));
  return canon(x, skip) === canon(y, skip);
}

// Draw before and after side by side in `host`, marking added, changed and removed objects.
// `anchorOf(A)` may name one object to outline. Returns the two sides and what changed.
const PV_KINDS = new Set(['page', 'snippet', 'layout']);

function renderCompare(host, kind, beforeDoc, afterDoc, anchorOf = null) {
  const A = afterDoc ? drawReadOnly(kind, afterDoc) : null;
  const B = beforeDoc ? drawReadOnly(kind, beforeDoc) : null;
  const drawn = new Set([...(A ? A.objects.keys() : []), ...(B ? B.objects.keys() : [])]);
  const mark = (side, id, cls) => side?.host.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.add(cls);
  const res = { A, B, added: [], changed: [], removed: [], drawn };
  if (A && B) {
    for (const [id, o] of A.objects) {
      if (!B.objects.has(id)) { mark(A, id, 'cmp-new'); res.added.push(id); }
      else if (!sameObject(B.objects.get(id), o, drawn)) { mark(A, id, 'cmp-chg'); mark(B, id, 'cmp-chg'); res.changed.push(id); }
    }
    for (const id of B.objects.keys()) if (!A.objects.has(id)) { mark(B, id, 'cmp-del'); res.removed.push(id); }
  }
  const anchorId = A && anchorOf ? anchorOf(A) : null;
  if (anchorId) for (const side of [A, B]) mark(side, anchorId, 'cmp-anc');
  host.innerHTML = `<p class="muted cmp-sum">${A && B ? `${res.added.length} added, ${res.changed.length} changed, ${res.removed.length} removed.` : !B ? 'New: it did not exist before.' : 'Deleted: it no longer exists.'}</p>
    <div class="cmp-panes"><div class="cmp-pane"><div class="cmp-t">Before</div></div><div class="cmp-pane"><div class="cmp-t">After</div></div></div>`;
  const [pb, pa] = host.querySelectorAll('.cmp-pane');
  const none = (t) => Object.assign(document.createElement('div'), { className: 'empty', textContent: t });
  pb.appendChild(B ? B.host : none('Did not exist.'));
  pa.appendChild(A ? A.host : none('Deleted.'));
  const page = kind === 'page' || kind === 'snippet';
  const scroller = (side) => side && (page ? side.host.querySelector('.structure') : side.host);
  const sa = scroller(A), sb = scroller(B);
  if (sa && sb) {
    let lock = false;
    const sync = (from, to) => from.addEventListener('scroll', () => { if (lock) return; lock = true; to.scrollLeft = from.scrollLeft; to.scrollTop = from.scrollTop; requestAnimationFrame(() => (lock = false)); });
    sync(sa, sb); sync(sb, sa);
  }
  const first = A?.host.querySelector('.cmp-anc, .cmp-new, .cmp-chg') || B?.host.querySelector('.cmp-del');
  first?.scrollIntoView({ block: 'center', inline: 'center' });
  return res;
}

// ------------------------------------------------------------ on screen
//
// The phone's On screen card, for the desktop's flag review. Before is the same spot photographed
// by a real browser the moment the flag arrived (capture.mjs), or the tester's own screenshot when
// there is none; After is taken within half a minute of the fix's commit, or on Capture now. The
// flagged widget is boxed dashed on the before side, what the fix added or changed green on the after.
const hasScreen = (f) => !!(f.screenshot || f.beforeShot?.file || f.afterShot || f.context?.from === 'app');
function screenHtml(f) {
  const a = f.afterShot, bs = f.beforeShot?.file ? f.beforeShot : null;
  const t = (x) => (x?.at ? `&t=${encodeURIComponent(x.at)}` : '');
  const box = (r, cls) => `<span class="shot-box ${cls}" style="left:${(r.x * 100).toFixed(2)}%;top:${(r.y * 100).toFixed(2)}%;width:${(r.w * 100).toFixed(2)}%;height:${(r.h * 100).toFixed(2)}%" title="${esc(r.name)}"></span>`;
  const beforeSrc = bs ? `/api/flags/${f.id}/screenshot?which=before${t(bs)}` : f.screenshot ? `/api/flags/${f.id}/screenshot` : '';
  const beforeBoxes = bs ? (bs.rects || []).filter((r) => !r.below && r.name === bs.anchor).map((r) => box(r, 'anchor')).join('') : '';
  const theirs = f.screenshot && bs ? `<details class="shot-theirs"><summary>What the tester saw (their own screenshot)</summary><img class="shot-one" src="/api/flags/${f.id}/screenshot" alt="What the tester saw"></details>` : '';
  const beforeLine = bs ? `Before: the same spot in a real browser as ${esc(bs.user || '?')}, ${esc(ago(bs.at))}${bs.replayed ? ', scrolled to where the tester was' : ''}.${bs.note ? ` ${esc(bs.note)}` : ''}`
    : f.screenshot ? 'Before: the tester’s own screenshot (redrawn in their browser, so icons and some colours can be off).' : '';
  const where = f.context?.url ? `<div class="muted">Flagged at <code>${esc(f.context.url)}</code>${f.context.user ? ` by ${esc(f.context.user)}` : ''}.</div>` : '';
  if (!a?.file) {
    return `<div class="shot">${where}${beforeSrc ? `<div class="shot-fit"><div class="shot-cmp"><img class="shot-after" src="${beforeSrc}" alt="Before"><div class="shot-boxes">${beforeBoxes}</div></div></div><div class="muted shot-cap">${beforeLine}</div>` : ''}
      ${theirs}
      ${a?.note ? `<div class="rvf-warn">No after picture: ${esc(a.note)} The Preview of each page in this change shows it as a mock-up.</div>`
        : `<div class="muted shot-cap">${f.status === 'done' ? (f.commit ? 'The after picture is taken automatically within half a minute of the commit.' : 'The after picture is taken automatically once a commit names this flag. Capture now photographs the app as it runs now, uncommitted fix included; changed widgets are boxed only once there is a commit.') : 'An after picture is taken when the agent finishes.'}</div>`}
      <div class="shot-acts"><button data-cap="after">${a?.note ? 'Try again' : 'Capture now'}</button>${!bs && f.status !== 'done' ? '<button data-cap="before">Photograph it as it is now</button>' : ''}</div></div>`;
  }
  const changed = new Set(a.changed || []);
  const afterBoxes = (a.rects || []).filter((r) => !r.below && (changed.has(r.name) || !bs)).map((r) => box(r, r.name === a.anchor && !changed.has(r.name) ? 'anchor' : '')).join('');
  const below = (a.rects || []).filter((r) => r.below).length;
  return `<div class="shot">${where}
    <div class="shot-fit">
      <div class="shot-cmp" style="--pos:50%">
        <img class="shot-after" src="/api/flags/${f.id}/screenshot?which=after${t(a)}" alt="After the fix">
        <div class="shot-boxes">${afterBoxes}</div>
        ${beforeSrc ? `<div class="shot-before"><img src="${beforeSrc}" alt="Before"><div class="shot-boxes">${beforeBoxes}</div></div><span class="shot-line"></span><span class="shot-tag b">Before</span><span class="shot-tag a">After</span>` : ''}
      </div>
      ${beforeSrc ? '<input class="shot-range" type="range" min="0" max="100" value="50" aria-label="Before and after">' : ''}
    </div>
    <div class="muted shot-cap">${beforeSrc ? 'Drag across the picture, or the slider, to wipe between before and after. ' : ''}${beforeLine ? beforeLine + '<br>' : ''}After: <code>${esc(a.url || '/')}</code> as ${esc(a.user || '?')}, ${esc(ago(a.at))}${a.replayed ? ', same scroll' : ''}.
      ${changed.size ? `Boxed green: ${esc((a.found || []).filter((n) => changed.has(n)).join(', ') || 'none on this screen')}.` : ''}
      ${below ? `${below} more below the fold.` : ''}${(a.removed || []).length ? ` Removed: ${esc(a.removed.join(', '))}.` : ''}${a.note ? ` ${esc(a.note)}` : ''}</div>
    ${theirs}
    <div class="shot-acts"><button data-cap="after">Capture again</button></div></div>`;
}
// wire one screenHtml: the wipe (slider, or dragging on the picture) and the capture buttons
function mountScreen(host, f, rerender) {
  host.innerHTML = screenHtml(f);
  const cmp = host.querySelector('.shot-cmp'), range = host.querySelector('.shot-range');
  const set = (v) => { v = Math.max(0, Math.min(100, v)); cmp.style.setProperty('--pos', v + '%'); if (range) range.value = v; };
  range?.addEventListener('input', () => set(+range.value));
  if (range) cmp.addEventListener('pointermove', (e) => { if (e.buttons !== 1 && e.pointerType === 'mouse') return; const r = cmp.getBoundingClientRect(); set(((e.clientX - r.left) / r.width) * 100); });
  host.querySelectorAll('[data-cap]').forEach((b) => b.addEventListener('click', async () => {
    const which = b.dataset.cap;
    b.disabled = true; b.textContent = 'Capturing… (up to a minute)';
    try {
      const r = await api(`/api/flags/${f.id}/capture${which === 'before' ? '?which=before' : ''}`, {});
      toast(r?.file ? `Captured the screen ${which === 'before' ? 'as it is now' : 'after the fix'}.` : `No picture: ${firstLine(r?.note || '')}`);
    } catch (e) { toast(e.message); }
    flagSig = ''; await pollFlags();
    rerender(flags.find((x) => x.id === f.id) || f);
  }));
}

// A done flag with no commit naming it (or one stalled in progress): its change, if any, is in
// the working tree, as on the phone.
const wantsPending = (f) => !f.commit && (f.status === 'done' || stalled(f));

async function looksGood(f) {
  try { await api(`/api/flags/${f.id}`, { reviewed: true }); } catch (e) { return alert(e.message); }
  flagSig = ''; await pollFlags();
  toast('Approved. It is in Closed now.');
}

// Not quite: back to the agent as open, with your note in the thread (the phone sends the same text)
function notQuite(f) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'ask flagdlg';
    dlg.innerHTML = `<form><h3>Not quite</h3><p class="where">${esc(anchorLabel(f.anchor))}</p>
      <label>What is still wrong <textarea name="t" rows="5" required placeholder="What should be different?"></textarea></label>
      <p class="hint">The flag goes back to the agent as open, with this note and ${f.commit ? `commit ${esc(f.commit.hash)}` : 'the change'} in its thread.</p>
      <menu><button type="button" data-a="cancel">Cancel</button><button type="submit" value="open" class="primary">Reopen the flag</button></menu></form>`;
    document.body.appendChild(dlg);
    const finish = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.querySelector('[data-a=cancel]').addEventListener('click', () => finish(false));
    dlg.addEventListener('cancel', () => finish(false));
    dlg.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const t = String(new FormData(e.target).get('t') || '').trim();
      if (!t) return;
      try { await api(`/api/flags/${f.id}`, { reply: `Not quite (after ${f.commit?.hash || 'the change'}): ${t}`, status: 'open' }); } catch (err) { return alert(err.message); }
      finish(true);
      flagSig = ''; await pollFlags();
      toast('Sent back: the flag is open again.');
    });
    dlg.showModal();
    dlg.querySelector('textarea').focus();
  });
}

async function compareFlag(f) {
  // a fix is reviewed as the phone reviews it: the commit that names the flag, every document it touched
  if (f.commit) return openDayDiff({ commit: f.commit.hash, flag: f });
  if (wantsPending(f)) return openDayDiff({ pending: true, flag: f });
  const n = flagNode(f);
  if (!n) return alert(`${f.anchor.doc.qn} is no longer in the project.`);
  const kind = diagramKind(n);
  const qn = kind === 'domainmodel' ? f.anchor.doc.module : n.qualifiedName;
  const before = f.commit ? `${f.commit.hash}^` : (await api(`/api/revat?time=${encodeURIComponent(f.created)}`)).rev;
  const dlg = document.createElement('dialog');
  dlg.className = 'cmpdlg';
  const what = f.commit ? `the commit before ${f.commit.hash} (${esc(f.commit.subject)})` : `the last commit before the flag (${esc(before || '?')})`;
  dlg.innerHTML = `<div class="cmp-head"><h3>Before / after · ${esc(anchorLabel(f.anchor))}</h3>
      <span class="seg">${PV_KINDS.has(kind) ? '<button data-v="preview">Preview</button>' : ''}<button data-v="diagram">Diagram</button><button data-v="mdl">MDL</button></span><button data-a="follow" title="Not right yet? Raise a new flag on the same element, linked to this one">⚑ Follow-up</button><button data-a="close">Close</button></div>
    <p class="muted cmp-sub">Before: ${what}. After: the model now. <span class="key"><i class="k-new"></i>added <i class="k-chg"></i>changed <i class="k-del"></i>removed <i class="k-anc"></i>flagged</span></p>
    <div class="cmp-body" data-v="diagram"><div class="empty spin">Loading</div></div><div class="cmp-body" data-v="mdl"><div class="empty spin">Loading</div></div><div class="cmp-body cmp-pv" data-v="preview"></div>`;
  document.body.appendChild(dlg);
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.querySelector('[data-a=close]').addEventListener('click', close);
  dlg.addEventListener('cancel', close);
  dlg.querySelector('[data-a=follow]').addEventListener('click', () => {
    close();
    flagDialogCore({ doc: f.anchor.doc, sel: f.anchor.element ? { element: f.anchor.element } : null, also: f.also || [], where: `${anchorLabel(f.anchor)} · follow-up to ${f.id}`,
      context: { from: `follow-up to ${f.id}`, commits: f.commit ? [f.commit.hash] : [], before: f.commit ? f.commit.hash + '^' : null },
      prefill: { note: `Follow-up to ${f.id} (“${firstLine(f.note)}”): `, kind: f.kind } });
  });
  const show = (v) => {
    dlg.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    dlg.querySelectorAll('.cmp-body').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  };
  dlg.querySelector('.seg').addEventListener('click', (e) => e.target.dataset.v && show(e.target.dataset.v));
  const diagrams = DIAGRAM.has(n.type) && before;
  show(diagrams ? (PV_KINDS.has(kind) ? 'preview' : 'diagram') : 'mdl');
  if (!diagrams) dlg.querySelector('[data-v=diagram]').disabled = true;
  dlg.showModal();

  currentMdl(f).then((now) => { dlg.querySelector('.cmp-body[data-v=mdl]').innerHTML = diffTable(f.snapshot, now); })
    .catch((e) => { dlg.querySelector('.cmp-body[data-v=mdl]').innerHTML = `<div class="empty">${esc(e.message)}</div>`; });
  if (!diagrams) return;
  const host = dlg.querySelector('.cmp-body[data-v=diagram]');
  try {
    const [b, a] = await Promise.all([
      api(`/api/unit?kind=${kind}&qn=${encodeURIComponent(qn)}&rev=${encodeURIComponent(before)}`).catch((e) => ({ missing: true, error: e.message })),
      api(`/api/unit?kind=${kind}&qn=${encodeURIComponent(qn)}`),
    ]);
    const fake = { finalDoc: a.doc, objects: null, ek: editKind(n), handles: null, pview: null };
    if (PV_KINDS.has(kind)) mountCompare(dlg.querySelector('.cmp-body[data-v=preview]'), { before: b.doc || null, after: a.doc, kind, api, revBefore: before });
    renderCompare(host, kind, b.doc || null, a.doc, (A) => { Object.assign(fake, { objects: A.objects, pview: A.host }); return f.anchor.element ? anchorObjectId(fake, f.anchor.element) : null; });
  } catch (e) { host.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

// ------------------------------------------------------------ navigation
//
// Go to definition: any qualified name inside the selected object that names a document (a
// called microflow, a shown page, a snippet, a generalization) is a link; Cmd/Ctrl+click on the
// diagram follows the first one. Find usages runs `mxcli refs`; search runs `mxcli search`.
// Opening a result marks the objects in it that mention what was looked for.

const QN_RE = /^[A-Za-z_]\w*\.[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/;

function ownJson(o, d) {
  return JSON.stringify(o, function (k, v) {
    if (v && typeof v === 'object' && v !== o && v.$ID && d.objects?.has(v.$ID)) return undefined;
    return v;
  });
}

// documents the object refers to, in the order they appear
function targetsOf(d, o, whole = false) {
  const out = new Map();
  const self = d.node.qualifiedName;
  const visit = (v) => {
    if (typeof v === 'string') {
      if (!QN_RE.test(v)) return;
      const parts = v.split('.');
      const n = nodeByQn.get(v) || (parts.length === 3 ? nodeByQn.get(parts[0] + '.' + parts[1]) : null);
      if (n && !/role$/.test(n.type) && n.qualifiedName !== self && !out.has(n.qualifiedName)) out.set(n.qualifiedName, { node: n, via: v });
    } else if (v && typeof v === 'object') {
      if (!whole && v !== o && v.$ID && d.objects?.has(v.$ID)) return;
      Object.values(v).forEach(visit);
    }
  };
  visit(o);
  return [...out.values()];
}

// who refers to a document, from the catalog (cached for a moment: the answer is a CLI call)
const usedByCache = new Map();
function usedBy(qn) {
  const hit = usedByCache.get(qn);
  if (hit && Date.now() - hit.t < 30000) return hit.p;
  // project-level items (settings, security, demo users…) have no Module.Name: nothing refers to them by one
  if (!String(qn).includes('.')) return Promise.resolve([]);
  const p = api(`/api/refs?qn=${encodeURIComponent(qn)}`);
  usedByCache.set(qn, { t: Date.now(), p });
  p.catch(() => usedByCache.delete(qn));
  return p;
}

const TYPE_ORDER = ['page', 'snippet', 'layout', 'microflow', 'nanoflow', 'workflow', 'entity', 'enumeration'];
const byType = (a, b) => (TYPE_ORDER.indexOf(a.type) + 1 || 99) - (TYPE_ORDER.indexOf(b.type) + 1 || 99) || a.qn.localeCompare(b.qn);

function linksInProps(d) {
  if (!d || d.key !== active) return;
  const body = $('#props');
  body.querySelector('.navbox')?.remove();
  const visual = d.view === 'diagram' || d.view === 'preview';
  const o = visual && d.sel ? d.objects?.get(d.sel) : null;
  const whole = !o && d.unit?.doc && d.node.type !== 'domainmodel';
  const targets = o ? targetsOf(d, o) : whole ? targetsOf(d, d.unit.doc, true).sort((a, b) => byType({ type: a.node.type, qn: a.node.qualifiedName }, { type: b.node.type, qn: b.node.qualifiedName })) : [];
  const mod = moduleOf(d);
  const docQn = d.node.type !== 'domainmodel' && d.node.type !== 'entity' ? d.node.qualifiedName : '';
  let usage = [];
  if (o?.$Type === 'DomainModels$EntityImpl') usage = [`${mod}.${o.Name}`, ...(o.Attributes || []).map((a) => `${mod}.${o.Name}.${a.Name}`)];
  else if (o && /Association$/.test(o.$Type)) usage = [`${mod}.${o.Name}`];
  else if (!o && d.node.type !== 'domainmodel' && d.node.qualifiedName) usage = [d.node.qualifiedName];
  if (!targets.length && !usage.length && !docQn) return;
  const link = (t, i) => `<a href="#" data-i="${i}" title="Open (Cmd/Ctrl+click an object to follow its first link)">${esc(t.node.qualifiedName)}</a> <span class="muted">${esc(t.node.type)}</span><br>`;
  const box = document.createElement('div');
  box.className = 'navbox';
  const head = o ? 'Goes to' : 'This document goes to';
  const list = targets.length > 8 && !o ? `${targets.slice(0, 8).map(link).join('')}<details><summary class="muted">${targets.length - 8} more</summary>${targets.slice(8).map((t, i) => link(t, i + 8)).join('')}</details>` : targets.map(link).join('');
  box.innerHTML = `${targets.length ? `<div class="sub">${head}</div>${list}` : ''}
    ${docQn ? `<div class="sub">Used by${o ? ' (this document)' : ''}</div><div class="ub muted spin">Looking…</div>` : ''}
    ${usage.length && !docQn ? `<div class="sub">Used by</div><form class="pf usage">${usage.length > 1 ? `<select name="qn">${usage.map((u) => `<option>${esc(u)}</option>`).join('')}</select>` : `<input type="hidden" name="qn" value="${esc(usage[0])}">`}<button>Find usages${usage.length > 1 ? '' : ' of ' + esc(usage[0].split('.').pop())}</button></form>` : ''}`;
  box.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-i]');
    if (!a) return;
    e.preventDefault();
    const t = targets[+a.dataset.i];
    openAt(t.node, t.via.split('.').length === 3 ? t.via : null);
  });
  box.querySelector('form.usage')?.addEventListener('submit', (e) => { e.preventDefault(); findUsages(new FormData(e.target).get('qn')); });
  body.appendChild(box);
  if (docQn) {
    const slot = box.querySelector('.ub');
    usedBy(docQn).then((refs) => {
      if (!slot.isConnected) return;
      const rows = refs.filter((r) => nodeByQn.get(r.qn)).sort(byType);
      slot.className = 'ub';
      slot.innerHTML = rows.length
        ? rows.map((r, i) => `<a href="#" data-u="${i}">${esc(r.qn)}</a> <span class="muted">${esc(r.type)} · ${esc(r.kind)}</span><br>`).join('')
        : '<span class="muted">Nothing refers to it.</span>';
      slot.addEventListener('click', (e) => {
        const a = e.target.closest('a[data-u]');
        if (!a) return;
        e.preventDefault();
        openAt(nodeByQn.get(rows[+a.dataset.u].qn), docQn);
      });
    }).catch((e) => { if (slot.isConnected) { slot.className = 'ub muted'; slot.textContent = e.message; } });
  }
}

// ------------------------------------------------------------ who can access, enumeration values, ask

const ACCESS_KINDS = new Set(['page', 'microflow', 'nanoflow', 'snippet', 'layout']);
const roleList = (rs) => rs.length ? rs.map((r) => `<div><code>${esc(r.role)}</code> <span class="muted">${r.userRoles.length ? '← ' + r.userRoles.map(esc).join(', ') : '(no user role has it)'}</span></div>`).join('') : '';

async function infoInProps(d) {
  if (!d || d.key !== active) return;
  const body = $('#props');
  body.querySelector('.infobox')?.remove();
  const box = document.createElement('div');
  box.className = 'infobox';
  const nb = body.querySelector('.navbox');
  nb ? nb.after(box) : body.appendChild(box);
  const want = `${d.key}|${d.sel || ''}`;
  const stale = () => `${d.key}|${d.sel || ''}` !== want || !box.isConnected;
  const t = d.node.type, qn = d.node.qualifiedName;
  const o = d.view === 'diagram' && d.sel ? d.objects?.get(d.sel) : null;
  let html = '';
  try {
    if (ACCESS_KINDS.has(t) && !o) {
      const a = await api(`/api/access?kind=${t}&qn=${encodeURIComponent(qn)}`);
      const verb = t === 'page' ? 'open it' : t === 'microflow' || t === 'nanoflow' ? 'call it from the client' : '';
      html = a.none ? `<div class="sub">Who can access</div><div class="muted">${t === 'snippet' || t === 'layout' ? `A ${t} has no access of its own: it shows wherever a page that may be opened uses it.` : 'No access setting of its own.'}</div>`
        : `<div class="sub">Who can ${verb}</div>${a.roles.length ? roleList(a.roles) : `<div class="muted">No role. ${t === 'page' ? 'Nobody can open it in the app.' : 'It runs only when other logic calls it.'}</div>`}`;
    } else if (d.ek === 'dm' && o?.$Type === 'DomainModels$EntityImpl') {
      const a = await api(`/api/access?kind=domainmodel&qn=${encodeURIComponent(moduleOf(d))}&entity=${encodeURIComponent(o.Name)}`);
      html = `<div class="sub">Who can access ${esc(o.Name)}</div>` + (a.inherits ? `<div class="muted">No rules of its own; it takes ${esc(a.inherits)}'s.</div>`
        : a.rules?.length ? a.rules.map((r) => `<div class="rule">${roleList(r.roles)}<div class="muted">${[r.create && 'create', r.delete && 'delete', r.defaultRights && `others ${r.defaultRights}`].filter(Boolean).join(' · ')}${r.xpath ? ` · only where <code>${esc(r.xpath)}</code>` : ''}</div>
          <details><summary>${r.members.length} member${r.members.length === 1 ? '' : 's'}</summary>${r.members.map((m) => `<div><code>${esc(m.name)}</code> <span class="muted">${esc(m.rights)}</span></div>`).join('')}</details></div>`).join('')
        : '<div class="muted">No access rules: no user can read or change it in the app.</div>');
    } else if (t === 'enumeration') {
      const u = d.unit || await api(`/api/unit?kind=enumeration&qn=${encodeURIComponent(qn)}`);
      const vals = u.doc?.Values || [];
      html = `<div class="sub">${vals.length} value${vals.length === 1 ? '' : 's'}</div><table class="enumt">${vals.map((v) => `<tr><td><code>${esc(v.Name)}</code></td><td>${esc((v.Caption?.Items || []).map((i) => i.Text).join(' / '))}</td></tr>`).join('')}</table>`;
    }
  } catch { /* leave it out */ }
  if (stale()) return;
  const note = t === 'nanoflow' ? '<div class="muted nanote">On a nanoflow the diagram can move activities but not add or change them: those edits go through the activity handles mxcli prints, which it does not give for nanoflows yet. Edit the MDL view, or flag the change for the agent.</div>' : '';
  box.innerHTML = `${html}${note}<div class="askrow"><button data-a="ask" title="Ask Claude about ${o ? 'the selected element' : 'this document'}; it can read the project but not change it">? Ask about this</button></div>`;
  box.querySelector('[data-a=ask]').addEventListener('click', () => askAbout(d));
}

async function askAbout(d) {
  const sel = selectedElement(d);
  const qn = d.node.qualifiedName || d.node.label;
  const dlg = document.createElement('dialog');
  dlg.className = 'askdlg';
  dlg.innerHTML = `<form method="dialog"><h3>Ask about ${esc(sel?.element?.label || sel?.element?.name || qn)}</h3>
    <textarea name="q" placeholder="Why does this… / What happens when… / Where is this used for…"></textarea>
    <div class="muted">Claude answers from the element's MDL and the project's files (the brain, the briefs, the scripts). It can read but not run or change anything.</div>
    <div class="ans"></div>
    <p class="r"><button type="button" data-a="go" class="primary">Ask</button> <button value="x">Close</button></p></form>`;
  document.body.appendChild(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  const ta = dlg.querySelector('textarea'), ans = dlg.querySelector('.ans'), go = dlg.querySelector('[data-a=go]');
  ta.focus();
  go.addEventListener('click', async () => {
    const question = ta.value.trim();
    if (!question) return ta.focus();
    go.disabled = true;
    ans.innerHTML = '<span class="spin">Thinking</span>';
    let mdl = sel?.snapshot || '';
    if (!mdl) try { mdl = (await api(`/api/describe?kind=${encodeURIComponent(d.node.type)}&qn=${encodeURIComponent(qn)}`)).text; } catch { /* the agent can still read */ }
    let r = await api('/api/ask', { question, qn, kind: d.node.type, element: sel ? `${sel.element.kind} ${sel.element.name || sel.element.label || ''}` : '', mdl });
    while (r.running && dlg.open) {
      ans.innerHTML = `<div class="muted">${(r.log || []).filter((l) => l.kind === 'tool').slice(-3).map((l) => '› ' + esc(l.text)).join('<br>')}</div><span class="spin">Thinking</span>`;
      await new Promise((ok) => setTimeout(ok, 1500));
      r = await api(`/api/ask/${r.id}`);
    }
    ans.innerHTML = `<div class="answer">${esc(r.result || (r.log || []).filter((l) => l.kind === 'text').map((l) => l.text).join('\n\n') || `No answer (exit ${r.exit}).`)}</div>${r.cost != null ? `<div class="muted">$${r.cost.toFixed(3)}</div>` : ''}`;
    go.disabled = false; go.textContent = 'Ask again';
  });
}

// Cmd/Ctrl+click on a diagram object follows its first link
$('#docs').addEventListener('click', (e) => {
  if (!(e.metaKey || e.ctrlKey)) return;
  const d = activeDoc();
  const el = e.target.closest('[data-id]');
  const o = el && d?.objects?.get(el.dataset.id);
  if (!o) return;
  const t = targetsOf(d, o)[0];
  if (t) { e.preventDefault(); e.stopPropagation(); openAt(t.node, t.via.split('.').length === 3 ? t.via : null); }
}, true);

async function openAt(n, needle = null) {
  const existing = [...docs.values()].find((x) => x.node === n);
  if (existing) { activate(existing.key); if (existing.view !== 'diagram' && DIAGRAM.has(n.type)) await showView(existing, 'diagram'); }
  else { await openDoc(n); const nd = activeDoc(); if (needle && nd && nd.view !== 'diagram' && DIAGRAM.has(n.type)) await showView(nd, 'diagram'); }
  const d = existing || activeDoc();
  if (n.type === 'entity' && !needle) return;
  if (!needle || !DIAGRAM.has(n.type)) return;
  for (let i = 0; i < 50 && !d.finalDoc; i++) await new Promise((r) => setTimeout(r, 100));
  markHits(d, needle);
}

function markHits(d, needle) {
  d.canvas?.querySelectorAll('.hit').forEach((x) => x.classList.remove('hit'));
  if (!d.objects) return;
  const esc_ = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(esc_ + '(?![\\w])', /\s/.test(needle) || !QN_RE.test(needle) ? 'i' : '');
  const hits = [...d.objects].filter(([, o]) => re.test(ownJson(o, d))).map(([id]) => id);
  for (const id of hits) d.canvas?.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.add('hit');
  if (hits.length) {
    select(d, hits[0]);
    d.canvas?.querySelector(`[data-id="${CSS.escape(hits[0])}"]`)?.scrollIntoView({ block: 'center', inline: 'center' });
  }
  return hits.length;
}

let findSeq = 0;
function findPanel(title, html) {
  $('#panel-find').innerHTML = `<div class="find-h">${title}</div>${html}`;
  showPanel('find');
}

async function findUsages(qn) {
  const seq = ++findSeq;
  findPanel(`Usages of <b>${esc(qn)}</b>`, '<div class="ok muted spin">Looking…</div>');
  try {
    const list = await api(`/api/refs?qn=${encodeURIComponent(qn)}`);
    if (seq !== findSeq) return;
    $('#findCount').textContent = list.length;
    findPanel(`Usages of <b>${esc(qn)}</b> <span class="muted">${list.length} document${list.length === 1 ? '' : 's'}</span>`,
      list.length ? `<ul class="finds">${list.map((r, i) => `<li><a href="#" data-i="${i}">${esc(r.qn)}</a> <span class="muted">${esc(r.type)} · ${esc(r.kind)}</span></li>`).join('')}</ul>` : '<div class="ok muted">Nothing refers to it.</div>');
    $('#panel-find').querySelectorAll('a[data-i]').forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      const n = nodeByQn.get(list[+a.dataset.i].qn);
      if (!n) return alert(`${list[+a.dataset.i].qn} cannot be opened here.`);
      openAt(n, qn);
    }));
  } catch (e) { findPanel(`Usages of <b>${esc(qn)}</b>`, `<div class="ok">${esc(e.message)}</div>`); }
}

const marked = (m) => String(m || '').split(/>>>|<<</).map((x, i) => (i % 2 ? `<mark>${esc(x)}</mark>` : esc(x))).join('');

async function runSearch(text) {
  const t = String(text).trim();
  if (!t) return;
  const seq = ++findSeq;
  findPanel(`Search <b>${esc(t)}</b>`, '<div class="ok muted spin">Searching (the first search builds an index, about 5 s)…</div>');
  try {
    const list = await api(`/api/search?q=${encodeURIComponent(t)}`);
    if (seq !== findSeq) return;
    const groups = new Map();
    for (const r of list) (groups.get(r.qn) || groups.set(r.qn, { type: r.type, hits: [] }).get(r.qn)).hits.push(r);
    $('#findCount').textContent = groups.size;
    findPanel(`Search <b>${esc(t)}</b> <span class="muted">${groups.size} document${groups.size === 1 ? '' : 's'}${list.length >= 300 ? ' (first 300 hits)' : ''}</span>`,
      groups.size ? `<ul class="finds">${[...groups].map(([qn, g], i) => `<li><a href="#" data-qn="${esc(qn)}">${esc(qn)}</a> <span class="muted">${esc(g.type)}</span>${g.hits.slice(0, 4).map((h) => `<div class="fm">${marked(h.match)} <span class="muted">${esc(h.context || '')}</span></div>`).join('')}${g.hits.length > 4 ? `<div class="fm muted">+${g.hits.length - 4} more</div>` : ''}</li>`).join('')}</ul>` : '<div class="ok muted">No matches.</div>');
    $('#panel-find').querySelectorAll('a[data-qn]').forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      const n = nodeByQn.get(a.dataset.qn);
      if (!n) return alert(`${a.dataset.qn} cannot be opened here.`);
      // mark objects that contain the first highlighted term
      const term = (groups.get(a.dataset.qn).hits.map((h) => />>>(.*?)<<</.exec(h.match)).find(Boolean) || [])[1] || t;
      openAt(n, term);
    }));
  } catch (e) { findPanel(`Search <b>${esc(t)}</b>`, `<div class="ok">${esc(e.message)}</div>`); }
}

$('#search').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(e.target.value); });

// back / forward through the documents you visited
const navStack = [];
let navIdx = -1, navigating = false;
function recordNav(key) {
  if (navigating) return;
  const n = docs.get(key)?.node;
  if (!n || navStack[navIdx]?.key === key) return;
  navStack.splice(navIdx + 1);
  navStack.push({ key, node: n });
  if (navStack.length > 100) navStack.shift();
  navIdx = navStack.length - 1;
  navButtons();
}
function navButtons() {
  $('#navBack').disabled = navIdx <= 0;
  $('#navFwd').disabled = navIdx >= navStack.length - 1;
}
async function navGo(step) {
  const i = navIdx + step;
  if (i < 0 || i >= navStack.length) return;
  navIdx = i;
  navigating = true;
  try {
    const e = navStack[i];
    if (docs.has(e.key)) activate(e.key); else await openDoc(e.node);
  } finally { navigating = false; navButtons(); }
}
$('#navBack').addEventListener('click', () => navGo(-1));
$('#navFwd').addEventListener('click', () => navGo(1));
document.addEventListener('keydown', (e) => {
  if (e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.target.closest('input, textarea, select')) { e.preventDefault(); navGo(e.key === 'ArrowLeft' ? -1 : 1); }
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#search').focus(); $('#search').select(); }
});

// ------------------------------------------------------------ problems (lint)
//
// `mxcli lint` reports per document; the element is usually named in the message: a quoted
// widget name, an 'Entity.Attribute', or a microflow position "(x, y)". Those become pins on
// the diagram; the rest stay on the document. Each problem can be turned into a flag.

let problems = [];
let problemsBusy = false;

let lintProblems = [];
const otherProblems = { runtime: [], build: [], test: [] };
const allProblems = () => [...otherProblems.build, ...otherProblems.test, ...otherProblems.runtime, ...lintProblems];

function setProblems() {
  problems = allProblems();
  renderProblems();
  for (const d of docs.values()) drawProblemPins(d);
  const d = activeDoc();
  if (d) problemsInProps(d);
}

async function loadProblems() {
  if (problemsBusy) return;
  problemsBusy = true;
  try { lintProblems = ((await api('/api/lint')).violations || []).map((p) => ({ ...p, source: 'lint' })); } catch { /* lint unavailable */ } finally { problemsBusy = false; }
  await loadRuntimeErrors(true);
  setProblems();
}

// runtime errors from the running app's log: each frame of a stack becomes a problem on its
// microflow (the innermost is where it failed; the rest are the calls that led there), and a
// data-source error also lands on the page widget it names. Errors from an earlier run of the
// app are listed but not pinned: they may already be fixed.
let rtSig = '';
// Hidden app-log errors (kept per browser): keyed by message, innermost frame and last time,
// so one that happens again comes back.
const rtSigOf = (e) => `${e.message}|${e.frames?.[0]?.qn || ''}|${e.lastAt}`;
const hiddenRt = { set: new Set(JSON.parse(localStorage.getItem('mxide.hiddenErrors') || '[]')), n: 0 };
function hideRuntime(sig) {
  if (sig === null) hiddenRt.set.clear(); else hiddenRt.set.add(sig);
  localStorage.setItem('mxide.hiddenErrors', JSON.stringify([...hiddenRt.set].slice(-200)));
  rtSig = '';
  loadRuntimeErrors();
}
function flagRuntime(x) {
  const doc = { type: x.type, qn: x.qn, module: x.module };
  return flagDialogCore({ doc, where: `${x.type} ${x.qn}, from the app log`, sel: null, prefill: { note: problemNote(x), kind: 'bug' },
    context: { from: 'app log', error: x.err?.message, count: x.err?.count, lastAt: x.err?.lastAt }, snapshot: x.suggestion || '' });
}

async function loadRuntimeErrors(quiet = false) {
  let r; try { r = await api('/api/runtime-errors'); } catch { return; }
  const sig = JSON.stringify(r.errors.map((e) => [e.message, e.count, e.lastAt, e.current]));
  if (sig === rtSig) return;
  rtSig = sig;
  const out = [];
  hiddenRt.n = 0;
  for (const e of r.errors) {
    const sig = rtSigOf(e);
    if (hiddenRt.set.has(sig)) { hiddenRt.n++; continue; }
    const when = `${e.count}×, last ${e.lastAt}${e.current ? '' : ' (an earlier run of the app)'}`;
    const path = e.frames.map((f) => f.qn.split('.').pop()).reverse().filter((x, i, a) => x !== a[i - 1]).join(' → ');
    e.frames.forEach((f, i) => out.push({
      source: 'runtime', rule: i === 0 ? 'Runtime error' : 'Runtime error, on the path', severity: !e.current ? 'info' : i === 0 ? 'error' : 'warning',
      message: i === 0 ? `${e.message} — at ${f.action}${f.caption ? ` '${f.caption}'` : ''}` : `${f.action}${f.caption ? ` '${f.caption}'` : ''} led to: ${e.message}`,
      suggestion: `${when}. Path: ${path}${e.detail ? `\n${e.detail}` : ''}`, type: 'microflow', qn: f.qn, module: f.qn.split('.')[0], frame: f, sig, err: e,
    }));
    if (e.page) out.push({ source: 'runtime', rule: 'Runtime error', severity: e.current ? 'error' : 'info', message: `Data source of '${e.page.widget}' failed: ${e.message}`, suggestion: `${when}. Path: ${path}`, type: 'page', qn: e.page.qn, module: e.page.qn.split('.')[0], sig, err: e });
  }
  otherProblems.runtime = out;
  if (!quiet) setProblems();
}

// runtime stack frame -> the activity it names: same action type, then the one whose properties
// share the most words with the runtime's caption (captions are mostly generated, not stored)
const RT_ACTION = { CreateAndChange: 'CreateChangeAction', Create: 'CreateChangeAction', Change: 'ChangeAction', Commit: 'CommitAction', Delete: 'DeleteAction', Rollback: 'RollbackAction', Retrieve: 'RetrieveAction', Aggregate: 'AggregateAction', SubMicroflow: 'MicroflowCallAction', JavaAction: 'JavaActionCallAction', CreateVariable: 'CreateVariableAction', ChangeVariable: 'ChangeVariableAction', ListOperation: 'ListOperationsAction', ChangeList: 'ChangeListAction', CreateList: 'CreateListAction', ShowPage: 'ShowFormAction', ShowMessage: 'ShowMessageAction', ValidationFeedback: 'ValidationFeedbackAction', RestCall: 'RestCallAction', Log: 'LogMessageAction' };
function frameObjectId(d, f) {
  const want = RT_ACTION[f.action];
  const cands = [...d.objects].filter(([, o]) => (f.action === 'ListLoop' ? o.$Type === 'Microflows$LoopedActivity'
    : o.$Type === 'Microflows$ActionActivity' && (want ? o.Action?.$Type === `Microflows$${want}` : String(o.Action?.$Type).includes(f.action))));
  if (cands.length <= 1) return cands[0]?.[0] ?? null;
  const words = (f.caption.match(/[A-Za-z_]\w+/g) || []).filter((w) => w.length > 2);
  let best = null, top = -1, tie = false;
  for (const [id, o] of cands) {
    const vals = [];
    const walk = (v) => { if (typeof v === 'string') vals.push(v.toLowerCase()); else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => k !== '$ID' && k !== '$Type' && walk(x)); };
    walk(o.Action || o.LoopSource || {});
    const txt = ` ${vals.join(' ')} `;
    const sc = words.filter((w) => new RegExp(`[^a-z0-9_]${w.toLowerCase()}[^a-z0-9_]`).test(txt)).length;
    if (sc > top) { best = id; top = sc; tie = false; } else if (sc === top) tie = true;
  }
  return tie ? null : best;
}

function wireProbTools(p) {
  p.querySelector('[data-a=unhide]')?.addEventListener('click', () => hideRuntime(null));
}

function problemsFor(d) {
  if (d.ek === 'dm') return problems.filter((p) => p.module === moduleOf(d) && (p.type === 'entity' || p.type === 'domainmodel'));
  const qn = d.node.qualifiedName;
  return problems.filter((p) => p.qn === qn);
}

// the diagram object a problem is about, or null for the document as a whole
function problemObjectId(d, p) {
  if (!d.finalDoc || !d.objects) return null;
  if (d.ek === 'dm') {
    const name = p.qn.split('.').pop();
    return (d.finalDoc.Entities || []).find((e) => e.Name === name)?.$ID ?? null;
  }
  if (d.ek === 'pg') {
    for (const m of p.message.matchAll(/'([A-Za-z_]\w*)'/g)) {
      const id = d.pview?.querySelector(`[data-name="${CSS.escape(m[1])}"]`)?.dataset.id;
      if (id) return id;
    }
    return null;
  }
  if (d.ek === 'mf') {
    if (p.frame) return frameObjectId(d, p.frame);
    if (p.source === 'test' || p.source === 'build') return null;
    const m = /\((-?\d+),\s*(-?\d+)\)/.exec(p.message);
    if (!m) return null;
    const key = `${m[1]};${m[2]}`;
    for (const [id, o] of d.objects) if (o.RelativeMiddlePoint === key) return id;
  }
  return null;
}

function drawProblemPins(d) {
  if (!d.canvas || !d.objects) return;
  d.canvas.querySelectorAll('.ppin').forEach((x) => x.remove());
  const byObj = new Map();
  for (const p of problemsFor(d)) {
    if (p.severity !== 'warning' && p.severity !== 'error') continue;
    const id = problemObjectId(d, p);
    if (id) (byObj.get(id) || byObj.set(id, []).get(id)).push(p);
  }
  for (const [id, list] of byObj) {
    const el = d.canvas.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (!el) continue;
    const pin = document.createElement('button');
    pin.className = 'ppin';
    const bad = list.some((p) => p.severity === 'error');
    pin.textContent = (bad ? '✖' : '⚠') + (list.length > 1 ? list.length : '');
    if (bad) pin.classList.add('perr');
    pin.title = list.map((p) => `${p.rule}: ${p.message}`).join('\n');
    pin.addEventListener('pointerdown', (e) => e.stopPropagation());
    pin.addEventListener('click', (e) => { e.stopPropagation(); select(d, id); });
    if (d.ek === 'pg') (el.querySelector(':scope > .wh') || el).appendChild(pin);
    else {
      const b = el.getBoundingClientRect(), c = d.canvas.getBoundingClientRect();
      pin.style.left = `${b.left - c.left + d.canvas.scrollLeft - 8}px`;
      pin.style.top = `${b.top - c.top + d.canvas.scrollTop - 11}px`;
      d.canvas.appendChild(pin);
    }
  }
  const n = problemsFor(d).length;
  const fc = d.el.querySelector('.flagbtn');
  let badge = d.el.querySelector('.probbadge');
  if (!badge) { badge = document.createElement('button'); badge.className = 'probbadge'; badge.title = 'Problems in this document: lint, app log, mxbuild and tests'; badge.addEventListener('click', () => { showPanel('problems'); renderProblems(); }); fc.before(badge); }
  badge.textContent = `⚠ ${n}`;
  badge.hidden = !n;
}

const problemNote = (p) => (p.source || 'lint') === 'lint' ? `Lint ${p.rule} (${p.severity}): ${p.message}${p.suggestion ? `\nSuggestion: ${p.suggestion}` : ''}\n\n`
  : `${p.rule} (${p.source === 'runtime' ? "from the running app's log" : p.source === 'build' ? 'from mxbuild' : 'from mxcli test'}): ${p.message}${p.suggestion ? `\n${p.suggestion}` : ''}\n\n`;

function problemsInProps(d) {
  if (!d || d.key !== active) return;
  const body = $('#props');
  body.querySelector('.probbox')?.remove();
  if (!d.objects && d.ek) return;
  const sel = selectedElement(d);
  const id = sel ? anchorObjectId(d, sel.element) : null;
  const list = problemsFor(d).filter((p) => (sel ? problemObjectId(d, p) === id : !problemObjectId(d, p)));
  if (!list.length) return;
  const box = document.createElement('div');
  box.className = 'probbox';
  box.innerHTML = `<div class="sub">Problems</div>${list.map((p, i) => `<div class="pr ${p.severity}"><b>${esc(p.rule)}</b> ${esc(p.message)}${p.suggestion ? `<div class="muted">${esc(p.suggestion)}</div>` : ''}<button data-i="${i}" title="Flag it for the agent, with this problem as the note">⚑ Flag</button></div>`).join('')}`;
  box.querySelectorAll('button[data-i]').forEach((b) => b.addEventListener('click', () => flagDialog(d, sel, { note: problemNote(list[+b.dataset.i]), kind: 'bug' })));
  const fb = body.querySelector('.flagbox');
  fb ? fb.before(box) : body.appendChild(box);
}

function renderProblems() {
  const d = activeDoc();
  const list = d ? problemsFor(d) : [];
  const warn = list.filter((p) => p.severity !== 'info').length;
  $('#probCount').textContent = list.length;
  $('#probCount').classList.toggle('pending', warn > 0);
  const p = $('#panel-problems');
  const SRC = { lint: 'lint', runtime: 'app log', build: 'mxbuild', test: 'test' };
  const tools = `<div class="probtools">${hiddenRt.n ? `<button data-a="unhide" title="Hidden app-log errors come back when they happen again">Show ${hiddenRt.n} hidden error${hiddenRt.n > 1 ? 's' : ''}</button>` : ''}</div>`;
  if (!d) {
    const others = problems.filter((x) => x.source && x.source !== 'lint' && x.severity !== 'info');
    p.innerHTML = tools + `<div class="ok muted">${problems.length ? `${lintProblems.length} lint problems${others.length ? `; ${others.length} from the app log, below` : ''}. Open a document to see its own.` : 'Lint has not reported yet.'}</div>${others.length ? `<ul class="probs">${others.slice(0, 80).map((x, i) => `<li class="${x.severity}" data-o="${i}"><span class="sev">${x.severity === 'error' ? '✖' : '⚠'}</span><span class="src">${SRC[x.source]}</span><b>${esc(x.rule)}</b> <code>${esc(x.qn || x.docName || '')}</code> <span>${esc(x.message)}</span>${x.source === 'runtime' ? '<button data-h title="Hide it until it happens again">Hide</button><button data-f title="Flag it for the agent">⚑</button>' : ''}</li>`).join('')}</ul>` : ''}`;
    wireProbTools(p);
    p.querySelectorAll('li[data-o]').forEach((li) => li.addEventListener('click', (e) => {
      const x = others[+li.dataset.o];
      if (e.target.closest('[data-h]')) return hideRuntime(x.sig);
      if (e.target.closest('[data-f]')) return flagRuntime(x);
      const n = nodeByQn.get(x.qn); if (n) openDoc(n);
    }));
    return;
  }
  p.innerHTML = tools + (list.length ? `<div class="find-h">${esc(d.node.qualifiedName || d.node.label)}: ${list.length} problem${list.length > 1 ? 's' : ''}. Click one to select its element; ⚑ turns it into a flag.</div>
    <ul class="probs">${list.map((x, i) => `<li class="${x.severity}" data-i="${i}"><span class="sev">${x.severity === 'info' ? 'ℹ' : x.severity === 'error' ? '✖' : '⚠'}</span><span class="src">${SRC[x.source || 'lint']}</span><b>${esc(x.rule)}</b> <span>${esc(x.message)}</span>${x.suggestion && x.source !== 'lint' ? `<div class="muted pre">${esc(x.suggestion)}</div>` : ''}${x.source === 'runtime' ? '<button data-h title="Hide it until it happens again">Hide</button>' : ''}<button data-f="${i}" title="Flag it for the agent">⚑</button></li>`).join('')}</ul>`
    : '<div class="ok muted">No problems in this document.</div>');
  wireProbTools(p);
  p.querySelectorAll('li[data-i]').forEach((li) => li.addEventListener('click', (e) => {
    const x = list[+li.dataset.i];
    if (e.target.closest('[data-h]')) return hideRuntime(x.sig);
    const id = problemObjectId(d, x);
    if (e.target.closest('[data-f]')) {
      const sel = id ? (select(d, id), selectedElement(d)) : null;
      return flagDialog(d, sel, { note: problemNote(x), kind: 'bug' });
    }
    if (id) { select(d, id); d.canvas?.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', inline: 'center' }); }
    else select(d, null);
  }));
}

// ------------------------------------------------------------ day diff
//
// Everything that changed on a given day: the commits made that day and, for today, what is
// staged (or staged and unstaged). Before = the last commit before the day began.

const DIFF_KINDS = new Set(['microflow', 'nanoflow', 'page', 'snippet', 'domainmodel']);
const STATUS = { A: 'added', M: 'changed', D: 'deleted' };

// scalar leaves of an object, by path; arrays of objects are keyed by Name (or id), so a list
// that grew does not shift every later path; nested drawn objects are left to their own rows
function flatten(o, drawn, prefix = '', out = new Map(), root = o) {
  if (o === null || typeof o !== 'object') { out.set(prefix, o); return out; }
  if (o !== root && o.$ID && drawn?.has(o.$ID)) return out;
  if (Array.isArray(o)) {
    o.forEach((x, i) => flatten(x, drawn, `${prefix}[${x && typeof x === 'object' ? x.Name || x.Caption?.Items?.[0]?.Text || String(x.$Type || '').split('$').pop() + '#' + String(x.$ID || i).slice(0, 4) : i}]`, out, root));
    return out;
  }
  for (const [k, v] of Object.entries(o)) {
    if (k === '$ID' || POSITIONAL.has(k)) continue;
    flatten(v, drawn, prefix ? `${prefix}.${k}` : k, out, root);
  }
  return out;
}

const objLabel = (o) => {
  if (!o) return '';
  const t = o.Action?.$Type ? String(o.Action.$Type).split('$').pop() : String(o.$Type || '').split('$').pop();
  const v = o.Action?.ResultVariableName || o.Action?.VariableName || o.Action?.OutputVariableName || o.Action?.ChangeVariableName || o.Action?.CommitVariableName || '';
  const cap = o.Caption?.Items?.[0]?.Text || (typeof o.Caption === 'string' ? o.Caption : '');
  return `${t}${o.Name ? ' ' + o.Name : v ? ' $' + v : cap ? ' “' + cap + '”' : ''}`;
};

function propRows(before, after, drawn) {
  const a = flatten(before, drawn), b = flatten(after, drawn);
  const rows = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (k === '$Type' || k.endsWith('.$Type') || k.endsWith(']$Type')) continue;
    const x = a.get(k), y = b.get(k);
    if (JSON.stringify(x) !== JSON.stringify(y)) rows.push({ path: k, before: x, after: y });
  }
  return rows;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let idLabel = () => null; // set per document: object id → readable label
const fmtVal = (v) => (v === undefined ? '<span class="muted">—</span>' : typeof v === 'string' && GUID.test(v) && idLabel(v) ? `<span title="${esc(v)}">→ ${esc(idLabel(v))}</span>` : esc(typeof v === 'string' ? v : JSON.stringify(v)));

function propTable(groups) {
  if (!groups.length) return '<div class="ok muted">No property changes (only positions moved, or nothing stored changed).</div>';
  return groups.map((g, gi) => `<div class="pg-h" ${g.id ? `data-id="${esc(g.id)}"` : ''}>${esc(g.label)} <span class="muted">${g.what}</span>${g.id ? ` <button class="gflag" data-g="${gi}" title="Flag this change for the agent">⚑</button>` : ''}</div>
    <table class="difft props-d"><tr><th>Property</th><th>Before</th><th>After</th></tr>${g.rows.slice(0, 200).map((r) => `<tr class="${r.before === undefined ? 'add' : r.after === undefined ? 'del' : 'chg'}"><td>${esc(r.path)}</td><td>${fmtVal(r.before)}</td><td>${fmtVal(r.after)}</td></tr>`).join('')}</table>${g.rows.length > 200 ? `<p class="muted">+${g.rows.length - 200} more</p>` : ''}`).join('');
}

// review marks: per file and exact content (git blob id), so a document the agent changes again
// shows up unreviewed again
const reviewed = JSON.parse(localStorage.getItem('mxide.reviewed') || '{}');
const revKey = (x) => `${x.path}@${x.blob || ''}`;
const isReviewed = (x) => !!reviewed[revKey(x)];
function setReviewed(x, on) {
  if (on) reviewed[revKey(x)] = new Date().toISOString(); else delete reviewed[revKey(x)];
  localStorage.setItem('mxide.reviewed', JSON.stringify(reviewed));
}

const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Also reviews one range that is not a day: a commit ({ commit }), or the working tree against
// HEAD ({ pending }), optionally for a flag ({ flag }): its note, fix and verdict sit on top.
async function openDayDiff(opts = {}) {
  if (opts instanceof Event) opts = {};
  const range = !!(opts.commit || opts.pending), fl = opts.flag || null;
  const dlg = document.createElement('dialog');
  dlg.className = 'cmpdlg daydlg';
  const today = localDay(new Date());
  dlg.innerHTML = `<div class="cmp-head"><h3>${range ? (opts.commit ? `Commit <code>${esc(opts.commit.slice(0, 7))}</code>` : 'Not committed yet') : 'Changes by day'}</h3>
      <span class="day-ctl"${range ? ' hidden' : ''}><label>Day <input type="date" name="day" value="${today}" max="${today}"></label>
      <button data-a="prev" title="Previous day">‹</button><button data-a="next" title="Next day">›</button>
      <label>Include <select name="mode"><option value="worktree">commits + staged + unstaged</option><option value="staged">commits + staged</option><option value="commits">commits only</option></select></label></span>
      <button data-a="close">Close</button></div>
    ${fl ? `<div class="rv-flag"></div>` : ''}
    <div class="cmp-sub day-sub muted"></div>
    <div class="day-main"><div class="day-list"></div><div class="day-view"><div class="empty">Pick a document on the left.</div></div></div>`;
  document.body.appendChild(dlg);
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.querySelector('[data-a=close]').addEventListener('click', close);
  dlg.addEventListener('cancel', close);
  const dayIn = dlg.querySelector('[name=day]'), modeIn = dlg.querySelector('[name=mode]');
  modeIn.value = localStorage.getItem('mxide.dayMode') || 'worktree';
  const shift = (n) => { const d = new Date(dayIn.value + 'T12:00'); d.setDate(d.getDate() + n); const v = localDay(d); if (v <= today) { dayIn.value = v; load(); } };
  dlg.querySelector('[data-a=prev]').addEventListener('click', () => shift(-1));
  dlg.querySelector('[data-a=next]').addEventListener('click', () => shift(1));
  dayIn.addEventListener('change', load);
  modeIn.addEventListener('change', () => { localStorage.setItem('mxide.dayMode', modeIn.value); load(); });
  dlg.showModal();
  let data = null, seq = 0;

  function drawFlag() {
    const box = dlg.querySelector('.rv-flag');
    if (!box) return;
    const f = flags.find((x) => x.id === fl.id) || fl;
    box.innerHTML = `<div class="rvf-h"><span class="chip">${esc(stateOf(f)[1])}</span> <b>${esc(anchorLabel(f.anchor))}</b> <span class="muted">${esc(f.kind)} · ${esc(f.id)}</span></div>
      <div class="rvf-note">${esc(f.note)}</div>
      ${f.resolution?.summary ? `<div class="rvf-fix"><b>The fix</b> ${esc(f.resolution.summary)}</div>` : ''}
      ${opts.pending ? '<div class="rvf-warn">No commit names this flag, so this is everything changed or added in the working tree against the last commit: other work in progress shows too.</div>' : ''}
      <div class="rvf-acts">${toReview(f) ? '<button data-a="good" class="ok">✓ Looks good</button><button data-a="nq">Not quite…</button>' : f.reviewed ? `<span class="muted">You approved this ${ago(f.reviewed)}.</span>` : `<span class="muted">${esc(stateOf(f)[1])}</span>`}</div>`;
    box.querySelector('[data-a=good]')?.addEventListener('click', async () => { await looksGood(f); drawFlag(); });
    box.querySelector('[data-a=nq]')?.addEventListener('click', async () => { if (await notQuite(f)) close(); });
  }

  async function loadRange() {
    const list = dlg.querySelector('.day-list'), sub = dlg.querySelector('.day-sub');
    list.innerHTML = '<div class="empty spin">Loading</div>';
    try {
      const r = await api(opts.commit ? `/api/m/commit?hash=${encodeURIComponent(opts.commit)}` : '/api/m/pending');
      data = { ...r, base: r.parent?.slice(0, 12) || null, before: r.parent || null, after: r.hash, commits: opts.commit ? [{ hash: r.short, at: r.at, subject: r.subject }] : [] };
    } catch (e) { list.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    for (const d of data.docs) d.commits ||= [];
    for (const f of data.files) f.commits ||= [];
    // the flag's own files and machine bookkeeping are not part of the change (as in Changes by day)
    data.files = data.files.filter((f) => !/^(\.claude\/loop\/|\.claude\/\.doctor|architecture\/progress-report|docs\/flags\/|tests\/e2e\/artifacts\/)/.test(f.path));
    sub.innerHTML = opts.commit ? `${esc(data.subject)} <span class="muted">· ${esc(new Date(data.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))} · before: its parent <code>${esc(data.base || 'none')}</code></span>${data.flags?.length ? ` <span class="muted">· resolves ${data.flags.map(esc).join(', ')}</span>` : ''}`
      : `Before: the last commit <code>${esc(data.base || '?')}</code>. After: the working tree (staged, unstaged and new files).`;
    drawList();
  }

  async function load() {
    if (range) return loadRange();
    const my = ++seq;
    const isToday = dayIn.value === today;
    modeIn.disabled = !isToday;
    const from = new Date(dayIn.value + 'T00:00'), to = new Date(from); to.setDate(to.getDate() + 1);
    const list = dlg.querySelector('.day-list'), view = dlg.querySelector('.day-view'), sub = dlg.querySelector('.day-sub');
    list.innerHTML = '<div class="empty spin">Loading</div>';
    view.innerHTML = '<div class="empty">Pick a document on the left.</div>';
    try {
      data = await api(`/api/daydiff?from=${encodeURIComponent(from.toISOString())}${isToday ? '' : `&to=${encodeURIComponent(to.toISOString())}`}&mode=${modeIn.value}`);
    } catch (e) { list.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (my !== seq) return;
    const afterText = data.after === 'INDEX' ? 'staged (the index)' : data.after === 'WORKTREE' ? 'the working tree (staged and unstaged)' : isToday ? 'the last commit' : 'the end of the day';
    sub.innerHTML = `Before: ${data.base ? `<code>${esc(data.base)}</code>, the last commit before ${esc(dayIn.value)}` : 'nothing (no earlier commit)'}. After: ${afterText}.
      <details><summary>${data.commits.length} commit${data.commits.length === 1 ? '' : 's'} that day</summary>${data.commits.map((c) => `<div><a href="#" data-commit="${esc(c.hash)}" title="Review this commit on its own"><code>${esc(c.hash)}</code></a> ${esc(new Date(c.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))} ${esc(c.subject)}</div>`).join('')}</details>`;
    sub.querySelectorAll('[data-commit]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); openDayDiff({ commit: a.dataset.commit }); }));
    drawList();
  }

  function drawList() {
    const list = dlg.querySelector('.day-list');
    const byMod = new Map();
    for (const d of data.docs) (byMod.get(d.module) || byMod.set(d.module, []).get(d.module)).push(d);
    const screenRow = fl && hasScreen(fl) ? '<div class="dl-m">The flag</div><div class="dl-i dl-screen" data-s="1"><span class="st st-S">▣</span>On screen <span class="muted">before / after</span></div>' : '';
    list.innerHTML = `<div class="dl-count"></div>` + screenRow + (data.docs.length ? [...byMod].map(([m, ds]) => `<div class="dl-m">${esc(m)}</div>${ds.map((d) => `<div class="dl-i${isReviewed(d) ? ' rv' : ''}" data-i="${data.docs.indexOf(d)}" title="${esc(d.path)}"><span class="st st-${d.status}">${d.status}</span>${esc(d.kind === 'domainmodel' ? 'Domain model' : d.qn.split('.').pop())} <span class="muted">${esc(d.kind)}${d.commits.length ? ` · ${d.commits.length}c` : ''}</span></div>`).join('')}`).join('') : '<div class="ok muted">No model documents changed.</div>')
      + (data.files.length ? `<div class="dl-m">Other files</div>${data.files.map((f, i) => `<div class="dl-i${isReviewed(f) ? ' rv' : ''}" data-f="${i}" title="${esc(f.path)}"><span class="st st-${f.status}">${f.status}</span>${esc(f.path.split('/').pop())} <span class="muted">${esc(f.path.split('/').slice(0, -1).join('/'))}</span></div>`).join('')}` : '');
    list.querySelectorAll('.dl-i').forEach((el) => el.addEventListener('click', () => pick(el)));
    countReviewed();
    // a flag's review opens on the flagged document
    if (fl) {
      const a = fl.anchor.doc;
      const i = data.docs.findIndex((d) => DM_TYPES.has(a.type) ? d.kind === 'domainmodel' && d.module === a.module : d.qn === a.qn);
      const el = list.querySelector('.dl-screen') || list.querySelector(i >= 0 ? `.dl-i[data-i="${i}"]` : '.dl-i');
      if (el) pick(el);
    }
  }

  const itemOf = (el) => (el.dataset.s ? null : el.dataset.i ? data.docs[+el.dataset.i] : data.files[+el.dataset.f]);
  function showScreen() {
    const view = dlg.querySelector('.day-view');
    const draw = (f) => {
      if (!dlg.querySelector('.dl-screen.on')) return;
      view.innerHTML = `<div class="dv-head"><b>On screen</b> <span class="muted">the app where the flag was raised, before and after the fix</span></div><div class="cmp-body on shot-host"></div>`;
      mountScreen(view.querySelector('.shot-host'), f, draw);
    };
    draw(flags.find((x) => x.id === fl.id) || fl);
  }
  function pick(el) {
    const list = dlg.querySelector('.day-list');
    list.querySelectorAll('.dl-i.on').forEach((x) => x.classList.remove('on'));
    el.classList.add('on');
    el.scrollIntoView({ block: 'nearest' });
    if (el.dataset.s) showScreen(); else if (el.dataset.i) showDoc(data.docs[+el.dataset.i]); else showFile(data.files[+el.dataset.f]);
  }
  function countReviewed() {
    const all = [...data.docs, ...data.files];
    const n = all.filter(isReviewed).length;
    const c = dlg.querySelector('.dl-count');
    if (c) c.innerHTML = all.length ? `Seen <b>${n}</b> of ${all.length} <span class="muted">· R marks seen, N next</span>` : '';
  }
  function toggleReviewed(x, next = true) {
    const on = !isReviewed(x);
    setReviewed(x, on);
    const el = [...dlg.querySelectorAll('.dl-i')].find((e) => itemOf(e) === x);
    el?.classList.toggle('rv', on);
    countReviewed();
    const b = dlg.querySelector('.dv-head [data-a=rv]');
    if (b) b.textContent = on ? '✓ Seen' : 'Mark seen';
    if (on && next) nextUnreviewed();
  }
  function nextUnreviewed() {
    const items = [...dlg.querySelectorAll('.dl-i:not(.dl-screen)')];
    const cur = items.findIndex((e) => e.classList.contains('on'));
    const nxt = [...items.slice(cur + 1), ...items.slice(0, cur + 1)].find((e) => !e.classList.contains('rv'));
    if (nxt) pick(nxt);
  }
  dlg.addEventListener('keydown', (e) => {
    if (e.target.closest('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    const cur = dlg.querySelector('.dl-i.on');
    if (e.key.toLowerCase() === 'r' && cur && itemOf(cur)) { e.preventDefault(); toggleReviewed(itemOf(cur)); }
    if (e.key.toLowerCase() === 'n') { e.preventDefault(); nextUnreviewed(); }
  });

  // the same shape the phone sends for a flag raised from a review
  const ctx = () => ({ from: 'review', ...(range ? {} : { day: dayIn.value }), ...(fl ? { flag: fl.id } : {}), before: data.base, after: /^[0-9a-f]+$/.test(data.after) ? data.after.slice(0, 12) : data.after });
  const rangeName = () => (range ? (opts.commit ? `commit ${opts.commit.slice(0, 7)}` : 'the uncommitted changes') : dayIn.value);

  function flagFromDiff(d, o, what, rows, label = null) {
    const kind = d.kind === 'domainmodel' ? 'domainmodel' : d.kind;
    const doc = { type: kind, qn: d.kind === 'domainmodel' ? d.module : d.qn, module: d.module };
    let element = null;
    if (o) {
      const t = String(o.$Type || '');
      if (t === 'DomainModels$EntityImpl') element = { kind: 'entity', name: o.Name, id: o.$ID };
      else if (/Association$/.test(t)) element = { kind: 'association', name: o.Name, id: o.$ID };
      else if (d.kind === 'page' || d.kind === 'snippet') element = { kind: 'widget', name: o.Name || undefined, id: o.Name ? undefined : o.$ID, label: objLabel(o) };
      else element = { kind: 'activity', id: o.$ID, label: objLabel(o) };
    }
    const snap = rows?.length ? rows.map((r) => `${r.path}: ${JSON.stringify(r.before)} → ${JSON.stringify(r.after)}`).join('\n') : '';
    flagDialogCore({
      doc, sel: element ? { element } : null, context: { ...ctx(), commits: d.commits }, snapshot: snap,
      where: `${element ? `${label || objLabel(o)} (${what}) in ` : ''}${doc.qn} · review of ${rangeName()}`,
      prefill: { note: `Reviewing ${rangeName()}: ${element ? (label || objLabel(o)) + ' was ' + what : d.qn + ' was ' + (STATUS[d.status] || 'changed')}.\n\n`, kind: 'change' },
    });
  }

  async function showDoc(d) {
    const view = dlg.querySelector('.day-view');
    view.innerHTML = '<div class="empty spin">Loading</div>';
    const get = (side) => (side ? api(`/api/unitat?path=${encodeURIComponent(d.path)}&side=${side}`).then((r) => r.doc).catch(() => null) : Promise.resolve(null));
    const [b, a] = await Promise.all([d.status === 'A' ? null : get(data.before), d.status === 'D' ? null : get(data.after)]);
    const node = nodeByQn.get(d.qn) || (d.kind === 'domainmodel' ? findNode('domainmodel', d.module) : null);
    const diagram = DIFF_KINDS.has(d.kind) && (a || b);
    const describable = d.kind !== 'domainmodel' && /^\w+\.\w+$/.test(d.qn) && ['microflow', 'nanoflow', 'page', 'snippet', 'layout', 'enumeration', 'constant', 'javaaction', 'javascriptaction'].includes(d.kind);
    view.innerHTML = `<div class="dv-head"><b>${esc(d.qn)}</b> <span class="muted">${esc(d.kind)} · ${STATUS[d.status] || d.status}${d.commits.length ? ` · commits ${d.commits.map(esc).join(', ')}` : ''}</span>
        <span class="seg">${diagram && PV_KINDS.has(d.kind) ? '<button data-v="preview">Preview</button>' : ''}${diagram ? '<button data-v="diagram">Diagram</button>' : ''}${FLOWS.has(d.kind) ? '<button data-v="steps" title="The flow as a list, with the steps added, removed or changed marked">Steps</button>' : ''}<button data-v="props">Properties</button>${describable ? '<button data-v="mdl">MDL</button>' : ''}</span>${node && d.status !== 'D' ? '<button data-a="open">Open</button>' : ''}</div>
      <div class="dv-acts"><button data-a="rv">${isReviewed(d) ? '✓ Seen' : 'Mark seen'}</button><button data-a="flag">⚑ Flag</button></div>
      <div class="cmp-body" data-v="diagram"></div><div class="cmp-body cmp-pv" data-v="preview"></div><div class="cmp-body" data-v="steps"></div><div class="cmp-body" data-v="props"></div><div class="cmp-body" data-v="mdl"><div class="empty">Loading</div></div>`;
    view.querySelector('[data-a=rv]').addEventListener('click', () => toggleReviewed(d));
    view.querySelector('[data-a=flag]').addEventListener('click', () => flagFromDiff(d, null));
    if (describable) {
      const mdlHost = view.querySelector('.cmp-body[data-v=mdl]');
      const side = (s2) => (s2 ? api(`/api/describeat?side=${s2}&kind=${d.kind}&qn=${encodeURIComponent(d.qn)}`).then((r) => (r.ok ? r.text : '')).catch(() => '') : Promise.resolve(''));
      Promise.all([d.status === 'A' ? '' : side(data.before), d.status === 'D' ? '' : side(data.after)])
        .then(([x, y]) => { mdlHost.innerHTML = diffTable(x, y).replace('When flagged', 'Before').replace('<th>Now</th>', '<th>After</th>'); });
    }
    const showV = (v) => { view.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x.dataset.v === v)); view.querySelectorAll('.cmp-body').forEach((x) => x.classList.toggle('on', x.dataset.v === v)); };
    view.querySelector('.seg').addEventListener('click', (e) => e.target.dataset.v && showV(e.target.dataset.v));
    view.querySelector('[data-a=open]')?.addEventListener('click', () => { close(); openAt(node); });
    let groups;
    if (diagram) {
      if (PV_KINDS.has(d.kind)) mountCompare(view.querySelector('.cmp-body[data-v=preview]'), { before: b, after: a, kind: d.kind, api, revBefore: data.before, revAfter: data.after });
      const res = renderCompare(view.querySelector('.cmp-body[data-v=diagram]'), d.kind, b, a);
      groups = [];
      const objOf = (id) => res.A?.objects.get(id) || res.B?.objects.get(id);
      const base = (id) => { const o = objOf(id); return o && !/Flow$/.test(o.$Type) ? objLabel(o) : null; };
      idLabel = base;
      const label = (id) => { const o = objOf(id); return /Flow$/.test(o?.$Type || '') ? `${String(o.$Type).split('$').pop()} ${base(o.OriginPointer) || '?'} → ${base(o.DestinationPointer) || '?'}` : objLabel(o); };
      for (const id of res.changed) groups.push({ id, obj: objOf(id), label: label(id), what: 'changed', rows: propRows(res.B.objects.get(id), res.A.objects.get(id), res.drawn) });
      for (const id of res.added) groups.push({ id, obj: objOf(id), label: label(id), what: 'added', rows: propRows({}, res.A.objects.get(id), res.drawn) });
      for (const id of res.removed) groups.push({ id, obj: objOf(id), label: label(id), what: 'removed', rows: propRows(res.B.objects.get(id), {}, res.drawn) });
      // document-level properties (name, documentation, parameters, return type, security…)
      const docRows = a && b ? propRows(b, a, new Set([...res.drawn, ...[...(res.A?.objects.keys() || [])]])).filter((r) => !/^(ObjectCollection|Widgets|Entities|Associations|CrossAssociations|Flows|LayoutCall)\b/.test(r.path)) : [];
      if (docRows.length) groups.unshift({ id: null, label: 'Document', what: 'properties', rows: docRows });
      const host = view.querySelector('.cmp-body[data-v=diagram]');
      host.querySelectorAll('.cmp-new, .cmp-chg, .cmp-del').forEach((el) => el.addEventListener('click', () => {
        showV('props');
        view.querySelector(`.pg-h[data-id="${CSS.escape(el.dataset.id)}"]`)?.scrollIntoView({ block: 'start' });
      }));
    } else {
      groups = [{ id: null, label: d.qn, what: STATUS[d.status] || '', rows: propRows(b || {}, a || {}, null) }];
    }
    if (FLOWS.has(d.kind)) {
      // the phone's Steps comparison: the new flow, with removed steps put back where they were
      const ds = diffSteps(buildSteps(b), buildSteps(a));
      const k = (o) => ds.filter((x) => x.op === o).length;
      const sum = [k('+') && `<span class="plus">+${k('+')} added</span>`, k('-') && `<span class="minus">−${k('-')} removed</span>`, k('~') && `<span class="tilde">~${k('~')} changed</span>`].filter(Boolean).join(' · ');
      const host = view.querySelector('.cmp-body[data-v=steps]');
      host.innerHTML = `<div class="steps-view"><div class="st-doc">${sum || 'No step differs: only positions or layout changed.'} <span class="muted">· click a step to see it on the diagram</span></div>${ds.map((x) => stepRowHtml(x)).join('')}</div>`;
      host.addEventListener('click', (e) => {
        const r = e.target.closest('.st-row');
        if (!r) return;
        showV('diagram');
        const el = view.querySelector(`.cmp-body[data-v=diagram] .cmp-pane:${r.classList.contains('op-del') ? 'first' : 'last'}-child [data-id="${CSS.escape(r.dataset.id)}"]`)
          || view.querySelector(`.cmp-body[data-v=diagram] [data-id="${CSS.escape(r.dataset.id)}"]`);
        el?.scrollIntoView({ block: 'center', inline: 'center' });
      });
    }
    const shown = groups.filter((g) => g.rows.length || g.what !== 'changed');
    view.querySelector('.cmp-body[data-v=props]').innerHTML = propTable(shown);
    view.querySelectorAll('.gflag').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const g = shown[+b.dataset.g];
      flagFromDiff(d, g.obj, g.what, g.rows, g.label);
    }));
    view.querySelectorAll('.pg-h[data-id]').forEach((h) => h.addEventListener('click', () => {
      showV('diagram');
      view.querySelector(`.cmp-body[data-v=diagram] [data-id="${CSS.escape(h.dataset.id)}"]`)?.scrollIntoView({ block: 'center', inline: 'center' });
    }));
    showV(diagram ? (PV_KINDS.has(d.kind) ? 'preview' : 'diagram') : 'props');
    // drawn while hidden, so scroll to the first change now that it is laid out
    const host = view.querySelector('.cmp-body[data-v=diagram]');
    (host.querySelector('.cmp-pane:last-child .cmp-new, .cmp-pane:last-child .cmp-chg') || host.querySelector('.cmp-del'))?.scrollIntoView({ block: 'center', inline: 'center' });
  }

  async function showFile(f) {
    const view = dlg.querySelector('.day-view');
    view.innerHTML = '<div class="empty spin">Loading</div>';
    const get = (side) => (side ? api(`/api/fileat?path=${encodeURIComponent(f.path)}&side=${side}`) : Promise.resolve({ text: '' }));
    const [b, a] = await Promise.all([f.status === 'A' ? { text: '' } : get(data.before), f.status === 'D' ? { text: '' } : get(data.after)]);
    view.innerHTML = `<div class="dv-head"><b>${esc(f.path)}</b> <span class="muted">${STATUS[f.status] || f.status}${f.commits.length ? ` · commits ${f.commits.map(esc).join(', ')}` : ''}</span><span class="dv-acts" style="margin-left:auto"><button data-a="rv">${isReviewed(f) ? '✓ Seen' : 'Mark seen'}</button></span></div>
      <div class="cmp-body on" style="display:block;overflow:auto">${a.binary || b.binary ? '<div class="empty">Binary file.</div>' : diffTable(b.text ?? '', a.text ?? '').replace('When flagged', 'Before').replace('<th>Now</th>', '<th>After</th>')}</div>`;
    view.querySelector('[data-a=rv]').addEventListener('click', () => toggleReviewed(f));
  }

  if (fl) drawFlag();
  load();
}

$('#btnDay').addEventListener('click', () => openDayDiff());
$('#btnApp').addEventListener('click', openAppDialog);
$('#btnPhone').addEventListener('click', openPhoneDialog);

// ------------------------------------------------------------ the running app
//
// Open a page in the app (a page with a URL opens at /p/<url>; one without opens the app's home,
// since Mendix pages without a URL can only be reached by navigating), and flag from the app with
// a bookmarklet that loads /inapp.js from this IDE into the app's page.

let defaultAppBase = 'http://localhost:8080'; // the server's --app-url, from /api/info
const appBase = () => (localStorage.getItem('mxide.appBase') || defaultAppBase).replace(/\/+$/, '');

async function openInApp(d) {
  let doc = d.finalDoc || d.unit?.doc;
  if (!doc) { try { doc = (await api(`/api/unit?kind=page&qn=${encodeURIComponent(d.node.qualifiedName)}`)).doc; } catch { /* below */ } }
  const url = doc?.Url || '';
  if (!url) {
    if (!confirm(`${d.node.qualifiedName} has no URL, so the app cannot open it directly: it is reached by navigating (a button, a menu item, a microflow).\n\nOpen the app's home page instead?`)) return;
    return window.open(appBase() + '/', 'mxapp');
  }
  if (/\{/.test(url)) alert(`This page's URL takes parameters (${url}); the app will need them filled in.`);
  window.open(`${appBase()}/p/${url.replace(/^\/+/, '')}`, 'mxapp');
}

function openAppDialog() {
  const dlg = document.createElement('dialog');
  dlg.className = 'appdlg';
  const bm = `javascript:(()=>{const s=document.createElement('script');s.src='${location.origin}/inapp.js?'+Date.now();document.body.appendChild(s)})()`;
  dlg.innerHTML = `<form method="dialog">
    <h3>Running app</h3>
    <label>App address <input name="base" value="${esc(appBase())}" size="34"></label>
    <div class="muted">Where pages open from ↗ In app. Kept in this browser.</div>
    <p><button type="button" data-a="open">Open the app</button></p>
    <h4>Flag from the app</h4>
    <p>Drag this to your bookmarks bar: <a class="bmk" href="${esc(bm)}">⚑ Flag in ${esc(appName)}</a></p>
    <div class="muted">In the app (in a browser on this machine), click the bookmark, then click a button, a field, a list: anything named on the page. A short form sends the note here as a flag on that widget, on the page or snippet that defines it. Esc cancels.</div>
    <div class="muted">The IDE answers only on this machine (127.0.0.1), so this works in the app opened here, at localhost or at its LAN address; not from a phone.</div>
    <p class="r"><button value="ok" class="primary">Done</button></p></form>`;
  document.body.appendChild(dlg);
  const inp = dlg.querySelector('[name=base]');
  const save = () => { const v = inp.value.trim(); if (/^https?:\/\//.test(v)) localStorage.setItem('mxide.appBase', v); };
  inp.addEventListener('change', save);
  dlg.querySelector('[data-a=open]').addEventListener('click', () => { save(); window.open(appBase() + '/', 'mxapp'); });
  dlg.querySelector('.bmk').addEventListener('click', (e) => { e.preventDefault(); alert('Drag it to the bookmarks bar, then click it while the app is open.'); });
  dlg.addEventListener('close', () => { save(); dlg.remove(); });
  dlg.showModal();
}

async function openPhoneDialog() {
  let r;
  try { r = await api('/api/m/code', {}); } catch (e) { return alert(e.message); }
  const dlg = document.createElement('dialog');
  dlg.className = 'appdlg';
  const phones = r.phones.length ? r.phones.map((p) => `<li>${esc(p.name)} · paired ${esc(p.created.slice(0, 10))} · last seen ${esc((p.lastSeen || '').replace('T', ' ').slice(0, 16))}</li>`).join('') : '<li class="muted">none</li>';
  dlg.innerHTML = `<form method="dialog">
    <h3>Use the IDE from a phone</h3>
    ${(() => {
      const pub = r.urls.filter((u) => u.startsWith('https:')), lan = r.urls.filter((u) => !u.startsWith('https:'));
      const list = (us) => us.map((u) => `<p><code style="font-size:15px">${esc(u)}</code></p>`).join('');
      return (pub.length ? `<p>From anywhere (ngrok tunnel):</p>${list(pub)}` : '')
        + (r.lan ? `<p>On the same Wi-Fi:</p>${list(lan) || '<p class="muted">This machine has no network address right now.</p>'}`
          : pub.length ? '' : `<p>The IDE answers only on this machine. Restart it with <code>--lan</code> to reach it from a phone on the same Wi-Fi:</p><p><code>npx github:tieniber/mendix-web-ide . --lan</code></p>`);
    })()}
    <p>Then type this pairing code:</p>
    <p style="font:600 34px/1.2 ui-monospace,Menlo,monospace;letter-spacing:.25em">${esc(r.code)}</p>
    <div class="muted">It works once, until ${esc(new Date(r.expiresAt).toLocaleTimeString())}. A paired phone can read the model, raise and answer flags, review changes and send flags to the agent; it cannot apply MDL, revert, run the gates or stop a run.</div>
    <h4>Paired phones</h4><ul>${phones}</ul>
    <p class="r">${r.phones.length ? '<button type="button" data-a="out">Sign all phones out</button> ' : ''}<button value="ok" class="primary">Done</button></p></form>`;
  document.body.appendChild(dlg);
  dlg.querySelector('[data-a=out]')?.addEventListener('click', async () => { if (!confirm('Sign every paired phone out? Each will need a new code.')) return; await api('/api/m/signout-all', {}); dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}

// ------------------------------------------------------------ notifications

// flags are worked by an agent outside the IDE (a Claude Code session running /work-flags)

let agent = { running: false };




const notifyOn = () => localStorage.getItem('mxide.notify') === '1' && 'Notification' in window && Notification.permission === 'granted';
async function toggleNotify() {
  if (notifyOn()) localStorage.setItem('mxide.notify', '0');
  else if ('Notification' in window && (await Notification.requestPermission()) === 'granted') localStorage.setItem('mxide.notify', '1');
  else alert('This browser did not allow notifications. The tab title still shows how many flags wait on you.');
  renderFlags();
}

function notify(title, body, flagId = null) {
  toast(`${title}: ${body}`, flagId);
  if (!notifyOn() || !document.hidden) return;
  const n = new Notification(title, { body, tag: flagId || title });
  n.onclick = () => { window.focus(); showPanel('flags'); if (flagId) { openFlag.add(flagId); renderFlags(flagId); } };
}

function toast(text, flagId) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = text;
  t.addEventListener('click', () => { showPanel('flags'); if (flagId) { openFlag.add(flagId); flagFilter = 'all'; renderFlags(flagId); } t.remove(); });
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 8000);
}

function notifyFlagChanges(before, after) {
  const was = new Map(before.map((f) => [f.id, f]));
  if (!before.length && flagsSeenOnce === false) { flagsSeenOnce = true; } else {
    for (const f of after) {
      const p = was.get(f.id);
      if (!p || p.status === f.status) continue;
      const last = f.thread.at(-1)?.text || f.note || '';
      if (f.status === 'needs-info') notify('The agent has a question', `${anchorLabel(f.anchor)}: ${last.slice(0, 160)}`, f.id);
      else if (f.status === 'done') notify('Flag done', `${anchorLabel(f.anchor)}: ${(f.resolution?.summary || '').slice(0, 160)}`, f.id);
      else if (f.status === 'in-progress') toast(`Agent started: ${anchorLabel(f.anchor)}`, f.id);
    }
  }
  const waiting = attention(after);
  document.title = (waiting ? `(${waiting}) ` : '') + 'Mendix Web IDE';
}
let flagsSeenOnce = false;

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
  modelStamp = s;
  await modelChanged();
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

// ------------------------------------------------------------ workspace
//
// The open tabs (and each one's view) survive a reload, kept per browser. The address names what
// is in front: #/doc/<type>/<qualified name>, or #/flag/<id> while a flag is open in the Flags
// tab, so a link opens the IDE on that document or flag.

const enc = encodeURIComponent;
function setHash() {
  if (restoring) return;
  const d = activeDoc();
  const flagUp = openFlagLast && openFlag.has(openFlagLast) && $('#panel-flags').classList.contains('active') && !document.querySelector('.editor-area').classList.contains('bmin');
  const h = flagUp ? `#/flag/${enc(openFlagLast)}` : d ? `#/doc/${enc(d.node.type)}/${enc(d.node.qualifiedName || d.node.label)}` : '';
  if (h !== location.hash) history.replaceState(null, '', h || location.pathname);
}
function saveTabs() {
  if (restoring) return;
  localStorage.setItem('mxide.tabs', JSON.stringify({ tabs: [...docs.values()].map((d) => ({ type: d.node.type, qn: d.node.qualifiedName || d.node.label, view: d.view })), active }));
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
  if (isClosed(f)) flagFilter = 'all';
  openFlag.add(id); openFlagLast = id;
  showPanel('flags');
  renderFlags(id);
  if (markRead(f)) renderFlags(id);
  return true;
}
async function restoreWorkspace() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('mxide.tabs')); } catch { /* none */ }
  restoring = true;
  try {
    for (const t of saved?.tabs || []) { const n = findNode(t.type, t.qn); if (n) await openDoc(n, t.view); }
    if (saved?.active && docs.has(saved.active)) activate(saved.active);
  } finally { restoring = false; }
  if (!(await openFromHash())) saveTabs();
}
window.addEventListener('hashchange', () => openFromHash());

// ------------------------------------------------------------ boot

(async () => {
  const info = await api('/api/info');
  $('#project').textContent = info.project;
  projectName = info.project;
  appName = info.name || info.project;
  if (info.appUrl) defaultAppBase = info.appUrl.replace('127.0.0.1', 'localhost');
  loadTypes();
  pollFlags();
  loadProblems();
  setInterval(() => { pollFlags(); watchModel(); }, 4000);
  setInterval(() => loadRuntimeErrors(), 6000);
  watchModel();
  // a tab coming back to the front catches up at once
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { pollFlags(); watchModel(); } });
  try { await loadTree(); } catch (e) { $('#tree').innerHTML = `<p class="muted" style="padding:0 12px">${esc(e.message)}</p>`; return; }
  booted = true;
  restoreWorkspace();
})();

// ------------------------------------------------------------ stale page
// The IDE's code changes while a tab stays open; unlike the phone (which reloads itself when idle),
// this page can hold unsaved edits, so it says so and lets you reload.
{
  let first = null;
  const check = async () => {
    try {
      const { ui } = await (await fetch('/api/m/me')).json();
      if (!ui) return;
      if (first === null) { first = ui; return; }
      if (ui !== first && !document.getElementById('stale-bar')) {
        const bar = Object.assign(document.createElement('div'), { id: 'stale-bar' });
        bar.innerHTML = 'The IDE has been updated since this page opened. <button>Reload</button> <button data-x>Later</button>';
        bar.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:9999;background:#111827;color:#fff;padding:8px 12px;border-radius:8px;font:13px system-ui;display:flex;gap:8px;align-items:center;box-shadow:0 6px 20px rgba(0,0,0,.25)';
        bar.querySelector('button').addEventListener('click', () => location.reload());
        bar.querySelector('[data-x]').addEventListener('click', () => { bar.remove(); first = ui; });
        document.body.appendChild(bar);
      }
    } catch { /* server restarting */ }
  };
  check();
  setInterval(() => { if (!document.hidden) check(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
}

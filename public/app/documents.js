// Document tabs and what a tab shows: diagram, steps, structure, text, and the properties of
// the selected element.
import { renderMicroflow, renderDomainModel, renderPage, activityOutputs } from '../../shared/diagrams.js';
import { mountPreview } from '../../shared/preview.js';
import { buildSteps, KINDS as STEP_KINDS, oneLine } from '../../shared/steps.js';
import { createEditor } from '../editor.js';
import { widgetOutline } from '../../shared/text.js';
import { esc } from '../../shared/util.js';
import { LIVE } from '../../shared/flag-state.js';
import { $, pt, api, ui } from './core.js';
import { ICON, PREVIEWABLE, FLOWS, DIAGRAM } from './explorer.js';
import { projectTypes } from './panels.js';
import { flags, flagOnDoc, flagSelected, drawPins, flagsInProps, renderFlags } from './flags.js';
import { targetsOf, linksInProps, infoInProps, openAt, recordNav } from './links.js';
import { problemsInProps, renderProblems } from './problems.js';
import { openInApp } from './running.js';
import { openDayDiff } from './daydiff.js';
import { saveTabs } from './workspace.js';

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
      <span class="seg">${PREVIEWABLE.has(n.type) ? '<button data-v="preview" title="Design view: the page in the app\'s theme">Preview</button>' : ''}${DIAGRAM.has(n.type) ? '<button data-v="diagram">Diagram</button>' : ''}${FLOWS.has(n.type) ? '<button data-v="steps" title="The flow as a list of steps, top to bottom, with branches indented">Steps</button>' : ''}<button data-v="mdl" title="The document as text">Text</button><button data-v="json">Model JSON</button></span>
      ${n.type === 'page' ? '<button data-a="inapp" title="Open this page in the running app">↗ In app</button>' : ''}
      <button data-a="flag" class="flagbtn" title="Flag the selected element, or the whole document, for an agent to change (F)">⚑ Flag<span class="fc"></span></button>
      <button data-a="history" title="Every commit that changed this document, and what each changed">History</button>
      <button data-a="reload" title="Reload from the model">Reload</button>
    </div>
    <div class="view" data-view="diagram"></div><div class="view" data-view="preview"></div><div class="view" data-view="steps"></div><div class="view" data-view="mdl"></div><div class="view" data-view="json"></div>`;
  d.el.querySelector('.seg').addEventListener('click', (e) => { const v = e.target.dataset.v; if (v) showView(d, v); });
  d.el.querySelector('[data-a=reload]').addEventListener('click', () => reloadDoc(d));
  d.el.querySelector('[data-a=history]').addEventListener('click', () => openDayDiff({ history: { kind: diagramKind(n), qn: n.qualifiedName || n.label, module: moduleOf(d) } }));
  d.el.querySelector('[data-a=flag]').addEventListener('click', () => flagSelected(d));
  d.el.querySelector('[data-a=inapp]')?.addEventListener('click', () => openInApp(d));
  $('#docs').appendChild(d.el);
  activate(key);
  showView(d, d.view);
}

// ------------------------------------------------------------ steps (the phone's view of a flow)
//
// The flow read top to bottom, one row per activity, branches indented under their condition,
// built by shared/steps.js like the phone's Steps tab. A click selects the activity, as on the diagram:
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
  d.handles = null; // the CLI's step numbers belong to the model as it was: ask again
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
      if (!d.objects) d.objects = renderPage(current(), () => {}).objects;
      d.preview = mountPreview(host, { getDoc: current, kind: n.type, api, onSelect: (id, ev) => { if ((ev?.metaKey || ev?.ctrlKey) && id) { const o = d.objects?.get(id); const t = o && targetsOf(d, o)[0]; if (t) return openAt(t.node, t.via.split('.').length === 3 ? t.via : null); } select(d, id); } });
      d.preview.select(d.sel || null);
      if (d.key === active) linksInProps(d);
    } else if (v === 'mdl') {
      const r = await api(`/api/describe?kind=${encodeURIComponent(n.type)}&qn=${encodeURIComponent(n.qualifiedName || n.label)}`);
      d.editor = createEditor(r.text, null, { readOnly: true });
      const src = Object.assign(document.createElement('div'), { className: 'textsrc muted' });
      // the IDE reads the model on disk: what an agent's session holds unsaved is not here
      const saved = r.savedAt ? ` The model as last saved, ${new Date(r.savedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}.` : '';
      src.textContent = (r.source === 'mendix' ? 'As the Mendix CLI shows it: the notation the agent reads and writes.' : r.ok ? 'Made by the IDE from the stored document.' : '') + (r.ok ? saved : '');
      src.title = 'A change an agent has made but not saved yet does not show here until it saves.';
      const wrap = Object.assign(document.createElement('div'), { className: 'textview' });
      wrap.append(src, d.editor.el);
      host.replaceChildren(wrap);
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
  // the strip scrolls sideways when it is full: keep the tab in front in view
  docs.get(key)?.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  document.body.classList.remove('show-explorer'); // narrow window: the explorer has done its job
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
  ui.openFlagLast = null;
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
  if (d.ek === 'mf' && !d.handles) loadSteps(d).catch(() => {});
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

// The Mendix CLI numbers a flow's steps, and the agent addresses an activity as "step N". When
// the CLI is installed the IDE shows the same numbers; without it an activity goes by its id.
async function loadSteps(d) {
  const r = await api(`/api/describe?kind=${d.node.type}&qn=${encodeURIComponent(d.node.qualifiedName)}`).catch(() => ({}));
  d.handles = { ok: !!r.steps, steps: r.steps || {}, stepText: r.stepText || {} };
  if (d.key === active && d.sel && d.objects?.has(d.sel) && d.view === 'diagram') selectPanel(d, d.sel);
  return d.handles;
}
// an activity as one line, from the stored flow
const ownStep = (d, id) => { const st = buildSteps(d.finalDoc || d.unit?.doc).find((x) => x.id === id); return st ? `${st.title}${st.detail ? `: ${st.detail}` : ''}` : ''; };

function activityPanel(d, o) {
  const n = d.handles?.steps[o.$ID];
  const cli = n != null ? d.handles.stepText[n] : '';
  const own = cli ? '' : ownStep(d, o.$ID);
  $('#props').innerHTML = `<h4>${esc(String(o.$Type || '').replace('$', ' › '))}</h4>
    ${cli ? `<div class="muted" style="font-size:11px">Step ${n}, as the agent reads it</div><div class="stmt-pre">${esc(cli)}</div>` : own ? `<div class="stmt-pre">${esc(own)}</div>` : ''}
    <details style="margin-top:12px"><summary>All properties</summary>${rawProps(o)}</details>`;
}

// ------------------------------------------------------------ properties

// ------------------------------------------------------------ pages and snippets



// A free name like ctnName3: from the toolbox prefix (plus a word from the caption or attribute),
// unused on the page as stored and as pending.

async function mountPage(d, host) {
  await getUnit(d);
  d.params = (d.unit.doc.Parameters || []).map((x) => '$' + x.Name);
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
  const box = renderPage(doc, (o) => select(d, o ? o.$ID : null));
  d.objects = box.objects;
  d.pview.replaceChildren(box);
  box.scrollTop = scroll;
  if (d.sel) box.querySelector(`[data-id="${CSS.escape(d.sel)}"]`)?.classList.add('sel');
  drawPins(d);
}

// Attributes of the entity a new widget would sit in: the target's own context for INTO, else
// its parent's.





// Undo a pending insert, and every later edit aimed at a widget it declared.


function widgetPanel(d, o) {
  $('#props').innerHTML = `<h4>${esc(o.__kind || String(o.$Type).split('$').pop())} ${esc(o.Name || '')}</h4>
    <div class="sub">Outline</div><pre class="mdlsnip">${esc(widgetOutline(o).join('\n'))}</pre>
    <details><summary>All properties</summary>${rawProps(o)}</details>`;
}

function pagePanel(d) {
  const title = d.unit.doc.Title?.Items?.find((i) => i.Text)?.Text;
  $('#props').innerHTML = `<h4>${d.node.type === 'snippet' ? 'Snippet' : d.node.type === 'layout' ? 'Layout' : 'Page'}</h4>
    ${title ? `<table><tr><td>Title</td><td>${esc(title)}</td></tr></table>` : ''}
    <p class="muted">${d.params.length ? 'Parameters: ' + esc(d.params.join(', ')) : 'No parameters.'}</p>
    <p class="muted">Select a widget to see its outline and properties.</p>`;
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

export { docs, active, activeDoc, diagramKind, editKind, moduleOf, openDoc, stepRowHtml, reloadDoc, showView, activate, renderDiagram, select, ownStep };

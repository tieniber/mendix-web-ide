// Where a document goes to and is used, who can open it, usages, and "Ask about this".
import { esc } from '../../shared/util.js';
import { $, api } from './core.js';
import { DIAGRAM, nodeByQn } from './explorer.js';
import { docs, active, activeDoc, moduleOf, openDoc, showView, activate, select } from './documents.js';
import { showPanel } from './panels.js';
import { docAnchor, selectedElement } from './flags.js';

// ------------------------------------------------------------ navigation
//
// Go to definition: any qualified name inside the selected object that names a document (a
// called microflow, a shown page, a snippet, a generalization) is a link; Cmd/Ctrl+click on the
// diagram follows the first one. Usages and search are answered by the server from the model files.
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
  const note = '';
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
    <div class="muted">Claude answers from the element as it is now and the project's files. It can read but not run or change anything.</div>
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
    let text = '';
    try { text = (await api('/api/snapshot', { anchor: { doc: docAnchor(d), element: sel?.element || null } })).text; } catch { /* the agent can still read */ }
    let r = await api('/api/ask', { question, qn, kind: d.node.type, element: sel ? `${sel.element.kind} ${sel.element.name || sel.element.label || ''}` : '', text });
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
  findPanel(`Search <b>${esc(t)}</b>`, '<div class="ok muted spin">Searching…</div>');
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

export { targetsOf, linksInProps, infoInProps, openAt, navStack, recordNav };

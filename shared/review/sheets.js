// What opens in the bottom sheet: a marked item's Before / After table, a flow step (one view
// whether it was clicked in Steps or in the picture), a widget picked in a preview, the form for a
// flag. And the step rows of the Steps tab, which open the step's sheet.
//
// Each takes c, what the page can do with the thing shown, every part optional:
//   flag({ element, label, snapshot })   flags it
//   ask(step)                            asks about a step
//   link(qn)                             a document that can be opened: { href, type, name, qn }, or null
//   flagsOn(id)                          the open flags on a step: [{ href, status, label, note }]
//   sel                                  the id of the step to mark
import { on, openSheet, closeSheet } from './act.js';
import { docBadge, svg } from './card.js';
import { KINDS } from '../steps.js';
import { widgetOutline } from '../text.js';
import { esc, oneLine, short, OP_WORD } from '../util.js';

const CHEV = 'M9 6l6 6-6 6';
const opClass = (op) => `op-${op === '+' ? 'add' : op === '-' ? 'del' : 'chg'}-t`;
const stepBadge = (k) => { const [t, bg, fg] = KINDS[k] || KINDS.other; return `<span class="badge" style="background:${bg};color:${fg}">${t}</span>`; };

const changeVal = (v) => (v === undefined ? '<span class="faint">—</span>' : esc(String(v).length > 4000 ? String(v).slice(0, 4000) + ' …' : String(v)) || '<span class="faint">(empty)</span>');
const changeTable = (rows) => `<table class="vis-rows"><tr><th></th><th>Before</th><th>After</th></tr>${rows.map(([k, b, a]) => `<tr><td>${esc(k)}</td><td class="b">${changeVal(b)}</td><td class="a">${changeVal(a)}</td></tr>`).join('')}</table>`;
const rowsText = (rows) => rows.map(([k, b, a]) => `${k || 'was'}: ${b ?? '—'} → ${a ?? '—'}`).join('\n');
export const closeButton = () => `<button class="btn block" ${on(closeSheet)}>Close</button>`;
// the sheet's buttons: the one given (or Close), and Flag where the page takes flags
const buttons = (c, what, first = '') => (c.flag || first ? `<div class="row">${first || `<button class="btn" ${on(closeSheet)}>Close</button>`}${c.flag ? `<button class="btn primary" ${on(() => c.flag(what()))}>⚑ Flag this</button>` : ''}</div>` : closeButton());
// a link leaves the page under the sheet, so the sheet goes with it
// a link's target: its own go() where the page opens it elsewhere (Studio Pro), else its #address
const goTo = (to) => on(() => { closeSheet(); if (to.go) to.go(); else location.hash = to.href; });

// A marked item clicked in a picture: { title, kind, op, rows:[[label, before, after]…], detail, element }
export function detailSheet(x, c = {}) {
  if (x.step) return stepSheet(x.step, c); // a flow step clicked in the picture: the same view as in Steps
  openSheet(`<h2>${esc(x.title)}</h2><div class="small muted" style="margin:-6px 0 10px">${esc(x.kind || '')} · <span class="${opClass(x.op)}">${esc(OP_WORD[x.op] || '')}</span></div>
    ${x.detail ? `<div class="vis-det">${esc(x.detail)}</div>` : ''}
    ${x.rows?.length ? changeTable(x.rows) : x.op === '~' ? '<div class="small muted">Only settings the diagram does not show changed. The Steps or Text tab has the full difference.</div>' : ''}
    ${buttons(c, () => ({ element: x.element, label: x.title, snapshot: [`${x.kind || ''} ${x.title} (${OP_WORD[x.op] || 'as it is'})`.trim(), x.detail, rowsText(x.rows || [])].filter(Boolean).join('\n') }))}`);
}

export function stepRow(s, c = {}) {
  const pad = 14 + s.depth * 20;
  const guide = s.depth ? `background-image:linear-gradient(#d0d5dd,#d0d5dd);background-size:2px 100%;background-position:${pad - 11}px 0;` : '';
  if (s.label) return `<div class="lab" style="padding-left:${pad}px;${guide}">${esc(s.label)}</div>`;
  const cls = ['step', { '+': 'op-add', '-': 'op-del', '~': 'op-chg' }[s.op], c.sel && c.sel === s.id && 'sel', s.disabled && 'disabled'].filter(Boolean).join(' ');
  const flags = c.flagsOn?.(s.id) || [];
  return `<button class="${cls}" id="s-${esc(s.id)}" style="padding-left:${pad}px;${guide}" ${on(() => stepSheet(s, c))}>
    ${stepBadge(s.kind)}<span class="b"><span class="tt">${esc(oneLine(s.title, 120))}${s.disabled ? ' (disabled)' : ''}</span>${s.detail ? `<span class="dt">${esc(oneLine(s.detail, 160))}</span>` : ''}${s.op === '~' && s.was ? `<span class="was">${esc(oneLine(s.was, 160))}</span>` : ''}</span>
    ${flags.length ? `<span class="fl">⚑ ${flags.length}</span>` : ''}</button>`;
}

// What changed in a step as a Before / After table (the same table every picture uses), then all
// its properties, the changed ones marked.
export function stepSheet(s, c = {}) {
  const changed = new Set(s.changedProps || []);
  let rows = [];
  if (s.op === '~') {
    const bp = new Map(s.before?.props || []), ap = new Map(s.props || []);
    rows = [...changed].map((k) => [k, bp.get(k), ap.get(k)]);
    if (!rows.length && s.was) rows.push(['', s.was, s.detail || s.title]);
  }
  const props = s.props?.length ? `<dl class="kv">${s.props.map(([k, v]) => `<dt>${esc(k)}</dt><dd class="${changed.has(k) ? 'ch' : ''}">${esc(v)}</dd>`).join('')}</dl>` : '';
  const to = s.goes ? c.link?.(s.goes) : null;
  const flags = c.flagsOn?.(s.id) || [];
  openSheet(`<h2>${stepBadge(s.kind)}<span>${esc(oneLine(s.title, 80))}</span></h2>
    <div class="small muted" style="margin:-6px 0 10px">Step${s.op ? ` · <span class="${opClass(s.op)}">${esc(OP_WORD[s.op] || '')}</span>` : ''}</div>
    ${s.op !== '~' && s.detail ? `<div class="vis-det">${esc(s.detail)}</div>` : ''}
    ${rows.length ? changeTable(rows) : ''}
    ${to ? `<a class="btn" href="${to.href}" ${goTo(to)}>${esc(to.label || `Go to ${short(s.goes)}`)} ${svg(CHEV, 16)}</a>` : s.goes ? `<div class="small muted">Goes to ${esc(s.goes)}</div>` : ''}
    ${flags.map((f) => `<a class="card" style="margin:0;width:100%" href="${f.href}" ${goTo(f)}><span class="b"><span class="meta"><span class="chip ${esc(f.status)}">${esc(f.label)}</span></span><span class="ttl">${esc(f.note)}</span></span></a>`).join('')}
    ${props ? `<details${s.op === '~' ? '' : ' open'}><summary class="small" style="min-height:32px">All properties</summary>${props}</details>` : ''}
    <div id="askout"></div>
    ${buttons(c, () => ({ element: { kind: 'activity', id: s.id, label: oneLine(s.title, 80) }, label: oneLine(s.title, 60), snapshot: [`${s.title}${s.detail ? `: ${s.detail}` : ''}${s.op ? ` (${OP_WORD[s.op]})` : ''}`, rowsText(rows)].filter(Boolean).join('\n') }),
    c.ask && s.op !== '-' ? `<button class="btn" ${on(() => c.ask(s))}>? Ask</button>` : '')}`);
}

// A widget picked in a preview: its type and the documents it refers to; where the page can open
// them, each one a link. ids: the widgets that can be picked themselves (their own are left out).
const QN_RE = /^[A-Za-z_]\w*\.[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/;
export function widgetSheet(doc, id, ids, c = {}) {
  let o = null;
  const find = (v) => { if (o || !v || typeof v !== 'object') return; if (v.$ID === id) { o = v; return; } Object.values(v).forEach(find); };
  find(doc);
  if (!o) return;
  const refs = new Set();
  const visit = (v) => {
    if (typeof v === 'string') { if (QN_RE.test(v)) refs.add(v); }
    else if (v && typeof v === 'object') { if (v !== o && v.$ID && ids.has(v.$ID)) return; Object.values(v).forEach(visit); }
  };
  visit(o);
  const name = o.Name || String(o.$Type || 'Widget').split('$').pop();
  let list;
  if (c.link) {
    const to = new Map([...refs].map((r) => c.link(r)).filter(Boolean).map((n) => [n.qn, n]));
    list = [...to.values()].map((n) => `<a class="card" href="${n.href}" ${goTo(n)}>${docBadge(n.type)}<span class="b"><span class="ttl">${esc(n.name)}</span><span class="where">${esc(n.qn)}</span></span><span class="chev">${svg(CHEV, 18)}</span></a>`).join('')
      || '<div class="small muted" style="padding:8px 0">Nothing to open from this widget.</div>';
  } else {
    list = refs.size ? `<div class="small" style="margin-top:8px">Refers to:</div><ul class="small mono">${[...refs].map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : '<div class="small muted" style="padding:8px 0">It refers to no other document.</div>';
  }
  openSheet(`<h2><span>${esc(name)}</span></h2><div class="small muted">${esc(String(o.$Type || '').split('$').pop())}</div>
    ${list}
    ${buttons(c, () => ({ element: o.Name ? { kind: 'widget', name: o.Name } : { kind: 'widget', id: o.$ID, label: name }, label: name, snapshot: widgetOutline(o).join('\n') }))}`);
}

// ---------------------------------------------------------------- writing a flag

// A flag's kind and note, and the button that raises it. send({ kind, note }) raises it and says so;
// what it throws is shown in the form, which stays as it was written.
export function flagForm(send) {
  return `<label class="small" for="fk">Kind</label>
    <select id="fk"><option value="change">Change: make it do something different</option><option value="bug">Bug: it is wrong</option><option value="question">Question: explain or advise</option></select>
    <label class="small" for="fn">What should be different? Write it as you would to a colleague.</label>
    <textarea id="fn" rows="4"></textarea>
    <div class="small" id="fe" role="alert" style="color:var(--del-ink)"></div>
    <div class="row"><button class="btn" ${on(closeSheet)}>Cancel</button><button class="btn primary" ${on(async (el) => {
      const note = document.getElementById('fn').value.trim(), err = document.getElementById('fe');
      if (!note) { err.textContent = 'Write a note first.'; return; }
      el.disabled = true;
      try { await send({ kind: document.getElementById('fk').value, note }); } catch (e) { err.textContent = e.message; el.disabled = false; }
    })}>Raise flag</button></div>`;
}

// where: what the flag is on, in words
export function flagSheet(where, send, { title = 'Flag this' } = {}) {
  openSheet(`<h2>⚑ ${esc(title)}</h2><div class="small mono">${esc(where)}</div>${flagForm(send)}`);
}

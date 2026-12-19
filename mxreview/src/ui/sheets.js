// What opens in the bottom sheet: a marked item's Before / After table, a flow step (one view
// whether it was clicked in Steps or in the picture), a widget picked in a preview. And the step
// rows of the Steps tab, which open the step's sheet.
import { on, openSheet, closeSheet } from './act.js';
import { KINDS } from '../../../shared/steps.js';
import { esc, oneLine, OP_WORD } from '../../../shared/util.js';

const opClass = (op) => `op-${op === '+' ? 'add' : op === '-' ? 'del' : 'chg'}-t`;
export const stepBadge = (k) => { const [t, bg, fg] = KINDS[k] || KINDS.other; return `<span class="badge" style="background:${bg};color:${fg}">${t}</span>`; };

const changeVal = (v) => (v === undefined ? '<span class="faint">—</span>' : esc(String(v).length > 4000 ? String(v).slice(0, 4000) + ' …' : String(v)) || '<span class="faint">(empty)</span>');
export const changeTable = (rows) => `<table class="vis-rows"><tr><th></th><th>Before</th><th>After</th></tr>${rows.map(([k, b, a]) => `<tr><td>${esc(k)}</td><td class="b">${changeVal(b)}</td><td class="a">${changeVal(a)}</td></tr>`).join('')}</table>`;
const closeButton = () => `<button class="btn block" ${on(closeSheet)}>Close</button>`;

// A marked item clicked in a picture: { title, kind, op, rows:[[label, before, after]…], detail }
export function detailSheet(x) {
  if (x.step) return stepSheet(x.step); // a flow step clicked in the picture: the same view as in Steps
  openSheet(`<h2>${esc(x.title)}</h2><div class="small muted" style="margin:-6px 0 10px">${esc(x.kind || '')} · <span class="${opClass(x.op)}">${esc(OP_WORD[x.op] || '')}</span></div>
    ${x.detail ? `<div class="vis-det">${esc(x.detail)}</div>` : ''}
    ${x.rows?.length ? changeTable(x.rows) : x.op === '~' ? '<div class="small muted">Only settings the diagram does not show changed. The Steps or Text tab has the full difference.</div>' : ''}
    ${closeButton()}`);
}

export function stepRow(s) {
  const pad = 14 + s.depth * 20;
  const guide = s.depth ? `background-image:linear-gradient(#d0d5dd,#d0d5dd);background-size:2px 100%;background-position:${pad - 11}px 0;` : '';
  if (s.label) return `<div class="lab" style="padding-left:${pad}px;${guide}">${esc(s.label)}</div>`;
  const opc = { '+': 'op-add', '-': 'op-del', '~': 'op-chg' }[s.op] || '';
  return `<button class="step ${opc} ${s.disabled ? 'disabled' : ''}" style="padding-left:${pad}px;${guide}" ${on(() => stepSheet(s))}>
    ${stepBadge(s.kind)}<span class="b"><span class="tt">${esc(oneLine(s.title, 120))}${s.disabled ? ' (disabled)' : ''}</span>${s.detail ? `<span class="dt">${esc(oneLine(s.detail, 160))}</span>` : ''}${s.op === '~' && s.was ? `<span class="was">${esc(oneLine(s.was, 160))}</span>` : ''}</span></button>`;
}

// What changed in a step as a Before / After table (the same table every picture uses), then all
// its properties, the changed ones marked.
export function stepSheet(s) {
  const changed = new Set(s.changedProps || []);
  let rows = [];
  if (s.op === '~') {
    const bp = new Map(s.before?.props || []), ap = new Map(s.props || []);
    rows = [...changed].map((k) => [k, bp.get(k), ap.get(k)]);
    if (!rows.length && s.was) rows.push(['', s.was, s.detail || s.title]);
  }
  const props = s.props?.length ? `<dl class="kv">${s.props.map(([k, v]) => `<dt>${esc(k)}</dt><dd class="${changed.has(k) ? 'ch' : ''}">${esc(v)}</dd>`).join('')}</dl>` : '';
  openSheet(`<h2>${stepBadge(s.kind)}<span>${esc(oneLine(s.title, 80))}</span></h2>
    <div class="small muted" style="margin:-6px 0 10px">Step${s.op ? ` · <span class="${opClass(s.op)}">${esc(OP_WORD[s.op] || '')}</span>` : ''}</div>
    ${s.op !== '~' && s.detail ? `<div class="vis-det">${esc(s.detail)}</div>` : ''}
    ${rows.length ? changeTable(rows) : ''}
    ${s.goes ? `<div class="small muted">Goes to ${esc(s.goes)}</div>` : ''}
    ${props ? `<details${s.op === '~' ? '' : ' open'}><summary class="small" style="min-height:32px">All properties</summary>${props}</details>` : ''}
    ${closeButton()}`);
}

// A widget picked in a preview: its type and the documents it refers to.
const QN_RE = /^[A-Za-z_]\w*\.[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/;
export function widgetSheet(doc, id, ids) {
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
  openSheet(`<h2><span>${esc(name)}</span></h2><div class="small muted">${esc(String(o.$Type || '').split('$').pop())}</div>
    ${refs.size ? `<div class="small" style="margin-top:8px">Refers to:</div><ul class="small mono">${[...refs].map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : '<div class="small muted" style="padding:8px 0">It refers to no other document.</div>'}
    ${closeButton()}`);
}

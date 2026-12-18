// Page / snippet / layout widget trees and their diff. Shared by the phone review (browser) and the
// server's after-screenshot capture (node): no DOM here.
//
// pageTree(doc)        → { kind:'root', kids:[node…] }, node = { key, id, name, type, kind, text, cls, props, kids }
// mergeTree(b, a)      → one tree holding both sides: node.op is '+', '-', '~' or ''; node.was is the before node
// changedNames(b, a)   → { added:[…], changed:[…], removed:[…] } widget names
// propChanges(bn, an)  → [[property, before, after]…] for one widget (children not included)
import { childWidgets, widgetText, widgetKind } from '../diagrams.js';

const IGNORE = new Set(['$ID', 'RelativeMiddlePoint', 'Location', 'Size', 'StableId']);

function flat(o, kids, prefix = '', out = []) {
  if (Array.isArray(o)) { o.forEach((x, i) => flat(x, kids, `${prefix}[${i}]`, out)); return out; }
  if (o && typeof o === 'object') {
    if (kids.has(o)) return out;
    for (const [k, v] of Object.entries(o)) {
      if (IGNORE.has(k)) continue;
      flat(v, kids, prefix ? `${prefix}.${k}` : k, out);
    }
    return out;
  }
  out.push([prefix, o]);
  return out;
}

export function pageTree(doc) {
  const node = (o, i, siblings) => {
    const kids = childWidgets(o);
    const kidSet = new Set(kids);
    const type = String(o.$Type || '');
    const unnamedIdx = siblings.filter((s, j) => j < i && !s.Name && s.$Type === o.$Type).length;
    return {
      key: o.Name ? 'n:' + o.Name : `t:${type}#${unnamedIdx}`,
      id: o.$ID, name: o.Name || '', type, kind: widgetKind(o), text: widgetText(o) || '',
      cls: o.Appearance?.Class || '', raw: o,
      props: flat(o, kidSet),
      kids: kids.map((k, j) => node(k, j, kids)),
    };
  };
  const roots = childWidgets(doc);
  // the page's own properties (title, class, layout, parameters…) live on the root
  return { kind: 'root', key: 'root', name: '', type: String(doc.$Type || ''), props: flat(doc, new Set(roots)), raw: doc,
    kids: roots.map((r, i) => node(r, i, roots)), layout: (doc.FormCall || doc.LayoutCall)?.Form || '' };
}

// props are [path, value] pairs in the stored field order: sort them, so a reordering is no change
const sig = (n) => JSON.stringify([...n.props].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)));

export function propChanges(b, a) {
  const B = new Map(b?.props || []), A = new Map(a?.props || []);
  const out = [];
  for (const [k, v] of A) if (!B.has(k)) out.push([k, undefined, v]); else if (B.get(k) !== v) out.push([k, B.get(k), v]);
  for (const [k, v] of B) if (!A.has(k)) out.push([k, v, undefined]);
  return out;
}

// Children are matched by name (unnamed ones by type and position). A removed child is placed after
// the matched sibling that preceded it before.
export function mergeTree(b, a) {
  const merge = (bn, an) => {
    if (bn && !an) return mark(bn, '-');
    if (an && !bn) return mark(an, '+');
    const out = { ...an, op: sig(bn) === sig(an) ? '' : '~', was: bn, kids: [] };
    const bByKey = new Map(bn.kids.map((k) => [k.key, k]));
    const aKeys = new Set(an.kids.map((k) => k.key));
    const removedAfter = new Map(); // key of preceding matched sibling ('' = first) → [removed…]
    let prev = '';
    for (const k of bn.kids) {
      if (aKeys.has(k.key)) prev = k.key;
      else { if (!removedAfter.has(prev)) removedAfter.set(prev, []); removedAfter.get(prev).push(k); }
    }
    const emit = (key) => (removedAfter.get(key) || []).forEach((k) => out.kids.push(merge(k, null)));
    emit('');
    for (const k of an.kids) { out.kids.push(merge(bByKey.get(k.key) || null, k)); emit(k.key); }
    return out;
  };
  const mark = (n, op) => ({ ...n, op, kids: n.kids.map((k) => mark(k, op)) });
  if (!b || !a) return mark(a || b, a ? '+' : '-');
  return merge(b, a);
}

export function changedNames(bDoc, aDoc) {
  const out = { added: [], changed: [], removed: [] };
  const walk = (n) => {
    if (n.name && n.op === '+') out.added.push(n.name);
    if (n.name && n.op === '~') out.changed.push(n.name);
    if (n.name && n.op === '-') out.removed.push(n.name);
    n.kids.forEach(walk);
  };
  walk(mergeTree(bDoc ? pageTree(bDoc) : null, aDoc ? pageTree(aDoc) : null));
  return out;
}

// Page / snippet / layout widget trees and their diff: the one comparison every page view uses
// (the Preview's outlines and counts, the list of property changes under it, and Structure), so
// they all agree. No DOM here.
//
// pageTree(doc)      → { kind:'root', kids:[node…] }, node = { key, id, name, type, kind, text, cls, props, kids }
//                      props: [[readable property path, value]…], the widget's own (child widgets left out)
// mergeTree(b, a)    → one tree holding both sides: node.op is '+', '-', '~' or ''; node.was is the before node
// propChanges(b, a)  → [[property, before, after]…] for one widget
// changedNames(B, A) → { added:[…], changed:[…], removed:[…] } widget names, for the IDE's after-screenshots
// pageDiff(B, A)     → { tree, counts, marks, widgets, pageRows } for two documents (either may be null)
//
// Widgets are matched by name (Mendix keeps names unique in a page), unnamed ones by type and
// position among their siblings, so a rewrite that gives widgets new ids is no change. A widget is
// changed when its own properties differ: a child added inside it changes the child, not it.
import { childWidgets, widgetText, widgetKind } from './widgets.js';

// fields that are bookkeeping, not anything a person set
const NOISE = new Set(['$ID', '$Type', 'TypePointer', 'Type', 'RelativeMiddlePoint', 'Size', 'Location', 'StableId']);

// A widget's own properties as readable [path, value] pairs. Pluggable widget properties are named
// by their PropertyKey; wrapper levels (Value, Expression, Text…) are dropped from the path; nested
// widgets (`widgetIds`) are left out.
function ownProps(o, widgetIds) {
  const keys = new Map();
  const tw = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(tw); if (x.$ID && x.PropertyKey) keys.set(x.$ID, x.PropertyKey); Object.values(x).forEach(tw); };
  tw(o.Type);
  const out = new Map();
  const walk = (x, path) => {
    if (x && typeof x === 'object' && x !== o && x.$ID && widgetIds.has(x.$ID)) return; // a child widget
    if (Array.isArray(x)) {
      const items = x.filter((y) => typeof y !== 'number' || x.indexOf(y) > 0); // BSON arrays may start with a type marker
      if (!items.length) return;
      if (items.every((y) => typeof y !== 'object')) { out.set(path, items.join(', ')); return; }
      items.forEach((y) => walk(y, path));
      return;
    }
    if (x && typeof x === 'object') {
      const seg = x.TypePointer && keys.get(x.TypePointer);
      for (const [k, v] of Object.entries(x)) if (!NOISE.has(k)) walk(v, seg || (path ? `${path}.${k}` : k));
      return;
    }
    if (x === '' || x == null || x === false) return;
    const p = path.replace(/\.(PrimitiveValue|Value|Expression|Text|Translations|Items|Object|Properties)(?=\.|$)/g, '') || path;
    out.set(p, out.has(p) ? `${out.get(p)}; ${x}` : String(x).replace(/\r\n?/g, '\n'));
  };
  walk(o, '');
  return [...out].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
}

export function pageTree(doc) {
  const ids = new Set();
  const collect = (o) => { for (const k of childWidgets(o)) { if (k.$ID) ids.add(k.$ID); collect(k); } };
  collect(doc);
  const node = (o, i, siblings) => {
    const kids = childWidgets(o);
    const type = String(o.$Type || '');
    const unnamedIdx = siblings.filter((s, j) => j < i && !s.Name && s.$Type === o.$Type).length;
    return {
      key: o.Name ? 'n:' + o.Name : `t:${type}#${unnamedIdx}`,
      id: o.$ID, name: o.Name || '', type, kind: widgetKind(o), text: widgetText(o) || '',
      cls: o.Appearance?.Class || '', raw: o,
      props: ownProps(o, ids),
      kids: kids.map((k, j) => node(k, j, kids)),
    };
  };
  const roots = childWidgets(doc);
  // the page's own properties (title, class, layout, parameters…) live on the root
  return { kind: 'root', key: 'root', name: '', type: String(doc.$Type || ''), props: ownProps(doc, ids), raw: doc,
    kids: roots.map((r, i) => node(r, i, roots)), layout: (doc.FormCall || doc.LayoutCall)?.Form || '' };
}

const sig = (n) => JSON.stringify(n.props);

export function propChanges(b, a) {
  const B = new Map(b?.props || []), A = new Map(a?.props || []);
  const out = [];
  for (const [k, v] of A) if (!B.has(k)) out.push([k, undefined, v]); else if (B.get(k) !== v) out.push([k, B.get(k), v]);
  for (const [k, v] of B) if (!A.has(k)) out.push([k, v, undefined]);
  return out;
}

// A removed child is placed after the matched sibling that preceded it before.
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

// Everything the page views show about a change, from one comparison:
//   tree      the merged tree (Structure draws it)
//   counts    { '+', '~', '-' }: an added or removed container counts once, not once per widget in it
//   marks     { before: Map($ID → 'del'|'chg'), after: Map($ID → 'new'|'chg') }: the Preview's outlines, same rule
//   widgets   the changed widgets with their property rows (the list under the Preview)
//   pageRows  the page's own property changes (title, layout, parameters…)
const VISIBLE = /caption|text|label|class|style|icon|image|title|placeholder|content|weight/i;
export function pageDiff(B, A) {
  const tree = mergeTree(B ? pageTree(B) : null, A ? pageTree(A) : null);
  const counts = { '+': 0, '~': 0, '-': 0 };
  const marks = { before: new Map(), after: new Map() };
  const widgets = [];
  const both = !!(B && A);
  const walk = (n, parentOp) => {
    const top = n.op && !(n.op !== '~' && parentOp === n.op); // not inside a container added or removed with it
    if (n.key !== 'root' && top && both) {
      counts[n.op]++;
      if (n.op === '+') marks.after.set(n.id, 'new');
      else if (n.op === '-') marks.before.set(n.id, 'del');
      else {
        marks.after.set(n.id, 'chg'); marks.before.set(n.was.id, 'chg');
        const rows = propChanges(n.was, n);
        widgets.push({ key: n.key, element: n.name ? { kind: 'widget', name: n.name } : { kind: 'widget', id: n.id, label: n.kind }, name: n.name || '(unnamed)', type: n.type.split('$').pop(), kind: n.kind, rows: rows.slice(0, 40), visible: rows.some(([k]) => VISIBLE.test(k)) });
      }
    }
    n.kids.forEach((k) => walk(k, n.op));
  };
  walk(tree, '');
  const pageRows = both && tree.op === '~' ? propChanges(tree.was, tree) : [];
  return { tree, counts, marks, widgets, pageRows };
}

export function changedNames(B, A) {
  const out = { added: [], changed: [], removed: [] }, into = { '+': out.added, '~': out.changed, '-': out.removed };
  const walk = (n) => { if (n.name && n.op) into[n.op].push(n.name); n.kids.forEach(walk); };
  walk(mergeTree(B ? pageTree(B) : null, A ? pageTree(A) : null));
  return out;
}

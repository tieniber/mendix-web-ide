// Page and snippet editing: read `describe page` text into named widgets, keep pending edits as
// ops, preview them on the stored widget tree, and turn them into one ALTER PAGE / ALTER SNIPPET.

export const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Skip a '…' literal starting at i ('' is an escaped quote); returns the index after it.
function skipString(t, i) {
  for (i++; i < t.length; i++) {
    if (t[i] === "'") { if (t[i + 1] === "'") { i++; continue; } return i + 1; }
  }
  return i;
}

// From an opening bracket at i, the index after its partner. Strings and comments are skipped.
function skipBalanced(t, i) {
  const open = t[i], close = open === '(' ? ')' : '}';
  let depth = 0;
  for (; i < t.length; i++) {
    const c = t[i];
    if (c === "'") { i = skipString(t, i) - 1; continue; }
    if (c === '-' && t[i + 1] === '-') { while (i < t.length && t[i] !== '\n') i++; continue; }
    if (c === '/' && t[i + 1] === '*') { const e = t.indexOf('*/', i + 2); i = e < 0 ? t.length : e + 1; continue; }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return i + 1;
  }
  return t.length;
}

const skipWs = (t, i) => { while (i < t.length && /[ \t\r\n]/.test(t[i])) i++; return i; };

// Split a property list "(A: 1, B: 'x, y', C: f(a, b))" at its top-level commas.
export function parseProps(src) {
  const out = {};
  if (!src) return out;
  const body = src.trim().replace(/^\(/, '').replace(/\)$/, '');
  let depth = 0, start = 0;
  const parts = [];
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "'") { i = skipString(body, i) - 1; continue; }
    if ('({['.includes(c)) depth++;
    else if (')}]'.includes(c)) depth--;
    else if (c === ',' && depth === 0) { parts.push(body.slice(start, i)); start = i + 1; }
  }
  parts.push(body.slice(start));
  for (const p of parts) {
    const m = /^\s*('?)([A-Za-z_][\w ]*)\1\s*:\s*([\s\S]*?)\s*$/.exec(p);
    if (m) out[m[2]] = m[3];
  }
  return out;
}

export const unquote = (v) => (v != null && /^'[\s\S]*'$/.test(v) ? v.slice(1, -1).replace(/''/g, "'") : v);

// Words that open a widget statement without a name of their own.
const UNNAMED = new Set(['row', 'column', 'footer', 'header', 'template', 'item', 'grant', 'create', 'alter']);

// The widgets of a describe page/snippet text, by name: kind, the statement's text (dedented),
// its property list, the enclosing widget, and the entity in context ($currentObject).
export function parsePageMdl(text) {
  const widgets = new Map();
  const t = text;
  // the document body: the first { after the header's property list
  let i = 0;
  const hdr = /\b(page|snippet|layout)\b/i.exec(t);
  if (hdr) i = hdr.index;
  for (; i < t.length && t[i] !== '{'; i++) {
    if (t[i] === "'") i = skipString(t, i) - 1;
    else if (t[i] === '(') i = skipBalanced(t, i) - 1;
  }
  const bodyStart = i, bodyEnd = i < t.length ? skipBalanced(t, i) : t.length;
  const stack = []; // open widgets, innermost last
  const scan = (from, to) => {
    let k = from;
    while (k < to) {
      k = skipWs(t, k);
      if (k >= to) break;
      while (stack.length && stack[stack.length - 1].end <= k) stack.pop();
      const c = t[k];
      if (c === '-' && t[k + 1] === '-') {
        const e = t.indexOf('\n', k);
        const line = t.slice(k, e < 0 ? to : e);
        const m = /--\s*Context:\s*\$currentObject\s*\(([\w.]+)\)/.exec(line);
        if (m && stack.length) stack[stack.length - 1].context = m[1];
        k = e < 0 ? to : e + 1;
        continue;
      }
      if (c === '/' && t[k + 1] === '*') { const e = t.indexOf('*/', k + 2); k = e < 0 ? to : e + 2; continue; }
      if (c === '}' || c === ')' || c === ';') { k++; continue; }
      const m = /^([A-Za-z_]\w*)(?:[ \t]+([A-Za-z_]\w*))?/.exec(t.slice(k, k + 200));
      if (!m) { k++; continue; }
      const kind = m[1], name = m[2] && !UNNAMED.has(kind.toLowerCase()) ? m[2] : null;
      // statement extent: header, then (props), then { body }
      let e = k + m[0].length, propsStart = -1, propsEnd = -1;
      // "template for Mod.Ent" and similar: run on to the bracket
      while (e < to && !'({\n'.includes(t[e])) { if (t[e] === "'") e = skipString(t, e); else e++; }
      let p = skipWs(t, e);
      if (t[p] === '(') { propsStart = p; propsEnd = skipBalanced(t, p); e = propsEnd; p = skipWs(t, e); }
      let bodyOpen = -1;
      if (t[p] === '{') { bodyOpen = p; e = skipBalanced(t, p); }
      const node = { kind, name, start: k, end: e, propsSrc: propsStart >= 0 ? t.slice(propsStart, propsEnd) : '', parent: stack.length ? stack[stack.length - 1] : null, context: null, hasBody: bodyOpen >= 0 };
      if (name) widgets.set(name, node);
      if (bodyOpen >= 0) { stack.push(node); k = bodyOpen + 1; } else k = e;
    }
  };
  scan(bodyStart + 1, bodyEnd - 1);
  for (const w of widgets.values()) {
    w.props = parseProps(w.propsSrc);
    let a = w;
    while (a && !a.context) a = a.parent;
    w.entity = a?.context || null;
    w.text = dedentBlock(t.slice(lineStart(t, w.start), w.end));
    w.parentName = (() => { let p = w.parent; while (p && !p.name) p = p.parent; return p?.name || null; })();
  }
  return { widgets, header: t.slice(0, bodyStart) };
}

const lineStart = (t, i) => { while (i > 0 && t[i - 1] !== '\n') i--; return i; };

// Remove the indentation of the first line from every line that has at least that much: the
// continuation lines of a multi-line string literal keep what they have.
function dedentBlock(s) {
  const ind = /^[ \t]*/.exec(s)[0].length;
  return s.split('\n').map((l) => (l.slice(0, ind).trim() === '' ? l.slice(ind) : l)).join('\n').trimEnd();
}

// The top-level widgets a block of MDL declares, for previews and name checks.
export function declaredWidgets(mdl) {
  const r = parsePageMdl(`page X {\n${mdl}\n}`);
  const all = [...r.widgets.values()];
  return { top: all.filter((w) => !w.parent), all };
}

// ---------------------------------------------------------------- ops

// pg.set {name, props:{Key: mdlValue}} · pg.title {value} · pg.drop {name}
// pg.insert {id, where, target, mdl} · pg.replace {name, mdl} · pg.move {name, where, target}

export function pushSet(ops, name, key, value) {
  const last = ops[ops.length - 1];
  if (last?.k === 'pg.set' && last.name === name && key !== 'Name') last.props[key] = value;
  else ops.push({ k: 'pg.set', name, props: { [key]: value } });
}

const showVal = (v) => (String(v).length > 40 ? String(v).slice(0, 40) + '…' : v);

export function describePageOp(op) {
  switch (op.k) {
    case 'pg.set': return `Set ${Object.entries(op.props).map(([k, v]) => `${k} = ${showVal(v)}`).join(', ')} on ${op.name}`;
    case 'pg.title': return `Set page title to ${showVal(op.value)}`;
    case 'pg.drop': return `Delete ${op.name}`;
    case 'pg.insert': return `Insert ${declaredWidgets(op.mdl).top.map((w) => `${w.kind} ${w.name || ''}`.trim()).join(', ') || 'widgets'} ${op.where} ${op.target}`;
    case 'pg.replace': return `Replace ${op.name}`;
    case 'pg.move': return `Move ${op.name} ${op.where} ${op.target}`;
    default: return op.k;
  }
}

const indent = (s, n = 4) => s.split('\n').map((l) => (l.trim() ? ' '.repeat(n) + l : l)).join('\n');

export function pageAlterMdl(kind, qname, ops) {
  if (!ops.length) return '';
  const lines = [];
  for (const op of ops) {
    if (op.k === 'pg.set') lines.push(`  set (${Object.entries(op.props).map(([k, v]) => `${k}: ${v}`).join(', ')}) on ${op.name};`);
    else if (op.k === 'pg.title') lines.push(`  set (Title: ${q(op.value)});`);
    else if (op.k === 'pg.drop') lines.push(`  drop ${op.name};`);
    else if (op.k === 'pg.insert') lines.push(`  insert ${op.where} ${op.target} {\n${indent(op.mdl.trim())}\n  };`);
    else if (op.k === 'pg.replace') lines.push(`  replace ${op.name} with {\n${indent(op.mdl.trim())}\n  };`);
    else if (op.k === 'pg.move') lines.push(`  move ${op.name} ${op.where} ${op.target};`);
  }
  return `alter ${kind} ${qname} {\n${lines.join('\n')}\n};\n`;
}

// ---------------------------------------------------------------- preview on the stored tree

const CHILD_KEYS = ['Widgets', 'Widget', 'FooterWidgets', 'Rows', 'Columns', 'Arguments', 'TabPages', 'Items'];

const NOT_WIDGET = /(Parameter|LocalVariable|Variable)$/;

// Every widget object with its containing array, depth first.
function walk(doc, fn) {
  const visit = (v, arr, parent) => {
    if (Array.isArray(v)) { v.forEach((x) => visit(x, v, parent)); return; }
    if (!v || typeof v !== 'object') return;
    if (typeof v.$Type === 'string' && typeof v.Name === 'string' && arr && !NOT_WIDGET.test(v.$Type)) fn(v, arr, parent);
    for (const [k, x] of Object.entries(v)) {
      if (k === '$ID' || k === '$Type' || k === 'Appearance') continue;
      if (x && typeof x === 'object') visit(x, Array.isArray(x) ? x : null, v);
    }
  };
  visit(doc, null, null);
}

export function findWidget(doc, name) {
  let hit = null;
  walk(doc, (o, arr, parent) => { if (!hit && o.Name === name) hit = { o, arr, parent }; });
  return hit;
}

export function widgetNames(doc) {
  const s = new Set();
  walk(doc, (o) => { if (o.Name) s.add(o.Name.toLowerCase()); });
  return s;
}

// The array a widget's own children live in (for INSERT INTO and MOVE INTO).
function childArray(o) {
  for (const k of CHILD_KEYS) if (Array.isArray(o[k])) return o[k];
  for (const [k, v] of Object.entries(o)) if (Array.isArray(v) && v.some((x) => x?.$Type && typeof x.Name === 'string')) return v;
  o.Widgets = [];
  return o.Widgets;
}

const firstString = (props, keys) => { for (const k of keys) for (const [pk, v] of Object.entries(props)) if (pk.toLowerCase() === k) return unquote(v); return ''; };

function ghost(w, id) {
  return { $ID: id, $Type: 'Pending$' + w.kind, Name: w.name || '', __pending: 'new', __kind: w.kind, __text: firstString(w.props, ['caption', 'content', 'label', 'title']), __kids: (w.kids || []).map((k, i) => ghost(k, `${id}-${i}`)) };
}

function ghosts(mdl, id) {
  const { all } = declaredWidgets(mdl);
  for (const w of all) w.kids = [];
  const top = [];
  for (const w of all) {
    let p = w.parent;
    while (p && !p.name) p = p.parent;
    (p && all.includes(p) ? p.kids : top).push(w);
  }
  return top.map((w, i) => ghost(w, `${id}-${i}`));
}

// The stored widget tree with the pending edits applied, for the structure view. Widgets are
// marked __pending: new / edit / drop; set values are shown through __text and Appearance.
export function applyPageOps(doc, ops) {
  const out = structuredClone(doc);
  for (const op of ops) {
    if (op.k === 'pg.title') { out.__title = op.value; continue; }
    const name = op.name || op.target;
    const hit = findWidget(out, name);
    if (!hit) continue;
    const { o, arr } = hit;
    if (op.k === 'pg.set') {
      for (const [k, v] of Object.entries(op.props)) {
        const lk = k.toLowerCase(), val = unquote(v);
        if (['caption', 'content', 'label'].includes(lk)) o.__text = val;
        else if (lk === 'class') { o.Appearance = { ...(o.Appearance || {}), Class: val }; }
        else if (lk === 'name') o.Name = val;
      }
      if (o.__pending !== 'new') o.__pending = 'edit';
    } else if (op.k === 'pg.drop') {
      if (o.__pending === 'new') arr.splice(arr.indexOf(o), 1); else o.__pending = 'drop';
    } else if (op.k === 'pg.replace') {
      const g = ghosts(op.mdl, 'rep-' + name);
      g.forEach((x) => (x.__pending = 'edit'));
      arr.splice(arr.indexOf(o), 1, ...g);
    } else if (op.k === 'pg.insert') {
      const g = ghosts(op.mdl, op.id);
      if (op.where === 'into') childArray(o).push(...g);
      else arr.splice(arr.indexOf(o) + (op.where === 'after' ? 1 : 0), 0, ...g);
    } else if (op.k === 'pg.move') {
      const to = findWidget(out, op.target);
      if (!to) continue;
      arr.splice(arr.indexOf(o), 1);
      o.__pending = o.__pending === 'new' ? 'new' : 'edit';
      if (op.where === 'into') childArray(to.o).push(o);
      else to.arr.splice(to.arr.indexOf(to.o) + (op.where === 'after' ? 1 : 0), 0, o);
    }
  }
  return out;
}

// Does `inner` sit inside `outer` (or is it outer)? Used to refuse a move into itself.
export function contains(doc, outer, inner) {
  const hit = findWidget(doc, outer);
  return !!hit && (outer === inner || !!findWidget(hit.o, inner));
}

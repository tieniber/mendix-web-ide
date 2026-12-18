// Page and snippet MDL: read `describe page` text into named widgets, so the Properties pane can
// show a selected widget's own MDL.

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

// ---------------------------------------------------------------- ops

// pg.set {name, props:{Key: mdlValue}} · pg.title {value} · pg.drop {name}
// pg.insert {id, where, target, mdl} · pg.replace {name, mdl} · pg.move {name, where, target}

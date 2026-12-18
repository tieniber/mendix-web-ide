// Structured editing: turn one MDL statement (a microflow activity) or one widget declaration
// into named fields and name = value rows, and back. A form is offered only when building it from
// what was parsed gives back the original text, so nothing the form does not show can be lost.

export const isLit = (v) => /^'(?:[^']|'')*'$/.test(String(v).trim());
export const unq = (v) => String(v).trim().slice(1, -1).replace(/''/g, "'");
export const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;

function skipString(t, i) {
  for (i++; i < t.length; i++) if (t[i] === "'") { if (t[i + 1] === "'") { i++; continue; } return i + 1; }
  return i;
}

// Index after the bracket matching the one at i ((, [ or {); strings are skipped.
export function matchClose(t, i) {
  const pairs = { '(': ')', '[': ']', '{': '}' };
  const stack = [];
  for (; i < t.length; i++) {
    const c = t[i];
    if (c === "'") { i = skipString(t, i) - 1; continue; }
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return i + 1; }
  }
  return -1;
}

// Split at a separator that is outside strings and brackets.
export function splitTop(s, sep = ',') {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") { i = skipString(s, i) - 1; continue; }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (depth === 0 && s.startsWith(sep, i)) { out.push(s.slice(start, i)); start = i + sep.length; i += sep.length - 1; }
  }
  out.push(s.slice(start));
  return out;
}

// "A = 1, B = 'x'" → [['A', '1'], ['B', "'x'"]]; null if a part has no separator.
export function parsePairs(inner, eq = '=') {
  if (!inner.trim()) return [];
  const rows = [];
  for (const part of splitTop(inner, ',')) {
    const i = splitTop(part, eq)[0].length;
    if (i >= part.length) return null;
    rows.push([part.slice(0, i).trim(), part.slice(i + eq.length).trim()]);
  }
  return rows;
}
export const pairsText = (rows, eq = ' = ') => rows.filter(([k]) => String(k).trim()).map(([k, v]) => `${String(k).trim()}${eq}${String(v).trim()}`).join(', ');

// Collapse whitespace outside string literals, for comparing a rebuilt statement with the original.
export function norm(s) {
  let out = '', i = 0;
  s = String(s).trim();
  while (i < s.length) {
    if (s[i] === "'") { const e = skipString(s, i); out += s.slice(i, e); i = e; continue; }
    if (/\s/.test(s[i])) { while (i < s.length && /\s/.test(s[i])) i++; out += ' '; continue; }
    out += s[i++];
  }
  return out.replace(/\s*([(),])\s*/g, '$1').replace(/,/g, ', ');
}

// A parenthesised list starting at the first "(" at or after `from`: [inner, indexAfter] or null.
function parenAt(s, from) {
  const i = s.indexOf('(', from);
  if (i < 0) return null;
  const e = matchClose(s, i);
  return e < 0 ? null : [s.slice(i + 1, e - 1), e, i];
}

// Read one expression token at i: a literal, a call like getKey(…), or a run up to whitespace.
function exprAt(s, i) {
  if (s[i] === "'") return [s.slice(i, skipString(s, i)), skipString(s, i)];
  let j = i;
  while (j < s.length && !/\s/.test(s[j])) { if (s[j] === '(') { j = matchClose(s, j); if (j < 0) return null; } else j++; }
  return [s.slice(i, j), j];
}

const LEVELS = ['info', 'warning', 'error', 'debug', 'trace', 'critical'];
const LIST_OPS = ['find', 'filter', 'count', 'sum', 'average', 'minimum', 'maximum', 'sort', 'head', 'tail', 'all', 'any', 'range', 'contains', 'union', 'intersect', 'subtract', 'equals'];
const MSG_TYPES = ['Information', 'Warning', 'Error'];

// Each statement form: fields to show, parse(stmt) → values or null, build(values) → stmt.
// Field types: var, text, expr, str (a text that may be a literal or an expression), entity,
// microflow, page, javaaction, kv (name = value rows), check, select.
export const STMT_FORMS = [
  {
    key: 'retrieve', label: 'Retrieve',
    fields: [['var', 'Variable', 'var'], ['from', 'From (entity, or $Object/Association)', 'entity'], ['where', 'Where (XPath)', 'expr'], ['sort', 'Sort by', 'text'], ['first', 'First object only', 'check']],
    parse(s) {
      const m = /^retrieve \$(\w+) from (\S+)([\s\S]*);$/.exec(s);
      if (!m) return null;
      const t = /^(?:\s+where\s+([\s\S]+?))?(?:\s+sort by\s+([\s\S]+?))?(\s+first)?$/.exec(m[3]);
      return t && { var: m[1], from: m[2], where: t[1] || '', sort: t[2] || '', first: !!t[3] };
    },
    build: (v) => `retrieve $${v.var} from ${v.from}${v.where ? ` where ${v.where}` : ''}${v.sort ? ` sort by ${v.sort}` : ''}${v.first ? ' first' : ''};`,
  },
  {
    key: 'call', label: 'Call',
    fields: [['result', 'Result variable (optional)', 'var'], ['kind', 'Call', 'select', ['microflow', 'java action', 'nanoflow']], ['target', 'Name', 'callable'], ['args', 'Arguments', 'kv']],
    parse(s) {
      const m = /^(?:\$(\w+) = )?call (microflow|java action|nanoflow) ([\w.]+)\(/.exec(s);
      if (!m) return null;
      const p = parenAt(s, m[0].length - 1);
      if (!p || s.slice(p[1]).trim() !== ';') return null;
      const args = parsePairs(p[0]);
      return args && { result: m[1] || '', kind: m[2], target: m[3], args };
    },
    build: (v) => `${v.result ? `$${v.result} = ` : ''}call ${v.kind} ${v.target}(${pairsText(v.args)});`,
  },
  {
    key: 'declare', label: 'Create variable',
    fields: [['name', 'Name', 'text'], ['type', 'Type', 'text'], ['value', 'Initial value', 'expr']],
    parse(s) {
      const m = /^declare \$(\w+) ((?:List of |enum )?[\w.]+)(?: = ([\s\S]*))?;$/.exec(s);
      return m && { name: m[1], type: m[2], value: m[3] ?? '' };
    },
    build: (v) => `declare $${v.name} ${v.type}${v.value !== '' ? ` = ${v.value}` : ''};`,
  },
  {
    key: 'set', label: 'Change variable',
    fields: [['var', 'Variable', 'var'], ['value', 'New value', 'expr']],
    parse(s) { const m = /^set \$([\w/.]+) = ([\s\S]*);$/.exec(s); return m && { var: m[1], value: m[2] }; },
    build: (v) => `set $${v.var} = ${v.value};`,
  },
  {
    key: 'change', label: 'Change object',
    fields: [['var', 'Object', 'var'], ['members', 'Members', 'kv'], ['commit', 'Commit', 'check'], ['refresh', 'Refresh in client', 'check']],
    parse(s) {
      const m = /^change \$(\w+)/.exec(s);
      if (!m) return null;
      let rest = s.slice(m[0].length), members = [];
      if (/^\s*\(/.test(rest)) {
        const p = parenAt(rest, 0);
        if (!p) return null;
        members = parsePairs(p[0]);
        if (!members) return null;
        rest = rest.slice(p[1]);
      }
      const t = /^( commit)?( refresh)?;$/.exec(rest);
      return t && { var: m[1], members, commit: !!t[1], refresh: !!t[2] };
    },
    build: (v) => `change $${v.var}${v.members.length ? ` (${pairsText(v.members)})` : ''}${v.commit ? ' commit' : ''}${v.refresh ? ' refresh' : ''};`,
  },
  {
    key: 'create', label: 'Create object',
    fields: [['var', 'Variable', 'text'], ['entity', 'Entity', 'entity'], ['members', 'Members', 'kv'], ['commit', 'Commit', 'check'], ['refresh', 'Refresh in client', 'check']],
    parse(s) {
      const m = /^\$(\w+) = create ([\w.]+)/.exec(s);
      if (!m || /^\$\w+ = create list\b/i.test(s)) return null;
      let rest = s.slice(m[0].length), members = [];
      if (/^\s*\(/.test(rest)) {
        const p = parenAt(rest, 0);
        if (!p) return null;
        members = parsePairs(p[0]);
        if (!members) return null;
        rest = rest.slice(p[1]);
      }
      const t = /^( commit)?( refresh)?;$/.exec(rest);
      return t && { var: m[1], entity: m[2], members, commit: !!t[1], refresh: !!t[2] };
    },
    build: (v) => `$${v.var} = create ${v.entity}${v.members.length ? ` (${pairsText(v.members)})` : ''}${v.commit ? ' commit' : ''}${v.refresh ? ' refresh' : ''};`,
  },
  {
    key: 'objop', label: 'Commit / delete / rollback',
    fields: [['op', 'Action', 'select', ['commit', 'delete', 'rollback']], ['var', 'Object or list', 'var'], ['noevents', 'Without events (commit)', 'check'], ['refresh', 'Refresh in client', 'check']],
    parse(s) { const m = /^(commit|delete|rollback) \$(\w+)( without events)?( refresh)?;$/.exec(s); return m && { op: m[1], var: m[2], noevents: !!m[3], refresh: !!m[4] }; },
    build: (v) => `${v.op} $${v.var}${v.noevents && v.op === 'commit' ? ' without events' : ''}${v.refresh ? ' refresh' : ''};`,
  },
  {
    key: 'message', label: 'Show message',
    fields: [['text', 'Message', 'str'], ['params', 'Message parameters ({1} = …)', 'kv'], ['type', 'Type', 'select', MSG_TYPES], ['blocking', 'Blocking', 'check']],
    parse(s) {
      const m = /^show message /.exec(s);
      if (!m) return null;
      const e = exprAt(s, m[0].length);
      if (!e) return null;
      let rest = s.slice(e[1]), params = [], late = false;
      const withAt = () => { const p = parenAt(rest, 0); params = p && parsePairs(p[0]); if (!params) return false; rest = rest.slice(p[1]); return true; };
      if (/^ with \(/.test(rest) && !withAt()) return null;
      const t = /^ type (\w+)( blocking)?/.exec(rest);
      if (!t || !MSG_TYPES.includes(t[1])) return null;
      rest = rest.slice(t[0].length);
      if (/^ with \(/.test(rest)) { if (params.length || !withAt()) return null; late = true; }
      return rest === ';' && { text: e[0], params, type: t[1], blocking: !!t[2], late };
    },
    build: (v) => { const w = v.params.length ? ` with (${pairsText(v.params)})` : ''; return `show message ${v.text}${v.late ? '' : w} type ${v.type}${v.blocking ? ' blocking' : ''}${v.late ? w : ''};`; },
  },
  {
    key: 'showpage', label: 'Show page',
    fields: [['page', 'Page', 'page'], ['args', 'Page parameters', 'kv']],
    parse(s) {
      const m = /^show page ([\w.]+)/.exec(s);
      if (!m) return null;
      let rest = s.slice(m[0].length), args = [];
      if (rest.startsWith('(')) { const p = parenAt(rest, 0); args = p && parsePairs(p[0]); if (!args) return null; rest = rest.slice(p[1]); }
      return rest === ';' && { page: m[1], args };
    },
    build: (v) => `show page ${v.page}${v.args.length ? `(${pairsText(v.args)})` : ''};`,
  },
  {
    key: 'log', label: 'Log message',
    fields: [['level', 'Level', 'select', ['', ...LEVELS]], ['node', 'Log node', 'str'], ['text', 'Message', 'str'], ['params', 'Message parameters ({1} = …)', 'kv'], ['stack', 'With stack trace', 'check']],
    parse(s) {
      const m = /^log (?:(\w+) )?node /.exec(s);
      if (!m || (m[1] && !LEVELS.includes(m[1]))) return null;
      const n = exprAt(s, m[0].length);
      if (!n || s[n[1]] !== ' ') return null;
      const t = exprAt(s, n[1] + 1);
      if (!t) return null;
      let rest = s.slice(t[1]), params = [];
      if (/^ with \(/.test(rest)) { const p = parenAt(rest, 0); params = p && parsePairs(p[0]); if (!params) return null; rest = rest.slice(p[1]); }
      const e = /^( with stacktrace)?;$/.exec(rest);
      return e && { level: m[1] || '', node: n[0], text: t[0], params, stack: !!e[1] };
    },
    build: (v) => `log ${v.level ? v.level + ' ' : ''}node ${v.node} ${v.text}${v.params.length ? ` with (${pairsText(v.params)})` : ''}${v.stack ? ' with stacktrace' : ''};`,
  },
  {
    key: 'feedback', label: 'Validation feedback',
    fields: [['target', 'Member ($Object/Attribute)', 'text'], ['text', 'Message', 'str'], ['params', 'Message parameters ({1} = …)', 'kv']],
    parse(s) {
      const m = /^validation feedback (\S+) message /.exec(s);
      if (!m) return null;
      const t = exprAt(s, m[0].length);
      if (!t) return null;
      let rest = s.slice(t[1]), params = [];
      if (/^ with \(/.test(rest)) { const p = parenAt(rest, 0); params = p && parsePairs(p[0]); if (!params) return null; rest = rest.slice(p[1]); }
      return rest === ';' && { target: m[1], text: t[0], params };
    },
    build: (v) => `validation feedback ${v.target} message ${v.text}${v.params.length ? ` with (${pairsText(v.params)})` : ''};`,
  },
  {
    key: 'listop', label: 'List operation',
    fields: [['result', 'Result variable', 'text'], ['op', 'Operation', 'select', LIST_OPS], ['list', 'List', 'var'], ['kw', 'Then', 'select', ['', 'by', 'where', 'limit', 'in', 'from', 'with']], ['arg', 'Argument', 'expr']],
    parse(s) {
      const m = /^\$(\w+) = (\w+) (\$[\w/]+)(?: (by|where|limit|in|from|with) ([\s\S]+))?;$/.exec(s);
      return m && LIST_OPS.includes(m[2]) && { result: m[1], op: m[2], list: m[3].slice(1), kw: m[4] || '', arg: m[5] || '' };
    },
    build: (v) => `$${v.result} = ${v.op} $${v.list}${v.kw ? ` ${v.kw} ${v.arg}` : ''};`,
  },
  {
    key: 'createlist', label: 'Create list',
    fields: [['var', 'Variable', 'text'], ['entity', 'Entity', 'entity']],
    parse(s) { const m = /^\$(\w+) = create list of ([\w.]+);$/.exec(s); return m && { var: m[1], entity: m[2] }; },
    build: (v) => `$${v.var} = create list of ${v.entity};`,
  },
  {
    key: 'addremove', label: 'Change list',
    fields: [['op', 'Action', 'select', ['add', 'remove']], ['item', 'Object or list', 'expr'], ['list', 'List', 'var']],
    parse(s) { const m = /^(add|remove) (\S+) (to|from) \$([\w/.]+);$/.exec(s); return m && (m[1] === 'add') === (m[3] === 'to') && { op: m[1], item: m[2], list: m[4] }; },
    build: (v) => `${v.op} ${v.item} ${v.op === 'add' ? 'to' : 'from'} $${v.list};`,
  },
];

// The form for a statement, with its values, only if it rebuilds to the same statement.
export function stmtForm(stmt) {
  const s = String(stmt).trim();
  for (const f of STMT_FORMS) {
    let v;
    try { v = f.parse(s); } catch { v = null; }
    if (v && norm(f.build(v)) === norm(s)) return { form: f, values: v };
  }
  return null;
}

// ---------------------------------------------------------------- widgets

const skipWs = (t, i) => { while (i < t.length && /\s/.test(t[i])) i++; return i; };

// "textbox txtName (Label: 'Name', Attribute: Name) { … }" → kind, name, props rows, body text.
export function splitWidget(text) {
  const t = String(text).trim();
  const m = /^([A-Za-z_]\w*)[ \t]+([A-Za-z_]\w*)/.exec(t);
  if (!m) return null;
  let i = skipWs(t, m[0].length), props = [];
  if (t[i] === '(') {
    const e = matchClose(t, i);
    if (e < 0) return null;
    props = parsePairs(t.slice(i + 1, e - 1), ':');
    if (!props) return null;
    i = skipWs(t, e);
  }
  let body = null;
  if (t[i] === '{') { body = t.slice(i); i = t.length; }
  if (i < t.length) return null;
  return { kind: m[1], name: m[2], props, body };
}

export function widgetText({ kind, name, props, body }) {
  const rows = props.filter(([k]) => String(k).trim()).map(([k, v]) => `${String(k).trim()}: ${String(v).trim()}`);
  const one = rows.join(', ');
  const list = !rows.length ? '' : one.length > 90 || one.includes('\n') ? ` (\n${rows.map((r) => '  ' + r).join(',\n')}\n)` : ` (${one})`;
  return `${kind} ${name}${list}${body ? ' ' + body : ''}`;
}

// Properties ALTER PAGE can SET in place (everything else needs REPLACE, which rebuilds the
// widget). DataSource is settable unless it is a database or association source.
const SETTABLE = new Set(['caption', 'content', 'rendermode', 'label', 'buttonstyle', 'class', 'style', 'editable', 'visible', 'action', 'onclick', 'datasource']);
export function widgetEdit(before, after) {
  const get = (rows) => new Map(rows.filter(([k]) => String(k).trim()).map(([k, v]) => [String(k).trim().toLowerCase(), [String(k).trim(), String(v).trim()]]));
  const a = get(before.props), b = get(after.props);
  const removed = [...a.keys()].filter((k) => !b.has(k));
  const changed = [...b.entries()].filter(([k, [, v]]) => a.get(k)?.[1] !== v);
  const settable = before.kind === after.kind && removed.length === 0 && (before.body || '') === (after.body || '') &&
    changed.every(([k, [, v]]) => SETTABLE.has(k) && !(k === 'datasource' && /^(database|association)\b/i.test(v)));
  if (settable) return { set: Object.fromEntries(changed.map(([, [k, v]]) => [k, v])), rename: after.name !== before.name ? after.name : null };
  return { replace: widgetText(after) };
}

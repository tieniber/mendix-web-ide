// Activity handles for a microflow or nanoflow: `mxcli describe … with handles` read back, and each
// handle paired with the stored object it names, so the Properties pane can show an activity's MDL.

const OPEN = /^\s*(if|loop|while|case|split)\b/i;
const CLOSE = /^\s*end\s+(if|loop|while|case|split)\s*;/i;

// Group physical lines into logical ones: a line that starts inside an open '…' literal belongs to
// the line before it. Quotes are counted outside -- comments and /* */ blocks only ('' toggles
// twice, so escaped quotes need no special case).
export function logicalLines(text) {
  const out = [];
  let inStr = false, inBlock = false;
  for (const line of text.split('\n')) {
    const startsInString = inStr;
    for (let i = 0; i < line.length; i++) {
      const c = line[i], n = line[i + 1];
      if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
      if (inStr) { if (c === "'") inStr = false; continue; }
      if (c === "'") inStr = true;
      else if (c === '-' && n === '-') break;
      else if (c === '/' && n === '*') { inBlock = true; i++; }
    }
    if (startsInString && out.length) out[out.length - 1] += '\n' + line;
    else out.push(line);
  }
  return out;
}

// Remove the common indentation from the FIRST physical line of each logical line only:
// continuation lines are inside a string literal and are kept byte for byte.
const dedent = (ls) => {
  const n = Math.min(...ls.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length));
  return ls.map((l) => l.slice(Number.isFinite(n) ? Math.min(n, l.match(/^\s*/)[0].length) : 0)).join('\n').trim();
};
const isMeta = (l) => /^\s*(--|@)/.test(l);

// The statement starting at logical line j through its matching END, without handles and layout
// annotations (mxcli lays out what it inserts), plus a loop's body on its own.
function blockAt(lines, j) {
  let depth = 0, k = j;
  for (; k < lines.length; k++) {
    if (isMeta(lines[k])) continue;
    if (CLOSE.test(lines[k])) depth--;
    else if (OPEN.test(lines[k])) depth++;
    if (depth === 0) break;
  }
  const raw = lines.slice(j, k + 1).filter((l) => !isMeta(l));
  const b = raw.findIndex((l) => /\bbegin\s*$/i.test(l.split('\n').pop()));
  return { block: dedent(raw), body: b >= 0 ? dedent(raw.slice(b + 1, -1)) : '' };
}

// Parse `describe microflow … with handles`: one record per activity, with its handle (the ALTER
// target), the centre from its @position, and its statement text when it is a single statement.
export function parseHandles(text) {
  const lines = logicalLines(text);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*-- handle: (.*)$/.exec(lines[i]);
    if (!m) continue;
    const rec = { handle: m[1].trim(), pos: null, stmt: '', kind: 'activity' };
    let j = i + 1;
    for (; j < lines.length && /^\s*@/.test(lines[j]); j++) {
      const p = /^\s*@position\(\s*(-?\d+)\s*,\s*(-?\d+)\s*\)/.exec(lines[j]);
      if (p) rec.pos = [+p[1], +p[2]];
    }
    const first = (lines[j] || '').trim();
    if (OPEN.test(first)) {
      rec.kind = first.split(/\s/)[0].toLowerCase();
      const blk = blockAt(lines, j);
      rec.block = blk.block;
      if (rec.kind === 'loop' || rec.kind === 'while') rec.body = blk.body;
    } else if (/^elsif\b/i.test(first)) rec.kind = 'elsif';
    else if (/^return\b/i.test(first)) { rec.kind = 'return'; rec.stmt = first; }
    else {
      const body = [];
      // a statement ends at the first logical line ending in ';' (on error blocks are left alone)
      for (let k = j; k < lines.length && k < j + 60; k++) {
        body.push(lines[k]);
        if (/;\s*$/.test(lines[k]) || /\bon error\b/i.test(lines[k])) break;
      }
      if (body.some((l) => /\bon error\b/i.test(l))) rec.kind = 'guarded';
      rec.stmt = dedent(body);
    }
    out.push(rec);
  }
  return out;
}

// Pair each handle with the stored object whose centre it names. Ambiguous centres are left out.
export function handleMap(doc, records) {
  const objs = [];
  const walk = (c) => (c?.Objects || []).forEach((o) => { objs.push(o); if (o.ObjectCollection) walk(o.ObjectCollection); });
  walk(doc.ObjectCollection);
  const byPos = new Map();
  for (const o of objs) {
    if (o.$Type === 'Microflows$ExclusiveMerge' || o.$Type === 'Microflows$StartEvent' || o.$Type === 'Microflows$MicroflowParameter' || o.$Type === 'Microflows$Annotation') continue;
    const k = o.RelativeMiddlePoint;
    byPos.set(k, byPos.has(k) ? null : o);
  }
  const map = new Map();
  const seen = new Map();
  for (const r of records) if (r.pos) { const k = `${r.pos[0]};${r.pos[1]}`; seen.set(k, (seen.get(k) || 0) + 1); }
  for (const r of records) {
    if (!r.pos) continue;
    const k = `${r.pos[0]};${r.pos[1]}`;
    const o = byPos.get(k);
    if (o && seen.get(k) === 1) map.set(o.$ID, r);
  }
  return map;
}

// Pending edits for a diagram. An edit is a plain object; it is
//   applied to a copy of the stored document for the live preview (applyOps), and
//   turned into MDL for check/run (domainModelMdl / microflowMdl).
// Nothing here writes the model: the MDL goes through the server's check and bin/exec.sh.

const pt = (s) => (typeof s === 'string' && s.includes(';') ? s.split(';').map(Number) : [0, 0]);
const P = (x, y) => `${Math.round(x)};${Math.round(y)}`;
export const q = (s) => `"${String(s).replace(/"/g, '')}"`;
export const qn = (mod, name) => `${q(mod)}.${q(name)}`;
let tmp = 0;
export const tempId = () => `new-${Date.now().toString(36)}-${tmp++}`;

export const ATTR_TYPES = ['String', 'Integer', 'Long', 'Decimal', 'Boolean', 'DateTime', 'AutoNumber', 'Binary', 'HashedString'];
export const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

// ---------------------------------------------------------------- apply (preview)

function findEntity(doc, id) { return (doc.Entities || []).find((e) => e.$ID === id); }

function findFlowObject(coll, id) {
  for (const o of coll?.Objects || []) {
    if (o.$ID === id) return o;
    if (o.ObjectCollection) { const r = findFlowObject(o.ObjectCollection, id); if (r) return r; }
  }
  return null;
}

const conditionOf = (stmt) => (/^\s*if\s+([\s\S]*?)\s+then\b/i.exec(stmt) || [, stmt])[1];

// What a pending insert looks like on the canvas: an activity, a decision or a loop, by its first word.
function ghostFor(op, at) {
  const first = op.stmt.trim().split(/\s+/)[0].toLowerCase();
  if (first === 'if') return { $ID: op.id, $Type: 'Microflows$ExclusiveSplit', Caption: conditionOf(op.stmt), RelativeMiddlePoint: at, Size: '90;60', __pending: 'new' };
  if (first === 'loop' || first === 'while') {
    const m = /^\s*loop\s+\$(\w+)\s+in\s+\$(\w+)/i.exec(op.stmt);
    const src = m ? { $Type: 'Microflows$IterableList', VariableName: m[1], ListVariableName: m[2] } : { $Type: 'Microflows$WhileLoopCondition', Expression: (/^\s*while\s+([\s\S]*?)\s+begin\b/i.exec(op.stmt) || [, ''])[1] };
    return { $ID: op.id, $Type: 'Microflows$LoopedActivity', LoopSource: src, RelativeMiddlePoint: at, Size: '200;100', ObjectCollection: { Objects: [] }, __pending: 'new' };
  }
  return { $ID: op.id, $Type: 'Microflows$ActionActivity', AutoGenerateCaption: false, Caption: op.stmt, RelativeMiddlePoint: at, Size: '120;60', __pending: 'new' };
}

function collectionOf(coll, id) {
  for (const o of coll?.Objects || []) {
    if (o.$ID === id) return coll;
    if (o.ObjectCollection) { const r = collectionOf(o.ObjectCollection, id); if (r) return r; }
  }
  return null;
}

export function findFlow(doc, id) {
  const lists = [doc.Flows || []];
  const walk = (c) => { if (c?.Flows) lists.push(c.Flows); (c?.Objects || []).forEach((o) => o.ObjectCollection && walk(o.ObjectCollection)); };
  walk(doc.ObjectCollection);
  for (const list of lists) { const flow = list.find((f) => f.$ID === id); if (flow) return { flow, list }; }
  return null;
}

export function allFlows(doc) {
  const out = [...(doc.Flows || [])];
  const walk = (c) => { out.push(...(c?.Flows || [])); (c?.Objects || []).forEach((o) => o.ObjectCollection && walk(o.ObjectCollection)); };
  walk(doc.ObjectCollection);
  return out;
}

export function applyOps(serverDoc, ops) {
  const doc = structuredClone(serverDoc);
  for (const op of ops) applyOp(doc, op);
  return doc;
}

function attrTypeObj(t) {
  const [, base, len] = /^(\w+)(?:\((\d+)\))?$/.exec(t) || [, t];
  return { $Type: `DomainModels$${base}AttributeType`, ...(len ? { Length: +len } : base === 'String' ? { Length: 200 } : {}) };
}

function applyOp(doc, op) {
  switch (op.k) {
    case 'entity.move': {
      const e = findEntity(doc, op.id);
      if (e) { const [x, y] = pt(e.Location); e.Location = P(x + op.dx, y + op.dy); }
      break;
    }
    case 'entity.add':
      (doc.Entities ||= []).push({
        $ID: op.id, $Type: 'DomainModels$EntityImpl', Name: op.name, Location: P(op.x, op.y), Attributes: [],
        MaybeGeneralization: { $Type: 'DomainModels$NoGeneralization', Persistable: op.persistent },
      });
      break;
    case 'entity.rename': { const e = findEntity(doc, op.id); if (e) e.Name = op.to; break; }
    case 'entity.drop':
      doc.Entities = (doc.Entities || []).filter((e) => e.$ID !== op.id);
      doc.Associations = (doc.Associations || []).filter((a) => a.ParentPointer !== op.id && a.ChildPointer !== op.id);
      doc.CrossAssociations = (doc.CrossAssociations || []).filter((a) => a.ParentPointer !== op.id);
      break;
    case 'attr.add': {
      const e = findEntity(doc, op.entityId);
      if (e) (e.Attributes ||= []).push({ $ID: op.id, $Type: 'DomainModels$Attribute', Name: op.name, NewType: attrTypeObj(op.type) });
      break;
    }
    case 'attr.rename': { const a = findEntity(doc, op.entityId)?.Attributes?.find((a) => a.$ID === op.id); if (a) a.Name = op.to; break; }
    case 'attr.drop': { const e = findEntity(doc, op.entityId); if (e) e.Attributes = e.Attributes.filter((a) => a.$ID !== op.id); break; }
    case 'assoc.add':
      (doc.Associations ||= []).push({
        $ID: op.id, $Type: 'DomainModels$Association', Name: op.name, Type: op.type, Owner: 'Default',
        ParentPointer: op.fromId, ChildPointer: op.toId, ParentConnection: op.fromAnchor, ChildConnection: op.toAnchor,
      });
      break;
    case 'assoc.drop':
      doc.Associations = (doc.Associations || []).filter((a) => a.$ID !== op.id);
      doc.CrossAssociations = (doc.CrossAssociations || []).filter((a) => a.$ID !== op.id);
      break;
    case 'mf.insert': {
      const hit = findFlow(doc, op.flowId);
      if (!hit) break;
      const { flow, list } = hit;
      const a = findFlowObject(doc.ObjectCollection, flow.OriginPointer), b = findFlowObject(doc.ObjectCollection, flow.DestinationPointer);
      const coll = collectionOf(doc.ObjectCollection, flow.OriginPointer) || doc.ObjectCollection;
      const [ax, ay] = pt(a?.RelativeMiddlePoint), [bx, by] = pt(b?.RelativeMiddlePoint);
      const same = coll === collectionOf(doc.ObjectCollection, flow.DestinationPointer);
      const mid = same ? [(ax + bx) / 2, (ay + by) / 2] : [ax + 90, ay];
      coll.Objects.push(ghostFor(op, P(mid[0], mid[1])));
      list.splice(list.indexOf(flow), 1,
        { $ID: op.id + '-in', $Type: 'Microflows$SequenceFlow', OriginPointer: flow.OriginPointer, DestinationPointer: op.id, OriginConnectionIndex: flow.OriginConnectionIndex, CaseValues: flow.CaseValues },
        { $ID: op.id + '-out', $Type: 'Microflows$SequenceFlow', OriginPointer: op.id, DestinationPointer: flow.DestinationPointer, DestinationConnectionIndex: flow.DestinationConnectionIndex });
      break;
    }
    case 'mf.drop': { const o = findFlowObject(doc.ObjectCollection, op.id); if (o) o.__pending = 'drop'; break; }
    case 'mf.body': { const o = findFlowObject(doc.ObjectCollection, op.id); if (o) o.__pending = 'edit'; break; }
    case 'mf.replace': {
      const o = findFlowObject(doc.ObjectCollection, op.id);
      if (o) {
        o.Caption = o.$Type === 'Microflows$ExclusiveSplit' ? conditionOf(op.stmt) : op.stmt;
        o.AutoGenerateCaption = false;
        o.__pending = o.__pending === 'new' ? 'new' : 'edit';
      }
      break;
    }
    case 'mf.move': {
      const o = findFlowObject(doc.ObjectCollection, op.id);
      if (o) { const [x, y] = pt(o.RelativeMiddlePoint); o.RelativeMiddlePoint = P(x + op.dx, y + op.dy); }
      break;
    }
  }
}

// Fold consecutive moves of the same element into one edit.
export function pushOp(ops, op) {
  const last = ops[ops.length - 1];
  if (last && (op.k === 'entity.move' || op.k === 'mf.move') && last.k === op.k && last.id === op.id) {
    last.dx += op.dx; last.dy += op.dy;
    return ops;
  }
  ops.push(op);
  return ops;
}

// ---------------------------------------------------------------- describe (for the changes list)

export function describeOp(op) {
  switch (op.k) {
    case 'entity.move': return `Move entity ${op.name}`;
    case 'entity.add': return `Add ${op.persistent ? 'persistent' : 'non-persistent'} entity ${op.name}`;
    case 'entity.rename': return `Rename entity ${op.from} → ${op.to}`;
    case 'entity.drop': return `Delete entity ${op.name}`;
    case 'attr.add': return `Add attribute ${op.entity}.${op.name}: ${op.type}`;
    case 'attr.rename': return `Rename attribute ${op.entity}.${op.from} → ${op.to}`;
    case 'attr.drop': return `Delete attribute ${op.entity}.${op.name}`;
    case 'assoc.add': return `Add association ${op.name} (${op.from} → ${op.to}, ${op.type})`;
    case 'assoc.drop': return `Delete association ${op.name}`;
    case 'mf.move': return `Move ${op.label}`;
    case 'mf.insert': return `Insert ${op.where} ${op.target}: ${op.stmt.split('\n')[0].slice(0, 70)}`;
    case 'mf.drop': return `Delete ${op.target}`;
    case 'mf.replace': return `Edit ${op.target}: ${op.stmt.split('\n')[0].slice(0, 70)}`;
    case 'mf.body': return `Edit the body of ${op.target}`;
  }
  return op.k;
}

// ---------------------------------------------------------------- MDL: domain model

const typeMdl = (t) => (t === 'String' ? 'String(200)' : t);

// Statements in edit order; positions last, at their final value, under their final names.
export function domainModelMdl(module, ops, finalDoc) {
  const out = ['mdl 1;', ''];
  const added = new Set(ops.filter((o) => o.k === 'entity.add').map((o) => o.id));
  const dropped = new Set(ops.filter((o) => o.k === 'entity.drop').map((o) => o.id));
  const nameNow = (id) => findEntity(finalDoc, id)?.Name;
  const loc = (id) => pt(findEntity(finalDoc, id)?.Location);
  for (const op of ops) {
    switch (op.k) {
      case 'entity.add': {
        if (dropped.has(op.id)) break;
        const [x, y] = loc(op.id);
        out.push(`@position(${Math.round(x)}, ${Math.round(y)})`);
        out.push(`create ${op.persistent ? 'persistent' : 'non-persistent'} entity ${qn(module, op.name)} ();`);
        break;
      }
      case 'entity.rename': out.push(`rename entity ${qn(module, op.from)} to ${q(op.to)};`); break;
      case 'entity.drop': if (!added.has(op.id)) out.push(`drop entity ${qn(module, op.name)};`); break;
      case 'attr.add': out.push(`alter entity ${qn(module, op.entity)} add attribute ${q(op.name)}: ${typeMdl(op.type)};`); break;
      case 'attr.rename': out.push(`alter entity ${qn(module, op.entity)} rename attribute ${q(op.from)} to ${q(op.to)};`); break;
      case 'attr.drop': out.push(`alter entity ${qn(module, op.entity)} drop attribute ${q(op.name)};`); break;
      case 'assoc.add': {
        const [fx, fy] = pt(op.fromAnchor), [tx, ty] = pt(op.toAnchor);
        out.push(`@anchor(from: (${fx}, ${fy}), to: (${tx}, ${ty}))`);
        out.push(`create association ${qn(module, op.name)} from ${qn(module, op.from)} to ${qn(module, op.to)} type ${op.type};`);
        break;
      }
      case 'assoc.drop': out.push(`drop association ${qn(module, op.name)};`); break;
    }
  }
  const moved = [...new Set(ops.filter((o) => o.k === 'entity.move').map((o) => o.id))].filter((id) => !added.has(id) && !dropped.has(id));
  if (moved.length) out.push('');
  for (const id of moved) {
    const [x, y] = loc(id);
    out.push(`alter entity ${qn(module, nameNow(id))} set position (${Math.round(x)}, ${Math.round(y)});`);
  }
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------- MDL: microflow moves

// The stored centre of every moved object, then its new one. describe … with handles prints an
// @position / @merge / @start for each statement at exactly that stored centre, so each moved
// object is located by its old coordinates and rewritten in place. A centre that matches no
// line, or several, is reported instead of guessed.
export function microflowMdl(describeText, ops, serverDoc, finalDoc) {
  const ids = [...new Set(ops.filter((o) => o.k === 'mf.move').map((o) => o.id))];
  let text = describeText.replace(/^\s*-- handle:.*\n/gm, '');
  const problems = [];
  const edits = [];
  for (const id of ids) {
    const before = findFlowObject(serverDoc.ObjectCollection, id);
    const after = findFlowObject(finalDoc.ObjectCollection, id);
    if (!before || !after) continue;
    const [ox, oy] = pt(before.RelativeMiddlePoint), [nx, ny] = pt(after.RelativeMiddlePoint);
    if (ox === nx && oy === ny) continue;
    let re;
    if (before.$Type === 'Microflows$Annotation') {
      // annotations are positioned by their top-left in MDL
      const [w, h] = pt(before.Size);
      const tl = [Math.round(ox - w / 2), Math.round(oy - h / 2)];
      re = new RegExp(`(position:\\s*\\()\\s*(${ox}\\s*,\\s*${oy}|${tl[0]}\\s*,\\s*${tl[1]})\\s*(\\))`, 'g');
      const m = [...text.matchAll(re)];
      if (m.length !== 1) { problems.push(`note "${String(before.Caption).slice(0, 30)}…": ${m.length ? 'several notes share that position' : 'it is attached to an activity, and MDL places attached notes itself; it cannot be moved from here'}`); continue; }
      const isTl = !new RegExp(`${ox}\\s*,\\s*${oy}`).test(m[0][2]);
      edits.push([m[0].index, m[0][0].length, `${m[0][1]}${isTl ? `${Math.round(nx - w / 2)}, ${Math.round(ny - h / 2)}` : `${nx}, ${ny}`}${m[0][3]}`]);
      continue;
    }
    re = new RegExp(`@(position|merge|start)\\(\\s*${ox}\\s*,\\s*${oy}\\s*\\)`, 'g');
    let m = [...text.matchAll(re)];
    // At its default place a parameter or the start event has no annotation: add one.
    if (!m.length && before.$Type === 'Microflows$MicroflowParameter') {
      const head = text.slice(0, text.search(/^begin\s*$/m));
      const pm = new RegExp(`^([ \\t]*)(\\$?${before.Name}\\s*:)`, 'm').exec(head);
      if (pm) { edits.push([pm.index, 0, `${pm[1]}@position(${nx}, ${ny})\n`]); continue; }
    }
    if (!m.length && before.$Type === 'Microflows$StartEvent') {
      const bm = /^begin[ \t]*\n([ \t]*)/m.exec(text);
      if (bm) { edits.push([bm.index + bm[0].length - bm[1].length, 0, `${bm[1]}@start(${nx}, ${ny})\n`]); continue; }
    }
    // an implicit merge that closes an IF is printed as @merge on the IF; a merge statement as @position
    if (m.length > 1 && before.$Type === 'Microflows$ExclusiveMerge') m = m.filter((x) => x[1] === 'merge').slice(0, 1);
    if (m.length !== 1) { problems.push(`${before.$Type.split('$')[1]} at (${ox}, ${oy}): ${m.length ? `${m.length} statements share that position` : before.$Type === 'Microflows$ExclusiveMerge' ? 'this merge is placed by mxcli and has no position in MDL' : 'no statement at that position'}`); continue; }
    edits.push([m[0].index, m[0][0].length, `@${m[0][1]}(${nx}, ${ny})`]);
  }
  edits.sort((a, b) => b[0] - a[0]);
  for (const [i, len, s] of edits) text = text.slice(0, i) + s + text.slice(i + len);
  return { mdl: text, problems, changed: edits.length };
}

// ---------------------------------------------------------------- microflow handles + ALTER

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

const indentBlock = (s, pad) => s.split('\n').map((l) => (l.trim() ? pad + l : l)).join('\n');

// One ALTER block; inserts at the same target and side are merged so they keep their order.
export function microflowAlterMdl(kind, qname, ops) {
  const parts = [];
  for (const op of ops) {
    if (op.k === 'mf.insert') {
      const last = parts[parts.length - 1];
      if (last && last.k === 'insert' && last.where === op.where && last.target === op.target && op.where === 'before') { last.stmts.push(op.stmt); continue; }
      if (last && last.k === 'insert' && last.where === op.where && last.target === op.target && op.where === 'after') { last.stmts.unshift(op.stmt); continue; }
      parts.push({ k: 'insert', where: op.where, target: op.target, stmts: [op.stmt] });
    } else if (op.k === 'mf.drop') parts.push({ k: 'drop', target: op.target });
    else if (op.k === 'mf.replace') parts.push({ k: 'replace', target: op.target, stmts: [op.stmt] });
    else if (op.k === 'mf.body') parts.push({ k: 'body', target: op.target, stmts: [op.stmt] });
  }
  if (!parts.length) return '';
  const body = parts.map((p) => {
    if (p.k === 'drop') return `  drop ${p.target};`;
    const stmts = indentBlock(p.stmts.join('\n'), '    ');
    if (p.k === 'body') return `  replace body of ${p.target} with begin\n${stmts}\n  end;`;
    return p.k === 'insert' ? `  insert ${p.where} ${p.target} begin\n${stmts}\n  end;` : `  replace ${p.target} with begin\n${stmts}\n  end;`;
  });
  return `alter ${kind} ${qname} {\n${body.join('\n')}\n};\n`;
}

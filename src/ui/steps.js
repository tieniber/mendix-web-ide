// A microflow or nanoflow as a list of steps in flow order, for a phone: decisions become
// labelled branches indented under the step, loops indent their body, and a branch that ends
// (return, error) is shown as a branch while the flow carries on at the same level. Also: a
// step-by-step diff of two versions of the same flow.

const short = (qn) => String(qn || '').split('.').pop();
const humanize = (t) => short(String(t).split('$').pop()).replace(/Action$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
const one = (s, n = 90) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

function textOf(t) {
  if (!t || typeof t !== 'object') return typeof t === 'string' ? t : '';
  if (t.$Type === 'Texts$Text') return t.Items?.[0]?.Text ?? '';
  return '';
}
// "{1} archived" with its parameters filled in
function template(tpl) {
  if (!tpl) return '';
  const text = typeof tpl.Text === 'string' ? tpl.Text : textOf(tpl.Text);
  const params = (tpl.Parameters || []).map((p) => p.Expression);
  return text.replace(/\{(\d+)\}/g, (m, i) => (params[i - 1] != null ? params[i - 1] : m));
}
const v = (n) => (n ? '$' + n : '');
const items = (list) => (list || []).map((i) => `${short(i.Attribute || i.Association)} ${i.Type === 'Set' ? '=' : i.Type === 'Add' ? '+=' : '-='} ${i.Value}`).join(', ');

export const KINDS = {
  start: ['Start', '#e7f6ec', '#0b5c40'], end: ['End', '#e7f6ec', '#0b5c40'], err: ['Error', '#fde8e7', '#9b1c13'],
  if: ['If', '#fef0c7', '#7a3d06'], loop: ['Loop', '#f0ebff', '#5b30b5'], var: ['Var', '#eef0f3', '#344054'],
  get: ['Get', '#e6effe', '#0b4fb3'], call: ['Call', '#e0f2fe', '#075985'], msg: ['Msg', '#fde8e7', '#9b1c13'],
  chg: ['Chg', '#f0ebff', '#5b30b5'], new: ['New', '#e7f6ec', '#0b5c40'], save: ['Save', '#e6effe', '#0b4fb3'],
  del: ['Del', '#fde8e7', '#9b1c13'], log: ['Log', '#eef0f3', '#344054'], page: ['Page', '#fce7f6', '#9e165f'],
  list: ['List', '#fef0c7', '#7a3d06'], ext: ['Ext', '#ede9fe', '#5b21b6'], other: ['Step', '#eef0f3', '#344054'],
  jump: ['Jump', '#eef0f3', '#344054'],
};

// What an activity does, as [kind, title, detail, goes-to]
function describeAction(a) {
  const t = a.$Type || '';
  switch (t) {
    case 'Microflows$CreateVariableAction': return ['var', `Declare ${v(a.VariableName)}`, `= ${a.InitialValue}`];
    case 'Microflows$ChangeVariableAction': return ['var', `Set ${v(a.ChangeVariableName)}`, `= ${a.Value}`];
    case 'Microflows$RetrieveAction': {
      const s = a.RetrieveSource || {};
      if (s.$Type === 'Microflows$AssociationRetrieveSource') return ['get', `Retrieve ${v(a.ResultVariableName)}`, `${v(s.StartVariableName)} / ${short(s.AssociationId)}`];
      const range = s.Range?.$Type === 'Microflows$ConstantRange' && s.Range.SingleObject ? ' · first' : '';
      return ['get', `Retrieve ${v(a.ResultVariableName)}`, `${s.Entity || ''} ${s.XpathConstraint || ''}${range}`, s.Entity];
    }
    case 'Microflows$AggregateAction': return ['list', `${a.AggregateFunction} ${v(a.AggregateVariableName)}`, `${a.Attribute ? short(a.Attribute) + ' ' : ''}→ ${v(a.VariableName)}`];
    case 'Microflows$MicroflowCallAction': return ['call', `Call ${short(a.MicroflowCall?.Microflow)}`, [(a.MicroflowCall?.ParameterMappings || []).map((p) => `${short(p.Parameter)} = ${p.Argument}`).join(', '), a.UseReturnVariable && a.ResultVariableName ? `→ ${v(a.ResultVariableName)}` : ''].filter(Boolean).join(' '), a.MicroflowCall?.Microflow];
    case 'Microflows$NanoflowCallAction': return ['call', `Call ${short(a.NanoflowCall?.Nanoflow)}`, a.ResultVariableName ? `→ ${v(a.ResultVariableName)}` : '', a.NanoflowCall?.Nanoflow];
    case 'Microflows$JavaActionCallAction': return ['ext', `Java ${short(a.JavaAction)}`, a.UseReturnVariable && a.ResultVariableName ? `→ ${v(a.ResultVariableName)}` : '', a.JavaAction];
    case 'Microflows$JavaScriptActionCallAction': return ['ext', `JavaScript ${short(a.JavaScriptAction)}`, a.OutputVariableName ? `→ ${v(a.OutputVariableName)}` : '', a.JavaScriptAction];
    case 'Microflows$ChangeAction': return ['chg', `Change ${v(a.ChangeVariableName)}`, items(a.Items) + (a.Commit && a.Commit !== 'No' ? ' · commit' : '')];
    case 'Microflows$CreateChangeAction': return ['new', `Create ${v(a.VariableName)}`, [short(a.Entity), items(a.Items)].filter(Boolean).join(': ') + (a.Commit && a.Commit !== 'No' ? ' · commit' : ''), a.Entity];
    case 'Microflows$CommitAction': return ['save', `Commit ${v(a.CommitVariableName)}`, a.WithEvents === false ? 'without events' : ''];
    case 'Microflows$DeleteAction': return ['del', `Delete ${v(a.DeleteVariableName)}`, ''];
    case 'Microflows$RollbackAction': return ['del', `Roll back ${v(a.RollbackVariableName)}`, ''];
    case 'Microflows$LogMessageAction': return ['log', `Log ${a.Level || ''}`.trim(), template(a.MessageTemplate)];
    case 'Microflows$ShowMessageAction': return ['msg', `Show ${String(a.Type || 'message').toLowerCase()} message`, template(a.Template)];
    case 'Microflows$ValidationFeedbackAction': return ['msg', `Feedback on ${short(a.Attribute || a.Association) || v(a.ValidationVariableName)}`, template(a.FeedbackTemplate)];
    case 'Microflows$ShowFormAction': return ['page', `Show page ${short(a.FormSettings?.Form)}`, (a.FormSettings?.ParameterMappings || []).map((p) => `${short(p.Parameter)} = ${p.Argument}`).join(', '), a.FormSettings?.Form];
    case 'Microflows$CloseFormAction': return ['page', 'Close page', a.NumberOfPagesToClose ? `${a.NumberOfPagesToClose} pages` : ''];
    case 'Microflows$CreateListAction': return ['list', `Create list ${v(a.VariableName)}`, short(a.Entity), a.Entity];
    case 'Microflows$ChangeListAction': return ['list', `${a.Type || 'Change'} ${v(a.ChangeVariableName)}`, a.Value || ''];
    case 'Microflows$ListOperationsAction': {
      const op = a.NewOperation || a.Operation || {};
      const bits = [op.ListName || op.FirstListName ? v(op.ListName || op.FirstListName) : '', short(op.Attribute || op.Association), op.Expression || ''].filter(Boolean).join(' ');
      return ['list', `${humanize(op.$Type || 'List operation')} → ${v(a.ResultVariableName)}`, bits];
    }
    case 'Microflows$RestCallAction': return ['ext', `Call REST ${a.HttpConfiguration?.HttpMethod || ''}`.trim(), template(a.HttpConfiguration?.CustomLocationTemplate)];
    default: return ['other', humanize(t || 'Activity'), a.OutputVariableName || a.ResultVariableName || a.VariableName ? `→ ${v(a.OutputVariableName || a.ResultVariableName || a.VariableName)}` : ''];
  }
}

// The step for one object
function stepOf(o, doc) {
  switch (o.$Type) {
    case 'Microflows$StartEvent': {
      const params = (doc.ObjectCollection?.Objects || []).filter((p) => p.$Type === 'Microflows$MicroflowParameter').map((p) => `$${p.Name}: ${short(p.VariableType?.Entity) || short(String(p.VariableType?.$Type || '').replace('DataTypes$', '').replace('Type', ''))}`);
      return { kind: 'start', title: 'Start', detail: params.join(', ') || 'no parameters' };
    }
    case 'Microflows$EndEvent': return { kind: 'end', title: o.ReturnValue ? 'Return' : 'End', detail: o.ReturnValue || '' };
    case 'Microflows$ErrorEvent': return { kind: 'err', title: 'Raise error', detail: '' };
    case 'Microflows$BreakEvent': return { kind: 'jump', title: 'Break', detail: 'leave the loop' };
    case 'Microflows$ContinueEvent': return { kind: 'jump', title: 'Continue', detail: 'next iteration' };
    case 'Microflows$ExclusiveSplit': {
      const expr = o.SplitCondition?.Expression || (o.SplitCondition?.Microflow ? `rule ${short(o.SplitCondition.Microflow)}` : '');
      return { kind: 'if', title: o.Caption || expr || 'Decision', detail: o.Caption && o.Caption !== expr ? expr : '' };
    }
    case 'Microflows$InheritanceSplit': return { kind: 'if', title: o.Caption || `Type of ${v(o.SplitVariableName)}`, detail: '' };
    case 'Microflows$LoopedActivity': {
      const s = o.LoopSource || {};
      return { kind: 'loop', title: s.ListVariableName ? `For each ${v(s.VariableName)} in ${v(s.ListVariableName)}` : `While ${s.Expression ?? ''}`, detail: '' };
    }
    case 'Microflows$ActionActivity': {
      const [kind, title, detail, goes] = describeAction(o.Action || {});
      const custom = o.AutoGenerateCaption === false && o.Caption;
      return { kind, title: custom ? o.Caption : title, detail: custom ? [title, detail].filter(Boolean).join(' · ') : detail, goes, disabled: !!o.Disabled };
    }
    default: return { kind: 'other', title: humanize(o.$Type), detail: '' };
  }
}

// Scalar properties of an object, flattened, for the step sheet and for telling what changed
export function propsOf(o) {
  const out = [];
  const walk = (x, pre) => {
    if (x == null) return;
    if (Array.isArray(x)) { x.forEach((y, i) => walk(y, `${pre}[${i + 1}]`)); return; }
    if (typeof x === 'object') {
      if (x.$Type === 'Texts$Text') { out.push([pre, textOf(x)]); return; }
      for (const [k, y] of Object.entries(x)) {
        if (k === '$ID' || k === '$Type' || k === 'RelativeMiddlePoint' || k === 'Size' || k === 'ObjectCollection') continue;
        walk(y, pre ? `${pre}.${k}` : k);
      }
      return;
    }
    if (x === '' || x === false) return;
    out.push([pre, String(x)]);
  };
  walk(o.Action || o, '');
  return out;
}

export function buildSteps(doc) {
  if (!doc) return [];
  const nodes = new Map();
  const flows = [...(doc.Flows || [])];
  const loopStart = new Map(); // loop id → objects inside it
  const collect = (coll, loop) => {
    for (const o of coll?.Objects || []) {
      nodes.set(o.$ID, { o, loop });
      if (o.$Type === 'Microflows$LoopedActivity') { loopStart.set(o.$ID, (o.ObjectCollection?.Objects || []).map((x) => x.$ID)); collect(o.ObjectCollection, o.$ID); }
    }
    flows.push(...(coll?.Flows || []));
  };
  collect(doc.ObjectCollection, null);
  const outs = new Map(), incoming = new Map();
  for (const f of flows) {
    if (f.$Type !== 'Microflows$SequenceFlow' || !nodes.has(f.OriginPointer) || !nodes.has(f.DestinationPointer)) continue;
    (outs.get(f.OriginPointer) || outs.set(f.OriginPointer, []).get(f.OriginPointer)).push(f);
    incoming.set(f.DestinationPointer, (incoming.get(f.DestinationPointer) || 0) + 1);
  }
  const caseOf = (f) => {
    const c = (f.CaseValues || [])[0];
    if (!c || c.$Type === 'Microflows$NoCase') return '';
    return c.$Type === 'Microflows$InheritanceCase' ? short(c.Value) : String(c.Value ?? '');
  };
  // every node reachable from id, in breadth-first order, not passing `stop`
  const reach = (id, stop) => {
    const seen = new Set([id]), order = [id];
    for (let i = 0; i < order.length; i++) {
      if (order[i] === stop) continue;
      for (const f of outs.get(order[i]) || []) if (!seen.has(f.DestinationPointer)) { seen.add(f.DestinationPointer); order.push(f.DestinationPointer); }
    }
    return order;
  };
  const steps = [];
  const visited = new Set();
  const labelOf = (id) => { const n = nodes.get(id); return n ? stepOf(n.o, doc).title : 'a later step'; };
  const emit = (o, depth) => {
    const s = stepOf(o, doc);
    steps.push({ ...s, id: o.$ID, depth, props: propsOf(o), sig: `${s.kind}|${s.title}` });
  };

  const branches = (id, depth, list, stop) => {
    // where the branches meet again; if they never do, the branch that goes on longest is the
    // flow's continuation and the others are shown as branches that end
    const sets = list.map((f) => reach(f.DestinationPointer, stop));
    let join = sets[0].find((n) => sets.every((s) => s.includes(n))) ?? null;
    let main = null;
    // inside a loop body, branches that never meet simply end the iteration: label them all
    if (join == null && list.length > 1 && !nodes.get(id)?.loop) {
      let best = -1;
      list.forEach((f, i) => { if (sets[i].length > best) { best = sets[i].length; main = f; } });
      join = main.DestinationPointer;
    }
    const ordered = [...list].sort((a, b) => (caseOf(a) === 'true' ? -1 : caseOf(b) === 'true' ? 1 : 0));
    for (const f of ordered) {
      if (f === main || f.DestinationPointer === join) continue;
      const c = caseOf(f);
      steps.push({ label: f.IsErrorHandler ? 'on error' : c === 'true' || c === 'false' ? `if ${c}` : c ? `= ${c}` : 'otherwise', depth: depth + 1 });
      walk(f.DestinationPointer, depth + 1, join);
    }
    return join;
  };

  function walk(id, depth, stop) {
    let guard = 0;
    while (id != null && id !== stop && guard++ < 5000) {
      const n = nodes.get(id);
      if (!n) return;
      if (visited.has(id)) { steps.push({ label: `↩ continues at ${labelOf(id)}`, depth }); return; }
      visited.add(id);
      const o = n.o;
      const out = outs.get(id) || [];
      if (o.$Type !== 'Microflows$ExclusiveMerge') emit(o, depth);
      if (o.$Type === 'Microflows$LoopedActivity') {
        const inside = loopStart.get(id) || [];
        const first = inside.find((x) => !incoming.get(x) && nodes.get(x)?.o.$Type !== 'Microflows$Annotation' && (outs.get(x) || []).length) ?? inside.find((x) => !incoming.get(x) && nodes.get(x)?.o.$Type !== 'Microflows$Annotation');
        if (first) walk(first, depth + 1, null);
      }
      if (/Split$/.test(o.$Type)) { id = branches(id, depth, out, stop); continue; }
      const normal = out.filter((f) => !f.IsErrorHandler);
      const errs = out.filter((f) => f.IsErrorHandler);
      if (errs.length && normal.length) { id = branches(id, depth, [...normal, ...errs], stop); continue; }
      id = (normal[0] || errs[0])?.DestinationPointer ?? null;
    }
  }
  const start = [...nodes.values()].find((n) => !n.loop && n.o.$Type === 'Microflows$StartEvent');
  if (start) walk(start.o.$ID, 0, null);
  // anything never reached from the start (dead or detached activities)
  const rest = [...nodes.values()].filter((n) => !visited.has(n.o.$ID) && !n.loop && !/Parameter|Annotation|Merge/.test(n.o.$Type));
  if (rest.length) {
    steps.push({ label: 'not reached from the start', depth: 0 });
    for (const n of rest) if (!visited.has(n.o.$ID)) walk(n.o.$ID, 0, null);
  }
  return steps;
}

// Two versions of a flow, step by step: each step is same, added (+), removed (-) or changed (~).
// Steps are aligned by what they do (longest common subsequence of kind + title), because mxcli
// may hand an object's id to a different step when it rewrites a flow; a step left over on both
// sides with the same id is then a change to that step. The result follows the new order, with
// removed steps placed after the step that preceded them before.
export function diffSteps(before, after) {
  const bs = before.filter((s) => !s.label), as = after.filter((s) => !s.label);
  const match = new Map(); // after step → before step
  const used = new Set();
  const n = bs.length, m = as.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = bs[i].sig === as[j].sig ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (bs[i].sig === as[j].sig) { match.set(as[j], bs[i]); used.add(bs[i]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
  }
  const byId = new Map(bs.filter((b) => !used.has(b)).map((b) => [b.id, b]));
  for (const s of as) {
    if (match.has(s)) continue;
    const b = byId.get(s.id);
    if (b && b.kind === s.kind) { match.set(s, b); used.add(b); byId.delete(s.id); }
  }
  // A step is the same when its properties hold the same values, in any order (a re-save or an
  // upgrade may store them in another order) and ignoring whitespace-only differences: Windows
  // line endings, re-indented expressions, trailing spaces.
  const ws = (v) => String(v ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  const propMap = (p) => new Map(p.map(([k, v]) => [k, ws(v)]));
  const sameProps = (a, b) => { const x = propMap(a.props), y = propMap(b.props); return x.size === y.size && [...x].every(([k, v]) => y.get(k) === v); };
  const same = (a, b) => sameProps(a, b) && ws(a.title) === ws(b.title) && ws(a.detail) === ws(b.detail);
  const out = [];
  let bi = 0;
  const flushRemoved = (upTo) => {
    for (; bi < upTo; bi++) if (!used.has(bs[bi])) out.push({ ...bs[bi], op: '-' });
  };
  for (const s of after) {
    if (s.label) { out.push({ ...s, op: '' }); continue; }
    const b = match.get(s);
    if (b) {
      flushRemoved(bs.indexOf(b));
      bi = Math.max(bi, bs.indexOf(b) + 1);
      if (same(s, b)) out.push({ ...s, op: '', bid: b.id });
      else {
        const was = ws(b.detail) !== ws(s.detail) ? b.detail : ws(b.title) !== ws(s.title) ? b.title : '';
        const bp = propMap(b.props);
        const changedProps = s.props.filter(([k, val]) => bp.get(k) !== ws(val)).map(([k]) => k);
        const gone = b.props.filter(([k]) => !s.props.some(([k2]) => k2 === k)).map(([k]) => k);
        out.push({ ...s, op: '~', bid: b.id, was, before: b, changedProps: [...new Set([...changedProps, ...gone])] });
      }
    } else out.push({ ...s, op: '+' });
  }
  flushRemoved(bs.length);
  return out;
}

// Myers' O((N+M)D) shortest edit script over lines (hashed to numbers). Keeps one V slice per
// edit distance step; past a budget (two very different texts) it gives the old lines removed and
// the new ones added, which is still a correct diff.
function myers(A, B) {
  const ids = new Map(), id = (t) => { let v = ids.get(t); if (v == null) ids.set(t, (v = ids.size)); return v; };
  const a = Int32Array.from(A, id), b = Int32Array.from(B, id);
  const n = a.length, m = b.length, max = n + m, off = max + 1;
  const whole = () => [...A.map((text) => ({ op: '-', text })), ...B.map((text) => ({ op: '+', text }))];
  if (!n || !m) return whole();
  const BUDGET = 4e7; // ints kept across the trace
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  let used = 0, D = -1;
  outer: for (let d = 0; d <= max; d++) {
    used += 2 * d + 1;
    if (used > BUDGET) return whole();
    trace.push(v.slice(off - d, off + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { D = d; break outer; }
    }
  }
  // walk back: trace[d] holds V as it was before step d, for k in [-d, d]
  const rev = [];
  let x = n, y = m;
  for (let d = D; d > 0; d--) {
    const V = trace[d], at = (k) => V[k + d];
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const pk = down ? k + 1 : k - 1, px = at(pk), py = px - pk;
    const mx = down ? px : px + 1, my = down ? py + 1 : py; // the point after the edit, where the snake starts
    while (x > mx && y > my) { rev.push({ op: '', text: A[x - 1] }); x--; y--; }
    rev.push(down ? { op: '+', text: B[py] } : { op: '-', text: A[px] });
    x = px; y = py;
  }
  while (x > 0 && y > 0) { rev.push({ op: '', text: A[x - 1] }); x--; y--; }
  return rev.reverse();
}

// Line diff (Myers) for MDL and other text, with unchanged runs folded
export function diffLines(a, b) {
  const A0 = String(a || '').split('\n'), B0 = String(b || '').split('\n');
  let head = 0; while (head < A0.length && head < B0.length && A0[head] === B0[head]) head++;
  let tail = 0; while (tail < A0.length - head && tail < B0.length - head && A0[A0.length - 1 - tail] === B0[B0.length - 1 - tail]) tail++;
  const A = A0.slice(head, A0.length - tail), B = B0.slice(head, B0.length - tail);
  const out = A0.slice(0, head).map((text) => ({ op: '', text }));
  out.push(...myers(A, B));
  out.push(...A0.slice(A0.length - tail).map((text) => ({ op: '', text })));
  // fold unchanged runs longer than 6 lines, keeping 2 lines of context either side
  const folded = [];
  for (let k = 0; k < out.length;) {
    if (out[k].op) { folded.push(out[k++]); continue; }
    let e = k; while (e < out.length && !out[e].op) e++;
    const run = out.slice(k, e);
    const lead = k === 0 ? 0 : 2, tail = e === out.length ? 0 : 2;
    if (run.length > lead + tail + 2) {
      // keep the enclosing block's first line (an unindented line) visible above the change
      const hidden = run.slice(lead, run.length - tail);
      const ctx = tail && /^\s/.test(run[run.length - tail].text) ? hidden.map((l) => l.text).filter((t) => t && !/^\s/.test(t)).pop() : null;
      folded.push(...run.slice(0, lead), { op: 'fold', text: `${hidden.length - (ctx ? 1 : 0)} unchanged lines` });
      if (ctx) folded.push({ op: '', text: ctx });
      folded.push(...run.slice(run.length - tail));
    }
    else folded.push(...run);
    k = e;
  }
  return folded;
}

export const oneLine = one;

// Steps folded for the Changes list: a run of unchanged rows longer than the context kept either
// side (FOLD_CTX) becomes one row { fold, key, n, depth }, keyed by where it starts; a key in
// `unfolded` stays open. The branch labels ("if true", "otherwise") that lead to the first row
// after a fold stay, with the decisions they belong to, so it still reads where in the flow that row is. Lists up to FOLD_MIN rows
// are not folded.
export const FOLD_CTX = 2, FOLD_MIN = 12;
export function foldSteps(rows, unfolded = new Set()) {
  if (rows.length <= FOLD_MIN) return rows;
  const out = [];
  for (let k = 0; k < rows.length;) {
    if (rows[k].op) { out.push(rows[k++]); continue; }
    let e = k; while (e < rows.length && !rows[e].op) e++;
    const lead = k === 0 ? 0 : FOLD_CTX, tail = e === rows.length ? 0 : FOLD_CTX;
    const hidden = rows.slice(k + lead, e - tail);
    if (hidden.filter((r) => !r.label).length < 3 || unfolded.has(k + lead)) { out.push(...rows.slice(k, e)); k = e; continue; }
    // the labels on the way to the first row after the fold
    let target = e < rows.length ? rows[e - tail].depth : 0;
    const keep = [];
    for (let j = hidden.length - 1; j >= 0 && target > 0; j--) {
      if (!hidden[j].label || hidden[j].depth > target || /^↩/.test(hidden[j].label)) continue;
      const lab = hidden[j];
      // and the decision (or loop) the label belongs to: the step one level up before it
      let q = j - 1; while (q >= 0 && (hidden[q].label || hidden[q].depth !== lab.depth - 1)) q--;
      keep.unshift(...(q >= 0 ? [hidden[q], lab] : [lab]));
      target = lab.depth - 1;
      if (q >= 0) j = q;
    }
    out.push(...rows.slice(k, k + lead));
    out.push({ fold: true, key: k + lead, n: hidden.filter((r) => !r.label).length, depth: Math.min(...hidden.map((r) => r.depth)) });
    out.push(...keep, ...rows.slice(e - tail, e));
    k = e;
  }
  return out;
}


// A domain model as short lines (entity, its attributes, associations, access rules), so a diff
// of two versions reads on a phone
export function domainText(dm) {
  if (!dm) return '';
  const ents = new Map((dm.Entities || []).map((e) => [e.$ID, e.Name]));
  const attrType = (a) => {
    const t = a.NewType || a.Type || {};
    const k = String(t.$Type || '').split('$').pop().replace(/AttributeType$/, '');
    if (k === 'String') return t.Length ? `String(${t.Length})` : 'String(unlimited)';
    if (k === 'Enumeration') return 'Enum ' + short(t.Enumeration);
    return k || '?';
  };
  const out = [];
  for (const e of [...(dm.Entities || [])].sort((a, b) => a.Name.localeCompare(b.Name))) {
    const gen = e.Generalization?.Generalization ? ` extends ${e.Generalization.Generalization}` : '';
    const persist = e.Generalization?.Persistable === false || e.MaybeGeneralization?.Persistable === false ? ' (non-persistent)' : '';
    out.push(`entity ${e.Name}${gen}${persist}`);
    for (const a of e.Attributes || []) {
      const dv = a.Value?.DefaultValue ? ` = ${a.Value.DefaultValue}` : a.Value?.Microflow ? ` calculated by ${short(a.Value.Microflow)}` : '';
      out.push(`  ${a.Name}: ${attrType(a)}${dv}`);
    }
    for (const r of e.AccessRules || []) {
      const rights = [r.AllowCreate && 'create', r.AllowDelete && 'delete', `default ${r.DefaultMemberAccessRights}`].filter(Boolean).join(', ');
      out.push(`  access ${(r.AllowedModuleRoles || []).map(short).join(', ')}: ${rights}${r.XPathConstraint ? ` where ${one(r.XPathConstraint, 120)}` : ''}`);
    }
    if (e.Documentation) out.push(`  -- ${one(e.Documentation, 160)}`);
  }
  for (const a of [...(dm.Associations || []), ...(dm.CrossAssociations || [])].sort((x, y) => x.Name.localeCompare(y.Name))) {
    out.push(`association ${a.Name}: ${ents.get(a.ParentPointer) || short(a.Parent) || '?'} → ${ents.get(a.ChildPointer) || a.Child || '?'} (${a.Type || 'Reference'}${a.Owner === 'Both' ? ', both' : ''})`);
  }
  return out.join('\n');
}

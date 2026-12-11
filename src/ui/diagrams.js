// Read-only renderers for decoded .mxunit documents.
// Each render* returns a DOM element and calls onSelect(obj) when an element is clicked.

const SVGNS = 'http://www.w3.org/2000/svg';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const pt = (s, d = [0, 0]) => (typeof s === 'string' && s.includes(';') ? s.split(';').map(Number) : d);
const short = (qn) => String(qn || '').split('.').pop();
const humanize = (t) => short(String(t).split('$').pop()).replace(/Action$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');

export function textOf(t) {
  // Texts$Text → first translation
  if (!t || typeof t !== 'object') return '';
  if (t.$Type === 'Texts$Text') return t.Items?.[0]?.Text ?? '';
  if (t.Template) return textOf(t.Template);
  if (t.Caption) return textOf(t.Caption);
  return '';
}

function wrap(text, max) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > max && cur) { lines.push(cur); cur = w; }
    else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 4).map((l, i, a) => (i === 3 && a.length === 4 && words.join(' ').length > lines.join(' ').length ? l + '…' : l));
}

function textLines(lines, cx, cy, lh = 13, attrs = '') {
  const y0 = cy - ((lines.length - 1) * lh) / 2 + 4;
  return lines.map((l, i) => `<text x="${cx}" y="${y0 + i * lh}" text-anchor="middle" ${attrs}>${esc(l)}</text>`).join('');
}

// ---------------------------------------------------------------- microflows / nanoflows

const clip = (t, n) => (t.length > n ? t.slice(0, Math.max(1, n - 1)) + '…' : t);

// Caption as up to three short lines: what it does, what it targets, what it produces.
function actionLines(o, max) {
  if (o.AutoGenerateCaption === false && o.Caption) return wrap(o.Caption, max).map((l) => clip(l, max));
  const a = o.Action || {};
  const target =
    a.MicroflowCall?.Microflow || a.NanoflowCall?.Nanoflow || a.FormSettings?.Form || a.JavaAction ||
    a.JavaScriptAction || a.RetrieveSource?.Entity || a.Entity || a.ImportMapping || '';
  const v =
    a.OutputVariableName || a.VariableName || a.ResultVariableName || a.ChangeVariableName ||
    a.CommitVariableName || a.DeleteVariableName || a.RefreshVariableName || '';
  return [humanize(a.$Type || 'Activity'), short(target), v ? '$' + v : ''].filter(Boolean).map((l) => clip(l, max));
}

const ACT_COLOR = {
  'Microflows$MicroflowCallAction': '#dbeafe', 'Microflows$NanoflowCallAction': '#dbeafe',
  'Microflows$JavaActionCallAction': '#ede9fe', 'Microflows$JavaScriptActionCallAction': '#ede9fe',
  'Microflows$ShowFormAction': '#dcfce7', 'Microflows$CloseFormAction': '#dcfce7', 'Microflows$ShowMessageAction': '#dcfce7',
  'Microflows$RetrieveAction': '#fef3c7', 'Microflows$AggregateAction': '#fef3c7', 'Microflows$ListOperationsAction': '#fef3c7',
  'Microflows$RestCallAction': '#fce7f3',
};

// "Name (Type)" under an activity, as Studio Pro shows its output: one line when it fits the
// width, else the name and the type on two.
function outputLabel(name, type, cx, top, width) {
  const t = type ? `(${type})` : '';
  const one = `${name} ${t}`.trim();
  const fits = one.length * 5.6 <= width;
  const lines = fits ? [[name, t]] : [[name, ''], ['', clip(t, Math.floor(width / 5.4))]];
  return lines.map(([a, b], i) => `<text class="out halo" x="${cx}" y="${top + 13 + i * 12}" text-anchor="middle" style="font-size:10px"><tspan style="font-weight:600;fill:#1f2937">${esc(a)}</tspan>${a && b ? ' ' : ''}<tspan style="fill:#667085">${esc(b)}</tspan></text>`).join('');
}

export function renderMicroflow(doc, outputs = new Map()) {
  const nodes = new Map(); // $ID → {o, x, y, w, h}
  const flows = [...(doc.Flows || [])];
  const loops = [];
  function collect(coll, ox, oy) {
    for (const o of coll?.Objects || []) {
      const [cx, cy] = pt(o.RelativeMiddlePoint);
      const [w, h] = pt(o.Size, [30, 30]);
      const n = { o, x: ox + cx - w / 2, y: oy + cy - h / 2, w, h };
      nodes.set(o.$ID, n);
      if (o.$Type === 'Microflows$LoopedActivity') { loops.push(n); collect(o.ObjectCollection, n.x, n.y); }
    }
    flows.push(...(coll?.Flows || []));
  }
  collect(doc.ObjectCollection, 0, 0);
  if (!nodes.size) return { markup: '', w: 600, h: 300, objects: new Map(), offset: [0, 0], empty: 'This flow has no objects.' };

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes.values()) {
    minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.w); maxY = Math.max(maxY, n.y + n.h);
  }
  const pad = 60, dx = pad - minX, dy = pad - minY;
  const W = maxX - minX + pad * 2, H = maxY - minY + pad * 2 + 20;
  const anchor = (n, idx, other) => {
    const x = n.x + dx, y = n.y + dy;
    switch (idx) {
      case 0: return [x + n.w / 2, y];
      case 1: return [x + n.w, y + n.h / 2];
      case 2: return [x + n.w / 2, y + n.h];
      case 3: return [x, y + n.h / 2];
      default: { // nearest side to the other node's centre
        const [ox, oy] = [other.x + dx + other.w / 2, other.y + dy + other.h / 2];
        const c = [x + n.w / 2, y + n.h / 2];
        return Math.abs(ox - c[0]) > Math.abs(oy - c[1]) ? [ox > c[0] ? x + n.w : x, c[1]] : [c[0], oy > c[1] ? y + n.h : y];
      }
    }
  };

  const objects = new Map();
  let out = '';
  // loops first (background)
  for (const n of loops) {
    objects.set(n.o.$ID, n.o);
    const src = n.o.LoopSource || {};
    const cap = src.ListVariableName ? `for each $${src.VariableName} in $${src.ListVariableName}` : `while ${src.Expression ?? ''}`;
    const lp = { new: 'fill="#ecfdf3" stroke="#16a34a" stroke-width="1.6"', edit: 'fill="#fffbeb" stroke="#d97706" stroke-width="2.2"', drop: 'fill="#fef2f2" stroke="#d92d20" stroke-width="1.6"' }[n.o.__pending] || 'fill="#f8fafc" stroke="#94a3b8"';
    out += `<g class="el${n.o.__pending === 'drop' ? ' dropped' : ''}" data-id="${n.o.$ID}" ${String(n.o.$ID).startsWith('new-') ? 'data-pending="1"' : 'data-drag="node"'}><rect class="shape" x="${n.x + dx}" y="${n.y + dy}" width="${n.w}" height="${n.h}" rx="6" ${lp} stroke-dasharray="5 3"/>
      <text x="${n.x + dx + 8}" y="${n.y + dy + 14}">${esc(cap)}</text></g>`;
  }
  // flows
  for (const f of flows) {
    const a = nodes.get(f.OriginPointer), b = nodes.get(f.DestinationPointer);
    if (!a || !b) continue;
    objects.set(f.$ID, f);
    const p0 = anchor(a, f.OriginConnectionIndex, b), p3 = anchor(b, f.DestinationConnectionIndex, a);
    const ann = f.$Type === 'Microflows$AnnotationFlow';
    let d;
    if (f.Line?.$Type === 'Microflows$BezierCurve') {
      const [ax, ay] = pt(f.Line.OriginControlVector), [bx, by] = pt(f.Line.DestinationControlVector);
      d = `M${p0} C${p0[0] + ax},${p0[1] + ay} ${p3[0] + bx},${p3[1] + by} ${p3}`;
    } else d = `M${p0} L${p3}`;
    const err = f.IsErrorHandler;
    const stroke = ann ? '#a3acb9' : err ? '#d92d20' : '#5b6675';
    out += `<g class="el" data-id="${f.$ID}" data-kind="flow"><path d="${d}" fill="none" stroke="transparent" stroke-width="10"/>
      <path class="shape" d="${d}" fill="none" stroke="${stroke}" stroke-width="1.4" ${ann || err ? 'stroke-dasharray="4 3"' : ''} ${ann ? '' : `marker-end="url(#${err ? 'arrErr' : 'arr'})"`}/>`;
    const cv = (f.CaseValues || []).map((c) => c.Value ?? (c.$Type === 'Microflows$InheritanceCase' ? short(c.Value) : '')).filter((v) => v !== '' && v != null);
    if (cv.length) {
      const horiz = Math.abs(p3[0] - p0[0]) >= Math.abs(p3[1] - p0[1]);
      const lx = p0[0] + (horiz ? 10 : 6), ly = p0[1] + (horiz ? -5 : 16);
      out += `<text x="${lx}" y="${ly}" class="halo" style="font-size:10px;fill:#475467">${esc(cv.join(', '))}</text>`;
    }
    if (err) out += `<text x="${(p0[0] + p3[0]) / 2}" y="${(p0[1] + p3[1]) / 2 - 4}" style="font-size:10px;fill:#d92d20">error</text>`;
    out += '</g>';
  }
  // objects
  for (const n of nodes.values()) {
    const o = n.o, x = n.x + dx, y = n.y + dy, cx = x + n.w / 2, cy = y + n.h / 2;
    if (o.$Type === 'Microflows$LoopedActivity') continue;
    objects.set(o.$ID, o);
    let s = '';
    switch (o.$Type) {
      case 'Microflows$StartEvent':
        s = `<circle class="shape" cx="${cx}" cy="${cy}" r="${n.w / 2}" fill="#22c55e" stroke="#15803d"/>`; break;
      case 'Microflows$EndEvent':
        s = `<circle class="shape" cx="${cx}" cy="${cy}" r="${n.w / 2}" fill="#ef4444" stroke="#b91c1c" stroke-width="2"/>`;
        if (o.ReturnValue) s += `<text x="${cx}" y="${y + n.h + 13}" text-anchor="middle" style="font-size:10px;fill:#475467">${esc(o.ReturnValue.slice(0, 40))}</text>`;
        break;
      case 'Microflows$ErrorEvent':
        s = `<circle class="shape" cx="${cx}" cy="${cy}" r="${n.w / 2}" fill="#fee2e2" stroke="#b91c1c" stroke-width="2"/><text x="${cx}" y="${cy + 4}" text-anchor="middle">!</text>`; break;
      case 'Microflows$BreakEvent': case 'Microflows$ContinueEvent':
        s = `<circle class="shape" cx="${cx}" cy="${cy}" r="${n.w / 2}" fill="#e0e7ff" stroke="#4338ca"/><text x="${cx}" y="${y + n.h + 12}" text-anchor="middle" style="font-size:10px">${o.$Type.includes('Break') ? 'break' : 'continue'}</text>`; break;
      case 'Microflows$ExclusiveSplit': case 'Microflows$InheritanceSplit': {
        const sp = { new: 'fill="#ecfdf3" stroke="#16a34a" stroke-width="1.6" stroke-dasharray="5 3"', edit: 'fill="#fff7ed" stroke="#d97706" stroke-width="2.4"', drop: 'fill="#fef2f2" stroke="#d92d20" stroke-width="1.6" stroke-dasharray="3 3"' }[o.__pending] || 'fill="#fff7ed" stroke="#ea8a00" stroke-width="1.4"';
        s = `<polygon class="shape" points="${cx},${y} ${x + n.w},${cy} ${cx},${y + n.h} ${x},${cy}" ${sp}/>`;
        const cap = o.Caption || o.SplitCondition?.Expression || o.SplitVariableName || '';
        s += textLines(wrap(cap, 26).map((l) => clip(l, 30)), cx, y + n.h + 12, 12, 'class="halo" style="font-size:10px"');
        break;
      }
      case 'Microflows$ExclusiveMerge':
        s = `<polygon class="shape" points="${cx},${y} ${x + n.w},${cy} ${cx},${y + n.h} ${x},${cy}" fill="#fff" stroke="#ea8a00"/>`; break;
      case 'Microflows$MicroflowParameter':
        s = `<polygon class="shape" points="${x},${y} ${x + n.w * 0.7},${y} ${x + n.w},${cy} ${x + n.w * 0.7},${y + n.h} ${x},${y + n.h}" fill="#fef9c3" stroke="#ca8a04"/>`;
        s += outputLabel(o.Name, dataTypeName(o.VariableType), cx, y + n.h, Math.max(n.w, 120)); break;
      case 'Microflows$Annotation':
        s = `<rect class="shape" x="${x}" y="${y}" width="${n.w}" height="${n.h}" fill="#fffbe6" stroke="#d6c26b"/>`;
        s += textLines(wrap(o.Caption, Math.max(10, n.w / 6.2)), cx, cy, 13); break;
      case 'Microflows$ActionActivity': {
        const fill = o.Disabled ? '#f1f5f9' : o.__pending === 'new' ? '#ecfdf3' : ACT_COLOR[o.Action?.$Type] || '#eef4ff';
        const pend = { new: 'stroke="#16a34a" stroke-width="1.6" stroke-dasharray="5 3"', edit: 'stroke="#d97706" stroke-width="2.2"', drop: 'stroke="#d92d20" stroke-width="1.6" stroke-dasharray="3 3"' }[o.__pending];
        s = `<rect class="shape" x="${x}" y="${y}" width="${n.w}" height="${n.h}" rx="6" fill="${fill}" ${pend || 'stroke="#4a78c2" stroke-width="1.2"'}/>`;
        if (o.__pending === 'drop') s += `<line x1="${x + 6}" y1="${y + 6}" x2="${x + n.w - 6}" y2="${y + n.h - 6}" stroke="#d92d20" stroke-width="1.4"/>`;
        s += textLines(actionLines(o, Math.floor((n.w - 10) / 6.2)), cx, cy, 12, 'style="font-size:10.5px"');
        const outv = outputs.get(o.$ID);
        if (outv) s += outputLabel(outv.name, outv.type, cx, y + n.h, n.w + 40);
        break;
      }
      default:
        s = `<rect class="shape" x="${x}" y="${y}" width="${n.w}" height="${n.h}" fill="#fff" stroke="#999"/>` + textLines([humanize(o.$Type)], cx, cy);
    }
    const pendingNew = String(o.$ID).startsWith('new-');
    out += `<g class="el${o.__pending === 'drop' ? ' dropped' : ''}" data-id="${o.$ID}" ${pendingNew ? 'data-pending="1"' : 'data-drag="node"'}>${s}</g>`;
  }
  return { markup: out, w: W, h: H, objects, offset: [dx, dy] };
}

// ---------------------------------------------------------------- domain model

export function attrType(a) {
  if (a.__type != null) return a.__type; // a diff view's 'old → new'
  const t = a.NewType || a.Type || {}; // the BSON key is NewType
  const k = short(String(t.$Type || '').split('$').pop()).replace(/AttributeType$/, '');
  if (k === 'String') return t.Length ? `String(${t.Length})` : 'String(unlimited)';
  if (k === 'Enumeration') return 'Enum ' + short(t.Enumeration);
  return k || '?';
}

// The kind of entity, coloured as Studio Pro's Beta domain model editor does: a pastel header and
// a strong bar down the left edge. Non-persistent is a deeper orange than Studio Pro's, to stay
// apart from the amber of "changed".
export const ENTITY_KINDS = {
  persistent: { head: '#cfe6fc', bar: '#3d97f3', label: 'Persistent' },
  npe: { head: '#ffdcc2', bar: '#e8590c', label: 'Non-persistent' },
  external: { head: '#ded4fb', bar: '#8b6ee8', label: 'External' },
  view: { head: '#c9f2c5', bar: '#3cbf3a', label: 'View' },
};
export function entityKind(e) {
  const src = String(e.Source?.$Type || '');
  if (/ViewEntitySource/.test(src)) return 'view';
  if (/Remote|OData|Rest/.test(src)) return 'external';
  const g = e.MaybeGeneralization || e.Generalization;
  return g?.Persistable === false ? 'npe' : 'persistent';
}

// the small type glyph Studio Pro shows before an attribute's name
function typeGlyph(t) {
  const k = String(t).split(' → ').pop();
  if (/^AutoNumber/.test(k)) return '1..';
  if (/^(Integer|Long)/.test(k)) return '123';
  if (/^(Decimal|Float|Currency)/.test(k)) return '1.2';
  if (/^String/.test(k)) return 'Abc';
  if (/^DateTime/.test(k)) return '◷';
  if (/^Boolean/.test(k)) return '◐';
  if (/^Enum/.test(k)) return '☰';
  if (/^HashString/.test(k)) return '#';
  if (/^Binary/.test(k)) return '▤';
  return '·';
}

export function renderDomainModel(doc) {
  const ents = doc.Entities || [];
  if (!ents.length) return { markup: '', w: 1200, h: 800, objects: new Map(), offset: [60, 60], empty: 'This module has no entities yet. Use + Entity to add one.' };
  const boxes = new Map();
  const objects = new Map();
  const HDR = 24, ROW = 17, BAR = 4;
  for (const e of ents) {
    const [x, y] = pt(e.Location);
    const gen = e.MaybeGeneralization?.$Type === 'DomainModels$Generalization' ? e.MaybeGeneralization.Generalization : null;
    const rules = new Set((e.ValidationRules || []).map((r) => String(r.Attribute || '').split('.').pop()));
    const attrs = (e.Attributes || []).map((a) => ({ name: a.Name, type: attrType(a), rule: rules.has(a.Name), calc: /Microflow|Calculated/.test(String(a.Value?.$Type || '')) }));
    const longest = Math.max(e.Name.length * 7.4 + 34, ...attrs.map((a) => a.name.length * 6.5 + a.type.length * 5.6 + 58), gen ? gen.length * 6.4 + 16 : 0);
    const w = Math.max(160, Math.ceil(longest + 12));
    const h = HDR + Math.max(1, attrs.length) * ROW + 8;
    boxes.set(e.$ID, { e, x, y, w, h, gen, attrs });
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of boxes.values()) { minX = Math.min(minX, b.x); minY = Math.min(minY, b.y - (b.gen ? 20 : 0)); maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h); }
  const pad = 60, dx = pad - minX, dy = pad - minY;
  const W = maxX - minX + pad * 2 + 160, H = maxY - minY + pad * 2 + 40;
  const conn = (b, c) => { const [px, py] = pt(c, [50, 50]); return [b.x + dx + (b.w * px) / 100, b.y + dy + (b.h * py) / 100]; };

  let out = '';
  // a multiplicity marker: a small circle with 1 or *, a little way along the line from its end
  const mult = (p, q, t) => {
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, d = Math.min(22, len / 4);
    const cx = p[0] + ((q[0] - p[0]) * d) / len, cy = p[1] + ((q[1] - p[1]) * d) / len;
    return `<circle cx="${cx}" cy="${cy}" r="6" fill="#fff" stroke="#4b5563"/><text x="${cx}" y="${cy + (t === '*' ? 5 : 3.5)}" text-anchor="middle" style="font-size:${t === '*' ? 12 : 9}px;fill:#374151">${t}</text>`;
  };
  for (const a of doc.Associations || []) {
    const p = boxes.get(a.ParentPointer), c = boxes.get(a.ChildPointer);
    if (!p || !c) continue;
    objects.set(a.$ID, a);
    const p0 = conn(p, a.ParentConnection), p1 = conn(c, a.ChildConnection);
    const set = a.Type === 'ReferenceSet', both = a.Owner === 'Both';
    const mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2;
    const lw = a.Name.length * 5.6 + 10;
    // the owner (parent) end has a dot; the other end an arrow, unless both own it
    out += `<g class="el" data-id="${a.$ID}" data-kind="assoc"><path d="M${p0} L${p1}" stroke="transparent" stroke-width="10"/>
      <path class="shape" d="M${p0} L${p1}" stroke="#4b5563" stroke-width="1.1" fill="none" ${both ? '' : 'marker-end="url(#arr)"'}/>
      <circle cx="${p0[0]}" cy="${p0[1]}" r="2.6" fill="#4b5563"/>${both ? `<circle cx="${p1[0]}" cy="${p1[1]}" r="2.6" fill="#4b5563"/>` : ''}
      ${mult(p0, p1, set || !both ? '*' : '1')}${mult(p1, p0, set ? '*' : '1')}
      <rect x="${mx - lw / 2}" y="${my - 8}" width="${lw}" height="16" rx="1" fill="#fff" stroke="#6b7280"/>
      <text x="${mx}" y="${my + 3.5}" text-anchor="middle" style="font-size:10px;fill:#1f2937">${esc(a.Name)}</text></g>`;
  }
  const crossByParent = new Map();
  for (const a of doc.CrossAssociations || []) {
    objects.set(a.$ID, a);
    if (!crossByParent.has(a.ParentPointer)) crossByParent.set(a.ParentPointer, []);
    crossByParent.get(a.ParentPointer).push(a);
  }
  for (const b of boxes.values()) {
    const e = b.e, x = b.x + dx, y = b.y + dy;
    objects.set(e.$ID, e);
    const kind = entityKind(e), k = ENTITY_KINDS[kind];
    let s = '';
    if (b.gen) {
      const tw = b.gen.length * 6.1 + 12;
      s += `<rect x="${x}" y="${y - 19}" width="${tw}" height="15" fill="#1d6fe0"/><text x="${x + 6}" y="${y - 8}" style="font-size:10px;fill:#fff">${esc(b.gen)}</text>
        <path d="M${x + tw + 4},${y - 11.5} h10 v6" fill="none" stroke="#9aa4b2"/>`;
    }
    s += `<rect x="${x + 1}" y="${y + 1.5}" width="${b.w}" height="${b.h}" fill="#101828" opacity=".07"/>
      <rect class="shape" x="${x}" y="${y}" width="${b.w}" height="${b.h}" fill="#fff" stroke="#c3ccd8" stroke-width="1"/>
      <rect x="${x}" y="${y}" width="${b.w}" height="${HDR}" fill="${k.head}"/>
      <rect x="${x}" y="${y}" width="${BAR}" height="${b.h}" fill="${k.bar}"/>
      <rect x="${x + 11}" y="${y + 7}" width="10" height="10" rx="1" fill="none" stroke="${k.bar}" stroke-width="1.2"/><path d="M${x + 13.5},${y + 10} h5 M${x + 13.5},${y + 12} h5 M${x + 13.5},${y + 14} h5" stroke="${k.bar}" stroke-width=".9"/>
      <text x="${x + 27}" y="${y + 16.5}" style="font-size:12px;fill:#1f2937">${esc(e.Name)}</text>`;
    const ry = y + HDR + 4;
    b.attrs.forEach((a, i) => {
      const cy = ry + i * ROW + 12.5;
      s += `<text x="${x + 11}" y="${cy}" style="font-size:9px;fill:#4b5563;font-family:var(--mono, monospace)">${typeGlyph(a.type)}</text>
        <text data-attr="${esc(a.name)}" x="${x + 32}" y="${cy}" style="font-size:11.5px;fill:#1f2937">${esc(a.name)}</text>
        <text data-attr="${esc(a.name)}" x="${x + b.w - (a.rule || a.calc ? 22 : 8)}" y="${cy}" text-anchor="end" style="font-size:10px;fill:#8a94a6">${esc(a.type)}</text>`;
      if (a.rule) s += `<path d="M${x + b.w - 16},${cy - 4} l3,3 l6,-7" fill="none" stroke="#16a34a" stroke-width="1.5"/>`;
      else if (a.calc) s += `<circle cx="${x + b.w - 12}" cy="${cy - 3.5}" r="3" fill="none" stroke="#1d6fe0" stroke-width="2"/>`;
    });
    if (!b.attrs.length) s += `<text x="${x + 11}" y="${ry + 12.5}" style="font-size:11px;fill:#98a2b3">no attributes</text>`;
    const cross = crossByParent.get(e.$ID) || [];
    cross.forEach((a, i) => {
      const cy = y + b.h + 16 + i * 14;
      s += `<text x="${x + 4}" y="${cy}" style="font-size:10px;fill:#6d3fd1">→ ${esc(a.Child)} (${esc(a.Name)})</text>`;
    });
    out += `<g class="el" data-id="${e.$ID}" data-drag="entity" data-box="${x},${y},${b.w}">${s}</g>`;
  }
  return { markup: out, w: W, h: H, objects, offset: [dx, dy] };
}

// ---------------------------------------------------------------- pages / snippets / layouts (structure mode)

const STRUCTURAL = new Set(['Forms$LayoutGridRow', 'Forms$LayoutGridColumn', 'Forms$FormCallArgument']);
const SKIP_KEYS = new Set(['Appearance', 'Type', 'ConditionalVisibilitySettings', 'ConditionalEditabilitySettings']);

const isWidget = (o) => o && typeof o === 'object' && typeof o.$Type === 'string' &&
  ((/^(Forms|CustomWidgets|Pages|Pending)\$/.test(o.$Type) && typeof o.Name === 'string' && o.$Type !== 'Forms$LayoutCall' && !/(Parameter|LocalVariable|Variable)$/.test(o.$Type)) || STRUCTURAL.has(o.$Type));

export function childWidgets(o) {
  const out = [];
  const visit = (v, key) => {
    if (SKIP_KEYS.has(key)) return;
    if (Array.isArray(v)) v.forEach((x) => visit(x));
    else if (v && typeof v === 'object') {
      if (isWidget(v)) out.push(v);
      else for (const [k, x] of Object.entries(v)) visit(x, k);
    }
  };
  // a data view's footer shows below its body, as in Studio Pro
  const keys = Object.keys(o).filter((k) => k !== '$ID' && k !== '$Type').sort((a, b) => (a === 'FooterWidgets') - (b === 'FooterWidgets'));
  for (const k of keys) visit(o[k], k);
  return out;
}

export function widgetText(o) {
  if (o.__text != null) return o.__text;
  for (const k of ['Caption', 'Content', 'Label', 'ButtonCaption', 'LabelTemplate']) {
    const t = textOf(o[k]);
    if (t) return t;
  }
  if (o.$Type === 'Forms$FormCallArgument') return short(o.Parameter);
  if (o.Weight != null && o.$Type === 'Forms$LayoutGridColumn') return o.Weight > 0 ? `col ${o.Weight}` : 'col auto';
  return '';
}

export function widgetKind(o) {
  if (o.__kind) return o.__kind;
  if (o.$Type === 'CustomWidgets$CustomWidget') return short(o.Type?.WidgetId || 'Pluggable widget');
  return humanize(o.$Type);
}

// Containers that take INSERT INTO / MOVE INTO (ALTER PAGE: container, data view, group box, tab page).
const INTO_TYPES = /^(Forms\$(DivContainer|DataView|GroupBox|TabPage)|Pending\$(container|dataview|groupbox|tabpage))$/i;
export const takesChildren = (o) => INTO_TYPES.test(o?.$Type || '');

// Structure view. Named widgets carry data-name and are draggable when `editable`; pending edits
// show as p-new / p-edit / p-drop.
export function renderPage(doc, onSelect, { editable = false } = {}) {
  const objects = new Map();
  const box = document.createElement('div');
  box.className = 'structure' + (editable ? ' editable' : '');
  const title = doc.__title ?? textOf(doc.Title);
  const build = (o) => {
    objects.set(o.$ID, o);
    const d = document.createElement('div');
    d.className = 'w' + (o.$Type === 'Forms$LayoutGridRow' ? ' row' : '') + (o.__pending ? ' p-' + o.__pending : '');
    d.dataset.id = o.$ID;
    if (o.Name && !STRUCTURAL.has(o.$Type)) {
      d.dataset.name = o.Name;
      if (takesChildren(o)) d.dataset.into = '1';
      if (editable && o.__pending !== 'drop' && !o.__pending?.startsWith?.('new')) d.draggable = true;
    }
    const txt = widgetText(o);
    d.innerHTML = `<div class="wh"><b>${esc(widgetKind(o))}</b><span>${esc(o.Name || '')}</span>${o.Appearance?.Class ? `<span>.${esc(o.Appearance.Class.split(' ').join(' .'))}</span>` : ''}</div>${txt ? `<div class="wt">${esc(txt.slice(0, 160))}</div>` : ''}`;
    const kids = childWidgets(o);
    if (kids.length) {
      const k = document.createElement('div');
      k.className = 'kids';
      kids.forEach((c) => k.appendChild(build(c)));
      d.appendChild(k);
    }
    return d;
  };
  const head = document.createElement('div');
  head.className = 'muted phead';
  head.style.marginBottom = '8px';
  head.textContent = [(doc.FormCall || doc.LayoutCall)?.Form ? `Layout: ${(doc.FormCall || doc.LayoutCall).Form}` : '', title ? `Title: ${title}` : ''].filter(Boolean).join('  ·  ');
  if (doc.__title != null) head.classList.add('p-edit');
  box.appendChild(head);
  const roots = childWidgets(doc);
  if (!roots.length) box.appendChild(emptyNote('No widgets found.'));
  roots.forEach((r) => box.appendChild(build(r)));
  box.addEventListener('click', (e) => {
    const w = e.target.closest('[data-id]');
    box.querySelectorAll('.sel').forEach((n) => n.classList.remove('sel'));
    if (!w) { if (editable) onSelect(null); return; }
    e.stopPropagation();
    w.classList.add('sel');
    onSelect(objects.get(w.dataset.id));
  });
  box.objects = objects;
  return box;
}

function emptyNote(msg) {
  const d = document.createElement('div');
  d.className = 'empty';
  d.textContent = msg;
  return d;
}

// ---------------------------------------------------------------- activity outputs

// The type of a DataTypes$… value as Studio Pro prints it.
export function dataTypeName(t) {
  const k = String(t?.$Type || '').split('$').pop();
  return ({ BooleanType: 'Boolean', IntegerType: 'Integer/Long', LongType: 'Integer/Long', DecimalType: 'Decimal', FloatType: 'Decimal', StringType: 'String', DateTimeType: 'Date and time', BinaryType: 'Binary' })[k]
    ?? (k === 'ObjectType' ? t.Entity : k === 'ListType' ? `List of ${t.Entity}` : k === 'EnumerationType' ? t.Enumeration : '');
}

const listEntity = (t) => (t && t.startsWith('List of ') ? t.slice(8) : null);

// What each action activity outputs: $ID → { name, type }. Types come from the action itself,
// from the project (`types`: flow return types, attribute types, associations) and from the
// variables earlier activities produced; a type that cannot be worked out is left empty.
export function activityOutputs(doc, types = {}) {
  const acts = [], vars = {};
  const visit = (coll) => {
    for (const o of coll?.Objects || []) {
      if (o.$Type === 'Microflows$MicroflowParameterObject' || o.$Type === 'Microflows$MicroflowParameter') vars[o.Name] = dataTypeName(o.VariableType);
      if (o.$Type === 'Microflows$ActionActivity' && (o.Action || o.__pending === 'new')) acts.push(o);
      if (o.$Type === 'Microflows$LoopedActivity') { loops.push(o); visit(o.ObjectCollection); }
    }
  };
  const loops = [];
  visit(doc.ObjectCollection);
  const flows = types.flows || {}, attrs = types.attrs || {}, assocs = types.assocs || {};
  const out = new Map();
  // a call's output, unless the called flow is known to return nothing (Studio Pro shows none)
  const call = (name, target) => (!name ? null : target in flows && !flows[target] ? null : [name, flows[target] || '']);
  const outOf = (a) => {
    const t = a.$Type.split('$').pop();
    switch (t) {
      case 'RetrieveAction': {
        const src = a.RetrieveSource || {};
        if (src.$Type === 'Microflows$DatabaseRetrieveSource') return [a.ResultVariableName, src.Range?.SingleObject ? src.Entity : `List of ${src.Entity}`];
        const as = assocs[src.AssociationId], from = vars[src.StartVariableName];
        if (!as || !from) return [a.ResultVariableName, ''];
        const fromParent = from === as.parent || (types.gens && isA(from, as.parent, types.gens));
        if (fromParent) return [a.ResultVariableName, as.type === 'ReferenceSet' ? `List of ${as.child}` : as.child];
        return [a.ResultVariableName, `List of ${as.parent}`];
      }
      case 'CreateVariableAction': return [a.VariableName, dataTypeName(a.VariableType)];
      case 'CreateChangeAction': return [a.VariableName, a.Entity];
      case 'CreateListAction': return [a.VariableName, `List of ${a.Entity}`];
      case 'MicroflowCallAction': return a.UseReturnVariable ? call(a.ResultVariableName, a.MicroflowCall?.Microflow) : null;
      case 'JavaActionCallAction': return a.UseReturnVariable ? call(a.ResultVariableName, a.JavaAction) : null;
      case 'JavaScriptActionCallAction': return a.UseReturnVariable ? call(a.OutputVariableName, a.JavaScriptAction) : null;
      case 'NanoflowCallAction': return a.UseReturnVariable ? call(a.OutputVariableName, a.NanoflowCall?.Nanoflow) : null;
      case 'ListOperationsAction': {
        const op = a.NewOperation || {}, k = String(op.$Type).split('$').pop(), list = vars[op.ListName] || '';
        if (k === 'Contains' || k === 'Equals') return [a.ResultVariableName, 'Boolean'];
        if (k === 'Find' || k === 'FindByExpression' || k === 'Head') return [a.ResultVariableName, listEntity(list) || ''];
        return [a.ResultVariableName, list];
      }
      case 'AggregateAction': {
        const f = a.AggregateFunction;
        if (f === 'Count') return [a.VariableName, 'Integer/Long'];
        if (f === 'Average') return [a.VariableName, 'Decimal'];
        if (f === 'Reduce') return [a.VariableName, dataTypeName(a.ReduceReturnDataType)];
        return [a.VariableName, a.UseExpression ? 'Decimal' : attrs[a.Attribute] || ''];
      }
      case 'RestCallAction': case 'ImportXmlAction': case 'CallExternalAction': case 'RestOperationCallAction': {
        const rh = a.ResultHandling;
        return rh?.ResultVariableName ? [rh.ResultVariableName, dataTypeName(rh.VariableType) || (a.ResultHandlingType === 'String' ? 'String' : '')] : null;
      }
      case 'ExportXmlAction': return a.OutputMethod?.OutputVariableName ? [a.OutputMethod.OutputVariableName, 'String'] : null;
      case 'CastAction': return a.VariableName ? [a.VariableName, ''] : null;
      default: return null;
    }
  };
  // several passes: an activity's type can depend on a variable another one produces
  for (let pass = 0; pass < 4; pass++) {
    for (const l of loops) {
      const src = l.LoopSource;
      if (src?.VariableName && vars[src.ListVariableName]) vars[src.VariableName] = listEntity(vars[src.ListVariableName]) || '';
    }
    for (const o of acts) {
      const r = o.Action ? outOf(o.Action) : pendingOut(o.Caption);
      if (!r || !r[0]) continue;
      out.set(o.$ID, { name: r[0], type: r[1] || '' });
      if (r[1]) vars[r[0]] = r[1];
    }
  }
  return out;
}

function isA(entity, ancestor, gens) {
  for (let e = entity, n = 0; e && n < 20; e = gens[e], n++) if (e === ancestor) return true;
  return false;
}

// A typed statement not yet applied: its output variable, from the MDL (the type is known once applied).
function pendingOut(stmt) {
  const m = /^\s*(?:\$(\w+)\s*=|declare\s+\$(\w+)\s+([\w.]+(?:\s+of\s+[\w.]+)?)|retrieve\s+\$(\w+)\s+from\s+([A-Z]\w*\.\w+)?)/i.exec(String(stmt || ''));
  if (!m) return null;
  if (m[2]) return [m[2], m[3]];
  if (m[4]) return [m[4], m[5] ? (/\bfirst\s*;?\s*$/.test(stmt) ? m[5] : `List of ${m[5]}`) : ''];
  const c = /=\s*create\s+([\w.]+)/.exec(stmt);
  return [m[1], c && !/^list$/i.test(c[1]) ? c[1] : ''];
}

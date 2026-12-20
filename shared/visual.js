// Visual diffs for the phone review: microflows and domain models as their real diagrams, pages as a
// phone-sized mock-up. Each view has Before / Changes / After:
//   Changes  the after-state with what was added (green), changed (amber) and removed (red ghosts, drawn
//            where they used to be) marked;
//   Before   the old version, with what is about to go or change marked;
//   After    the new version, with what is new or changed marked.
// Tapping a marked element calls onTap({ title, kind, op, rows:[[label, before, after]…], detail, element }), or
// onTap({ step }) for a flow step (a step as diffSteps gives it: op, before, changedProps).
import { renderMicroflow, renderDomainModel, entityBox, attrType, textOf, entityKind, ENTITY_KINDS } from './diagrams.js';
import { buildSteps, diffSteps, oneLine } from './steps.js';
import { canon } from './canon.js';
import { pageDiff, propChanges } from './pagetree.js';
import { savedDevice, saveDevice, deviceButtons } from './device.js';
import { esc, OP_WORD } from './util.js';
import { panZoom } from './panzoom.js';

const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));
const pt = (s, d = [0, 0]) => (typeof s === 'string' && s.includes(';') ? s.split(';').map(Number) : d);
const OPC = { '+': 'v-add', '~': 'v-chg', '-': 'v-del' };
const PENDING = { '+': 'new', '~': 'edit', '-': 'drop' };
const GONE = 'gone-';

// ---------------------------------------------------------------- shell: mode switch, zoom, legend

// zoomable: true (a diagram: zoom buttons, and pan and pinch), 'gestures' (pan and pinch only)
function shell({ modes, initial = 'changes', draw, counts, zoomable }) {
  const root = document.createElement('div');
  root.className = 'vis';
  root.innerHTML = `<div class="vis-bar"><div class="seg vis-seg" role="tablist"${modes.length < 2 ? ' hidden' : ''}>${['before', 'changes', 'after'].filter((m) => modes.includes(m)).map((m) => `<button role="tab" data-m="${m}">${m[0].toUpperCase() + m.slice(1)}</button>`).join('')}</div>
    ${zoomable === true ? '<span class="vis-zoom"><button data-z="-" aria-label="Zoom out">−</button><button data-z="fit" aria-label="Fit">Fit</button><button data-z="+" aria-label="Zoom in">+</button></span>' : ''}</div>
    <div class="vis-key">${counts}</div><div class="vis-stage"></div>`;
  const stage = root.querySelector('.vis-stage');
  let mode = initial, scale = null, sized = null;
  // a diagram at its size times the scale; anything else (a page's structure) zoomed whole
  const apply = () => {
    if (!sized) { if (stage.firstElementChild) stage.firstElementChild.style.zoom = scale === 1 ? '' : scale; return; }
    const svg = stage.querySelector('svg');
    if (!svg) return;
    svg.setAttribute('width', Math.round(sized.w * scale));
    svg.setAttribute('height', Math.round(sized.h * scale));
  };
  const fitScale = () => (sized ? Math.min(1, (stage.clientWidth - 4) / sized.w) : 1);
  const openScale = () => (sized ? Math.max(fitScale(), Math.min(1, 0.55)) : 1); // readable; pan for the rest
  // drawn before it is on the page, it has no width to fit. On a narrow screen, where every pixel of
  // the width counts, it is fitted once it has one, unless zoomed by then.
  const fitLater = () => {
    const guess = scale;
    const ro = new ResizeObserver(() => { if (!stage.clientWidth) return; ro.disconnect(); if (scale === guess) { scale = openScale(); apply(); } });
    ro.observe(stage);
  };
  const show = (m) => {
    mode = m; stage.dataset.mode = m;
    root.querySelectorAll('.vis-seg button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.m === m)));
    const r = draw(m);
    stage.replaceChildren(r.el);
    sized = r.size || null;
    if (zoomable) {
      if (scale == null) { scale = openScale(); if (sized && !stage.clientWidth && globalThis.matchMedia?.('(max-width: 600px)').matches) fitLater(); }
      apply();
    }
    {
      requestAnimationFrame(() => {
        const first = stage.querySelector('.v-add, .v-chg, .v-del');
        if (first) {
          const s = stage.getBoundingClientRect(), f = first.getBoundingClientRect();
          stage.scrollLeft += f.left - s.left - s.width / 2 + f.width / 2;
          stage.scrollTop += f.top - s.top - s.height / 2 + f.height / 2;
        }
      });
    }
  };
  root.querySelector('.vis-seg').addEventListener('click', (e) => { const b = e.target.closest('[data-m]'); if (b) show(b.dataset.m); });
  root.querySelector('.vis-zoom')?.addEventListener('click', (e) => {
    const z = e.target.closest('[data-z]')?.dataset.z; if (!z) return;
    scale = z === 'fit' ? fitScale() : Math.max(0.2, Math.min(2.5, scale * (z === '+' ? 1.25 : 0.8)));
    apply();
  });
  // drag to pan, pinch to zoom (panzoom.js)
  if (zoomable) {
    stage.classList.add('pz');
    panZoom(stage, { get: () => scale ?? 1, set: (s) => { scale = s; apply(); }, target: () => stage.querySelector('svg') || stage.firstElementChild });
  }
  queueMicrotask(() => show(mode));
  return root;
}

const touch = () => !!globalThis.matchMedia?.('(pointer: coarse)').matches;
const countLine = (c) => {
  const parts = [c['+'] && `<span class="k-add">${c['+']} added</span>`, c['~'] && `<span class="k-chg">${c['~']} changed</span>`, c['-'] && `<span class="k-del">${c['-']} removed</span>`].filter(Boolean);
  return parts.length ? parts.join(' ') + `<span class="faint"> · ${touch() ? 'tap' : 'click'} a marked item for details</span>` : '<span class="faint">Nothing visible changed (positions or layout only).</span>';
};

function svgOf(r, extraClass = '') {
  const el = document.createElement('div');
  el.className = 'vis-canvas ' + extraClass;
  el.innerHTML = r.empty ? `<div class="loading">${esc(r.empty)}</div>` : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r.w} ${r.h}"><defs>
    <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#5b6675"/></marker>
    <marker id="arrErr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#d92d20"/></marker></defs>${r.markup}</svg>`;
  return el;
}

// what a flag on a tapped widget anchors to (`element` above; as the IDE names one): its name, else its id
const widgetElement = (n) => (n.name ? { kind: 'widget', name: n.name } : n.id ? { kind: 'widget', id: n.id, label: n.kind } : null);

function tapper(el, infoOf, onTap) {
  el.addEventListener('click', (e) => {
    const g = e.target.closest('[data-id], [data-vid]');
    if (!g) return;
    const info = infoOf(g.dataset.vid || g.dataset.id, g);
    if (info) onTap(info);
  });
}

// ---------------------------------------------------------------- microflows / nanoflows

function objectsOf(doc) {
  const out = new Map(); // id → { o, loop: loopId|null }
  const walk = (coll, loop) => { for (const o of coll?.Objects || []) { out.set(o.$ID, { o, loop }); if (o.$Type === 'Microflows$LoopedActivity') walk(o.ObjectCollection, o.$ID); } };
  walk(doc?.ObjectCollection, null);
  return out;
}
function flowsOf(doc) {
  const out = [...(doc?.Flows || [])];
  const walk = (coll) => { out.push(...(coll?.Flows || [])); for (const o of coll?.Objects || []) if (o.ObjectCollection) walk(o.ObjectCollection); };
  walk(doc?.ObjectCollection);
  return out;
}
const POSITIONAL = new Set(['RelativeMiddlePoint', 'Size', '$ID', 'ObjectCollection']);
const stripSig = (o) => canon(o, (k) => POSITIONAL.has(k));

export function flowVisual(B, A, onTap) {
  const sb = B ? buildSteps(B) : [], sa = A ? buildSteps(A) : [];
  const ds = diffSteps(sb, sa).filter((s) => !s.label);
  const op = new Map(), opB = new Map(), toA = new Map(), info = new Map();
  for (const s of ds) {
    if (s.op === '+') { op.set(s.id, '+'); info.set(s.id, s); }
    else if (s.op === '-') { opB.set(s.id, '-'); info.set(GONE + s.id, s); info.set('b:' + s.id, s); }
    else { toA.set(s.bid, s.id); if (s.op === '~') { op.set(s.id, '~'); opB.set(s.bid, '~'); info.set(s.id, s); info.set('b:' + s.bid, s); } }
  }
  const oa = objectsOf(A), ob = objectsOf(B);
  // objects the step list does not cover (parameters, annotations, merges): match by id, then by name
  for (const [id, { o }] of oa) {
    if (op.has(id) || [...toA.values()].includes(id)) continue;
    const twin = ob.get(id)?.o || (o.Name ? [...ob.values()].map((x) => x.o).find((x) => x.$Type === o.$Type && x.Name === o.Name) : null);
    if (!twin) { if (o.$Type !== 'Microflows$ExclusiveMerge') op.set(id, '+'); continue; }
    toA.set(twin.$ID, id);
    if (stripSig(twin) !== stripSig(o) && o.$Type !== 'Microflows$LoopedActivity') { op.set(id, '~'); opB.set(twin.$ID, '~'); }
  }
  for (const [id, { o }] of ob) if (!toA.has(id) && !opB.has(id) && o.$Type !== 'Microflows$ExclusiveMerge') opB.set(id, '-');
  for (const [id, x] of op) if (x === '+' && !info.has(id)) info.set(id, { title: oa.get(id)?.o.Name || oa.get(id)?.o.Caption || shortType(oa.get(id)?.o), kind: shortType(oa.get(id)?.o) });
  for (const [id, x] of opB) if (x === '-' && !info.has(GONE + id)) { const o = ob.get(id)?.o; info.set(GONE + id, { title: o?.Name || o?.Caption || shortType(o), kind: shortType(o) }); info.set('b:' + id, info.get(GONE + id)); }

  // flows: an arrow is identified by its ends (mapped into after ids) and its case values
  const fkey = (f, map) => `${map(f.OriginPointer)}>${map(f.DestinationPointer)}|${canon(f.CaseValues || [])}|${!!f.IsErrorHandler}`;
  const mapB = (id) => toA.get(id) ?? (GONE + id);
  const aKeys = new Set(flowsOf(A).map((f) => fkey(f, (x) => x)));
  const bKeys = new Set(flowsOf(B).map((f) => fkey(f, mapB)));
  for (const f of flowsOf(A)) if (B && !bKeys.has(fkey(f, (x) => x))) op.set(f.$ID, '+');
  const goneFlows = flowsOf(B).filter((f) => A && !aKeys.has(fkey(f, mapB)));
  for (const f of goneFlows) opB.set(f.$ID, '-');

  const counts = { '+': 0, '~': 0, '-': 0 };
  for (const s of ds) if (s.op) counts[s.op]++;

  const paint = (box, ops, prefix = '') => {
    for (const [id, x] of ops) box.querySelector(`[data-id="${CSS.escape(prefix + id)}"]`)?.classList.add(OPC[x]);
  };
  const withPending = (doc, ops) => {
    const d = clone(doc);
    const walk = (coll) => { for (const o of coll?.Objects || []) { if (ops.has(o.$ID)) o.__pending = PENDING[ops.get(o.$ID)]; if (o.ObjectCollection) walk(o.ObjectCollection); } };
    walk(d.ObjectCollection);
    return d;
  };

  const merged = () => {
    const d = withPending(A, op);
    const aRects = [];
    for (const { o, loop } of objectsOf(d).values()) if (!loop) { const [cx, cy] = pt(o.RelativeMiddlePoint); const [w, h] = pt(o.Size, [30, 30]); aRects.push([cx - w / 2, cy - h / 2, w, h]); }
    const maxY = Math.max(0, ...aRects.map((r) => r[1] + r[3]));
    const loops = new Map([...objectsOf(d).values()].filter((x) => x.o.$Type === 'Microflows$LoopedActivity').map((x) => [x.o.$ID, x.o]));
    const moved = new Set();
    let laneX = null;
    for (const [id, x] of opB) {
      if (x !== '-' || !ob.has(id)) continue;
      const { o, loop } = ob.get(id);
      const g = clone(o); g.$ID = GONE + id; g.__pending = 'drop';
      if (g.ObjectCollection) g.ObjectCollection = { Objects: [], Flows: [] };
      const host = loop && loops.get(toA.get(loop))?.ObjectCollection;
      if (host) { host.Objects.push(g); continue; }
      const [cx, cy] = pt(g.RelativeMiddlePoint); const [w, h] = pt(g.Size, [30, 30]);
      const hit = aRects.some(([x2, y2, w2, h2]) => cx - w / 2 < x2 + w2 && cx + w / 2 > x2 && cy - h / 2 < y2 + h2 && cy + h / 2 > y2);
      if (hit) { // its old place is taken: a "removed" lane under the flow
        laneX = laneX == null ? Math.min(...aRects.map((r) => r[0])) + w / 2 : laneX + w + 30;
        g.RelativeMiddlePoint = `${laneX};${maxY + 90}`; moved.add(GONE + id);
      }
      d.ObjectCollection.Objects.push(g);
    }
    d.Flows = d.Flows || [];
    for (const f of goneFlows) {
      const g = clone(f); g.$ID = GONE + f.$ID;
      g.OriginPointer = mapB(f.OriginPointer); g.DestinationPointer = mapB(f.DestinationPointer);
      if (moved.has(g.OriginPointer) || moved.has(g.DestinationPointer)) continue;
      g.OriginConnectionIndex = -1; g.DestinationConnectionIndex = -1; delete g.Line;
      d.Flows.push(g);
    }
    const r = renderMicroflow(d);
    const el = svgOf(r);
    paint(el, op);
    paint(el, new Map([...opB].filter(([, x]) => x === '-')), GONE);
    if (moved.size) {
      const lab = document.createElement('div'); lab.className = 'vis-note'; lab.textContent = 'Removed steps whose old place is now taken are shown in a row under the flow.';
      el.prepend(lab);
    }
    return { el, size: r };
  };

  const one = (doc, ops) => { const r = renderMicroflow(withPending(doc, ops)); const el = svgOf(r); paint(el, ops); return { el, size: r }; };
  const root = shell({
    modes: [B && 'before', B && A && 'changes', A && 'after'].filter(Boolean), initial: B && A ? 'changes' : A ? 'after' : 'before', zoomable: true,
    counts: B && A ? countLine(counts) : `<span class="${A ? 'k-add' : 'k-del'}">${A ? 'New flow' : 'Deleted flow'}</span>`,
    draw: (m) => (m === 'changes' ? merged() : m === 'before' ? one(B, opB) : one(A, op)),
  });
  tapper(root, (id, g) => {
    const before = g.closest('.vis-stage')?.dataset.mode === 'before';
    const s = info.get(id) || (before ? info.get('b:' + id) : null) || info.get('b:' + id);
    const o = (oa.get(id) || ob.get(id) || ob.get(id.replace(GONE, '')))?.o;
    const x = op.get(id) || opB.get(id) || opB.get(id.replace(GONE, ''));
    if (!x || g.dataset.kind === 'flow') return null;
    const rows = [];
    if (x === '~') {
      for (const k of s?.changedProps || []) {
        const bv = s.before?.props?.find(([p]) => p === k)?.[1], av = s.props?.find(([p]) => p === k)?.[1];
        if (bv !== av) rows.push([k, bv, av]);
      }
      if (!rows.length && s?.was) rows.push(['', s.was, s.detail || s.title]);
    }
    if (s?.props) return { step: s }; // a step: the same view as in the Steps list
    return { title: oneLine(s?.title || o?.Name || o?.Caption || shortType(o), 90), kind: s?.kind || shortType(o), element: { kind: 'activity', id: o?.$ID }, op: x, detail: x !== '~' ? s?.detail : '', rows };
  }, onTap);
  return { el: root, counts };
}
const shortType = (o) => String(o?.$Type || '').split('$').pop().replace(/([a-z])([A-Z])/g, '$1 $2');

// ---------------------------------------------------------------- domain model

export function domainVisual(B, A, onTap) {
  const eb = new Map((B?.Entities || []).map((e) => [e.Name, e])), ea = new Map((A?.Entities || []).map((e) => [e.Name, e]));
  const entOp = new Map(), attrOps = new Map(), info = new Map(); // entity name → op; entity name → Map(attr → op)
  const counts = { '+': 0, '~': 0, '-': 0 };
  const sigE = (e) => canon(e, (k) => ['Location', 'Attributes', 'ValidationRules', 'Indexes'].includes(k));
  const sigA = (a) => canon(a);
  for (const [n, e] of ea) {
    const b = eb.get(n);
    if (!b) { entOp.set(n, '+'); counts['+']++; info.set(n, { title: n, kind: 'Entity', element: { kind: 'entity', name: n }, op: '+', rows: (e.Attributes || []).map((a) => [a.Name, undefined, attrType(a)]) }); continue; }
    const am = new Map(), rows = [];
    const ba = new Map((b.Attributes || []).map((a) => [a.Name, a]));
    for (const a of e.Attributes || []) {
      const was = ba.get(a.Name);
      if (!was) { am.set(a.Name, '+'); rows.push([a.Name, undefined, attrType(a)]); }
      else if (sigA(was) !== sigA(a)) { am.set(a.Name, '~'); rows.push([a.Name, attrType(was), attrType(a) === attrType(was) ? attrType(a) + ' (other settings)' : attrType(a)]); }
    }
    for (const a of b.Attributes || []) if (!(e.Attributes || []).some((x) => x.Name === a.Name)) { am.set(a.Name, '-'); rows.push([a.Name, attrType(a), undefined]); }
    const own = sigE(b) !== sigE(e);
    if (own) {
      const SKIP = new Set(['Attributes', 'Location', '$ID', 'Size']);
      const keys = [...new Set([...Object.keys(b), ...Object.keys(e)])].filter((k) => !SKIP.has(k) && canon(b[k]) !== canon(e[k]));
      const show = (v) => (v == null ? v : typeof v === 'object' ? oneLine(JSON.stringify(v, (k, x) => (k === '$ID' ? undefined : x)), 80) : String(v));
      const label = (k) => k.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/^./, (c) => c.toUpperCase());
      rows.unshift(...keys.slice(0, 4).map((k) => (typeof (b[k] ?? e[k]) === 'object' ? [label(k), 'as before', 'updated'] : [label(k), show(b[k]), show(e[k])])));
    }
    if (am.size || own) { entOp.set(n, '~'); attrOps.set(n, am); counts['~']++; info.set(n, { title: n, kind: 'Entity', element: { kind: 'entity', name: n }, op: '~', rows }); }
  }
  for (const [n, b] of eb) if (!ea.has(n)) { entOp.set(n, '-'); counts['-']++; info.set(n, { title: n, kind: 'Entity', element: { kind: 'entity', name: n }, op: '-', rows: (b.Attributes || []).map((a) => [a.Name, attrType(a), undefined]) }); }
  const asb = new Map((B?.Associations || []).map((a) => [a.Name, a])), asa = new Map((A?.Associations || []).map((a) => [a.Name, a]));
  const nameOfB = new Map((B?.Entities || []).map((e) => [e.$ID, e.Name])), nameOfA = new Map((A?.Entities || []).map((e) => [e.$ID, e.Name]));
  const assocOp = new Map();
  const ends = (a, names) => `${names.get(a.ParentPointer)}→${names.get(a.ChildPointer)}|${a.Type}|${a.Owner}|${a.DeleteBehavior?.ChildDeleteBehavior || ''}`;
  for (const [n, a] of asa) { const b = asb.get(n); if (!b) { assocOp.set(n, '+'); counts['+']++; } else if (ends(b, nameOfB) !== ends(a, nameOfA)) { assocOp.set(n, '~'); counts['~']++; } }
  for (const n of asb.keys()) if (!asa.has(n)) { assocOp.set(n, '-'); counts['-']++; }

  const paint = (el, doc, { ghosts = false, side }) => {
    for (const e of doc.Entities || []) {
      const g = el.querySelector(`[data-id="${CSS.escape(e.$ID)}"]`);
      const x = entOp.get(e.Name);
      if (!g) continue;
      g.dataset.vid = 'e:' + e.Name;
      const show = x && (side === 'changes' || (side === 'before' ? x !== '+' : x !== '-'));
      if (show) g.classList.add(OPC[x]);
      if (show && g.dataset.box) {
        // a corner badge, so a change reads apart from the entity's own colour
        const [bx, by, bw] = g.dataset.box.split(',').map(Number);
        const c = { '+': '#16a34a', '~': '#d97706', '-': '#d92d20' }[x];
        g.insertAdjacentHTML('beforeend', `<g class="dm-badge"><circle cx="${bx + bw}" cy="${by}" r="9" fill="${c}" stroke="#fff" stroke-width="2"/><text x="${bx + bw}" y="${by + 4}" text-anchor="middle" style="font-size:12px;font-weight:700;fill:#fff">${{ '+': '+', '~': '•', '-': '−' }[x]}</text></g>`);
      }
      const am = attrOps.get(e.Name);
      if (am) for (const t of g.querySelectorAll('text[data-attr]')) {
        const ao = am.get(t.dataset.attr);
        if (ao && (side === 'changes' || (side === 'before' ? ao !== '+' : ao !== '-'))) t.classList.add('t-' + OPC[ao]);
      }
    }
    for (const a of doc.Associations || []) {
      const g = el.querySelector(`[data-id="${CSS.escape(a.$ID)}"]`), x = assocOp.get(a.Name);
      if (g && x && (side === 'changes' || (side === 'before' ? x !== '+' : x !== '-'))) g.classList.add(OPC[x]);
    }
  };
  const merged = () => {
    const d = clone(A);
    const boxes = (d.Entities || []).map((e) => { const [x, y] = pt(e.Location); const { w, h } = entityBox(e); return [x, y, w, h]; });
    const maxY = Math.max(0, ...boxes.map((b) => b[1] + b[3]));
    let laneX = Math.min(0, ...boxes.map((b) => b[0]));
    for (const e of d.Entities || []) {
      const am = attrOps.get(e.Name); if (!am) continue;
      const b = eb.get(e.Name);
      for (const a of e.Attributes || []) if (am.get(a.Name) === '~') { const was = (b.Attributes || []).find((x) => x.Name === a.Name); if (attrType(was) !== attrType(a)) a.__type = `${attrType(was)} → ${attrType(a)}`; }
      for (const a of b.Attributes || []) if (am.get(a.Name) === '-') { const g = clone(a); g.$ID = GONE + a.$ID; g.__type = attrType(a); e.Attributes.push(g); }
    }
    const idByName = new Map((d.Entities || []).map((e) => [e.Name, e.$ID]));
    for (const [n, x] of entOp) {
      if (x !== '-') continue;
      const g = clone(eb.get(n)); g.$ID = GONE + g.$ID;
      const [ex, ey] = pt(g.Location);
      const { w, h } = entityBox(g);
      if (boxes.some(([x2, y2, w2, h2]) => ex < x2 + w2 && ex + w > x2 && ey < y2 + h2 && ey + h > y2)) { g.Location = `${laneX};${maxY + 80}`; laneX += w + 30; }
      boxes.push([...pt(g.Location), w, h]);
      d.Entities.push(g); idByName.set(n, g.$ID);
    }
    for (const [n, x] of assocOp) {
      if (x !== '-') continue;
      const g = clone(asb.get(n)); g.$ID = GONE + g.$ID;
      g.ParentPointer = idByName.get(nameOfB.get(g.ParentPointer)); g.ChildPointer = idByName.get(nameOfB.get(g.ChildPointer));
      if (g.ParentPointer && g.ChildPointer) (d.Associations = d.Associations || []).push(g);
    }
    const r = renderDomainModel(d);
    const el = svgOf(r);
    paint(el, d, { side: 'changes' });
    return { el, size: r };
  };
  const one = (doc, side) => { const r = renderDomainModel(doc); const el = svgOf(r); paint(el, doc, { side }); return { el, size: r }; };
  const kinds = new Set([...(A?.Entities || []), ...(B?.Entities || [])].map(entityKind));
  const legend = Object.entries(ENTITY_KINDS).filter(([k]) => kinds.has(k)).map(([, v]) => `<span class="dm-key"><i style="background:${v.head};box-shadow:inset 3px 0 0 ${v.bar}"></i>${v.label}</span>`).join('');
  const root = shell({
    modes: [B && 'before', B && A && 'changes', A && 'after'].filter(Boolean), initial: B && A ? 'changes' : A ? 'after' : 'before', zoomable: true,
    counts: countLine(counts) + (kinds.size > 1 ? `<div class="dm-legend">${legend}</div>` : ''),
    draw: (m) => (m === 'changes' ? merged() : m === 'before' ? one(B, 'before') : one(A, 'after')),
  });
  tapper(root, (id, g) => {
    const vid = g.closest('[data-vid]')?.dataset.vid;
    if (vid) return info.get(vid.slice(2)) || null;
    const a = [...(A?.Associations || []), ...(B?.Associations || [])].find((x) => x.$ID === id || GONE + x.$ID === id);
    if (a && assocOp.get(a.Name)) return { title: a.Name, kind: 'Association', element: { kind: 'association', name: a.Name }, op: assocOp.get(a.Name), rows: [] };
    return null;
  }, onTap);
  return { el: root, counts };
}

// ---------------------------------------------------------------- pages, snippets, layouts: a phone mock-up

const INPUT = /^Forms\$(TextBox|TextArea|DatePicker|DropDown|CheckBox|RadioButtonGroup|ReferenceSelector|ReferenceSetSelector|InputReferenceSetSelector)$/;
const LIST = /^Forms\$(ListView|DataGrid|TemplateGrid)$/;

function mockText(n) {
  const raw = n.text || '';
  return esc(raw).replace(/\{(\d+)\}/g, '<span class="ph">…</span>');
}

// a layout grid column's width for the device shown: its weight out of 12, auto-fill or auto size
const WEIGHT_KEY = { desktop: 'Weight', tablet: 'TabletWeight', phone: 'PhoneWeight' };
function colStyle(raw, dev) {
  const w = raw?.[WEIGHT_KEY[dev]];
  if (typeof w !== 'number' || w === -1) return 'flex:1 1 0';
  if (w === -2) return 'flex:0 0 auto';
  return `flex:0 0 calc(${((Math.min(12, Math.max(1, w)) * 100) / 12).toFixed(4)}% - 6px)`;
}

function mockNode(n, mode, dev = 'desktop') {
  if (mode === 'before' && n.op === '+') return '';
  if (mode === 'after' && n.op === '-') return '';
  const cls = n.op && (mode === 'changes' || (mode === 'before' ? n.op !== '+' : n.op !== '-')) ? OPC[n.op] : '';
  const kids = n.kids.map((k) => mockNode(k, mode, dev)).join('');
  const t = n.type, raw = n.raw || {};
  const attrs = `class="mk ${cls} ${n.kids.some((k) => k.op) ? 'has-chg' : ''}" data-vid="${esc(n.key)}"`;
  const label = (n.name ? `<span class="mk-name">${esc(n.name)}</span>` : '');
  if (/^Forms\$(DynamicText|Text|Label|Title)$/.test(t)) {
    const h = /^H[1-6]$/.test(raw.RenderMode || '') ? raw.RenderMode.toLowerCase() : 'p';
    return `<div ${attrs.replace('class="mk', `class="mk mk-text mk-${h}`)}>${mockText(n) || label || '<span class="faint">text</span>'}</div>`;
  }
  if (t === 'Forms$ActionButton' || t === 'Forms$LinkButton' || t === 'Forms$NavigationListItem') return `<span ${attrs.replace('class="mk', `class="mk mk-btn ${/Primary|Success|Danger/.test(raw.ButtonStyle || '') ? 'pri' : ''}`)}>${mockText(n) || esc(n.name)}</span>`;
  if (INPUT.test(t)) return `<div ${attrs.replace('class="mk', 'class="mk mk-input')}><span class="lbl">${mockText(n) || esc(n.name)}</span><span class="fld">${t.includes('CheckBox') ? '☐' : t.includes('Drop') || t.includes('Reference') ? '▾' : ''}</span></div>`;
  if (/Image/.test(t)) return `<div ${attrs.replace('class="mk', 'class="mk mk-img')}>image ${label}</div>`;
  if (t === 'Forms$SnippetCallWidget' || t === 'Forms$SnippetCall') return `<div ${attrs.replace('class="mk', 'class="mk mk-snip')}>Snippet ${esc(String(raw.FormCall?.Form || raw.SnippetCall?.Snippet || '').split('.').pop())} ${label}</div>`;
  if (t === 'CustomWidgets$CustomWidget') return `<div ${attrs.replace('class="mk', 'class="mk mk-cw')}><span class="mk-tag">${esc(n.kind)}</span>${label}${kids}</div>`;
  if (LIST.test(t) || /Gallery/i.test(n.kind)) return `<div ${attrs.replace('class="mk', 'class="mk mk-list')}><span class="mk-tag">${esc(n.kind)} ${label}</span><div class="mk-rows">${kids}</div><div class="mk-more">⋮ one row per item</div></div>`;
  if (t === 'Forms$DataView' || t === 'Forms$GroupBox' || t === 'Forms$TabControl' || t === 'Forms$TabPage') return `<div ${attrs.replace('class="mk', 'class="mk mk-dv')}><span class="mk-tag">${esc(n.kind)} ${label}</span>${kids}</div>`;
  if (t === 'Forms$LayoutGridRow' || /(^|\s)(row|ds-row|flex-row)(\s|$)/.test(n.cls)) return `<div ${attrs.replace('class="mk', 'class="mk mk-row')}>${kids}</div>`;
  if (t === 'Forms$LayoutGridColumn') return `<div ${attrs.replace('class="mk', 'class="mk mk-col')} style="${colStyle(raw, dev)}">${kids}</div>`;
  if (t === 'Forms$LayoutGrid' || t === 'Forms$DivContainer' || t === 'Forms$ScrollContainer' || t === 'Forms$Placeholder') return `<div ${attrs.replace('class="mk', 'class="mk mk-box')}>${kids || `<span class="faint">${esc(n.name || n.kind)}</span>`}</div>`;
  return `<div ${attrs.replace('class="mk', 'class="mk mk-cw')}><span class="mk-tag">${esc(n.kind)}</span>${label}${kids}</div>`;
}

export function pageVisual(B, A, onTap) {
  // the same comparison as the Preview and its list of changes (pagetree.js pageDiff)
  const { tree: m, counts, pageRows } = pageDiff(B, A);
  const byKey = new Map();
  const index = (n) => { byKey.set(n.key, n); n.kids.forEach(index); };
  index(m);
  const title = (doc) => textOf(doc?.Title) || '';
  let dev = savedDevice(), shown = null;
  const draw = (mode) => {
    shown = mode;
    const el = document.createElement('div');
    el.className = 'vis-page';
    const doc = mode === 'before' ? B : A || B;
    el.innerHTML = `<div class="mk-phone mk-${dev}"><div class="mk-top">${esc(String(m.layout || '').split('.').pop() || 'Layout')}</div>
      ${pageRows.length ? `<div class="mk-pagechg v-chg" data-vid="root">Page settings changed: ${esc(pageRows.map(([k]) => k).slice(0, 3).join(', '))}</div>` : ''}
      ${title(doc) ? `<div class="mk-title">${esc(title(doc))}</div>` : ''}
      <div class="mk-body">${m.kids.map((k) => mockNode(k, mode, dev)).join('') || '<div class="faint">No widgets.</div>'}</div></div>`;
    return { el };
  };
  const root = shell({
    modes: [B && 'before', B && A && 'changes', A && 'after'].filter(Boolean), initial: B && A ? 'changes' : A ? 'after' : 'before', zoomable: 'gestures',
    counts: countLine(counts) + (pageRows.length ? ' <span class="k-chg">page settings changed</span>' : ''), draw,
  });
  // Web / Tablet / Mobile, shared with the preview's switch
  const bar = root.querySelector('.vis-bar');
  bar.insertAdjacentHTML('beforeend', `<span class="vis-zoom vis-dev">${deviceButtons()}</span>`);
  const mark = () => bar.querySelectorAll('[data-dev]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.dev === dev)));
  mark();
  bar.querySelector('.vis-dev').addEventListener('click', (e) => {
    const d = e.target.closest('[data-dev]')?.dataset.dev;
    if (!d || d === dev) return;
    dev = d; saveDevice(d); mark();
    const stage = root.querySelector('.vis-stage'), el = draw(shown).el;
    el.style.zoom = stage.firstElementChild?.style.zoom || ''; // as zoomed
    stage.replaceChildren(el);
  });
  tapper(root, (key) => {
    const n = byKey.get(key);
    if (!n || !n.op) return null;
    const rows = n.op === '~' ? propChanges(n.was, n).map(([k, b, a]) => [k, b, a]) : [];
    return { title: key === 'root' ? 'Page settings' : n.name || n.kind, kind: key === 'root' ? 'Page' : n.kind, op: n.op, detail: n.op !== '~' ? n.text : '', rows, element: widgetElement(n) };
  }, onTap);
  return { el: root, counts };
}


// ---------------------------------------------------------------- enumerations

// The values as a list: name and caption, in order. Values match by name; a caption, image or
// position change marks the value changed, and removed values stay where they were, struck through.
export function enumVisual(B, A, onTap) {
  const vals = (d) => (d?.Values || []).map((v, i) => ({ name: v.Name, caption: textOf(v.Caption) || '', langs: (v.Caption?.Items || []).map((t) => [t.LanguageCode, t.Text]), image: String(v.Image || ''), i }));
  const bv = vals(B), av = vals(A);
  const bm = new Map(bv.map((v) => [v.name, v])), am = new Map(av.map((v) => [v.name, v]));
  // which kept values moved: not in the longest run that kept its relative order
  const kept = av.filter((v) => bm.has(v.name));
  const seq = kept.map((v) => bm.get(v.name).i);
  const lis = (() => {
    const p = [], m = [];
    seq.forEach((x, i) => { let lo = 0, hi = m.length; while (lo < hi) { const md = (lo + hi) >> 1; if (seq[m[md]] < x) lo = md + 1; else hi = md; } p[i] = lo ? m[lo - 1] : -1; m[lo] = i; });
    const out = new Set(); let k = m.length ? m[m.length - 1] : -1; while (k >= 0) { out.add(kept[k].name); k = p[k]; }
    return out;
  })();
  const info = new Map(), counts = { '+': 0, '~': 0, '-': 0 };
  for (const v of av) {
    const b = bm.get(v.name);
    if (!B) { info.set(v.name, { op: '' }); continue; }
    if (!b) { info.set(v.name, { op: '+' }); counts['+']++; continue; }
    const rows = [];
    for (const [lang] of new Map([...b.langs, ...v.langs])) {
      const x = b.langs.find(([l]) => l === lang)?.[1], y = v.langs.find(([l]) => l === lang)?.[1];
      if (x !== y) rows.push([`Caption (${lang})`, x, y]);
    }
    if (b.image !== v.image) rows.push(['Image', b.image || undefined, v.image || undefined]);
    const moved = !lis.has(v.name);
    if (moved) rows.push(['Position', `${b.i + 1} of ${bv.length}`, `${v.i + 1} of ${av.length}`]);
    info.set(v.name, rows.length ? { op: '~', rows, moved } : { op: '' });
    if (rows.length) counts['~']++;
  }
  for (const b of bv) if (!am.has(b.name)) { info.set(b.name, { op: A ? '-' : '' }); if (A) counts['-']++; }
  // the merged order: after's, with each removed value placed after the value that preceded it before
  const merged = [...av];
  bv.forEach((b, i) => {
    if (am.has(b.name)) return;
    const prev = bv.slice(0, i).reverse().find((x) => merged.some((m) => m.name === x.name));
    merged.splice(prev ? merged.findIndex((m) => m.name === prev.name) + 1 : 0, 0, { ...b, gone: true });
  });
  const row = (v, mode) => {
    const x = info.get(v.name) || { op: '' };
    const op = mode === 'after' && x.op === '-' ? '' : mode === 'before' && x.op === '+' ? '' : x.op;
    const was = mode !== 'before' && x.op === '~' ? bm.get(v.name) : null;
    const capWas = was && was.caption !== v.caption ? `<span class="ev-was">${esc(was.caption || '(no caption)')}</span> → ` : '';
    return `<li class="ev ${op ? OPC[op] : ''}${mode === 'changes' && op === '-' ? ' ghost' : ''}" ${op ? `data-vid="${esc(v.name)}"` : ''}>
      <span class="ev-name">${esc(v.name)}</span><span class="ev-cap">${capWas}${esc(v.caption) || '<span class="faint">(no caption)</span>'}</span>
      ${op ? `<span class="ev-tag">${x.moved && op === '~' && x.rows.length === 1 ? 'moved' : OP_WORD[op]}</span>` : ''}</li>`;
  };
  const draw = (mode) => {
    const el = document.createElement('div');
    el.className = 'vis-enum';
    const list = mode === 'before' ? bv : mode === 'after' ? av : merged;
    el.innerHTML = `<ol class="ev-list">${list.map((v) => row(v, mode)).join('') || '<li class="faint">No values.</li>'}</ol>`;
    return { el };
  };
  const root = shell({
    modes: [B && 'before', B && A && 'changes', A && 'after'].filter(Boolean), initial: B && A ? 'changes' : A ? 'after' : 'before', zoomable: false,
    counts: B && A ? countLine(counts) : `<span class="${A ? 'k-add' : 'k-del'}">${A ? 'New enumeration' : 'Deleted enumeration'} · ${(A ? av : bv).length} values</span>`,
    draw,
  });
  tapper(root, (name) => {
    const x = info.get(name);
    if (!x?.op) return null;
    const v = am.get(name) || bm.get(name);
    return { title: name, kind: 'Enumeration value', op: x.op, detail: x.op !== '~' ? v.caption : '', rows: x.rows || [] };
  }, onTap);
  return { el: root, counts };
}

// the shell, count line and tap handling, for the configuration overviews (review/overviews.js)
export { shell, countLine, tapper };

export { OP_WORD };

// A document as text, the consistency check, and what a flagged element looked like.

import path from 'node:path';
import { decodeUnit } from '../core/bson.mjs';
import { stamp, loadIndex, language, unitFor, redact, qnOf } from '../model.mjs';
import { setLanguage } from '../shared/language.js';
import * as mendix from '../mendix.mjs';
import { unitText, outline, widgetOutline } from '../shared/text.js';
import { buildSteps } from '../shared/steps.js';
import { readAt } from './git.mjs';

// ---------- a document as text ----------
//
// Two sources. The IDE's own text (shared/text.js) is made from the stored unit, so it is always
// there and exists for any revision. When the Mendix CLI is installed, the live model's Text view
// shows the CLI's view instead: the notation the agent reads and writes, with its step numbers.

const QN = /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*){1,2}$/;
const PARTS = ['modulerole', 'userrole', 'demouser', 'navprofile'];

// the part of a unit that a kind names, for kinds that live inside another unit
function partOf(doc, kind, qn) {
  const leaf = String(qn).split('.').pop();
  if (kind === 'modulerole') return (doc.ModuleRoles || []).find((r) => r.Name === leaf);
  if (kind === 'userrole') return (doc.UserRoles || []).find((r) => r.Name === qn);
  if (kind === 'demouser') return (doc.DemoUsers || []).find((r) => r.UserName === qn);
  if (kind === 'navprofile') return (doc.Profiles || []).find((r) => (r.Name || r.Kind) === qn);
  return null;
}

function ownText(doc, kind, qn) {
  setLanguage(language());
  const d = redact(doc);
  if (kind === 'entity' || kind === 'association') return unitText(d, { element: { kind, name: String(qn).split('.').pop() } });
  if (PARTS.includes(kind)) { const part = partOf(d, kind, qn); return part ? outline(part) : ''; }
  return unitText(d);
}

// when the model on disk was last written: what the IDE shows is the model as saved, not what an
// agent's session holds unsaved (the CLI leaves no sign of that for the IDE to read)
const savedAt = () => { const t = loadIndex().mtime; return t ? new Date(t).toISOString() : null; };

// { ok, text, source: 'mendix' | 'ide', savedAt, steps? }. `wait` bounds how long the CLI's view is waited
// for (a flag's snapshot should not hold the flag up); past it, the IDE's own text is the answer.
async function describe(kind, qn, { own = false, wait = 60000 } = {}) {
  const u = unitFor(kind, qn);
  if (!u) {
    const sys = String(qn).split('.')[0] === 'System';
    return { ok: false, source: null, text: sys ? 'The System module is built into the Mendix runtime; it is not stored in the project.\n' : `There is no ${kind || 'document'} ${qn} in the model.\n` };
  }
  if (!own) {
    const v = await Promise.race([mendix.view(kind, qn, { stamp: stamp() }), new Promise((r) => setTimeout(r, wait, null).unref())]);
    if (v) return { ok: true, source: 'mendix', savedAt: savedAt(), text: v.text, ...(v.steps ? { steps: v.steps, stepText: v.stepText } : {}) };
  }
  return { ok: true, source: 'ide', savedAt: savedAt(), text: ownText(u.doc, kind, qn) };
}

// The same document at another revision, always as the IDE's own text, so two sides compare like
// for like. `rel` is the unit's path when the caller has it (a document deleted since has no unit now).
async function describeAt(side, kind, qn, rel) {
  if (!rel) { const u = unitFor(kind, qn); if (u) rel = u.file.split(path.sep).join('/'); }
  if (!rel) return { ok: false, text: '' };
  const buf = await readAt(rel, side);
  if (!buf) return { ok: false, text: '' };
  try { return { ok: true, text: ownText(decodeUnit(buf), kind, qn) }; } catch { return { ok: false, text: '' }; }
}

// ---------- problems ----------

// `mendix app check` over the whole project (a few seconds), kept until the model changes. Without
// the Mendix CLI there is no check: the answer says why, and the IDE works without it.
// A check that failed (no CLI, a project it could not open) is kept for 30 seconds only, and
// `fresh` runs it again now ("Check again" in the Problems tab).
let checkCache = { stamp: null, p: null, failedAt: 0 };
function problems({ fresh = false } = {}) {
  const s = stamp();
  const stale = checkCache.failedAt && Date.now() - checkCache.failedAt > mendix.RETRY_MS;
  if (checkCache.stamp !== s || !checkCache.p || stale || (fresh && checkCache.done)) {
    const mine = { stamp: s, p: null, failedAt: 0, done: false };
    checkCache = mine;
    mine.p = mendix.check().then((r) => {
      mine.done = true;
      if (!r.ok) mine.failedAt = Date.now();
      const ix = loadIndex();
      return { stamp: s, source: r.ok ? 'mendix app check' : null, unavailable: r.ok ? null : r.why, violations: r.problems.map((x) => {
        const u = ix.units.get(x.unitId);
        return { rule: x.rule, severity: x.severity, message: x.message, element: x.element, suggestion: x.suggestion, type: u ? u.kind : '', qn: (u && qnOf(u)) || x.module, module: u?.module || x.module, elementId: x.elementId || null };
      }) };
    });
  }
  return checkCache.p;
}

// ---------- a flag's snapshot ----------

// What the flagged element looked like when it was flagged, so the agent sees what the user saw:
// the Mendix CLI's own text where there is one (a flow's step with its number, an entity, a whole
// document), else the IDE's. It waits a few seconds for the CLI at most.
const SNAP_WAIT = 8000;
function findIn(doc, test) {
  let hit = null;
  const walk = (o) => {
    if (hit || !o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(walk);
    if (o !== doc && test(o)) { hit = o; return; }
    for (const [k, v] of Object.entries(o)) if (k !== '$ID') walk(v);
  };
  walk(doc);
  return hit;
}
async function snapshotFor(anchor) {
  const doc = anchor?.doc, e = anchor?.element;
  if (!doc?.qn || !doc.type) return '';
  const mod = String(doc.qn).split('.')[0];
  if (e?.kind === 'entity' || e?.kind === 'attribute') return (await describe('entity', `${mod}.${e.entity || e.name}`, { wait: SNAP_WAIT })).text;
  if (e?.kind === 'association') return (await describe('association', `${mod}.${e.name}`, { wait: SNAP_WAIT })).text;
  if (e?.kind === 'activity' && e.id) {
    const d = await describe(doc.type, doc.qn, { wait: SNAP_WAIT });
    const n = d.steps?.[e.id];
    if (n != null && d.stepText?.[n]) return `step ${n} of ${doc.qn}:\n${d.stepText[n]}\n`;
    const st = buildSteps(unitFor(doc.type, doc.qn)?.doc).find((x) => x.id === e.id);
    return st ? `${st.title}${st.detail ? `: ${st.detail}` : ''}\n` : '';
  }
  if (e?.kind === 'widget' && (e.name || e.id)) {
    const u = unitFor(doc.type, doc.qn);
    const w = u && findIn(u.doc, (o) => o.$Type && (e.name ? o.Name === e.name : o.$ID === e.id));
    return w ? widgetOutline(w).join('\n') + '\n' : '';
  }
  if (!e) { const d = await describe(doc.type, doc.qn, { wait: SNAP_WAIT }); return d.ok ? d.text : ''; }
  return '';
}

export { describe, describeAt, problems, snapshotFor };

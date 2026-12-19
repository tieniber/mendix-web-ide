// The Problems panel: the Mendix CLI's check, the app's log, and their pins on a diagram.
import { esc } from '../../shared/html.js';
import { $, api, store, rebuild } from './core.js';
import { nodeByQn } from './explorer.js';
import { docs, active, activeDoc, moduleOf, openDoc, select } from './documents.js';
import { showPanel } from './panels.js';
import { selectedElement, flagDialog, flagDialogCore, anchorObjectId } from './flags.js';

// ------------------------------------------------------------ problems (the check)
//
// `mendix app check` (run by the server when the Mendix CLI is installed) names the document and
// the element of each finding by id, so a finding becomes a pin on the diagram. Without the CLI
// there is no check, and the tab says so. Each problem can be turned into a flag.

let problems = [];
let problemsBusy = false;

let lintProblems = [], checkNote = 'The check has not reported yet.';
const otherProblems = { runtime: [], build: [], test: [] };
const allProblems = () => [...otherProblems.build, ...otherProblems.test, ...otherProblems.runtime, ...lintProblems];

function setProblems() {
  problems = allProblems();
  renderProblems();
  for (const d of docs.values()) drawProblemPins(d);
  const d = activeDoc();
  if (d) problemsInProps(d);
}

// fresh: run the check again now, also when the last one is still kept ("Check again")
async function loadProblems(fresh = false) {
  if (problemsBusy) return;
  problemsBusy = true;
  try {
    const r = await api(`/api/problems${fresh ? '?fresh=1' : ''}`);
    lintProblems = (r.violations || []).map((p) => ({ ...p, source: 'lint' }));
    checkNote = r.unavailable ? `No consistency check: ${r.unavailable}` : '';
  } catch { /* the check is unavailable */ } finally { problemsBusy = false; }
  await loadRuntimeErrors(true);
  setProblems();
}

// runtime errors from the running app's log: each frame of a stack becomes a problem on its
// microflow (the innermost is where it failed; the rest are the calls that led there), and a
// data-source error also lands on the page widget it names. Errors from an earlier run of the
// app are listed but not pinned: they may already be fixed.
let rtSig = '';
// Hidden app-log errors (kept per browser): keyed by message, innermost frame and last time,
// so one that happens again comes back.
const rtSigOf = (e) => `${e.message}|${e.frames?.[0]?.qn || ''}|${e.lastAt}`;
const hiddenRt = { set: new Set(store.json('hiddenErrors', [])), n: 0 };
function hideRuntime(sig) {
  if (sig === null) hiddenRt.set.clear(); else hiddenRt.set.add(sig);
  store.set('hiddenErrors', JSON.stringify([...hiddenRt.set].slice(-200)));
  rtSig = '';
  loadRuntimeErrors();
}
function flagRuntime(x) {
  const doc = { type: x.type, qn: x.qn, module: x.module };
  return flagDialogCore({ doc, where: `${x.type} ${x.qn}, from the app log`, sel: null, prefill: { note: problemNote(x), kind: 'bug' },
    context: { from: 'app log', error: x.err?.message, count: x.err?.count, lastAt: x.err?.lastAt }, snapshot: x.suggestion || '' });
}

async function loadRuntimeErrors(quiet = false) {
  let r; try { r = await api('/api/runtime-errors'); } catch { return; }
  const sig = JSON.stringify(r.errors.map((e) => [e.message, e.count, e.lastAt, e.current]));
  if (sig === rtSig) return;
  rtSig = sig;
  const out = [];
  hiddenRt.n = 0;
  for (const e of r.errors) {
    const sig = rtSigOf(e);
    if (hiddenRt.set.has(sig)) { hiddenRt.n++; continue; }
    const when = `${e.count}×, last ${e.lastAt}${e.current ? '' : ' (an earlier run of the app)'}`;
    const path = e.frames.map((f) => f.qn.split('.').pop()).reverse().filter((x, i, a) => x !== a[i - 1]).join(' → ');
    e.frames.forEach((f, i) => out.push({
      source: 'runtime', rule: i === 0 ? 'Runtime error' : 'Runtime error, on the path', severity: !e.current ? 'info' : i === 0 ? 'error' : 'warning',
      message: i === 0 ? `${e.message} — at ${f.action}${f.caption ? ` '${f.caption}'` : ''}` : `${f.action}${f.caption ? ` '${f.caption}'` : ''} led to: ${e.message}`,
      suggestion: `${when}. Path: ${path}${e.detail ? `\n${e.detail}` : ''}`, type: 'microflow', qn: f.qn, module: f.qn.split('.')[0], frame: f, sig, err: e,
    }));
    if (e.page) out.push({ source: 'runtime', rule: 'Runtime error', severity: e.current ? 'error' : 'info', message: `Data source of '${e.page.widget}' failed: ${e.message}`, suggestion: `${when}. Path: ${path}`, type: 'page', qn: e.page.qn, module: e.page.qn.split('.')[0], sig, err: e });
  }
  otherProblems.runtime = out;
  if (!quiet) setProblems();
}

// runtime stack frame -> the activity it names: same action type, then the one whose properties
// share the most words with the runtime's caption (captions are mostly generated, not stored)
const RT_ACTION = { CreateAndChange: 'CreateChangeAction', Create: 'CreateChangeAction', Change: 'ChangeAction', Commit: 'CommitAction', Delete: 'DeleteAction', Rollback: 'RollbackAction', Retrieve: 'RetrieveAction', Aggregate: 'AggregateAction', SubMicroflow: 'MicroflowCallAction', JavaAction: 'JavaActionCallAction', CreateVariable: 'CreateVariableAction', ChangeVariable: 'ChangeVariableAction', ListOperation: 'ListOperationsAction', ChangeList: 'ChangeListAction', CreateList: 'CreateListAction', ShowPage: 'ShowFormAction', ShowMessage: 'ShowMessageAction', ValidationFeedback: 'ValidationFeedbackAction', RestCall: 'RestCallAction', Log: 'LogMessageAction' };
function frameObjectId(d, f) {
  const want = RT_ACTION[f.action];
  const cands = [...d.objects].filter(([, o]) => (f.action === 'ListLoop' ? o.$Type === 'Microflows$LoopedActivity'
    : o.$Type === 'Microflows$ActionActivity' && (want ? o.Action?.$Type === `Microflows$${want}` : String(o.Action?.$Type).includes(f.action))));
  if (cands.length <= 1) return cands[0]?.[0] ?? null;
  const words = (f.caption.match(/[A-Za-z_]\w+/g) || []).filter((w) => w.length > 2);
  let best = null, top = -1, tie = false;
  for (const [id, o] of cands) {
    const vals = [];
    const walk = (v) => { if (typeof v === 'string') vals.push(v.toLowerCase()); else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => k !== '$ID' && k !== '$Type' && walk(x)); };
    walk(o.Action || o.LoopSource || {});
    const txt = ` ${vals.join(' ')} `;
    const sc = words.filter((w) => new RegExp(`[^a-z0-9_]${w.toLowerCase()}[^a-z0-9_]`).test(txt)).length;
    if (sc > top) { best = id; top = sc; tie = false; } else if (sc === top) tie = true;
  }
  return tie ? null : best;
}

function wireProbTools(p) {
  p.querySelector('[data-a=unhide]')?.addEventListener('click', () => hideRuntime(null));
  p.querySelector('[data-a=recheck]')?.addEventListener('click', (e) => { e.target.disabled = true; e.target.textContent = 'Checking…'; loadProblems(true); });
}

function problemsFor(d) {
  if (d.ek === 'dm') return problems.filter((p) => p.module === moduleOf(d) && (p.type === 'entity' || p.type === 'domainmodel'));
  const qn = d.node.qualifiedName;
  return problems.filter((p) => p.qn === qn);
}

// Every element id inside a diagram object → that object's id, built once per drawing of the
// document (d.objects is a new Map after each reload). The first object in the map wins, as the
// search it replaces did.
const holders = new WeakMap();
function holderOf(objects) {
  let m = holders.get(objects);
  if (m) return m;
  m = new Map();
  const walk = (o, id) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { for (const x of o) walk(x, id); return; }
    for (const k in o) { const v = o[k]; if (typeof v === 'string') { if (GUID_RE.test(v) && !m.has(v)) m.set(v, id); } else walk(v, id); }
  };
  for (const [id, o] of objects) walk(o, id);
  holders.set(objects, m);
  return m;
}
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// the diagram object a problem is about, or null for the document as a whole
function problemObjectId(d, p) {
  if (!d.finalDoc || !d.objects) return null;
  // the check names the element by id; a finding inside an object lands on the object that holds it
  if (p.elementId) {
    if (d.objects.has(p.elementId)) return p.elementId;
    const holder = holderOf(d.objects).get(p.elementId);
    if (holder) return holder;
    if (p.source === 'lint') return null;
  }
  if (d.ek === 'dm') {
    const name = p.qn.split('.').pop();
    return (d.finalDoc.Entities || []).find((e) => e.Name === name)?.$ID ?? null;
  }
  if (d.ek === 'pg') {
    for (const m of p.message.matchAll(/'([A-Za-z_]\w*)'/g)) {
      const id = d.pview?.querySelector(`[data-name="${CSS.escape(m[1])}"]`)?.dataset.id;
      if (id) return id;
    }
    return null;
  }
  if (d.ek === 'mf') {
    if (p.frame) return frameObjectId(d, p.frame);
    if (p.source === 'test' || p.source === 'build') return null;
    const m = /\((-?\d+),\s*(-?\d+)\)/.exec(p.message);
    if (!m) return null;
    const key = `${m[1]};${m[2]}`;
    for (const [id, o] of d.objects) if (o.RelativeMiddlePoint === key) return id;
  }
  return null;
}

function drawProblemPins(d) {
  if (!d.canvas || !d.objects) return;
  d.canvas.querySelectorAll('.ppin').forEach((x) => x.remove());
  const byObj = new Map();
  for (const p of problemsFor(d)) {
    if (p.severity !== 'warning' && p.severity !== 'error') continue;
    const id = problemObjectId(d, p);
    if (id) (byObj.get(id) || byObj.set(id, []).get(id)).push(p);
  }
  for (const [id, list] of byObj) {
    const el = d.canvas.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (!el) continue;
    const pin = document.createElement('button');
    pin.className = 'ppin';
    const bad = list.some((p) => p.severity === 'error');
    pin.textContent = (bad ? '✖' : '⚠') + (list.length > 1 ? list.length : '');
    if (bad) pin.classList.add('perr');
    pin.title = list.map((p) => `${p.rule}: ${p.message}`).join('\n');
    pin.addEventListener('pointerdown', (e) => e.stopPropagation());
    pin.addEventListener('click', (e) => { e.stopPropagation(); select(d, id); });
    if (d.ek === 'pg') (el.querySelector(':scope > .wh') || el).appendChild(pin);
    else {
      const b = el.getBoundingClientRect(), c = d.canvas.getBoundingClientRect();
      pin.style.left = `${b.left - c.left + d.canvas.scrollLeft - 8}px`;
      pin.style.top = `${b.top - c.top + d.canvas.scrollTop - 11}px`;
      d.canvas.appendChild(pin);
    }
  }
  const n = problemsFor(d).length;
  const fc = d.el.querySelector('.flagbtn');
  let badge = d.el.querySelector('.probbadge');
  if (!badge) { badge = document.createElement('button'); badge.className = 'probbadge'; badge.title = 'Problems in this document: the consistency check and the app log'; badge.addEventListener('click', () => { showPanel('problems'); renderProblems(); }); fc.before(badge); }
  badge.textContent = `⚠ ${n}`;
  badge.hidden = !n;
}

const problemNote = (p) => (p.source || 'lint') === 'lint' ? `${p.rule} (${p.severity}, from mendix app check): ${p.message}${p.element ? `\nOn: ${p.element}` : ''}${p.suggestion ? `\nAdvice: ${p.suggestion}` : ''}\n\n`
  : `${p.rule} (${p.source === 'runtime' ? "from the running app's log" : p.source === 'build' ? 'from the build' : 'from a test'}): ${p.message}${p.suggestion ? `\n${p.suggestion}` : ''}\n\n`;

function problemsInProps(d) {
  if (!d || d.key !== active) return;
  const body = $('#props');
  // replaced where it stands, so the pane does not jump when the check reports again
  const was = body.querySelector('.probbox');
  if (!d.objects && d.ek) return was?.remove();
  const sel = selectedElement(d);
  const id = sel ? anchorObjectId(d, sel.element) : null;
  const list = problemsFor(d).filter((p) => (sel ? problemObjectId(d, p) === id : !problemObjectId(d, p)));
  if (!list.length) return was?.remove();
  const box = document.createElement('div');
  box.className = 'probbox';
  box.innerHTML = `<div class="sub">Problems</div>${list.map((p, i) => `<div class="pr ${p.severity}"><b>${esc(p.rule)}</b> ${esc(p.message)}${p.suggestion ? `<div class="muted">${esc(p.suggestion)}</div>` : ''}<button data-i="${i}" title="Flag it for the agent, with this problem as the note">⚑ Flag</button></div>`).join('')}`;
  box.querySelectorAll('button[data-i]').forEach((b) => b.addEventListener('click', () => flagDialog(d, sel, { note: problemNote(list[+b.dataset.i]), kind: 'bug' })));
  const fb = body.querySelector('.flagbox');
  if (was) was.replaceWith(box); else if (fb) fb.before(box); else body.appendChild(box);
}

function renderProblems() {
  const d = activeDoc();
  const list = d ? problemsFor(d) : [];
  const warn = list.filter((p) => p.severity !== 'info').length;
  $('#probCount').textContent = list.length;
  $('#probCount').classList.toggle('pending', warn > 0);
  const p = $('#panel-problems');
  // redrawn whenever the check or the app's log reports: the same document keeps its place in the list
  const showing = d ? d.key : '';
  const draw = (html) => { if (p.dataset.showing === showing) rebuild(p, html, () => null); else { p.innerHTML = html; p.scrollTop = 0; } p.dataset.showing = showing; };
  const SRC = { lint: 'check', runtime: 'app log', build: 'build', test: 'test' };
  const tools = `<div class="probtools">${checkNote.startsWith('No consistency check') ? '<button data-a="recheck" title="Run the check again now, for instance after installing the Mendix CLI">Check again</button>' : ''}${hiddenRt.n ? `<button data-a="unhide" title="Hidden app-log errors come back when they happen again">Show ${hiddenRt.n} hidden error${hiddenRt.n > 1 ? 's' : ''}</button>` : ''}</div>`;
  if (!d) {
    const others = problems.filter((x) => x.source && (x.source !== 'lint' || x.severity === 'error') && x.severity !== 'info');
    draw(tools + `<div class="ok muted">${checkNote ? esc(checkNote) + ' ' : ''}${lintProblems.length ? `${lintProblems.length} findings from the check${others.length ? `; the errors, and those from the app log, are below` : ''}. Open a document to see its own.` : checkNote ? '' : 'The check found nothing.'}</div>${others.length ? `<ul class="probs">${others.slice(0, 80).map((x, i) => `<li class="${x.severity}" data-o="${i}"><span class="sev">${x.severity === 'error' ? '✖' : '⚠'}</span><span class="src">${SRC[x.source]}</span><b>${esc(x.rule)}</b> <code>${esc(x.qn || x.docName || '')}</code> <span>${esc(x.message)}</span>${x.source === 'runtime' ? '<button data-h title="Hide it until it happens again">Hide</button><button data-f title="Flag it for the agent">⚑</button>' : ''}</li>`).join('')}</ul>` : ''}`);
    wireProbTools(p);
    p.querySelectorAll('li[data-o]').forEach((li) => li.addEventListener('click', (e) => {
      const x = others[+li.dataset.o];
      if (e.target.closest('[data-h]')) return hideRuntime(x.sig);
      if (e.target.closest('[data-f]')) return flagRuntime(x);
      const n = nodeByQn.get(x.qn); if (n) openDoc(n);
    }));
    return;
  }
  draw(tools + (list.length ? `<div class="find-h">${esc(d.node.qualifiedName || d.node.label)}: ${list.length} problem${list.length > 1 ? 's' : ''}. Click one to select its element; ⚑ turns it into a flag.</div>
    <ul class="probs">${list.map((x, i) => `<li class="${x.severity}" data-i="${i}"><span class="sev">${x.severity === 'info' ? 'ℹ' : x.severity === 'error' ? '✖' : '⚠'}</span><span class="src">${SRC[x.source || 'lint']}</span><b>${esc(x.rule)}</b> <span>${esc(x.message)}</span>${x.element ? ` <span class="muted">${esc(x.element)}</span>` : ''}${x.suggestion && x.source !== 'lint' ? `<div class="muted pre">${esc(x.suggestion)}</div>` : ''}${x.source === 'runtime' ? '<button data-h title="Hide it until it happens again">Hide</button>' : ''}<button data-f="${i}" title="Flag it for the agent">⚑</button></li>`).join('')}</ul>`
    : '<div class="ok muted">No problems in this document.</div>'));
  wireProbTools(p);
  p.querySelectorAll('li[data-i]').forEach((li) => li.addEventListener('click', (e) => {
    const x = list[+li.dataset.i];
    if (e.target.closest('[data-h]')) return hideRuntime(x.sig);
    const id = problemObjectId(d, x);
    if (e.target.closest('[data-f]')) {
      const sel = id ? (select(d, id), selectedElement(d)) : null;
      return flagDialog(d, sel, { note: problemNote(x), kind: 'bug' });
    }
    if (id) { select(d, id); d.canvas?.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', inline: 'center' }); }
    else select(d, null);
  }));
}

export { loadProblems, loadRuntimeErrors, drawProblemPins, problemsInProps, renderProblems };

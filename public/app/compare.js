// Reviewing a flag's change: before and after as diagram, text and on screen, and the verdict.
import { renderMicroflow, renderDomainModel, renderPage, activityOutputs } from '../../shared/diagrams.js';
import { mountCompare } from '../../shared/preview.js';
import { canon } from '../../shared/canon.js';
import { esc } from '../../shared/util.js';
import { wantsPending } from '../../shared/flag-state.js';
import { api, ui } from './core.js';
import { DIAGRAM } from './explorer.js';
import { diagramKind, editKind } from './documents.js';
import { projectTypes } from './panels.js';
import { flags, DM_TYPES, pollFlags, firstLine, flagDialogCore, anchorObjectId, anchorLabel, ago, findNode } from './flags.js';
import { openDayDiff } from './daydiff.js';
import { toast } from './notify.js';

// page previews: both sides at once, or in a narrow window (style.css) one at a time
export const sideLayout = () => (matchMedia('(max-width: 820px)').matches ? 'toggle' : 'side');

// ------------------------------------------------------------ before / after
//
// What changed since a flag was made. Before = the document at the parent of the commit that
// resolved the flag, or, with no such commit yet, at the last commit before the flag was made.
// After = the model now. Diagrams are drawn side by side with added, removed and changed
// objects marked; the Text tab diffs the element as it was when flagged against how it is now.

function lineDiff(a, b) {
  const A = String(a || '').replace(/\s+$/, '').split('\n'), B = String(b || '').replace(/\s+$/, '').split('\n');
  const n = A.length, m = B.length;
  if (n * m > 4e6) return [...A.map((x) => ({ t: 'del', a: x })), ...B.map((x) => ({ t: 'add', b: x }))];
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i].trim() === B[j].trim() ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const rows = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[i].trim() === B[j].trim()) { rows.push({ t: 'same', a: A[i++], b: B[j++] }); }
    else if (j < m && (i >= n || L[i][j + 1] > L[i + 1][j])) rows.push({ t: 'add', b: B[j++] }); // ties: deletions first, so they pair with the additions after them
    else rows.push({ t: 'del', a: A[i++] });
  }
  // pair a run of deletions with the additions that follow it, so a changed line sits on one row
  const out = [];
  for (let k = 0; k < rows.length;) {
    if (rows[k].t !== 'del') { out.push(rows[k++]); continue; }
    const dels = [], adds = [];
    while (k < rows.length && rows[k].t === 'del') dels.push(rows[k++].a);
    while (k < rows.length && rows[k].t === 'add') adds.push(rows[k++].b);
    for (let x = 0; x < Math.max(dels.length, adds.length); x++) out.push({ t: x < dels.length && x < adds.length ? 'chg' : x < dels.length ? 'del' : 'add', a: dels[x], b: adds[x] });
  }
  return out;
}

function diffTable(a, b) {
  const rows = lineDiff(a, b);
  const changed = rows.filter((r) => r.t !== 'same').length;
  return `<p class="muted">${changed ? `${changed} line${changed > 1 ? 's' : ''} differ.` : 'No difference.'}</p>
    <table class="difft"><tr><th>When flagged</th><th>Now</th></tr>${rows.map((r) => `<tr class="${r.t}"><td>${r.a == null ? '' : esc(r.a)}</td><td>${r.b == null ? '' : esc(r.b)}</td></tr>`).join('')}</table>`;
}

function flagNode(f) {
  const a = f.anchor, e = a.element;
  if (DM_TYPES.has(a.doc.type)) {
    const ent = e && (e.kind === 'entity' || e.kind === 'attribute') ? `${a.doc.module}.${e.entity || e.name}` : null;
    return (ent && findNode('entity', ent)) || findNode(a.doc.type, a.doc.qn) || findNode('domainmodel', a.doc.module);
  }
  return findNode(a.doc.type, a.doc.qn);
}

// the anchored element's text as the model has it now, made the way its snapshot was
async function currentMdl(f) {
  return (await api('/api/snapshot', { anchor: f.anchor })).text || '-- not found: it was removed or renamed (see the diagram)';
}

function drawReadOnly(kind, doc) {
  const host = document.createElement('div');
  host.className = 'canvas cmp-canvas';
  if (kind === 'page' || kind === 'snippet') {
    const box = renderPage(doc, () => {});
    host.appendChild(box);
    return { host, objects: box.objects };
  }
  const r = kind === 'microflow' || kind === 'nanoflow' ? renderMicroflow(doc, activityOutputs(doc, projectTypes)) : renderDomainModel(doc);
  host.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${r.w}" height="${r.h}" viewBox="0 0 ${r.w} ${r.h}"><defs>
    <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#5b6675"/></marker>
    <marker id="arrErr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#d92d20"/></marker></defs>${r.markup}</svg>`;
  return { host, objects: r.objects };
}

const POSITIONAL = new Set(['RelativeMiddlePoint', 'Location', 'Size', 'OriginBezierVector', 'DestinationBezierVector', 'OriginConnectionIndex', 'DestinationConnectionIndex', 'Line']);
// Same content, whatever order the fields are stored in and whatever $IDs nested parts got (see
// shared/canon.js); other drawn elements are compared on their own.
function sameObject(x, y, drawn) {
  const skip = (k, v) => POSITIONAL.has(k) || (v && typeof v === 'object' && v.$ID && drawn.has(v.$ID));
  return canon(x, skip) === canon(y, skip);
}

// Draw before and after side by side in `host`, marking added, changed and removed objects.
// `anchorOf(A)` may name one object to outline. Returns the two sides and what changed.
const PV_KINDS = new Set(['page', 'snippet', 'layout']);

function renderCompare(host, kind, beforeDoc, afterDoc, anchorOf = null) {
  const A = afterDoc ? drawReadOnly(kind, afterDoc) : null;
  const B = beforeDoc ? drawReadOnly(kind, beforeDoc) : null;
  const drawn = new Set([...(A ? A.objects.keys() : []), ...(B ? B.objects.keys() : [])]);
  const mark = (side, id, cls) => side?.host.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.add(cls);
  const res = { A, B, added: [], changed: [], removed: [], drawn };
  if (A && B) {
    for (const [id, o] of A.objects) {
      if (!B.objects.has(id)) { mark(A, id, 'cmp-new'); res.added.push(id); }
      else if (!sameObject(B.objects.get(id), o, drawn)) { mark(A, id, 'cmp-chg'); mark(B, id, 'cmp-chg'); res.changed.push(id); }
    }
    for (const id of B.objects.keys()) if (!A.objects.has(id)) { mark(B, id, 'cmp-del'); res.removed.push(id); }
  }
  const anchorId = A && anchorOf ? anchorOf(A) : null;
  if (anchorId) for (const side of [A, B]) mark(side, anchorId, 'cmp-anc');
  host.innerHTML = `<p class="muted cmp-sum">${A && B ? `${res.added.length} added, ${res.changed.length} changed, ${res.removed.length} removed.` : !B ? 'New: it did not exist before.' : 'Deleted: it no longer exists.'}</p>
    <div class="cmp-panes"><div class="cmp-pane"><div class="cmp-t">Before</div></div><div class="cmp-pane"><div class="cmp-t">After</div></div></div>`;
  const [pb, pa] = host.querySelectorAll('.cmp-pane');
  const none = (t) => Object.assign(document.createElement('div'), { className: 'empty', textContent: t });
  pb.appendChild(B ? B.host : none('Did not exist.'));
  pa.appendChild(A ? A.host : none('Deleted.'));
  const page = kind === 'page' || kind === 'snippet';
  const scroller = (side) => side && (page ? side.host.querySelector('.structure') : side.host);
  const sa = scroller(A), sb = scroller(B);
  if (sa && sb) {
    let lock = false;
    const sync = (from, to) => from.addEventListener('scroll', () => { if (lock) return; lock = true; to.scrollLeft = from.scrollLeft; to.scrollTop = from.scrollTop; requestAnimationFrame(() => (lock = false)); });
    sync(sa, sb); sync(sb, sa);
  }
  const first = A?.host.querySelector('.cmp-anc, .cmp-new, .cmp-chg') || B?.host.querySelector('.cmp-del');
  first?.scrollIntoView({ block: 'center', inline: 'center' });
  return res;
}

// ------------------------------------------------------------ on screen
//
// The phone's On screen card, for the desktop's flag review. Before is the same spot photographed
// by a real browser the moment the flag arrived (capture.mjs), or the tester's own screenshot when
// there is none; After is taken within half a minute of the fix's commit, or on Capture now. The
// flagged widget is boxed dashed on the before side, what the fix added or changed green on the after.
const hasScreen = (f) => !!(f.screenshot || f.beforeShot?.file || f.afterShot || f.context?.from === 'app');
function screenHtml(f) {
  const a = f.afterShot, bs = f.beforeShot?.file ? f.beforeShot : null;
  const t = (x) => (x?.at ? `&t=${encodeURIComponent(x.at)}` : '');
  const box = (r, cls) => `<span class="shot-box ${cls}" style="left:${(r.x * 100).toFixed(2)}%;top:${(r.y * 100).toFixed(2)}%;width:${(r.w * 100).toFixed(2)}%;height:${(r.h * 100).toFixed(2)}%" title="${esc(r.name)}"></span>`;
  const beforeSrc = bs ? `/api/flags/${f.id}/screenshot?which=before${t(bs)}` : f.screenshot ? `/api/flags/${f.id}/screenshot` : '';
  const beforeBoxes = bs ? (bs.rects || []).filter((r) => !r.below && r.name === bs.anchor).map((r) => box(r, 'anchor')).join('') : '';
  const theirs = f.screenshot && bs ? `<details class="shot-theirs"><summary>What the tester saw (their own screenshot)</summary><img class="shot-one" src="/api/flags/${f.id}/screenshot" alt="What the tester saw"></details>` : '';
  const beforeLine = bs ? `Before: the same spot in a real browser as ${esc(bs.user || '?')}, ${esc(ago(bs.at))}${bs.replayed ? ', scrolled to where the tester was' : ''}.${bs.note ? ` ${esc(bs.note)}` : ''}`
    : f.screenshot ? 'Before: the tester’s own screenshot (redrawn in their browser, so icons and some colours can be off).' : '';
  const where = f.context?.url ? `<div class="muted">Flagged at <code>${esc(f.context.url)}</code>${f.context.user ? ` by ${esc(f.context.user)}` : ''}.</div>` : '';
  if (!a?.file) {
    return `<div class="shot">${where}${beforeSrc ? `<div class="shot-fit"><div class="shot-cmp"><img class="shot-after" src="${beforeSrc}" alt="Before"><div class="shot-boxes">${beforeBoxes}</div></div></div><div class="muted shot-cap">${beforeLine}</div>` : ''}
      ${theirs}
      ${a?.note ? `<div class="rvf-warn">No after picture: ${esc(a.note)} The Preview of each page in this change shows it as a mock-up.</div>`
        : `<div class="muted shot-cap">${f.status === 'done' ? (f.commit ? 'The after picture is taken automatically within half a minute of the commit.' : 'The after picture is taken automatically once a commit names this flag. Capture now photographs the app as it runs now, uncommitted fix included; changed widgets are boxed only once there is a commit.') : 'An after picture is taken when the agent finishes.'}</div>`}
      <div class="shot-acts"><button data-cap="after">${a?.note ? 'Try again' : 'Capture now'}</button>${!bs && f.status !== 'done' ? '<button data-cap="before">Photograph it as it is now</button>' : ''}</div></div>`;
  }
  const changed = new Set(a.changed || []);
  const afterBoxes = (a.rects || []).filter((r) => !r.below && (changed.has(r.name) || !bs)).map((r) => box(r, r.name === a.anchor && !changed.has(r.name) ? 'anchor' : '')).join('');
  const below = (a.rects || []).filter((r) => r.below).length;
  return `<div class="shot">${where}
    <div class="shot-fit">
      <div class="shot-cmp" style="--pos:50%">
        <img class="shot-after" src="/api/flags/${f.id}/screenshot?which=after${t(a)}" alt="After the fix">
        <div class="shot-boxes">${afterBoxes}</div>
        ${beforeSrc ? `<div class="shot-before"><img src="${beforeSrc}" alt="Before"><div class="shot-boxes">${beforeBoxes}</div></div><span class="shot-line"></span><span class="shot-tag b">Before</span><span class="shot-tag a">After</span>` : ''}
      </div>
      ${beforeSrc ? '<input class="shot-range" type="range" min="0" max="100" value="50" aria-label="Before and after">' : ''}
    </div>
    <div class="muted shot-cap">${beforeSrc ? 'Drag across the picture, or the slider, to wipe between before and after. ' : ''}${beforeLine ? beforeLine + '<br>' : ''}After: <code>${esc(a.url || '/')}</code> as ${esc(a.user || '?')}, ${esc(ago(a.at))}${a.replayed ? ', same scroll' : ''}.
      ${changed.size ? `Boxed green: ${esc((a.found || []).filter((n) => changed.has(n)).join(', ') || 'none on this screen')}.` : ''}
      ${below ? `${below} more below the fold.` : ''}${(a.removed || []).length ? ` Removed: ${esc(a.removed.join(', '))}.` : ''}${a.note ? ` ${esc(a.note)}` : ''}</div>
    ${theirs}
    <div class="shot-acts"><button data-cap="after">Capture again</button></div></div>`;
}
// wire one screenHtml: the wipe (slider, or dragging on the picture) and the capture buttons
function mountScreen(host, f, rerender) {
  host.innerHTML = screenHtml(f);
  const cmp = host.querySelector('.shot-cmp'), range = host.querySelector('.shot-range');
  const set = (v) => { v = Math.max(0, Math.min(100, v)); cmp.style.setProperty('--pos', v + '%'); if (range) range.value = v; };
  range?.addEventListener('input', () => set(+range.value));
  if (range) cmp.addEventListener('pointermove', (e) => { if (e.buttons !== 1 && e.pointerType === 'mouse') return; const r = cmp.getBoundingClientRect(); set(((e.clientX - r.left) / r.width) * 100); });
  host.querySelectorAll('[data-cap]').forEach((b) => b.addEventListener('click', async () => {
    const which = b.dataset.cap;
    b.disabled = true; b.textContent = 'Capturing… (up to a minute)';
    try {
      const r = await api(`/api/flags/${f.id}/capture${which === 'before' ? '?which=before' : ''}`, {});
      toast(r?.file ? `Captured the screen ${which === 'before' ? 'as it is now' : 'after the fix'}.` : `No picture: ${firstLine(r?.note || '')}`);
    } catch (e) { toast(e.message); }
    ui.flagSig = ''; await pollFlags();
    rerender(flags.find((x) => x.id === f.id) || f);
  }));
}

// A done flag with no commit naming it (or one stalled in progress): its change, if any, is in
// the working tree, as on the phone.

async function looksGood(f) {
  try { await api(`/api/flags/${f.id}`, { reviewed: true }); } catch (e) { return alert(e.message); }
  ui.flagSig = ''; await pollFlags();
  toast('Approved. It is in Closed now.');
}

// Not quite: back to the agent as open, with your note in the thread (the phone sends the same text)
function notQuite(f) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'ask flagdlg';
    dlg.innerHTML = `<form><h3>Not quite</h3><p class="where">${esc(anchorLabel(f.anchor))}</p>
      <label>What is still wrong <textarea name="t" rows="5" required placeholder="What should be different?"></textarea></label>
      <p class="hint">The flag goes back to the agent as open, with this note and ${f.commit ? `commit ${esc(f.commit.hash)}` : 'the change'} in its thread.</p>
      <menu><button type="button" data-a="cancel">Cancel</button><button type="submit" value="open" class="primary">Reopen the flag</button></menu></form>`;
    document.body.appendChild(dlg);
    const finish = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.querySelector('[data-a=cancel]').addEventListener('click', () => finish(false));
    dlg.addEventListener('cancel', () => finish(false));
    dlg.querySelector('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const t = String(new FormData(e.target).get('t') || '').trim();
      if (!t) return;
      try { await api(`/api/flags/${f.id}`, { reply: `Not quite (after ${f.commit?.hash || 'the change'}): ${t}`, status: 'open' }); } catch (err) { return alert(err.message); }
      finish(true);
      ui.flagSig = ''; await pollFlags();
      toast('Sent back: the flag is open again.');
    });
    dlg.showModal();
    dlg.querySelector('textarea').focus();
  });
}

async function compareFlag(f) {
  // a fix is reviewed as the phone reviews it: the commit that names the flag, every document it touched
  if (f.commit) return openDayDiff({ commit: f.commit.hash, flag: f });
  if (wantsPending(f)) return openDayDiff({ pending: true, flag: f });
  const n = flagNode(f);
  if (!n) return alert(`${f.anchor.doc.qn} is no longer in the project.`);
  const kind = diagramKind(n);
  const qn = kind === 'domainmodel' ? f.anchor.doc.module : n.qualifiedName;
  const before = f.commit ? `${f.commit.hash}^` : (await api(`/api/revat?time=${encodeURIComponent(f.created)}`)).rev;
  const dlg = document.createElement('dialog');
  dlg.className = 'cmpdlg';
  const what = f.commit ? `the commit before ${f.commit.hash} (${esc(f.commit.subject)})` : `the last commit before the flag (${esc(before || '?')})`;
  dlg.innerHTML = `<div class="cmp-head"><h3>Before / after · ${esc(anchorLabel(f.anchor))}</h3>
      <span class="seg">${PV_KINDS.has(kind) ? '<button data-v="preview">Preview</button>' : ''}<button data-v="diagram">Diagram</button><button data-v="mdl">Text</button></span><button data-a="follow" title="Not right yet? Raise a new flag on the same element, linked to this one">⚑ Follow-up</button><button data-a="close">Close</button></div>
    <p class="muted cmp-sub">Before: ${what}. After: the model now. <span class="key"><i class="k-new"></i>added <i class="k-chg"></i>changed <i class="k-del"></i>removed <i class="k-anc"></i>flagged</span></p>
    <div class="cmp-body" data-v="diagram"><div class="empty spin">Loading</div></div><div class="cmp-body" data-v="mdl"><div class="empty spin">Loading</div></div><div class="cmp-body cmp-pv" data-v="preview"></div>`;
  document.body.appendChild(dlg);
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.querySelector('[data-a=close]').addEventListener('click', close);
  dlg.addEventListener('cancel', close);
  dlg.querySelector('[data-a=follow]').addEventListener('click', () => {
    close();
    flagDialogCore({ doc: f.anchor.doc, sel: f.anchor.element ? { element: f.anchor.element } : null, also: f.also || [], where: `${anchorLabel(f.anchor)} · follow-up to ${f.id}`,
      context: { from: `follow-up to ${f.id}`, commits: f.commit ? [f.commit.hash] : [], before: f.commit ? f.commit.hash + '^' : null },
      prefill: { note: `Follow-up to ${f.id} (“${firstLine(f.note)}”): `, kind: f.kind } });
  });
  const show = (v) => {
    dlg.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    dlg.querySelectorAll('.cmp-body').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  };
  dlg.querySelector('.seg').addEventListener('click', (e) => e.target.dataset.v && show(e.target.dataset.v));
  const diagrams = DIAGRAM.has(n.type) && before;
  show(diagrams ? (PV_KINDS.has(kind) ? 'preview' : 'diagram') : 'mdl');
  if (!diagrams) dlg.querySelector('[data-v=diagram]').disabled = true;
  dlg.showModal();

  currentMdl(f).then((now) => { dlg.querySelector('.cmp-body[data-v=mdl]').innerHTML = diffTable(f.snapshot, now); })
    .catch((e) => { dlg.querySelector('.cmp-body[data-v=mdl]').innerHTML = `<div class="empty">${esc(e.message)}</div>`; });
  if (!diagrams) return;
  const host = dlg.querySelector('.cmp-body[data-v=diagram]');
  try {
    const [b, a] = await Promise.all([
      api(`/api/unit?kind=${kind}&qn=${encodeURIComponent(qn)}&rev=${encodeURIComponent(before)}`).catch((e) => ({ missing: true, error: e.message })),
      api(`/api/unit?kind=${kind}&qn=${encodeURIComponent(qn)}`),
    ]);
    const fake = { finalDoc: a.doc, objects: null, ek: editKind(n), handles: null, pview: null };
    if (PV_KINDS.has(kind)) mountCompare(dlg.querySelector('.cmp-body[data-v=preview]'), { before: b.doc || null, after: a.doc, kind, api, revBefore: before, layout: sideLayout() });
    renderCompare(host, kind, b.doc || null, a.doc, (A) => { Object.assign(fake, { objects: A.objects, pview: A.host }); return f.anchor.element ? anchorObjectId(fake, f.anchor.element) : null; });
  } catch (e) { host.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

export { diffTable, POSITIONAL, PV_KINDS, renderCompare, hasScreen, mountScreen, looksGood, notQuite, compareFlag };

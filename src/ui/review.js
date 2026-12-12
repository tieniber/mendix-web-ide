// MxReview: a read-only review of the model changes between two versions of a Mendix app.
// Forked from the toolkit web IDE's phone review (m/m.js). Its answers come by the same /api/...
// URLs the web IDE asks its server for, so the renderers are unchanged. In a review file they were
// captured by the generator (src/gen/static.mjs) into the block #mxr-data and nothing is fetched;
// opened from the mxreview command, a local server (src/server.mjs) answers them as they are asked.
import { buildSteps, diffSteps, diffLines, domainText, foldSteps, FOLD_MIN } from './steps.js';
import { flowVisual, domainVisual, pageVisual, enumVisual } from './visual.js';
import { mountCompare } from './preview.js';
import { pageDiff } from './pagetree.js';
import { setLanguage } from './text.js';
import { FLOW_KINDS, PREVIEW_KINDS, PICTURE_KINDS, viewOf, badgeOf } from './kinds.js';
import { settingsVisual, navigationVisual, projectSecurityVisual, moduleSecurityVisual } from './config.js';
import { patch } from './delta.js';
import { stable } from './canon.js';
import { esc, oneLine, plural } from './util.js';
import { on, sweepActs, sheetOpen } from './act.js';
import { detailSheet, stepRow, widgetSheet } from './sheets.js';
import { docBadge, countBadge, budgetNote, commitsHtml, setAsideHtml } from './summary.js';
import { foldPref, isSeen, setSeen } from './prefs.js';

const DATA = await loadData();
const $app = document.getElementById('app');

const enc = encodeURIComponent;

// ---------------------------------------------------------------- plumbing

// The captured answers, as the generator wrote them: gzip + base64 by default, plain JSON with
// --no-compress. Unpacked by the browser itself (DecompressionStream), nothing fetched from a server.
async function loadData() {
  const srv = document.getElementById('mxr-server');
  if (srv) return { server: JSON.parse(srv.textContent) };
  const el = document.getElementById('mxr-data');
  if (el.dataset.encoding !== 'gzip+base64') return JSON.parse(el.textContent);
  if (typeof DecompressionStream === 'undefined') {
    document.getElementById('app').innerHTML = '<div class="empty">This browser cannot unpack the review (it needs DecompressionStream: Chrome or Edge 80+, Safari 16.4+, Firefox 113+).</div>';
    throw new Error('no DecompressionStream');
  }
  const bin = await (await fetch('data:application/octet-stream;base64,' + el.textContent.trim())).blob();
  return JSON.parse(await new Response(bin.stream().pipeThrough(new DecompressionStream('gzip'))).text());
}

// The captured answers. A URL the generator did not capture is "not in this review". An old-side
// answer may be stored as a delta from its new side (src/ui/delta.js): rebuilt once, on first use.
const rebuilt = new Map();
function resolve(url) {
  const v = DATA.api[url];
  if (!v || !v['~of']) return v;
  if (!rebuilt.has(url)) rebuilt.set(url, structuredClone(patch(resolve(v['~of']), v['~delta'] ?? undefined)));
  return rebuilt.get(url);
}
const fetched = new Map();
async function api(url) {
  if (DATA.server) {
    // relative to the review's own address (…/r/<id>/), which the server answers under api/…
    if (!fetched.has(url)) fetched.set(url, fetch(url.slice(1)).then(async (r) => {
      if (r.status === 404) throw new Error('not in this review');
      if (!r.ok) throw new Error((await r.text()) || `the MxReview server answered ${r.status}`);
      return r.json();
    }).catch((e) => { fetched.delete(url); throw e.name === 'TypeError' ? new Error('MxReview is no longer running: start it again') : e; }));
    const v = await fetched.get(url);
    if (v && v.$error) throw new Error(v.$error);
    return v;
  }
  if (!Object.prototype.hasOwnProperty.call(DATA.api, url)) throw new Error('not captured in this review');
  const v = resolve(url);
  if (v && v.$error) throw new Error(v.$error);
  return v;
}

const FLOWS = FLOW_KINDS, PV = PREVIEW_KINDS, PICTURE = PICTURE_KINDS;
const svg = (d, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const I = { chev: 'M9 6l6 6-6 6', down: 'M6 9l6 6 6-6', up: 'M6 15l6-6 6 6' };

// ---------------------------------------------------------------- the review state
// open: the cards opened; mode: each card's tab; diffs: each card's drawn tab ({ html, count, mode });
// vis: each card's live picture element, kept so it survives a redraw; unfolded: the folds opened
// in each card's Steps; groups: the foldable groups open in the summary; query: the find box.
const review = { data: null, open: new Set(), mode: new Map(), diffs: new Map(), vis: new Map(), unfolded: new Map(), groups: {}, query: '' };
const fileDoc = (x) => ({ ...x, kind: 'file', qn: x.path, file: true });
// cards are numbered: model documents from 0, other files from 1000
const docAt = (i) => (i >= 1000 ? fileDoc(review.data.files[i - 1000]) : review.data.docs[i]);
const allDocs = () => [...review.data.docs.map((d, i) => [d, i]), ...review.data.files.map((x, i) => [fileDoc(x), 1000 + i])];

document.addEventListener('change', (e) => {
  const box = e.target.closest?.('[data-seen]');
  if (!box) return;
  const i = Number(box.dataset.seen);
  setSeen(docAt(i), box.checked);
  if (box.checked) review.open.delete(i);
  renderCard(i);
});

// ---------------------------------------------------------------- drawing the page

function renderReview() {
  const c = review.data;
  const docs = c.docs, files = c.files;
  const srv = DATA.server;
  let h = `<header class="hd">${srv ? `<a class="ib" href="${esc(srv.back)}" title="Pick other versions" aria-label="Pick other versions">${svg('M15 6l-6 6 6 6')}</a>` : '<span class="logo" style="margin-right:4px">MX</span>'}<div class="t"><b>${esc(c.title || 'Model changes')}</b><small>${esc(c.repo || '')} · ${esc(c.baseRef || 'base')} ← ${esc(c.headRef || 'head')} · ${c.short}</small></div>${srv?.refresh ? `<button class="hbtn" ${on(refresh)} title="Read the files on disk again, after saving in Studio Pro">Refresh</button>` : ''}${srv ? `<a class="hbtn" href="${esc(srv.save)}" download title="One HTML file with this review, to share or keep">Save as file</a>` : ''}<span class="seencnt">${seenLine()}</span></header>`;
  h += '<div class="wrap" style="padding:12px 0 4px">';
  const byKind = new Map();
  for (const d of docs) byKind.set(d.kind, (byKind.get(d.kind) || 0) + 1);
  h += `<div class="card" style="flex-direction:column;gap:4px"><span class="ttl">${plural(docs.length, 'model document')} changed${files.length ? `, ${plural(files.length, 'other file')}` : ''}</span>
    <span class="small muted">${[...byKind].map(([k, n]) => `${docBadge(k)} ${n}`).join(' &nbsp; ') || 'No model documents changed.'}</span>
    ${budgetNote(c.budget)}
    <span class="small muted">Compared: merge base ${esc(String(c.parent || '').slice(0, 7))} → ${esc(c.short)}. Generated ${esc(new Date(c.generated || Date.now()).toLocaleString())}${c.mxcli ? ` · MDL by mxcli ${esc(c.mxcli)}` : ' · no MDL (mxcli not available)'}.</span>
    ${commitsHtml(c, review.groups)}</div>`;
  if (docs.length + files.length > 1) h += `<div class="find"><input type="search" id="find" placeholder="Find a document: name, module or type  ( / )" value="${esc(review.query)}" autocomplete="off" spellcheck="false" aria-label="Find a document"><span class="small muted" id="findn"></span></div>`;
  let mod = null;
  docs.forEach((d, i) => {
    if (d.module !== mod) { mod = d.module; h += `<div class="sec" data-sec="${esc(mod)}">${esc(mod)}</div>`; }
    h += docCardHtml(d, i);
  });
  if (!docs.length) h += '<div class="empty">No model documents changed.</div>';
  if (files.length) {
    h += `<div class="sec" data-sec="(files)">Other files · ${files.length}</div>`;
    files.forEach((x, i) => { h += docCardHtml(fileDoc(x), 1000 + i); });
  }
  h += setAsideHtml(c, review.groups);
  h += '</div>';
  $app.innerHTML = h;
  for (const g of $app.querySelectorAll('details[data-g]')) g.addEventListener('toggle', () => { review.groups[g.dataset.g] = g.open; });
  for (const i of review.vis.keys()) mountVis(i);
  applyFind();
  sweep();
  for (const [d, i] of allDocs()) if (review.open.has(i)) loadDiff(d, i);
}

// One card drawn again in place, the rest of the page left as it is: opening, closing, a tab, a
// fold or a seen mark only changes its own card.
function renderCard(i) {
  const old = document.getElementById(`doc-${i}`);
  if (!old) return renderReview();
  const d = docAt(i);
  const t = document.createElement('template');
  t.innerHTML = docCardHtml(d, i).trim();
  const el = t.content.firstElementChild;
  el.hidden = old.hidden; // as the find box left it
  old.replaceWith(el);
  mountVis(i);
  const n = $app.querySelector('.seencnt');
  if (n) n.textContent = seenLine();
  sweep();
  if (review.open.has(i)) loadDiff(d, i);
}

// a card's live picture, back in its place after a redraw
function mountVis(i) {
  const m = document.querySelector(`#doc-${i} .vis-mount`);
  const v = review.vis.get(i);
  if (m && v) m.appendChild(v);
}
const sweep = () => sweepActs(() => [...review.vis.values(), ...[...review.diffs.values()].map((x) => x.html)]);
const seenLine = () => { const all = allDocs(); return `${all.filter(([d]) => isSeen(d)).length}/${all.length} seen`; };

// ---------------------------------------------------------------- find a document
// Every word typed must appear in the document's name, path, module, type or status. Cards are
// hidden in place (no redraw), so typing keeps its focus; a module heading with nothing left goes too.
function applyFind() {
  const words = review.query.toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0, all = 0;
  const left = new Map();
  for (const el of $app.querySelectorAll('.doc[data-q]')) {
    const hit = words.every((w) => el.dataset.q.includes(w));
    el.hidden = !hit; all++; if (hit) shown++;
    if (hit) left.set(el.dataset.s, true);
  }
  for (const s of $app.querySelectorAll('.sec[data-sec]')) s.hidden = !!words.length && !left.has(s.dataset.sec);
  const n = $app.querySelector('#findn');
  if (n) n.textContent = words.length ? `${shown} of ${all}` : '';
}
document.addEventListener('input', (e) => { if (e.target.id === 'find') { review.query = e.target.value; applyFind(); } });
document.addEventListener('keydown', (e) => {
  const find = $app.querySelector('#find');
  if (!find) return;
  if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') && !sheetOpen()) { e.preventDefault(); find.focus(); find.select(); }
  else if (e.key === 'Escape' && document.activeElement === find && find.value) { find.value = ''; review.query = ''; applyFind(); }
});

// ---------------------------------------------------------------- a document's card

const STATUS_WORD = { A: 'added', M: 'changed', D: 'deleted' };
function docCardHtml(d, i) {
  const isOpen = review.open.has(i);
  const diff = review.diffs.get(i);
  const seen = isSeen(d);
  const q = [d.qn, d.path, d.kind, d.module, badgeOf(d.kind)[0], STATUS_WORD[d.status]].filter(Boolean).join(' ').toLowerCase();
  return `<div class="doc${seen ? ' seen' : ''}" id="doc-${i}" data-q="${esc(q)}" data-s="${esc(d.file ? '(files)' : d.module)}"><button class="h" aria-expanded="${isOpen}" ${on(() => { isOpen ? review.open.delete(i) : review.open.add(i); renderCard(i); })}>
    ${d.file ? '<span class="dk" style="background:#64748b">F</span>' : docBadge(d.kind)}
    <span class="b"><b>${esc(d.file ? d.path.split('/').pop() : d.qn)}</b><small>${esc(d.file ? d.path : d.kind)} · ${STATUS_WORD[d.status] || d.status}${d.notCaptured ? ' · <span style="color:#b45309">not captured</span>' : d.previewPartial ? ' · <span style="color:#b45309" title="The review hit its size limit: some layouts or snippets this page draws are placeholders">preview partial</span>' : ''}</small></span>
    <span class="cnt">${diff ? diff.count : ''}</span><label class="seenbox" title="Mark seen: kept in this browser, per exact content" onclick="event.stopPropagation()"><input type="checkbox" data-seen="${i}" ${seen ? 'checked' : ''}> Seen</label><span class="chev">${svg(isOpen ? I.up : I.down, 18)}</span></button>
    ${isOpen ? `<div class="body" id="diff-${i}">${diff ? diff.html : '<div class="loading">Drawing…</div>'}</div>` : ''}
  </div>`;
}

// ---------------------------------------------------------------- a card's tabs
// Every card has the same tabs where they apply: Preview (pages), the picture (named Structure
// next to a Preview, Overview for the configuration documents) and Steps (flows) or Text. Flows
// open on their steps, pages on the preview, the rest on the picture or text.

const CONFIG = { settings: settingsVisual, navigation: navigationVisual, projectsecurity: projectSecurityVisual, modulesecurity: moduleSecurityVisual };
// what each kind's picture tab draws (kinds.js `view`)
const VISUAL = { flow: flowVisual, domain: domainVisual, enum: enumVisual, preview: pageVisual };
const visualOf = (kind) => (viewOf(kind) === 'overview' ? CONFIG[kind] : VISUAL[viewOf(kind)]);
const defaultMode = (d) => (d.file ? 'diff' : PV.has(d.kind) ? 'preview' : PICTURE.has(d.kind) ? 'picture' : 'diff');
const modeOf = (d, i) => review.mode.get(i) || defaultMode(d);
// the view a mode is drawn by; Steps has its own Before / Changes / After modes
const viewFor = (d, mode) => (mode === 'preview' || mode === 'picture' ? mode : FLOWS.has(d.kind) && !d.file ? 'steps' : 'text');

function tabsHtml(d, i, mode) {
  if (!PICTURE.has(d.kind) || d.file) return '';
  const tab = (m, label, sel = mode === m) => `<button role="tab" aria-selected="${sel}" ${on(() => setMode(d, i, m))}>${label}</button>`;
  const picture = PV.has(d.kind) ? 'Structure' : viewOf(d.kind) === 'overview' ? 'Overview' : 'Picture';
  return `<div class="seg seg-top" role="tablist" style="position:static">${PV.has(d.kind) ? tab('preview', 'Preview') : ''}${tab('picture', picture)}${tab('diff', FLOWS.has(d.kind) ? 'Steps' : 'Text', mode !== 'picture' && mode !== 'preview')}</div>`;
}
function setMode(d, i, m) { review.mode.set(i, m); review.diffs.delete(i); loadDiff(d, i); }

async function unitAt(path, side) {
  try { return (await api(`/api/unitat?path=${enc(path)}&side=${side}`)).doc; } catch { return null; }
}
// the commits each side of a document is read at: none for a side it does not exist on
const sidesOf = (d) => ({ before: d.status === 'A' ? null : review.data.parent, after: d.status === 'D' ? null : review.data.hash });
const unitsOf = (d) => { const { before, after } = sidesOf(d); return Promise.all([before ? unitAt(d.path, before) : null, after ? unitAt(d.path, after) : null]); };

// any document as text: MDL from mxcli when it was captured, else its stored properties
async function textAt(d, side) {
  if (!side) return '';
  if (d.kind !== 'domainmodel') {
    try { const r = await api(`/api/describeat?side=${side}&kind=${enc(d.kind)}&qn=${enc(d.qn)}`); if (r.ok && r.text.trim()) return r.text; } catch { /* fall back */ }
  }
  const u = await unitAt(d.path, side);
  if (!u) return '';
  if (u.$Type === 'DomainModels$DomainModel') return domainText(u);
  // the same stable form that decides what changed, so a re-save that only reorders fields shows none
  return JSON.stringify(stable(u), null, 1);
}

// Each view draws a card's tab: { counts: { '+', '-', '~' }, html } and, for a live picture, el
// (mounted where the html has its .vis-mount).
const VIEWS = {
  // the page drawn in the app's theme, before and after, changed widgets outlined
  async preview(d, i) {
    const [bu, au] = await unitsOf(d);
    const { before, after } = sidesOf(d);
    const el = document.createElement('div');
    el.className = 'pv-host';
    const { counts: k } = mountCompare(el, { before: bu, after: au, kind: d.kind, api, revBefore: before, revAfter: after, layout: 'toggle', onPick: (id, side, ids) => widgetSheet(side === 'before' ? bu : au, id, ids) });
    // a changed widget may look the same (paging, a data source, an action): say what changed in it
    const wl = bu && au ? pageDiff(bu, au).widgets : [];
    if (wl.length) {
      const list = document.createElement('div');
      list.className = 'wchg';
      list.innerHTML = `<div class="small muted" style="padding:8px 4px 4px">Inside the changed widgets${wl.every((w) => !w.visible) ? ' (none of it shows in the picture)' : ''}:</div>` + wl.map((w, j) => `<button class="wrow" data-j="${j}"><b>${esc(w.name)}</b> <span class="muted">${esc(w.type)}</span><span class="dt">${esc(w.rows.slice(0, 3).map(([kk, b, a]) => `${kk}: ${oneLine(String(b ?? '—'), 30)} → ${oneLine(String(a ?? '—'), 30)}`).join(' · '))}${w.rows.length > 3 ? ` · ${w.rows.length - 3} more` : ''}</span></button>`).join('');
      list.addEventListener('click', (e) => { const b = e.target.closest('.wrow'); if (b) { const w = wl[+b.dataset.j]; detailSheet({ title: w.name, kind: w.type, op: '~', rows: w.rows }); } });
      el.appendChild(list);
    }
    return { el, counts: k && { '+': k.added, '-': k.removed, '~': k.changed }, html: `<div class="vis-mount" data-i="${i}"></div>` };
  },

  // the document's own picture: a flow diagram, the domain model, a page's structure, an overview
  async picture(d, i) {
    const [bu, au] = await unitsOf(d);
    const v = visualOf(d.kind)(bu, au, detailSheet);
    return { el: v.el, counts: v.counts, html: `<div class="vis-mount" data-i="${i}"></div>` };
  },

  // a flow's steps in order, Before / Changes / After; in Changes, runs of unchanged steps fold away
  // (a long flow with one change reads as that change)
  async steps(d, i, mode) {
    const [bu, au] = await unitsOf(d);
    const ds = diffSteps(buildSteps(bu), buildSteps(au));
    const counts = { '+': 0, '-': 0, '~': 0 };
    for (const s of ds) if (s.op) counts[s.op]++;
    const shown = mode === 'diff' ? ds : mode === 'before' ? ds.filter((s) => s.op !== '+').map((s) => (s.op === '~' ? { ...s.before, op: '' } : { ...s, op: '' })) : ds.filter((s) => s.op !== '-').map((s) => ({ ...s, op: '' }));
    const tabs = [['before', 'Before'], ['diff', 'Changes'], ['after', 'After']].map(([m, label]) => `<button role="tab" aria-selected="${mode === m}" ${on(() => setMode(d, i, m))}>${label}</button>`).join('');
    const changed = ds.some((s) => s.op);
    const folding = mode === 'diff' && foldPref() && changed;
    const rows = folding ? foldSteps(shown, review.unfolded.get(i) || new Set()) : shown;
    const openFold = (key) => on(() => { if (!review.unfolded.has(i)) review.unfolded.set(i, new Set()); review.unfolded.get(i).add(key); review.diffs.delete(i); loadDiff(d, i); });
    const foldSwitch = mode === 'diff' && changed && shown.length > FOLD_MIN
      ? `<label class="foldsw small"><input type="checkbox" ${foldPref() ? 'checked' : ''} ${on(switchFolding)}> Collapse unchanged steps</label>` : '';
    let html = `<div class="seg" role="tablist" style="position:static">${tabs}</div>${foldSwitch}<div class="steps">${rows.map((s) => (s.fold
      ? `<button class="step-fold" style="padding-left:${14 + s.depth * 20}px" ${openFold(s.key)}>⋯ ${plural(s.n, 'unchanged step')}<span class="muted"> · show</span></button>`
      : stepRow(s))).join('')}</div>`;
    if (!changed) html += '<div class="loading">Only positions or layout changed: no step differs.</div>';
    return { counts, html };
  },

  // the two versions as text, line by line: an other file, MDL, or the stored properties
  async text(d) {
    const { before, after } = sidesOf(d);
    let a, b;
    if (d.file) {
      const [x, y] = await Promise.all([before ? api(`/api/fileat?path=${enc(d.path)}&side=${before}`) : { text: '' }, after ? api(`/api/fileat?path=${enc(d.path)}&side=${after}`) : { text: '' }]);
      if (x.binary || y.binary) return { html: '<div class="loading">A binary file.</div>' };
      a = x.text || ''; b = y.text || '';
    } else [a, b] = await Promise.all([textAt(d, before), textAt(d, after)]);
    const lines = diffLines(a, b);
    const counts = { '+': lines.filter((l) => l.op === '+').length, '-': lines.filter((l) => l.op === '-').length };
    return { counts, html: `<div class="ld">${lines.map((l) => `<div class="${{ '+': 'a', '-': 'd', fold: 'f', '': '' }[l.op] ?? ''}">${esc(l.text) || ' '}</div>`).join('')}</div>` };
  },
};

// The folding switch holds for every flow: their Changes tabs are drawn again.
function switchFolding() {
  foldPref(!foldPref());
  review.unfolded.clear();
  for (const [j, x] of [...review.diffs]) if (x.mode === 'diff' && viewFor(docAt(j), 'diff') === 'steps') { review.diffs.delete(j); if (review.open.has(j)) loadDiff(docAt(j), j); }
}

const loading = new Map(); // card → the mode being drawn, so a redraw does not start it twice
async function loadDiff(d, i) {
  const mode = modeOf(d, i);
  if (review.diffs.get(i)?.mode === mode || loading.get(i) === mode) return;
  let r;
  if (d.notCaptured) r = { html: `<div class="empty">Not captured: this review stays under ${esc(review.data.budget?.maxMb ?? '?')} MB, and this one did not fit. Run MxReview with a larger <code>--max-mb</code> to include it.</div>` };
  else {
    loading.set(i, mode);
    try { r = await VIEWS[viewFor(d, mode)](d, i, mode); } catch (e) { r = { html: `<div class="loading">Could not load the diff: ${esc(e.message)}</div>` }; }
    loading.delete(i);
    if (modeOf(d, i) !== mode) return; // another tab was picked meanwhile
  }
  if (r.el) review.vis.set(i, r.el); else review.vis.delete(i);
  review.diffs.set(i, { html: (d.notCaptured ? '' : tabsHtml(d, i, mode)) + r.html, count: countBadge(r.counts), mode });
  renderCard(i);
}

// ---------------------------------------------------------------- served locally

// Uncommitted changes: read the working tree again (the server reopens this review), then redraw.
async function refresh(el) {
  el.disabled = true;
  el.textContent = 'Reading…';
  const r = await fetch(DATA.server.refresh, { method: 'POST' }).catch(() => null);
  if (!r || !r.ok) { el.textContent = 'Refresh failed'; el.title = r ? await r.text() : 'MxReview is no longer running'; return; }
  location.reload();
}
// Tells the server this page is still open: it stops by itself a while after the last one closes.
if (DATA.server?.ping) {
  const ping = () => fetch(DATA.server.ping, { method: 'POST' }).catch(() => {});
  ping();
  setInterval(ping, 10000);
}

// ---------------------------------------------------------------- start

review.data = await api('/api/review');
setLanguage(review.data.language);
document.title = `${review.data.title || 'Model changes'} · MxReview`;
if (review.data.docs.length === 1) review.open.add(0);
renderReview();

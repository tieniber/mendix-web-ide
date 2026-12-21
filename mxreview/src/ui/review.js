// MxReview: a read-only review of the model changes between two versions of a Mendix app.
// The cards, views and sheets are shared with the phone IDE (shared/review/). Its answers come by the
// same /api/... URLs the web IDE asks its server for. In a review file they were
// captured by the generator (src/gen/static.mjs) into the block #mxr-data and nothing is fetched;
// opened from the mxreview command, a local server (src/server.mjs) answers them as they are asked.
import { setLanguage } from '../../../shared/language.js';
import './device-prefs.js';
import { badgeOf } from '../../../shared/kinds.js';
import { esc, plural } from '../../../shared/util.js';
import { on, openSheet, sweepActs, sheetOpen, handlerCount } from '../../../shared/review/act.js';
import { docBadge, countBadge, docCardHtml, fileDoc, svg, STATUS_WORD } from '../../../shared/review/card.js';
import { budgetNote, commitsHtml, setAsideHtml } from './summary.js';
import { foldPref } from '../../../shared/review/fold.js';
import { isSeen, setSeen } from './prefs.js';
import { loadData, makeApi } from './data.js';
import { makeViews, defaultMode, viewFor } from '../../../shared/review/views.js';
import { flagSheet, closeButton } from '../../../shared/review/sheets.js';
import { redact } from '../../../shared/redact.js';
import { unitText } from '../../../shared/text.js';
import { showProgress } from './progress.js';
import { makeHost } from './host.js';

const DATA = await loadData();
const api = makeApi(DATA);
const $app = document.getElementById('app');
// Studio Pro showing the page: documents, histories and editors open in tabs of their own
const host = makeHost(DATA.server);
globalThis.mxreviewDebug = { handlers: handlerCount };
// opened in the background (the Studio Pro extension): how far the reading has come, until it is read
if (DATA.server?.progress) {
  await showProgress($app, DATA.server.progress, {
    title: 'Loading the review…', what: 'the changes',
    steps: { start: ['Starting', [0, 3]], listing: ["Listing the model's files", [3, 40]], model: ['Reading the model', [40, 85]], changes: ['Finding what changed', [85, 88]], compare: ['Comparing the changed documents', [88, 100]] },
  });
}

// ---------------------------------------------------------------- the review state
// open: the cards opened; mode: each card's tab; diffs: each card's drawn tab ({ html, count, mode });
// vis: each card's live picture element, kept so it survives a redraw; unfolded: the folds opened
// in each card's Steps; groups: the foldable groups open in the summary; query: the find box.
// only: the one card shown, in a tab of its own (#doc=<path>)
const review = { data: null, only: null, open: new Set(), mode: new Map(), diffs: new Map(), vis: new Map(), unfolded: new Map(), groups: {}, query: '' };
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
  if (review.only != null) return renderOnly();
  let h = `<header class="hd">${srv ? `<a class="ib" href="${esc(srv.back)}" ${host ? on(() => host({ open: 'picker' })) : ''} title="Pick other versions" aria-label="Pick other versions">${svg('M15 6l-6 6 6 6')}</a>` : '<span class="logo" style="margin-right:4px">MX</span>'}<div class="t"><b>${esc(c.title || 'Model changes')}</b><small>${esc(c.repo || '')} · ${esc(c.baseRef || 'base')} ← ${esc(c.headRef || 'head')} · ${c.short}</small></div>${srv?.refresh ? `<button class="hbtn" ${on(refresh)} title="Read the files on disk again, after saving in Studio Pro">Refresh</button>` : ''}${srv ? `<a class="hbtn" href="${esc(srv.save)}" download title="One HTML file with this review, to share or keep">Save as file</a>` : ''}<span class="seencnt">${seenLine()}</span></header>`;
  h += '<div class="wrap" style="padding:12px 0 4px">';
  const byKind = new Map();
  for (const d of docs) byKind.set(d.kind, (byKind.get(d.kind) || 0) + 1);
  h += `<div class="card" style="flex-direction:column;gap:4px"><span class="ttl">${plural(docs.length, 'model document')} changed${files.length ? `, ${plural(files.length, 'other file')}` : ''}</span>
    <span class="small muted">${[...byKind].map(([k, n]) => `${docBadge(k)} ${n}`).join(' &nbsp; ') || 'No model documents changed.'}</span>
    ${budgetNote(c.budget)}
    <span class="small muted">Compared: merge base ${esc(String(c.parent || '').slice(0, 7))} → ${esc(c.short)}. Generated ${esc(new Date(c.generated || Date.now()).toLocaleString())}.</span>
    ${commitsHtml(c, review.groups)}</div>`;
  if (docs.length + files.length > 1) h += `<div class="find"><input type="search" id="find" placeholder="Find a document: name, module or type  ( / )" value="${esc(review.query)}" autocomplete="off" spellcheck="false" aria-label="Find a document"><span class="small muted" id="findn"></span></div>`;
  let mod = null;
  docs.forEach((d, i) => {
    if (d.module !== mod) { mod = d.module; h += `<div class="sec" data-sec="${esc(mod)}">${esc(mod)}</div>`; }
    h += cardHtml(d, i);
  });
  if (!docs.length) h += '<div class="empty">No model documents changed.</div>';
  if (files.length) {
    h += `<div class="sec" data-sec="(files)">Other files · ${files.length}</div>`;
    files.forEach((x, i) => { h += cardHtml(fileDoc(x), 1000 + i); });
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

// One document in a tab of its own: its card, open, under a header naming the review it is from.
function renderOnly() {
  const c = review.data, i = review.only, d = docAt(i);
  $app.innerHTML = `<header class="hd"><span class="logo" style="margin-right:4px">MX</span><div class="t"><b>${esc(d.file ? d.path : d.qn)}</b><small>${esc(c.repo || '')} · ${esc(c.baseRef || 'base')} ← ${esc(c.headRef || 'head')} · ${c.short}</small></div></header>
    <div class="wrap" style="padding:12px 0 4px">${cardHtml(d, i)}</div>`;
  mountVis(i);
  sweep();
  loadDiff(d, i);
}

// One card drawn again in place, the rest of the page left as it is: opening, closing, a tab, a
// fold or a seen mark only changes its own card.
function renderCard(i) {
  const old = document.getElementById(`doc-${i}`);
  if (!old) return renderReview();
  if (review.only != null) review.open.add(i); // the card a tab is for stays open
  const d = docAt(i);
  const t = document.createElement('template');
  t.innerHTML = cardHtml(d, i).trim();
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

function cardHtml(d, i) {
  const diff = review.diffs.get(i), seen = isSeen(d);
  const q = [d.qn, d.path, d.kind, d.module, badgeOf(d.kind)[0], STATUS_WORD[d.status]].filter(Boolean).join(' ').toLowerCase();
  return docCardHtml(d, i, {
    isOpen: review.open.has(i),
    toggle: () => { review.open.delete(i) || review.open.add(i); renderCard(i); },
    count: diff?.count,
    cls: seen ? 'seen' : '',
    attrs: `data-q="${esc(q)}" data-s="${esc(d.file ? '(files)' : d.module)}"`,
    note: d.notCaptured ? ' · <span style="color:#b45309">not captured</span>' : d.previewPartial ? ' · <span style="color:#b45309" title="The review hit its size limit: some layouts or snippets this page draws are placeholders">preview partial</span>' : '',
    side: `${host && review.only == null ? `<span class="optab" role="button" tabindex="0" title="Open in a tab of its own" aria-label="Open ${esc(d.qn)} in a tab of its own" ${on(() => openTab(d))}>${svg('M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5', 16)}</span>` : ''}<label class="seenbox" title="Mark seen: kept in this browser, per exact content" onclick="event.stopPropagation()"><input type="checkbox" data-seen="${i}" ${seen ? 'checked' : ''}> Seen</label>`,
    body: `${toolsHtml(d)}${diff ? diff.html : '<div class="loading">Drawing…</div>'}`,
  });
}

// a card's buttons: flag it, and in Studio Pro open it in a tab of its own, its history, its editor
function toolsHtml(d) {
  const b = [];
  if (flagger(d)) b.push(`<button class="btn" title="Leave a note on this document, for an agent or a colleague to act on" ${on(() => flagDoc(d))}>⚑ Flag this document</button>`);
  if (host && !d.file) {
    if (d.status !== 'D') b.push(`<button class="btn" title="Open this document's editor in Studio Pro" ${on(() => host({ edit: { path: d.path, qn: d.qn } }))}>Open in Studio Pro</button>`);
    b.push(`<button class="btn" title="Every version of this document, in a new tab" ${on(() => host({ open: 'history', doc: d.path, title: d.qn }))}>History</button>`);
  }
  if (host && review.only == null) b.push(`<button class="btn" title="This document alone, in a new tab" ${on(() => openTab(d))}>Open in new tab</button>`);
  return b.length ? `<div class="tools">${b.join('')}</div>` : '';
}
const openTab = (d) => host({ open: 'doc', review: DATA.server.id, path: d.path, title: d.file ? d.path.split('/').pop() : d.qn });
// in Studio Pro, a document a step or a widget refers to opens in its editor
const link = host ? (qn) => ({ qn, name: qn.split('.').pop(), type: review.data.docs.find((x) => x.qn === qn)?.kind, href: '#', label: `Open ${qn.split('.').pop()} in Studio Pro`, go: () => host({ edit: { qn, review: DATA.server.id } }) }) : undefined;

// ---------------------------------------------------------------- a card's tabs
// Every card has the same tabs where they apply: Preview (pages), the picture (named Structure
// next to a Preview, Overview for the configuration documents) and Steps (flows) or Text. Pages open
// on the preview, flows and the rest on the picture, or text where there is none.

const views = makeViews({ api });
const modeOf = (d, i) => review.mode.get(i) || defaultMode(d);
function setMode(d, i, m) { review.mode.set(i, m); review.diffs.delete(i); loadDiff(d, i); }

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
    r = await views.draw(d, {
      key: i, mode, before: d.status === 'A' ? null : review.data.parent, after: d.status === 'D' ? null : review.data.hash,
      flag: flagger(d), link, unfolded: review.unfolded.get(i), setMode: (m) => setMode(d, i, m), switchFolding,
      openFold: (key) => { if (!review.unfolded.has(i)) review.unfolded.set(i, new Set()); review.unfolded.get(i).add(key); review.diffs.delete(i); loadDiff(d, i); },
    });
    loading.delete(i);
    if (modeOf(d, i) !== mode) return; // another tab was picked meanwhile
  }
  if (r.el) review.vis.set(i, r.el); else review.vis.delete(i);
  review.diffs.set(i, { html: r.html, count: countBadge(r.counts), mode });
  renderCard(i);
}

// ---------------------------------------------------------------- flags
// Only a review opened on this machine takes flags: its server writes them into the app
// (src/flag.mjs). A saved file has no server and stays read-only.
function flagger(d) {
  if (!DATA.server?.flag || d.file) return undefined;
  return ({ element = null, label, snapshot }) => flagSheet(`${d.qn}${label ? ` › ${label}` : ''}`, async ({ kind, note }) => {
    const r = await fetch(DATA.server.flag, { method: 'POST', body: JSON.stringify({ path: d.path, kind, note, element, snapshot: snapshot?.slice(0, 60000) }) })
      .catch(() => { throw new Error('MxReview is no longer running: start it again'); });
    const v = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(v.error || `the MxReview server answered ${r.status}`);
    openSheet(`<h2>⚑ Flag raised</h2><div class="small mono">${esc(v.id)}</div><div class="small">Saved in the app's <code>docs/flags/</code>. It shows in the web IDE, and an agent picks it up with <code>/work-flags</code>.</div>${closeButton()}`);
  });
}
// the whole document: with its text as it is now (as it was, for a deleted one)
async function flagDoc(d) {
  const side = d.status === 'D' ? review.data.parent : review.data.hash;
  const doc = await api(`/api/unitat?path=${encodeURIComponent(d.path)}&side=${side}`).then((r) => r.doc, () => null);
  flagger(d)({ snapshot: doc ? unitText(redact(doc)) : '' });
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
// a tab for one document: #doc=<its path>
const only = decodeURIComponent((/^#doc=(.*)$/.exec(location.hash) || [])[1] || '');
if (only) {
  const hit = allDocs().find(([x]) => x.path === only);
  if (hit) { review.only = hit[1]; review.open.add(hit[1]); document.title = `${hit[0].file ? hit[0].path : hit[0].qn} · MxReview`; }
}
renderReview();

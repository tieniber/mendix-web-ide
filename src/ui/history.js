// MxReview's history page: every version of one document, oldest to newest, on a scrubber. Each
// stop shows that commit (its message, author, date) and what it changed in the document, drawn
// with the review's own views (src/ui/views.js): compared with the version before it, or with any
// version picked. Its answers come from the local server (src/gen/history.mjs).
import { setLanguage } from './text.js';
import { badgeOf } from './kinds.js';
import { esc, plural } from './util.js';
import { on, sweepActs, sheetOpen } from './act.js';
import { docBadge, countBadge } from './summary.js';
import { foldPref } from './prefs.js';
import { loadData, makeApi } from './data.js';
import { makeViews, defaultMode } from './views.js';

const DATA = await loadData();
const api = makeApi(DATA);
const $app = document.getElementById('app');

if (DATA.server?.progress) await showProgress(DATA.server.progress);
const H = await api('/api/history');
const views = makeViews({ api, mdl: () => !!H.mxcli });
setLanguage(H.language);
const d = { ...H.doc, file: false };
document.title = `${d.qn} · history · MxReview`;

// ---------------------------------------------------------------- state
// shown: the versions on the scrubber (re-saves only when asked for); at: the one selected (an index
// into shown); base: what it is compared with ('prev', or a version's rev); mode: the tab, kept
// while scrubbing; drawn: views already drawn, by what they compare (the newest few)
const S = { showResaved: false, shown: [], at: 0, base: 'prev', mode: defaultMode(d), unfolded: new Map(), drawn: new Map(), counts: new Map(), playing: null };
const resavedCount = H.versions.filter((v) => v.resaved).length;
function pickShown() {
  const cur = S.shown[S.at];
  S.shown = H.versions.filter((v) => S.showResaved || !v.resaved);
  const i = cur ? S.shown.indexOf(cur) : -1;
  S.at = i >= 0 ? i : S.shown.length - 1;
}
pickShown();
const fromHash = decodeURIComponent(location.hash.slice(1));
if (fromHash) {
  const i = S.shown.findIndex((v) => v.rev === fromHash || v.sha?.startsWith(fromHash));
  if (i >= 0) S.at = i;
}

const cur = () => S.shown[S.at];
// the version the selected one is compared with: the one before it on the whole list (a re-save
// hidden from the scrubber still counts), or the one picked
function baseOf(v) {
  if (S.base !== 'prev') return H.versions.find((x) => x.rev === S.base) || null;
  const i = H.versions.indexOf(v);
  return i > 0 ? H.versions[i - 1] : null;
}
const revOf = (v) => (v && !v.deleted ? v.rev : null);
const short = (v) => (v.worktree ? 'on disk' : v.sha.slice(0, 7));
const when = (t, style = 'medium') => { const x = new Date(t); return isNaN(x) ? '' : x.toLocaleString(undefined, { dateStyle: style, ...(style === 'medium' ? { timeStyle: 'short' } : {}) }); };

// ---------------------------------------------------------------- the page

function renderPage() {
  const [t, c] = badgeOf(d.kind);
  const first = H.versions[0], last = H.versions.at(-1);
  $app.innerHTML = `<header class="hd"><span class="logo" style="margin-right:4px">MX</span><div class="t"><b>${esc(d.qn)}</b><small>${esc(H.repo)} · history of the ${esc(d.kind)} · ${plural(H.versions.length, 'version')}${H.more ? ' (the newest)' : ''}</small></div></header>
  <div class="wrap" style="padding:12px 0 4px">
    <div class="card hist" style="flex-direction:column;align-items:stretch;gap:8px">
      <div class="small muted"><span class="dk" style="background:${c}">${esc(t)}</span> Changed in ${plural(H.versions.filter((v) => !v.worktree).length, 'commit')} from ${esc(when(first.at, 'medium'))} to ${esc(when(last.at, 'medium'))}${H.partial ? ' · the history was not fetched in full' : ''}.${resavedCount ? ` <label class="hs-re"><input type="checkbox" id="resaved" ${S.showResaved ? 'checked' : ''}> Show ${plural(resavedCount, 're-save')} (no change to the content)</label>` : ''}</div>
      <div class="hs" id="scrub"></div>
      <div id="commit"></div>
    </div>
    <div class="doc hs-doc"><div class="body" id="view"></div></div>
  </div>`;
  renderScrub();
  renderCommit();
  drawView();
}

// The scrubber: one stop per version, evenly spaced (a busy week reads as clearly as a quiet
// month), over a slider that keyboard and touch can move.
function renderScrub() {
  const n = S.shown.length;
  const pos = (i) => (n < 2 ? 50 : (i / (n - 1)) * 100);
  const base = baseOf(cur());
  const dots = S.shown.map((v, i) => {
    const k = S.counts.get(v.rev);
    const cls = ['hs-dot', i === S.at && 'sel', v === base && 'base', v.resaved && 'resaved', v.deleted && 'deleted', v.worktree && 'wt', k && k.sum === 0 && 'same'].filter(Boolean).join(' ');
    return `<button class="${cls}" style="left:${pos(i)}%" data-i="${i}" title="${esc(`${short(v)} · ${when(v.at)} · ${v.subject || ''}`)}" aria-label="${esc(`Version ${i + 1}: ${v.subject || ''}`)}"></button>`;
  }).join('');
  const el = $app.querySelector('#scrub');
  el.innerHTML = `<div class="hs-nav">
      <button class="hbtn" id="prev" ${S.at === 0 ? 'disabled' : ''} aria-label="Older version">‹</button>
      <span class="small"><b>${S.at + 1}</b> of ${n}</span>
      <button class="hbtn" id="next" ${S.at === n - 1 ? 'disabled' : ''} aria-label="Newer version">›</button>
      <button class="hbtn" id="play" ${n < 2 ? 'disabled' : ''} title="Step through the versions, from the selected one">${S.playing ? 'Stop' : 'Play'}</button>
    </div>
    <div class="hs-track"><div class="hs-line"></div>${dots}<input type="range" id="range" min="0" max="${Math.max(0, n - 1)}" value="${S.at}" aria-label="Version" ${n < 2 ? 'disabled' : ''}></div>
    <div class="hs-ends small muted"><span>${esc(when(S.shown[0]?.at, 'medium'))}</span><span>${esc(S.shown.at(-1)?.worktree ? 'now (not committed)' : when(S.shown.at(-1)?.at, 'medium'))}</span></div>`;
}

// The selected commit: its message in full, who, when, and what it is compared with.
function renderCommit() {
  const v = cur(), base = baseOf(v);
  const k = S.counts.get(v.rev + '|' + (base?.rev || ''));
  const opts = [`<option value="prev" ${S.base === 'prev' ? 'selected' : ''}>the version before it</option>`]
    .concat(H.versions.map((x, i) => `<option value="${esc(x.rev)}" ${S.base === x.rev ? 'selected' : ''}>${i + 1}. ${esc(short(x))} · ${esc(when(x.at, 'medium'))} · ${esc((x.subject || '').slice(0, 60))}</option>`)).join('');
  const what = v.deleted ? 'deleted the document' : !base ? (H.versions.indexOf(v) === 0 && !H.more ? 'created the document' : 'the oldest version shown') : base.deleted ? 'brought the document back' : v.resaved && S.base === 'prev' ? 're-saved it, with no change to its content' : '';
  $app.querySelector('#commit').innerHTML = `<div class="hs-commit">
      <div class="cm-h">${v.worktree ? '<b>Uncommitted changes</b> <span class="small muted">the files on disk, saved by Studio Pro, not committed yet</span>' : `<code>${esc(v.sha.slice(0, 7))}</code> <b>${esc(v.subject)}</b>`}</div>
      ${v.worktree ? '' : `<div class="small muted">${esc(v.author)} · ${esc(when(v.at))}${v.merge ? ' · merge' : ''}${v.name && v.name !== d.qn.split('.').pop() && d.kind !== 'domainmodel' ? ` · named ${esc(v.name)} then` : ''}</div>`}
      ${v.body ? `<pre class="cm-b">${esc(v.body)}</pre>` : ''}
      <div class="small hs-cmp">${what ? `<span class="muted">This version ${esc(what)}.</span> ` : ''}<label>Compared with <select id="base">${opts}</select></label> <span class="cnt">${k ? countBadge(k) : ''}</span></div>
    </div>`;
}

// ---------------------------------------------------------------- the document at the selected version

const KEEP = 24;
let drawing = 0;
async function drawView() {
  const v = cur(), base = baseOf(v);
  const mode = S.mode, unfoldKey = `${base?.rev}>${v.rev}`;
  const key = `${base?.rev || ''}>${v.rev}|${mode}|${[...(S.unfolded.get(unfoldKey) || [])].join(',')}`;
  const host = $app.querySelector('#view');
  let r = S.drawn.get(key);
  if (!r) {
    const ticket = ++drawing;
    if (!host.firstChild || host.dataset.key !== key) host.innerHTML = '<div class="loading">Drawing…</div>';
    r = await views.draw(d, {
      key: 'h', mode, before: revOf(base), after: revOf(v),
      unfolded: S.unfolded.get(unfoldKey),
      setMode: (m) => { S.mode = m; drawView(); },
      openFold: (k) => { if (!S.unfolded.has(unfoldKey)) S.unfolded.set(unfoldKey, new Set()); S.unfolded.get(unfoldKey).add(k); drawView(); },
      switchFolding: () => { foldPref(!foldPref()); S.unfolded.clear(); S.drawn.clear(); drawView(); },
    });
    S.drawn.set(key, r);
    while (S.drawn.size > KEEP) S.drawn.delete(S.drawn.keys().next().value);
    if (ticket !== drawing) return; // another version was picked meanwhile
  }
  host.dataset.key = key;
  host.innerHTML = r.html;
  const m = host.querySelector('.vis-mount');
  if (m && r.el) m.appendChild(r.el);
  // what this version changed, by the scrubber's stop and beside the commit
  if (r.counts) {
    const k = { ...r.counts, sum: (r.counts['+'] || 0) + (r.counts['-'] || 0) + (r.counts['~'] || 0) };
    S.counts.set(v.rev + '|' + (base?.rev || ''), k);
    if (S.base === 'prev') S.counts.set(v.rev, k);
    const c = $app.querySelector('.hs-cmp .cnt');
    if (c) c.innerHTML = countBadge(k) || '<span class="muted">nothing this view shows changed</span>';
  }
  sweepActs(() => [...S.drawn.values()].flatMap((x) => [x.html, x.el]));
}

// ---------------------------------------------------------------- moving along

function select(i, { keepPlaying = false } = {}) {
  i = Math.max(0, Math.min(S.shown.length - 1, i));
  if (!keepPlaying) stopPlaying();
  if (i === S.at && $app.querySelector('#view').dataset.key) return;
  S.at = i;
  history.replaceState(null, '', '#' + encodeURIComponent(cur().rev));
  renderScrub();
  renderCommit();
  scheduleDraw();
}
// while the slider is dragged, the commit follows at once and the drawing when it rests
let pending = null;
function scheduleDraw() { clearTimeout(pending); pending = setTimeout(drawView, 120); }

function stopPlaying() { if (S.playing) { clearInterval(S.playing); S.playing = null; const b = $app.querySelector('#play'); if (b) b.textContent = 'Play'; } }
function play() {
  if (S.playing) return stopPlaying();
  if (S.at >= S.shown.length - 1) select(0);
  S.playing = setInterval(() => { if (S.at >= S.shown.length - 1) return stopPlaying(); select(S.at + 1, { keepPlaying: true }); }, 1800);
  $app.querySelector('#play').textContent = 'Stop';
}

$app.addEventListener('click', (e) => {
  const dot = e.target.closest('.hs-dot');
  if (dot) return select(Number(dot.dataset.i));
  const id = e.target.closest('button')?.id;
  if (id === 'prev') select(S.at - 1);
  else if (id === 'next') select(S.at + 1);
  else if (id === 'play') play();
});
$app.addEventListener('input', (e) => { if (e.target.id === 'range') select(Number(e.target.value)); });
$app.addEventListener('change', (e) => {
  if (e.target.id === 'base') { S.base = e.target.value; renderScrub(); renderCommit(); drawView(); }
  else if (e.target.id === 'resaved') { S.showResaved = e.target.checked; pickShown(); renderScrub(); renderCommit(); drawView(); }
});
document.addEventListener('keydown', (e) => {
  if (sheetOpen() || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') && document.activeElement.id !== 'range') return;
  if (document.activeElement?.id === 'range') return; // the slider moves itself
  if (e.key === 'ArrowLeft') { e.preventDefault(); select(S.at - 1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); select(S.at + 1); }
  else if (e.key === 'Home') { e.preventDefault(); select(0); }
  else if (e.key === 'End') { e.preventDefault(); select(S.shown.length - 1); }
});

// Tells the server this page is still open: it stops by itself a while after the last one closes.
if (DATA.server?.ping) {
  const ping = () => fetch(DATA.server.ping, { method: 'POST' }).catch(() => {});
  ping();
  setInterval(ping, 10000);
}

history.replaceState(null, '', '#' + encodeURIComponent(cur().rev));
renderPage();

// ---------------------------------------------------------------- while it is read
// A history opened in the background (the Studio Pro extension): its page opens at once and shows
// how far the server has come, until it is read (or the error that stopped it).
async function showProgress(url) {
  const steps = { start: 'Starting', listing: "Listing the model's files", model: 'Reading the model', commits: 'Finding the commits that changed it', versions: 'Reading each version' };
  $app.innerHTML = `<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100"><div class="pg-l">Loading the history…</div><div class="pg-bar"><i></i></div><div class="pg-s small muted"></div></div>`;
  const bar = $app.querySelector('.progress'), fill = bar.querySelector('i'), say = bar.querySelector('.pg-s');
  // the whole, as spans of the steps; a step with no count (listing the files: seconds in a big
  // working tree) creeps on toward its end
  const span = { start: [0, 3], listing: [3, 45], model: [45, 90], commits: [90, 93], versions: [93, 100] };
  let pct = 0;
  for (;;) {
    let p;
    try { p = await (await fetch(url, { cache: 'no-store' })).json(); } catch { p = { error: 'MxReview is no longer running: start it again' }; }
    if (p.ready) return;
    if (p.error) {
      $app.innerHTML = `<div class="empty">MxReview could not read the history: ${esc(p.error)}</div>`;
      throw new Error(p.error);
    }
    const step = p.step === 'model' && !p.total ? 'listing' : p.step;
    const [a, b] = span[step] || [0, 3];
    const want = p.total ? a + (b - a) * Math.min(1, (p.done || 0) / p.total) : Math.max(a, pct + (b - pct) * 0.08);
    pct = Math.max(pct, Math.min(b, want));
    fill.style.width = pct.toFixed(1) + '%';
    bar.setAttribute('aria-valuenow', String(Math.round(pct)));
    say.textContent = (steps[step] || 'Working') + (p.total ? ` · ${p.done || 0} of ${p.total}` : '') + '…';
    await new Promise((r) => setTimeout(r, 250));
  }
}

// MxReview: a read-only review of the model changes between two versions of a Mendix app.
// Forked from the toolkit web IDE's phone review (m/m.js). Its answers come by the same /api/...
// URLs the web IDE asks its server for, so the renderers are unchanged. In a review file they were
// captured by the generator (src/gen/static.mjs) into the block #mxr-data and nothing is fetched;
// opened from the mxreview command, a local server (src/server.mjs) answers them as they are asked.
import { buildSteps, diffSteps, diffLines, domainText, KINDS, oneLine, foldSteps, FOLD_MIN } from './steps.js';
import { flowVisual, domainVisual, pageVisual, enumVisual, OP_WORD } from './visual.js';
import { mountCompare } from './preview.js';
import { settingsVisual, navigationVisual, projectSecurityVisual, moduleSecurityVisual } from './config.js';
import { patch } from './delta.js';
const PV = new Set(['page', 'snippet', 'layout', 'pagetemplate', 'buildingblock']);

const DATA = await loadData();
const $app = document.getElementById('app');
const $sheet = document.getElementById('sheet');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (qn) => String(qn || '').split('.').pop();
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

// click handlers by key: a render registers them, delegation calls them
let acts = new Map(), seq = 0;
const on = (fn) => { const k = 'a' + (++seq); acts.set(k, fn); return `data-a="${k}"`; };
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (!el || !acts.has(el.dataset.a)) return;
  e.preventDefault();
  acts.get(el.dataset.a)(el, e);
});

function openSheet(html) {
  $sheet.innerHTML = `<div class="scrim" ${on(closeSheet)}></div><div class="panel" role="dialog" aria-modal="true"><div class="grip"></div>${html}</div>`;
  $sheet.hidden = false;
}
function closeSheet() { $sheet.hidden = true; $sheet.innerHTML = ''; }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$sheet.hidden) closeSheet(); });

const DOC_BADGE = {
  microflow: ['MF', '#0ea5e9'], nanoflow: ['NF', '#06b6d4'], rule: ['RU', '#0891b2'], pagetemplate: ['PT', '#7c3aed'], buildingblock: ['BB', '#a855f7'], page: ['PG', '#7c3aed'], snippet: ['SN', '#a855f7'], layout: ['LY', '#8b5cf6'],
  domainmodel: ['DM', '#16a34a'], entity: ['EN', '#16a34a'], association: ['AS', '#16a34a'], enumeration: ['EU', '#ca8a04'], constant: ['CO', '#64748b'],
  settings: ['ST', '#344054'], navigation: ['NV', '#344054'], navprofile: ['NV', '#475467'], projectsecurity: ['SE', '#b42318'], userrole: ['UR', '#d92d20'], demouser: ['DU', '#f04438'],
};
const docBadge = (kind) => { const [t, c] = DOC_BADGE[kind] || [String(kind || '?').slice(0, 2).toUpperCase(), '#64748b']; return `<span class="dk" style="background:${c}">${esc(t)}</span>`; };
const stepBadge = (k) => { const [t, bg, fg] = KINDS[k] || KINDS.other; return `<span class="badge" style="background:${bg};color:${fg}">${t}</span>`; };
const FLOWS = new Set(['microflow', 'nanoflow', 'rule']);
const svg = (d, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const I = { chev: 'M9 6l6 6-6 6', down: 'M6 9l6 6 6-6', up: 'M6 15l6-6 6 6' };
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- seen marks
// Kept in this browser per exact content (git blob id), so a document that changes again in a
// later run of the review comes back unticked.
const SEEN_KEY = 'mxreview.seen';
const seenSet = (() => { try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY)) || []); } catch { return new Set(); } })();
const seenId = (d) => `${d.path}@${d.blob || 'deleted'}`;
const isSeen = (d) => seenSet.has(seenId(d));
document.addEventListener('change', (e) => {
  const box = e.target.closest?.('[data-seen]');
  if (!box) return;
  const i = Number(box.dataset.seen);
  const d = i >= 1000 ? fileDoc(review.data.files[i - 1000]) : review.data.docs[i];
  box.checked ? seenSet.add(seenId(d)) : seenSet.delete(seenId(d));
  try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seenSet])); } catch { /* private mode */ }
  if (box.checked) review.open.delete(i);
  renderReview();
});
const fileDoc = (x) => ({ ...x, kind: 'file', qn: x.path, file: true });

// ---------------------------------------------------------------- the review

async function unitAt(path, side) {
  try { return (await api(`/api/unitat?path=${enc(path)}&side=${side}`)).doc; } catch { return null; }
}
// any document as text: MDL from mxcli when it was captured, else its stored properties
async function textAt(d, side) {
  if (!side) return '';
  if (!['domainmodel'].includes(d.kind)) {
    try { const r = await api(`/api/describeat?side=${side}&kind=${enc(d.kind)}&qn=${enc(d.qn)}`); if (r.ok && r.text.trim()) return r.text; } catch { /* fall back */ }
  }
  const u = await unitAt(d.path, side);
  if (!u) return '';
  if (u.$Type === 'DomainModels$DomainModel') return domainText(u);
  // keys sorted ($Type first), so a re-save that stores the fields in another order shows no change
  const SKIP = new Set(['$ID', 'RelativeMiddlePoint', 'Size', 'Location', 'StableId']);
  const order = (a, b) => (a === '$Type' ? -1 : b === '$Type' ? 1 : a < b ? -1 : a > b ? 1 : 0);
  const strip = (x) => (Array.isArray(x) ? x.map(strip) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).filter((k) => !SKIP.has(k)).sort(order).map((k) => [k, strip(x[k])])) : typeof x === 'string' ? x.replace(/\r\n?/g, '\n') : x);
  return JSON.stringify(strip(u), null, 1);
}

const review = { data: null, open: new Set(), mode: new Map(), diffs: new Map(), vis: new Map(), unfolded: new Map() };
// the configuration documents, as tables and trees (config.js): their tab is Overview
const CONFIG = { settings: settingsVisual, navigation: navigationVisual, projectsecurity: projectSecurityVisual, modulesecurity: moduleSecurityVisual };
const PICTURE = new Set([...FLOWS, ...PV, 'domainmodel', 'enumeration', ...Object.keys(CONFIG)]);
// flows open on their steps, pages on the preview, the rest on the picture or text
const defaultMode = (d) => (d.file ? 'diff' : PV.has(d.kind) ? 'preview' : PICTURE.has(d.kind) ? 'picture' : 'diff');

// What the size budget left out, in one sentence, or nothing.
function budgetNote(b) {
  if (!b || !(b.notCaptured || b.previewsPartial)) return '';
  const parts = [];
  if (b.notCaptured) parts.push(`${plural(b.notCaptured, 'document or file is', 'documents or files are')} listed without their contents`);
  if (b.previewsPartial) parts.push(`${plural(b.previewsPartial, 'page preview')} ${b.previewsPartial === 1 ? 'misses' : 'miss'} some layouts or snippets`);
  const t = parts.join(', and ');
  return `<span class="small" style="color:#b45309">${t[0].toUpperCase() + t.slice(1)}: the review stays under ${esc(b.maxMb)} MB, and the domain model, pages and flows come first. Run MxReview with a larger <code>--max-mb</code> to see everything.</span>`;
}

function renderReview() {
  const c = review.data;
  const docs = c.docs, files = c.files;
  const seenCount = docs.filter(isSeen).length + files.filter((x) => isSeen(fileDoc(x))).length;
  const total = docs.length + files.length;
  const srv = DATA.server;
  let h = `<header class="hd">${srv ? `<a class="ib" href="${esc(srv.back)}" title="Pick other versions" aria-label="Pick other versions">${svg('M15 6l-6 6 6 6')}</a>` : '<span class="logo" style="margin-right:4px">MX</span>'}<div class="t"><b>${esc(c.title || 'Model changes')}</b><small>${esc(c.repo || '')} · ${esc(c.baseRef || 'base')} ← ${esc(c.headRef || 'head')} · ${c.short}</small></div>${srv?.refresh ? `<button class="hbtn" ${on(refresh)} title="Read the files on disk again, after saving in Studio Pro">Refresh</button>` : ''}${srv ? `<a class="hbtn" href="${esc(srv.save)}" download title="One HTML file with this review, to share or keep">Save as file</a>` : ''}<span class="seencnt">${seenCount}/${total} seen</span></header>`;
  h += '<div class="wrap" style="padding:12px 0 4px">';
  const byKind = new Map();
  for (const d of docs) byKind.set(d.kind, (byKind.get(d.kind) || 0) + 1);
  h += `<div class="card" style="flex-direction:column;gap:4px"><span class="ttl">${plural(docs.length, 'model document')} changed${files.length ? `, ${plural(files.length, 'other file')}` : ''}</span>
    <span class="small muted">${[...byKind].map(([k, n]) => `${docBadge(k)} ${n}`).join(' &nbsp; ') || 'No model documents changed.'}</span>
    ${budgetNote(c.budget)}
    <span class="small muted">Compared: merge base ${esc(String(c.parent || '').slice(0, 7))} → ${esc(c.short)}. Generated ${esc(new Date(c.generated || Date.now()).toLocaleString())}${c.mxcli ? ` · MDL by mxcli ${esc(c.mxcli)}` : ' · no MDL (mxcli not available)'}.</span>
    ${commitsHtml(c)}</div>`;
  if (total > 1) h += `<div class="find"><input type="search" id="find" placeholder="Find a document: name, module or type  ( / )" value="${esc(review.query || '')}" autocomplete="off" spellcheck="false" aria-label="Find a document"><span class="small muted" id="findn"></span></div>`;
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
  h += setAsideHtml(c);
  h += '</div>';
  $app.innerHTML = h;
  for (const g of $app.querySelectorAll('details[data-g]')) g.addEventListener('toggle', () => { review.groups[g.dataset.g] = g.open; });
  for (const m of $app.querySelectorAll('.vis-mount')) { const v = review.vis.get(Number(m.dataset.i)); if (v) m.appendChild(v); }
  applyFind();
  docs.forEach((d, i) => { if (review.open.has(i)) loadDiff(d, i); });
  files.forEach((x, i) => { if (review.open.has(1000 + i)) loadDiff(fileDoc(x), 1000 + i); });
}

// ---------------------------------------------------------------- find a document
// Every word typed must appear in the document's name, path, module, type or status. Cards are
// hidden in place (no redraw), so typing keeps its focus; a module heading with nothing left goes too.
function applyFind() {
  const words = String(review.query || '').toLowerCase().split(/\s+/).filter(Boolean);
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
  if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') && $sheet.hidden) { e.preventDefault(); find.focus(); find.select(); }
  else if (e.key === 'Escape' && document.activeElement === find && find.value) { find.value = ''; review.query = ''; applyFind(); }
});

// ---------------------------------------------------------------- the commits in the comparison
function commitsHtml(c) {
  const k = c.commits;
  if (!k) return '';
  const list = k.list || [];
  if (!list.length) return c.worktree ? '' : '<span class="small muted">No commits between the two versions.</span>';
  const when = (t) => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); };
  const rows = list.map((x) => `<li${x.merge ? ' class="merge"' : ''}><div class="cm-h"><code>${esc(x.sha.slice(0, 7))}</code> <b>${esc(x.subject)}</b></div>
    <div class="small muted">${esc(x.author)} · ${esc(when(x.at))}${x.merge ? ' · merge' : ''}</div>${x.body ? `<pre class="cm-b">${esc(x.body)}</pre>` : ''}</li>`).join('');
  const note = [k.more ? `the newest ${list.length} shown` : '', k.partial ? 'the history was not fetched, so the list may be incomplete' : ''].filter(Boolean).join('; ');
  review.groups = review.groups || {};
  return `<details class="commits" data-g="commits"${review.groups.commits ? ' open' : ''}><summary class="small"><b>${plural(list.length, 'commit')}${k.more ? '+' : ''}</b>${c.worktree ? ' and the uncommitted changes' : ''}${note ? ` <span class="muted">(${esc(note)})</span>` : ''}</summary><ol class="cm">${rows}</ol></details>`;
}

// The documents taken out of the list, so a reviewer can still see what they were: converted by a
// Mendix upgrade (grouped by the fields the converter touched), and re-saved with nothing changed.
function setAsideHtml(c) {
  let h = '';
  const conv = c.converted || [], res = c.resaved || [];
  review.groups = review.groups || {};
  const names = (list) => list.map((d) => `${docBadge(d.kind)} ${esc(d.qn)}`).join('<br>');
  if (conv.length) {
    const groups = new Map();
    for (const d of conv) { const k = `${d.kind}|${(d.fields || []).join(', ')}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(d); }
    const up = c.upgrade ? `Mendix ${esc(c.upgrade.from)} → ${esc(c.upgrade.to)}` : 'the Mendix upgrade';
    h += `<div class="sec">Converted by ${up} · ${conv.length}</div>
      <div class="card setaside"><p class="small muted">The same automatic change in many documents, made by the upgrade rather than by a person. A document with any other change is in the list above.</p>`;
    let gi = 0;
    for (const [k, list] of groups) {
      const [kind, fields] = k.split('|');
      h += `<details data-g="c${gi}"${review.groups['c' + gi] ? ' open' : ''}><summary>${docBadge(kind)} ${plural(list.length, kind, kind.endsWith('s') ? kind : kind + 's')} · <code>${esc(fields)}</code></summary><div class="small">${names(list)}</div></details>`;
      gi++;
    }
    h += '</div>';
  }
  if (res.length) {
    h += `<details class="card setaside" data-g="r"${review.groups.r ? ' open' : ''}><summary>${plural(res.length, 'document')} re-saved with no change to the model</summary>
      <p class="small muted">Their files changed (field order, internal ids, empty fields a newer version stores), their content did not.</p><div class="small">${names(res)}</div></details>`;
  }
  return h;
}

const STATUS_WORD = { A: 'added', M: 'changed', D: 'deleted' };
function docCardHtml(d, i, f) {
  const isOpen = review.open.has(i);
  const diff = review.diffs.get(i);
  const count = diff ? diff.count : '';
  const seen = isSeen(d);
  const q = [d.qn, d.path, d.kind, d.module, DOC_BADGE[d.kind]?.[0], STATUS_WORD[d.status]].filter(Boolean).join(' ').toLowerCase();
  return `<div class="doc${seen ? ' seen' : ''}" id="doc-${i}" data-q="${esc(q)}" data-s="${esc(d.file ? '(files)' : d.module)}"><button class="h" aria-expanded="${isOpen}" ${on(() => { isOpen ? review.open.delete(i) : review.open.add(i); renderReview(f); })}>
    ${d.file ? '<span class="dk" style="background:#64748b">F</span>' : docBadge(d.kind)}
    <span class="b"><b>${esc(d.file ? d.path.split('/').pop() : d.qn)}</b><small>${esc(d.file ? d.path : d.kind)} · ${STATUS_WORD[d.status] || d.status}${d.notCaptured ? ' · <span style="color:#b45309">not captured</span>' : d.previewPartial ? ' · <span style="color:#b45309" title="The review hit its size limit: some layouts or snippets this page draws are placeholders">preview partial</span>' : ''}</small></span>
    <span class="cnt">${count}</span><label class="seenbox" title="Mark seen: kept in this browser, per exact content" onclick="event.stopPropagation()"><input type="checkbox" data-seen="${i}" ${seen ? 'checked' : ''}> Seen</label><span class="chev">${svg(isOpen ? I.up : I.down, 18)}</span></button>
    ${isOpen ? `<div class="body" id="diff-${i}">${diff ? diff.html : '<div class="loading">Drawing…</div>'}</div>` : ''}
  </div>`;
}

async function loadDiff(d, i, f) {
  if (review.diffs.has(i) && review.diffs.get(i).mode === (review.mode.get(i) || defaultMode(d))) return;
  const c = review.data;
  if (d.notCaptured) {
    review.diffs.set(i, { mode: review.mode.get(i) || defaultMode(d), html: `<div class="empty">Not captured: this review stays under ${esc(c.budget?.maxMb ?? '?')} MB, and this one did not fit. Run MxReview with a larger <code>--max-mb</code> to include it.</div>`, count: '' });
    if (review.open.has(i)) renderReview(f);
    return;
  }
  const before = d.status === 'A' ? null : c.parent, after = d.status === 'D' ? null : c.hash;
  const mode = review.mode.get(i) || defaultMode(d);
  let html = '', count = '';
  const setMode = (m) => on(() => { review.mode.set(i, m); review.diffs.delete(i); loadDiff(d, i, f); });
  const top = PICTURE.has(d.kind) && !d.file
    ? `<div class="seg seg-top" role="tablist" style="position:static">${PV.has(d.kind) ? `<button role="tab" aria-selected="${mode === 'preview'}" ${setMode('preview')}>Preview</button>` : ''}<button role="tab" aria-selected="${mode === 'picture'}" ${setMode('picture')}>${PV.has(d.kind) ? 'Structure' : CONFIG[d.kind] ? 'Overview' : 'Picture'}</button><button role="tab" aria-selected="${mode !== 'picture' && mode !== 'preview'}" ${setMode('diff')}>${FLOWS.has(d.kind) ? 'Steps' : 'Text'}</button></div>` : '';
  try {
    if (mode === 'preview') {
      // the page drawn in the app's theme, before and after, changed widgets outlined
      const [bu, au] = await Promise.all([before ? unitAt(d.path, before) : null, after ? unitAt(d.path, after) : null]);
      const el = document.createElement('div');
      el.className = 'pv-host';
      const { counts: k } = mountCompare(el, { before: bu, after: au, kind: d.kind, api, revBefore: before, revAfter: after, layout: 'toggle', onPick: (id, side, ids) => widgetSheet(side === 'before' ? bu : au, id, ids) });
      // a changed widget may look the same (paging, a data source, an action): say what changed in it
      const wl = widgetDiffs(bu, au);
      if (wl.length) {
        const list = document.createElement('div');
        list.className = 'wchg';
        list.innerHTML = `<div class="small muted" style="padding:8px 4px 4px">Inside the changed widgets${wl.every((w) => !w.visible) ? ' (none of it shows in the picture)' : ''}:</div>` + wl.map((w, j) => `<button class="wrow" data-j="${j}"><b>${esc(w.name)}</b> <span class="muted">${esc(w.type)}</span><span class="dt">${esc(w.rows.slice(0, 3).map(([kk, b, a]) => `${kk}: ${oneLine(String(b ?? '—'), 30)} → ${oneLine(String(a ?? '—'), 30)}`).join(' · '))}${w.rows.length > 3 ? ` · ${w.rows.length - 3} more` : ''}</span></button>`).join('');
        list.addEventListener('click', (e) => { const b = e.target.closest('.wrow'); if (b) { const w = wl[+b.dataset.j]; detailSheet({ title: w.name, kind: w.type, op: '~', rows: w.rows }); } });
        el.appendChild(list);
      }
      review.vis.set(i, el);
      count = k ? `${k.added ? `<span class="plus">+${k.added}</span> ` : ''}${k.removed ? `<span class="minus">−${k.removed}</span> ` : ''}${k.changed ? `<span class="tilde">~${k.changed}</span>` : ''}` : '';
      html = top + `<div class="vis-mount" data-i="${i}"></div>`;
    } else if (mode === 'picture') {
      const [bu, au] = await Promise.all([before ? unitAt(d.path, before) : null, after ? unitAt(d.path, after) : null]);
      const v = (CONFIG[d.kind] || (FLOWS.has(d.kind) ? flowVisual : d.kind === 'domainmodel' ? domainVisual : d.kind === 'enumeration' ? enumVisual : pageVisual))(bu, au, detailSheet);
      review.vis.set(i, v.el);
      const k = v.counts || {};
      count = `${k['+'] ? `<span class="plus">+${k['+']}</span> ` : ''}${k['-'] ? `<span class="minus">−${k['-']}</span> ` : ''}${k['~'] ? `<span class="tilde">~${k['~']}</span>` : ''}`;
      html = top + `<div class="vis-mount" data-i="${i}"></div>`;
    } else if (FLOWS.has(d.kind)) {
      const [bu, au] = await Promise.all([before ? unitAt(d.path, before) : null, after ? unitAt(d.path, after) : null]);
      const ds = diffSteps(buildSteps(bu), buildSteps(au));
      const add = ds.filter((s) => s.op === '+').length, del = ds.filter((s) => s.op === '-').length, chg = ds.filter((s) => s.op === '~').length;
      count = `${add ? `<span class="plus">+${add}</span> ` : ''}${del ? `<span class="minus">−${del}</span> ` : ''}${chg ? `<span class="tilde">~${chg}</span>` : ''}`;
      const shown = mode === 'diff' ? ds : mode === 'before' ? ds.filter((s) => s.op !== '+').map((s) => (s.op === '~' ? { ...s.before, op: '' } : { ...s, op: '' })) : ds.filter((s) => s.op !== '-').map((s) => ({ ...s, op: '' }));
      // Before / Changes / After, as in the picture views
      const tabs = [['before', 'Before'], ['diff', 'Changes'], ['after', 'After']].map(([m, label]) => `<button role="tab" aria-selected="${mode === m}" ${on(() => { review.mode.set(i, m); review.diffs.delete(i); loadDiff(d, i, f); })}>${label}</button>`).join('');
      // in Changes, runs of unchanged steps fold away (a long flow with one change reads as that change)
      const folding = mode === 'diff' && foldPref() && ds.some((s) => s.op);
      const unfolded = review.unfolded.get(i) || new Set();
      const rows = folding ? foldSteps(shown, unfolded) : shown;
      const openFold = (key) => on(() => { if (!review.unfolded.has(i)) review.unfolded.set(i, new Set()); review.unfolded.get(i).add(key); review.diffs.delete(i); loadDiff(d, i, f); });
      const foldSwitch = mode === 'diff' && ds.some((s) => s.op) && shown.length > FOLD_MIN
        ? `<label class="foldsw small"><input type="checkbox" ${foldPref() ? 'checked' : ''} ${on(() => { foldPref(!foldPref()); review.unfolded.clear(); for (const [j, x] of review.diffs) if (FLOWS.has(review.data.docs[j]?.kind) && x.mode === 'diff') review.diffs.delete(j); renderReview(f); })}> Collapse unchanged steps</label>` : '';
      html = top + `<div class="seg" role="tablist" style="position:static">${tabs}</div>${foldSwitch}<div class="steps">${rows.map((s) => (s.fold
        ? `<button class="step-fold" style="padding-left:${14 + s.depth * 20}px" ${openFold(s.key)}>⋯ ${plural(s.n, 'unchanged step')}<span class="muted"> · show</span></button>`
        : stepRow(s, { review: { d, f, c } }))).join('')}</div>`;
      if (!ds.some((s) => s.op)) html += '<div class="loading">Only positions or layout changed: no step differs.</div>';
    } else {
      let a, b;
      if (d.file) {
        const [x, y] = await Promise.all([before ? api(`/api/fileat?path=${enc(d.path)}&side=${before}`) : { text: '' }, after ? api(`/api/fileat?path=${enc(d.path)}&side=${after}`) : { text: '' }]);
        if (x.binary || y.binary) { html = '<div class="loading">A binary file.</div>'; }
        a = x.text || ''; b = y.text || '';
      } else [a, b] = await Promise.all([textAt(d, before), textAt(d, after)]);
      if (!html) {
        const lines = diffLines(a, b);
        const add = lines.filter((l) => l.op === '+').length, del = lines.filter((l) => l.op === '-').length;
        count = `${add ? `<span class="plus">+${add}</span> ` : ''}${del ? `<span class="minus">−${del}</span>` : ''}`;
        html = top + `<div class="ld">${lines.map((l) => `<div class="${{ '+': 'a', '-': 'd', fold: 'f', '': '' }[l.op] ?? ''}">${esc(l.text) || ' '}</div>`).join('')}</div>`;
      }
    }
  } catch (e) { html = `<div class="loading">Could not load the diff: ${esc(e.message)}</div>`; }
  review.diffs.set(i, { html, count, mode });
  renderReview(f);
}

// The property differences of each widget a page change kept but changed, for the list under the
// preview. Child widgets are compared on their own; property names of pluggable widgets come from
// their type's PropertyKey.
const WIDGET_RE = /^(Forms\$(?!Page$|Snippet$|Layout$)|CustomWidgets\$CustomWidget$)/;
const NOISE = new Set(['$ID', '$Type', 'TypePointer', 'Type', 'RelativeMiddlePoint', 'Size', 'Location', 'StableId']);
function widgetDiffs(B, A) {
  if (!B || !A) return [];
  const collect = (d) => { const m = new Map(); const w = (o) => { if (!o || typeof o !== 'object') return; if (Array.isArray(o)) return o.forEach(w); if (o.$ID && 'Name' in o && WIDGET_RE.test(o.$Type || '')) m.set(o.$ID, o); for (const k in o) if (k !== 'Type') w(o[k]); }; w(d); return m; };
  const wb = collect(B), wa = collect(A), ids = new Set([...wb.keys(), ...wa.keys()]);
  const leaves = (o) => {
    const keys = new Map();
    const tw = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(tw); if (x.$ID && x.PropertyKey) keys.set(x.$ID, x.PropertyKey); Object.values(x).forEach(tw); };
    tw(o.Type);
    const out = new Map();
    const walk = (x, path) => {
      if (x && typeof x === 'object' && x !== o && x.$ID && ids.has(x.$ID)) return; // a child widget
      if (Array.isArray(x)) { const items = x.filter((y) => typeof y !== 'number' || x.indexOf(y) > 0); if (!items.length) return; items.forEach((y, n) => walk(y, path)); if (items.every((y) => typeof y !== 'object')) out.set(path, items.join(', ')); return; }
      if (x && typeof x === 'object') {
        const seg = x.TypePointer && keys.get(x.TypePointer);
        for (const [k, v] of Object.entries(x)) if (!NOISE.has(k)) walk(v, seg ? seg : path ? `${path}.${k}` : k);
        return;
      }
      if (x === '' || x == null) return;
      const p = path.replace(/\.(PrimitiveValue|Value|Expression|Text|Translations|Items|Object|Properties)(?=\.|$)/g, '');
      out.set(p || path, out.has(p || path) ? `${out.get(p || path)}; ${x}` : String(x));
    };
    walk(o, '');
    return out;
  };
  const res = [];
  for (const [id, a] of wa) {
    const b = wb.get(id);
    if (!b) continue;
    const lb = leaves(b), la = leaves(a), rows = [];
    for (const k of new Set([...lb.keys(), ...la.keys()])) if (lb.get(k) !== la.get(k)) rows.push([k, lb.get(k), la.get(k)]);
    if (!rows.length) continue;
    const visible = rows.some(([k]) => /caption|text|label|class|style|icon|image|title|placeholder|content/i.test(k));
    res.push({ name: a.Name || '(unnamed)', type: String(a.$Type).split('$').pop(), rows: rows.slice(0, 40), visible });
  }
  return res;
}

const changeVal = (v) => (v === undefined ? '<span class="faint">—</span>' : esc(String(v).length > 4000 ? String(v).slice(0, 4000) + ' …' : String(v)) || '<span class="faint">(empty)</span>');
const changeTable = (rows) => `<table class="vis-rows"><tr><th></th><th>Before</th><th>After</th></tr>${rows.map(([k, b, a]) => `<tr><td>${esc(k)}</td><td class="b">${changeVal(b)}</td><td class="a">${changeVal(a)}</td></tr>`).join('')}</table>`;

function detailSheet(x) {
  if (x.step) return stepSheet(x.step); // a flow step tapped in the picture: the same view as in Steps
  openSheet(`<h2>${esc(x.title)}</h2><div class="small muted" style="margin:-6px 0 10px">${esc(x.kind || '')} · <span class="op-${x.op === '+' ? 'add' : x.op === '-' ? 'del' : 'chg'}-t">${esc(OP_WORD[x.op] || '')}</span></div>
    ${x.detail ? `<div class="vis-det">${esc(x.detail)}</div>` : ''}
    ${x.rows?.length ? changeTable(x.rows) : x.op === '~' ? '<div class="small muted">Only settings the diagram does not show changed. The Steps or Text tab has the full difference.</div>' : ''}
    <button class="btn block" ${on(closeSheet)}>Close</button>`);
}

// ---------------------------------------------------------------- steps

function stepRow(s) {
  const pad = 14 + s.depth * 20;
  const guide = s.depth ? `background-image:linear-gradient(#d0d5dd,#d0d5dd);background-size:2px 100%;background-position:${pad - 11}px 0;` : '';
  if (s.label) return `<div class="lab" style="padding-left:${pad}px;${guide}">${esc(s.label)}</div>`;
  const opc = { '+': 'op-add', '-': 'op-del', '~': 'op-chg' }[s.op] || '';
  return `<button class="step ${opc} ${s.disabled ? 'disabled' : ''}" style="padding-left:${pad}px;${guide}" ${on(() => stepSheet(s))}>
    ${stepBadge(s.kind)}<span class="b"><span class="tt">${esc(oneLine(s.title, 120))}${s.disabled ? ' (disabled)' : ''}</span>${s.detail ? `<span class="dt">${esc(oneLine(s.detail, 160))}</span>` : ''}${s.op === '~' && s.was ? `<span class="was">${esc(oneLine(s.was, 160))}</span>` : ''}</span></button>`;
}

// ---------------------------------------------------------------- folding unchanged steps
// Folding unchanged steps (steps.js foldSteps) is on unless switched off; kept in this browser.
const FOLD_KEY = 'mxreview.foldSteps';
function foldPref(set) {
  if (set === undefined) { try { return localStorage.getItem(FOLD_KEY) !== 'off'; } catch { return true; } }
  try { localStorage.setItem(FOLD_KEY, set ? 'on' : 'off'); } catch { /* private mode */ }
  return set;
}

// One view for a step, from Steps or from the picture: what changed as a Before / After table (the
// same table every picture uses), then all its properties, the changed ones marked.
function stepSheet(s) {
  const changed = new Set(s.changedProps || []);
  let rows = [];
  if (s.op === '~') {
    const bp = new Map(s.before?.props || []), ap = new Map(s.props || []);
    rows = [...changed].map((k) => [k, bp.get(k), ap.get(k)]);
    if (!rows.length && s.was) rows.push(['', s.was, s.detail || s.title]);
  }
  const props = s.props?.length ? `<dl class="kv">${s.props.map(([k, v]) => `<dt>${esc(k)}</dt><dd class="${changed.has(k) ? 'ch' : ''}">${esc(v)}</dd>`).join('')}</dl>` : '';
  openSheet(`<h2>${stepBadge(s.kind)}<span>${esc(oneLine(s.title, 80))}</span></h2>
    <div class="small muted" style="margin:-6px 0 10px">Step${s.op ? ` · <span class="op-${s.op === '+' ? 'add' : s.op === '-' ? 'del' : 'chg'}-t">${esc(OP_WORD[s.op] || '')}</span>` : ''}</div>
    ${s.op !== '~' && s.detail ? `<div class="vis-det">${esc(s.detail)}</div>` : ''}
    ${rows.length ? changeTable(rows) : ''}
    ${s.goes ? `<div class="small muted">Goes to ${esc(s.goes)}</div>` : ''}
    ${props ? `<details${s.op === '~' ? '' : ' open'}><summary class="small" style="min-height:32px">All properties</summary>${props}</details>` : ''}
    <button class="btn block" ${on(closeSheet)}>Close</button>`);
}

// A widget picked in a preview: its type and the documents it refers to.
const QN_RE = /^[A-Za-z_]\w*\.[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/;
function widgetSheet(doc, id, ids) {
  let o = null;
  const find = (v) => { if (o || !v || typeof v !== 'object') return; if (v.$ID === id) { o = v; return; } Object.values(v).forEach(find); };
  find(doc);
  if (!o) return;
  const refs = new Set();
  const visit = (v) => {
    if (typeof v === 'string') { if (QN_RE.test(v)) refs.add(v); }
    else if (v && typeof v === 'object') { if (v !== o && v.$ID && ids.has(v.$ID)) return; Object.values(v).forEach(visit); }
  };
  visit(o);
  const name = o.Name || String(o.$Type || 'Widget').split('$').pop();
  openSheet(`<h2><span>${esc(name)}</span></h2><div class="small muted">${esc(String(o.$Type || '').split('$').pop())}</div>
    ${refs.size ? `<div class="small" style="margin-top:8px">Refers to:</div><ul class="small mono">${[...refs].map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : '<div class="small muted" style="padding:8px 0">It refers to no other document.</div>'}
    <button class="btn block" ${on(closeSheet)}>Close</button>`);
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
document.title = `${review.data.title || 'Model changes'} · MxReview`;
if (review.data.docs.length === 1) review.open.add(0);
renderReview();

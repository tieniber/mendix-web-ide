// A review as one self-contained HTML file: every answer the UI can ask for, captured from
// src/gen/review.mjs, made smaller (old sides as deltas, gzip) and kept under a size budget.
import zlib from 'node:zlib';
import { delta, patch } from '../ui/delta.js';
import { PREVIEW_KINDS, DESCRIBE } from './review.mjs';
import { asset, esc, inlineScript } from './assets.mjs';

const enc = encodeURIComponent;
const mb = (n) => (n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

// → { html, review, summary }. The open review is not changed: the budget marks a copy.
export async function staticReview(r, { maxMb = 50, compress = true, log = () => {} } = {}) {
  const review = structuredClone(r.review);
  const { docs, files } = review;
  const base = r.base.id, head = r.head.id;
  const api = {};
  const get = async (key) => { const v = await r.answer(key); if (v !== undefined) api[key] = v; return v; };
  // every key a document or file needs, so the size budget can keep or drop it whole
  // (the document's own answers), and the layouts and snippets its preview draws (extras)
  const keysOf = new Map(), extrasOf = new Map();
  for (const d of docs) {
    const keys = new Set(), extras = new Set();
    keysOf.set(d, keys);
    extrasOf.set(d, extras);
    for (const rev of [d.status === 'A' ? null : base, d.status === 'D' ? null : head]) {
      if (!rev) continue;
      const key = `/api/unitat?path=${enc(d.path)}&side=${rev}`;
      const v = await get(key);
      keys.add(key);
      if (PREVIEW_KINDS.has(d.kind) && v?.doc) await capturePreviewDeps(get, v.doc, rev, extras);
      if (review.mxcli && DESCRIBE[d.kind]) {
        const dk = `/api/describeat?side=${rev}&kind=${enc(d.kind)}&qn=${enc(d.qn)}`;
        if ((await get(dk)) !== undefined) keys.add(dk);
      }
    }
  }
  for (const f of files) {
    const keys = new Set();
    keysOf.set(f, keys);
    for (const rev of [f.status === 'A' ? null : base, f.status === 'D' ? null : head]) {
      if (!rev) continue;
      const key = `/api/fileat?path=${enc(f.path)}&side=${rev}`;
      await get(key);
      keys.add(key);
    }
  }
  // the theme, for page previews
  const needsTheme = docs.some((d) => PREVIEW_KINDS.has(d.kind));
  api['/api/preview-assets'] = needsTheme ? await r.answer('/api/preview-assets') : { props: {}, images: {}, cssText: '' };
  if (r.review.theme) review.theme = r.review.theme;
  api['/api/review'] = review;

  // ---- smaller: the old side of each change as a delta from the new side, then a size budget
  const deltas = deltaPass(api, base, head);
  if (deltas.count) log(`${deltas.count} old version(s) stored as deltas: ${mb(deltas.before)} → ${mb(deltas.after)}`);
  const { dropped, partial } = applyBudget(api, [...docs, ...files], keysOf, extrasOf, maxMb * 1048576);
  review.budget = { maxMb, notCaptured: dropped.length, previewsPartial: partial.length };
  if (dropped.length) log(`over the ${maxMb} MB budget: ${dropped.length} of ${docs.length + files.length} documents and files listed but not captured`);
  if (partial.length) log(`over the ${maxMb} MB budget: ${partial.length} page preview(s) without some of their layouts or snippets`);

  const html = await reviewPage(review.title, dataScript(api, compress));
  const counts = {};
  for (const d of docs) counts[d.kind] = (counts[d.kind] || 0) + 1;
  const summary = {
    title: review.title, base, head, mendix: review.mendix,
    documents: docs.map(({ qn, kind, status, module, notCaptured, previewPartial }) => ({ qn, kind, status, module, ...(notCaptured ? { notCaptured } : {}), ...(previewPartial ? { previewPartial } : {}) })),
    files: files.map(({ path: p, status, notCaptured }) => ({ path: p, status, ...(notCaptured ? { notCaptured } : {}) })),
    budget: review.budget, resaved: review.resaved, converted: review.converted, upgrade: review.upgrade, counts,
  };
  return { html, review, summary };
}

// Snippets and layouts a page, snippet or layout draws inside itself, at the same revision,
// under the URL preview.js asks for.
async function capturePreviewDeps(get, doc, rev, keys) {
  const want = [];
  const scan = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(scan);
    if (o.$Type === 'Forms$SnippetCall' && o.Form) want.push(['snippet', o.Form]);
    if (o.$Type === 'Forms$LayoutCall' && o.Form) want.push(['layout', o.Form]);
    for (const k in o) if (k !== 'Type') scan(o[k]);
  };
  scan(doc);
  const seen = new Set();
  while (want.length) {
    const [k, qn] = want.shift();
    const key = `/api/unit?kind=${k}&qn=${enc(qn)}&rev=${enc(rev)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    keys.add(key);
    const v = await get(key);
    if (v?.doc) scan(v.doc);
  }
}

// Each answer for the old side (a unit, or a layout or snippet a page draws) becomes a delta from
// the same answer for the new side, when both were captured. Checked on the way: an answer that
// does not rebuild exactly stays whole.
function deltaPass(api, base, head) {
  let count = 0, before = 0, after = 0;
  for (const key of Object.keys(api)) {
    let other = null;
    if (key.startsWith('/api/unitat?') && key.endsWith(`&side=${base}`)) other = key.slice(0, -base.length) + head;
    else if (key.startsWith('/api/unit?') && key.endsWith(`&rev=${enc(base)}`)) other = key.slice(0, -enc(base).length) + enc(head);
    if (!other || other === key || !(other in api) || api[key]?.$error || api[other]?.$error) continue;
    const whole = JSON.stringify(api[key]);
    const d = delta(api[key], api[other]);
    if (JSON.stringify(patch(api[other], d)) !== whole) continue;
    const entry = { '~of': other, '~delta': d ?? null };
    const small = JSON.stringify(entry);
    if (small.length >= whole.length) continue;
    api[key] = entry;
    count++; before += whole.length; after += small.length;
  }
  return { count, before, after };
}

// Which documents matter most when not everything fits: what a reviewer looks at first.
const KIND_RANK = ['domainmodel', 'page', 'microflow', 'nanoflow', 'rule', 'snippet', 'layout', 'pagetemplate', 'buildingblock', 'workflow', 'settings', 'navigation', 'projectsecurity', 'modulesecurity', 'enumeration', 'constant'];
const rankOf = (x) => (x.kind ? (KIND_RANK.includes(x.kind) ? KIND_RANK.indexOf(x.kind) : KIND_RANK.length) : KIND_RANK.length + 1);

// Keeps the page under `budget` bytes of data, in two passes. First each document's and file's own
// answers, in rank order (the smaller first within a rank, so more of them fit); what does not fit
// is listed, marked notCaptured. Then, with what is left, the layouts and snippets page previews
// draw, in the same order; a preview that misses some is marked previewPartial and draws a
// placeholder in their place. A big page's snippets can no longer crowd out a hundred microflows.
// An answer shared by several (a layout) is counted once, and a delta always keeps the answer it
// is a delta of.
function applyBudget(api, items, keysOf, extrasOf, budget) {
  const size = new Map();
  const sizeOf = (k) => { if (!size.has(k)) size.set(k, k in api ? JSON.stringify(api[k]).length + k.length : 0); return size.get(k); };
  const closure = (keys) => {
    const out = new Set(), todo = [...(keys || [])];
    while (todo.length) { const k = todo.pop(); if (out.has(k)) continue; out.add(k); const of = api[k]?.['~of']; if (of) todo.push(of); }
    return out;
  };
  const claimed = new Set();
  for (const m of [keysOf, extrasOf]) for (const s of m.values()) for (const k of s) claimed.add(k);
  const kept = new Set(Object.keys(api).filter((k) => !claimed.has(k))); // the review, the theme
  let used = [...kept].reduce((n, k) => n + sizeOf(k), 0) + 20000; // the review itself grows a little
  const cost = (keys) => { let n = 0; for (const k of closure(keys)) if (!kept.has(k)) n += sizeOf(k); return n; };
  const take = (keys) => { for (const k of closure(keys)) if (!kept.has(k)) { kept.add(k); used += sizeOf(k); } };
  const order = (of) => items.map((x, i) => ({ x, i, r: rankOf(x), c: cost(of.get(x)) })).sort((a, b) => a.r - b.r || a.c - b.c || a.i - b.i).map((e) => e.x);
  const dropped = [], partial = [];
  for (const x of order(keysOf)) {
    if (used + cost(keysOf.get(x)) <= budget) take(keysOf.get(x));
    else { x.notCaptured = true; dropped.push(x); }
  }
  for (const x of order(extrasOf)) {
    if (x.notCaptured || !extrasOf.get(x)?.size) continue;
    if (used + cost(extrasOf.get(x)) <= budget) { take(extrasOf.get(x)); continue; }
    // all of them do not fit: as many single layouts and snippets as do
    for (const k of extrasOf.get(x)) if (used + cost([k]) <= budget) take([k]);
    if ([...extrasOf.get(x)].some((k) => !kept.has(k))) { x.previewPartial = true; partial.push(x); }
  }
  if (dropped.length || partial.length) for (const k of Object.keys(api)) if (!kept.has(k)) delete api[k];
  return { dropped, partial };
}

// The captured answers: gzip + base64, so the page carries a sixth or less of the bytes, and the
// browser unpacks it (DecompressionStream). compress = false keeps readable JSON for debugging.
function dataScript(api, compress) {
  const json = JSON.stringify({ api });
  if (!compress) return `<script type="application/json" id="mxr-data">${json.replace(/</g, '\\u003c')}</script>`;
  return `<script type="application/octet-stream" id="mxr-data" data-encoding="gzip+base64">${zlib.gzipSync(json, { level: 9 }).toString('base64')}</script>`;
}

// The review page: CSS, where its data comes from (captured, or a local server), and the UI bundle.
export async function reviewPage(title, dataTag) {
  const css = (await asset('src/ui/review.css')) + '\n' + (await asset('src/ui/static.css'));
  const js = await asset('dist/ui.js');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="generator" content="MxReview">
<title>${esc(title)} · MxReview</title>
<style>${css}</style>
</head>
<body>
<div id="app" aria-live="polite"><div class="loading">Loading the review…</div></div>
<div id="sheet" hidden></div>
${dataTag}
<script type="module">${inlineScript(js)}</script>
</body>
</html>
`;
}

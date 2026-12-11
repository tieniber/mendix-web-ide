#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// MxReview generator: the model changes between two revisions of a Mendix app (MPR v2) as one
// self-contained HTML file.
//
//   node src/gen/generate.mjs --base origin/main --head HEAD [--repo .] [--out mxreview.html]
//        [--mpr App.mpr] [--title "PR title"] [--base-ref main] [--head-ref feature] [--repo-name owner/app]
//        [--mxcli ./mxcli] [--no-theme] [--show-resaved] [--max-mb 50] [--no-compress] [--json summary.json]
//
// The review compares merge-base(base, head) with head, as a pull request does: what landed on the
// base meanwhile is not part of the change. Nothing is checked out and nothing is written to the repo.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { git, BlobReader } from './git.mjs';
import { loadModel, findMpr, kindOfType } from './model.mjs';
import { decodeUnit } from './bson.mjs';
import { canon } from '../ui/canon.js';
import { delta, patch } from '../ui/delta.js';
import zlib from 'node:zlib';
import { compileTheme, designProperties } from './theme.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const enc = encodeURIComponent;

function parseArgs(argv) {
  const o = { repo: '.', out: 'mxreview.html', theme: true, maxMb: 50, compress: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--repo') o.repo = next();
    else if (a === '--base') o.base = next();
    else if (a === '--head') o.head = next();
    else if (a === '--out') o.out = next();
    else if (a === '--mpr') o.mpr = next();
    else if (a === '--title') o.title = next();
    else if (a === '--base-ref') o.baseRef = next();
    else if (a === '--head-ref') o.headRef = next();
    else if (a === '--repo-name') o.repoName = next();
    else if (a === '--mxcli') o.mxcli = next();
    else if (a === '--json') o.json = next();
    else if (a === '--no-theme') o.theme = false;
    else if (a === '--show-resaved') o.showResaved = true;
    else if (a === '--max-mb') { o.maxMb = Number(next()); if (!(o.maxMb > 0)) throw new Error('--max-mb needs a positive number'); }
    else if (a === '--no-compress') o.compress = false;
    else if (a === '-h' || a === '--help') { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 9).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(0); }
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.base || !o.head) throw new Error('--base and --head are required');
  return o;
}

// containers, not documents
const CONTAINER = /^Projects\$(Folder|Module|ModuleImpl|Project)/;
const TEXT_LIMIT = 1e6;

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const repo = path.resolve(o.repo);
  const t0 = Date.now();
  const sha = async (ref) => (await git(repo, ['rev-parse', '--verify', `${ref}^{commit}`])).trim();
  const head = await sha(o.head);
  const baseTip = await sha(o.base);
  const base = (await git(repo, ['merge-base', baseTip, head]).catch(() => '')).trim() || baseTip;
  const mprPath = await findMpr(repo, head, o.mpr);
  const reader = new BlobReader(repo);
  const [mB, mH] = await Promise.all([loadModel(repo, base, mprPath, reader), loadModel(repo, head, mprPath, reader)]);
  log(`read ${mB.units.size} + ${mH.units.size} units (Mendix ${mH.version || '?'}) in ${Date.now() - t0} ms`);

  // ---- what changed
  const raw = await git(repo, ['diff', '--raw', '-z', '--no-abbrev', '--no-renames', base, head]);
  const parts = raw.split('\0');
  const docs = [], files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) (\w)/.exec(parts[i]);
    if (!m) continue;
    const [, , newBlob, st] = m, rel = parts[i + 1];
    const blob = /^0+$/.test(newBlob) ? null : newBlob;
    if (rel === mprPath) continue; // the unit index: its changes show as the units below
    if (!rel.startsWith(mH.contents + '/')) { files.push({ path: rel, status: st, blob }); continue; }
    const u = (st === 'D' ? mB : mH).byPath.get(rel) || mB.byPath.get(rel);
    let type = u?.type, name = u?.name;
    if (!type) {
      // a unit file the index does not list: decode it to say what it is
      try { const d = decodeUnit(await reader.read(st === 'D' ? m[1] : newBlob)); type = d.$Type; name = d.Name ?? null; } catch { type = '?'; }
    }
    if (CONTAINER.test(type || '')) continue;
    const kind = u?.kind || kindOfType(type);
    docs.push({ id: rel.split('/').pop().replace('.mxunit', ''), path: rel, status: st, blob, kind, type, module: u?.module || (u?.qn && !u.module ? '(App)' : '(no longer in the model)'), qn: u?.qn || name || rel });
  }
  const order = (d) => (d.module === '(App)' ? '0' : '1') + d.module + '\u0000' + d.qn;
  docs.sort((a, b) => order(a).localeCompare(order(b)));

  // ---- re-saved, not changed: a Mendix upgrade, or Studio Pro and mxcli writing a unit again,
  // rewrites its bytes (field order, new $IDs, empty lists for new fields) without changing it.
  // Compared by content, those leave the list; the page names them in one collapsed line.
  const side = { [base]: mB, [head]: mH };
  const decoded = new Map();
  const docAt = async (rev, d) => {
    const key = `${rev}:${d.path}`;
    if (!decoded.has(key)) {
      const u = side[rev].byPath.get(d.path);
      decoded.set(key, u ? await side[rev].doc(u) : decodeUnit(await reader.read((await git(repo, ['rev-parse', `${rev}:${d.path}`])).trim())));
    }
    return decoded.get(key);
  };
  const resaved = [];
  if (!o.showResaved) {
    for (let i = docs.length - 1; i >= 0; i--) {
      const d = docs[i];
      if (d.status !== 'M') continue;
      const same = await Promise.all([docAt(base, d), docAt(head, d)]).then(([a, b]) => canon(a) === canon(b)).catch(() => false);
      if (same) { resaved.unshift(d); docs.splice(i, 1); decoded.delete(`${base}:${d.path}`); decoded.delete(`${head}:${d.path}`); }
    }
  }
  if (resaved.length) log(`${resaved.length} document(s) re-saved with no content change, left out of the list`);

  // ---- converted by a Mendix upgrade: when the version differs, the converter rewrites many
  // documents of a kind in exactly the same fields (11.17 moved every popup page's close action into
  // a new property), and adds units of types the old version did not have. Those form one collapsed
  // group naming the fields; a document with any change beyond the shared pattern stays in the list.
  const converted = [];
  const upgraded = mB.version && mH.version && mB.version !== mH.version;
  if (upgraded && !o.showResaved) {
    const baseTypes = new Set([...mB.units.values()].map((u) => u.type));
    const sig = new Map();
    for (const d of docs) {
      if (d.status === 'A' && d.type && !baseTypes.has(d.type)) { d.fields = [`new document type ${d.type}`]; d.upgrade = true; continue; }
      if (d.status !== 'M') continue;
      const ch = changedFields(JSON.parse(canon(await docAt(base, d))), JSON.parse(canon(await docAt(head, d))));
      d.fields = [...new Set(ch.map((c) => c.path))].sort();
      if (!ch.some((c) => c.added)) continue;
      const key = d.kind + '|' + d.fields.join(',');
      sig.set(key, (sig.get(key) || 0) + 1);
      d.sig = key;
    }
    for (let i = docs.length - 1; i >= 0; i--) {
      const d = docs[i];
      if (d.upgrade || (d.sig && sig.get(d.sig) >= UPGRADE_PATTERN_MIN)) {
        converted.unshift({ qn: d.qn, kind: d.kind, module: d.module, status: d.status, fields: d.fields });
        docs.splice(i, 1);
      }
      delete d.sig; delete d.fields; delete d.upgrade;
    }
    if (converted.length) log(`${converted.length} document(s) converted by the upgrade ${mB.version} → ${mH.version}, grouped`);
  }

  // ---- the answers the UI will ask for, keyed by its own URLs
  const api = {};
  const subject = (await git(repo, ['show', '-s', '--format=%s%x09%cI', head])).trim().split('\t');
  const review = {
    title: o.title || subject[0], repo: o.repoName || path.basename(repo), baseRef: o.baseRef || o.base, headRef: o.headRef || o.head,
    hash: head, short: head.slice(0, 7), parent: base, at: subject[1], docs, files,
    resaved: resaved.map(({ qn, kind, module }) => ({ qn, kind, module })), converted,
    upgrade: upgraded ? { from: mB.version, to: mH.version } : null, generated: new Date().toISOString(),
    mendix: mH.version, mxcli: null,
  };
  api['/api/review'] = review;
  // every key a document or file needs, so the size budget can keep or drop it whole
  // (the document's own answers), and the layouts and snippets its preview draws (extras)
  const keysOf = new Map(), extrasOf = new Map();
  for (const d of docs) {
    const keys = new Set(), extras = new Set();
    keysOf.set(d, keys);
    extrasOf.set(d, extras);
    for (const rev of [d.status === 'A' ? null : base, d.status === 'D' ? null : head]) {
      if (!rev) continue;
      const doc = await docAt(rev, d);
      const key = `/api/unitat?path=${enc(d.path)}&side=${rev}`;
      api[key] = { doc };
      keys.add(key);
      if (['page', 'snippet', 'layout'].includes(d.kind)) await capturePreviewDeps(api, doc, side[rev], rev, extras);
    }
  }
  for (const f of files) {
    const keys = new Set();
    keysOf.set(f, keys);
    for (const rev of [f.status === 'A' ? null : base, f.status === 'D' ? null : head]) {
      if (!rev) continue;
      const buf = await git(repo, ['show', `${rev}:${f.path}`], { encoding: 'buffer' }).catch(() => null);
      const key = `/api/fileat?path=${enc(f.path)}&side=${rev}`;
      keys.add(key);
      if (!buf) api[key] = { text: null };
      else if (buf.length > TEXT_LIMIT || buf.subarray(0, 8000).includes(0)) api[key] = { binary: true, size: buf.length };
      else api[key] = { text: buf.toString('utf8') };
    }
  }

  // ---- MDL, when mxcli is at hand
  if (o.mxcli && docs.length) {
    const version = await run(o.mxcli, ['--version']).then((r) => r.stdout.trim().split('\n')[0]).catch(() => null);
    if (version) {
      review.mxcli = version;
      for (const rev of [base, head]) {
        const want = docs.filter((d) => (rev === base ? d.status !== 'A' : d.status !== 'D') && DESCRIBE[d.kind]);
        if (!want.length) continue;
        const dir = await unpack(repo, rev, mprPath, mH.contents);
        for (const d of want) {
          const cmd = DESCRIBE[d.kind] === true ? null : PROJECT_DESCRIBE[d.kind] || `DESCRIBE ${DESCRIBE[d.kind]} ${d.qn}`;
          if (!cmd) continue;
          const r = await run(o.mxcli, ['-q', '-p', path.join(dir, mprPath), '-c', cmd]).catch((e) => ({ code: 1, stdout: '', stderr: e.message }));
          const key = `/api/describeat?side=${rev}&kind=${enc(d.kind)}&qn=${enc(d.qn)}`;
          api[key] = { ok: r.code === 0 && !!r.stdout.trim(), text: r.code === 0 ? r.stdout : '' };
          keysOf.get(d).add(key);
        }
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } else log(`mxcli at ${o.mxcli} did not run: no MDL view`);
  }

  // ---- the theme, for page previews
  const needsTheme = docs.some((d) => ['page', 'snippet', 'layout'].includes(d.kind));
  let cssText = '';
  if (needsTheme && o.theme) {
    const t1 = Date.now();
    const res = await compileTheme(repo, head, path.posix.dirname(mprPath)).catch((e) => ({ css: '', error: e.message }));
    cssText = res.css;
    log(res.error ? `theme not compiled: ${res.error}` : `theme compiled (${Math.round(cssText.length / 1024)} KB) in ${Date.now() - t1} ms${res.warnings ? `, ${res.warnings}` : ''}`);
    review.theme = res.error ? { error: res.error } : { ok: true, skipped: res.skipped || [] };
  }
  api['/api/preview-assets'] = { props: needsTheme ? await designProperties(repo, head, path.posix.dirname(mprPath)) : {}, images: {}, cssText };
  reader.close();

  // ---- smaller: the old side of each change as a delta from the new side, then a size budget
  const deltas = deltaPass(api, base, head);
  if (deltas.count) log(`${deltas.count} old version(s) stored as deltas: ${mb(deltas.before)} → ${mb(deltas.after)}`);
  const { dropped, partial } = applyBudget(api, [...docs, ...files], keysOf, extrasOf, o.maxMb * 1048576);
  review.budget = { maxMb: o.maxMb, notCaptured: dropped.length, previewsPartial: partial.length };
  if (dropped.length) log(`over the ${o.maxMb} MB budget: ${dropped.length} of ${docs.length + files.length} documents and files listed but not captured`);
  if (partial.length) log(`over the ${o.maxMb} MB budget: ${partial.length} page preview(s) without some of their layouts or snippets`);

  // ---- the file
  const html = await page(review, api, o.compress);
  fs.mkdirSync(path.dirname(path.resolve(o.out)), { recursive: true });
  fs.writeFileSync(o.out, html);
  log(`${docs.length} documents, ${files.length} other files → ${o.out} (${Math.round(html.length / 1024)} KB) in ${Date.now() - t0} ms`);
  if (o.json) {
    const counts = {};
    for (const d of docs) counts[d.kind] = (counts[d.kind] || 0) + 1;
    fs.writeFileSync(o.json, JSON.stringify({ title: review.title, base, head, mendix: review.mendix, documents: docs.map(({ qn, kind, status, module, notCaptured, previewPartial }) => ({ qn, kind, status, module, ...(notCaptured ? { notCaptured } : {}), ...(previewPartial ? { previewPartial } : {}) })), files: files.map(({ path: p, status, notCaptured }) => ({ path: p, status, ...(notCaptured ? { notCaptured } : {}) })), budget: review.budget, resaved: review.resaved, converted, upgrade: review.upgrade, counts }, null, 2));
  }
}

// A document is "converted" only when at least this many of its kind share its exact change pattern.
const UPGRADE_PATTERN_MIN = 3;

// The fields that differ between two canon()ed documents, as paths with list positions shown as
// [] (so the same change in the third widget and the fifth reads the same); added marks a field the
// old side did not have at all.
function changedFields(a, b, at = '', out = []) {
  const obj = (x) => x && typeof x === 'object';
  if (!obj(a) || !obj(b) || Array.isArray(a) !== Array.isArray(b)) {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path: at.replace(/^\./, '') || '(document)', added: a === undefined });
    return out;
  }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) changedFields(a[k], b[k], Array.isArray(a) ? `${at}[]` : `${at}.${k}`, out);
  return out;
}

// Snippets and layouts a page, snippet or layout draws inside itself, at the same revision,
// under the URL preview.js asks for.
async function capturePreviewDeps(api, doc, model, rev, keys) {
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
    if (!(key in api)) {
      const u = model.find(k, qn);
      if (!u) { api[key] = { $error: `${qn} is not in the model` }; continue; }
      api[key] = { id: u.id, rev, doc: await model.doc(u) };
    }
    if (api[key].doc) scan(api[key].doc);
  }
}

const mb = (n) => (n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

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
const KIND_RANK = ['domainmodel', 'page', 'microflow', 'nanoflow', 'snippet', 'layout', 'workflow', 'settings', 'navigation', 'projectsecurity', 'modulesecurity', 'enumeration', 'constant'];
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

// kind → mxcli DESCRIBE keyword
const DESCRIBE = {
  microflow: 'MICROFLOW', nanoflow: 'NANOFLOW', page: 'PAGE', snippet: 'SNIPPET', layout: 'LAYOUT', enumeration: 'ENUMERATION', constant: 'CONSTANT',
  javaaction: 'JAVA ACTION', javascriptaction: 'JAVASCRIPT ACTION', buildingblock: 'BUILDING BLOCK', importmapping: 'IMPORT MAPPING', exportmapping: 'EXPORT MAPPING',
  jsonstructure: 'JSON STRUCTURE', publishedrestservice: 'PUBLISHED REST SERVICE', scheduledevent: 'SCHEDULED EVENT', regularexpression: 'REGULAR EXPRESSION',
  workflow: 'WORKFLOW', navigation: true, settings: true, projectsecurity: true,
};
const PROJECT_DESCRIBE = { navigation: 'DESCRIBE NAVIGATION', settings: 'DESCRIBE SETTINGS', projectsecurity: 'SHOW PROJECT SECURITY' };

// The .mpr and mprcontents/ of a revision in a temp folder, for mxcli to read.
async function unpack(repo, rev, mprPath, contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-rev-'));
  await new Promise((resolve, reject) => {
    const tar = execFile('tar', ['-x', '-C', dir], (err) => (err ? reject(err) : resolve()));
    const g = execFile('git', ['archive', rev, mprPath, contents], { cwd: repo, encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 * 1024 });
    g.stdout.pipe(tar.stdin);
    g.on('error', reject);
  });
  return dir;
}

function run(cmd, args, { timeout = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && err.code === 'ENOENT') return reject(err);
      resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

const log = (s) => console.error(`mxreview: ${s}`);

// The page: CSS, the captured data, and the UI bundle, all inline.
async function page(review, api, compress = true) {
  const css = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'review.css'), 'utf8') + '\n' + fs.readFileSync(path.join(ROOT, 'src', 'ui', 'static.css'), 'utf8');
  const js = await bundle();
  const json = JSON.stringify({ api });
  // gzip + base64: the page carries a sixth or less of the bytes, and the browser unpacks it
  // (DecompressionStream). --no-compress keeps readable JSON for debugging.
  const data = compress ? zlib.gzipSync(json, { level: 9 }).toString('base64') : json.replace(/</g, '\\u003c');
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="generator" content="MxReview">
<title>${esc(review.title)} · MxReview</title>
<style>${css}</style>
</head>
<body>
<div id="app" aria-live="polite"><div class="loading">Loading the review…</div></div>
<div id="sheet" hidden></div>
<script type="${compress ? 'application/octet-stream' : 'application/json'}" id="mxr-data"${compress ? ' data-encoding="gzip+base64"' : ''}>${data}</script>
<script type="module">${js.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`;
}

// The UI as one ES module: the prebuilt dist/ui.js when present (npm run build), else bundled now.
async function bundle() {
  const dist = path.join(ROOT, 'dist', 'ui.js');
  if (fs.existsSync(dist)) return fs.readFileSync(dist, 'utf8');
  const esbuild = await import('esbuild');
  const r = await esbuild.build({ entryPoints: [path.join(ROOT, 'src', 'ui', 'review.js')], bundle: true, format: 'esm', write: false, minify: true, target: 'es2022' });
  return r.outputFiles[0].text;
}

main().catch((e) => { log(e.message); process.exit(1); });

#!/usr/bin/env node
// Mendix web IDE — server. A read-only view of a Mendix project: browse, search and diff the model.
//
// Reads:  <App>.mpr (SQLite unit index) + mprcontents/**/*.mxunit (BSON) for everything it shows
//         (model.mjs), git for history, and, only if it is installed, the Mendix CLI for its own
//         view of a document and the consistency check (mendix.mjs).
// Writes: never the model. Only its own state in .web-ide/ (self-gitignored) and flags in docs/flags/.
//
// Usage: npx github:tieniber/mendix-web-ide [project-root | App.mpr] [--port 4317] [--app-url http://127.0.0.1:8080] [--lan]
// Binds to 127.0.0.1 unless --lan; a phone on the LAN must pair first.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeUnit } from './bson.mjs';
import { listFlags, readFlag, createFlag, updateFlag, deleteFlag, screenshotPath, feedbackToken, feedbackTokenOk } from './flags.mjs';
import { MPR, ROOT, PROJECT_NAME, APP_URL, PORT, LAN } from './project.mjs';
import { stamp, unitFile, unitHash, loadIndex, language, unitFor, redact, projectTree, refsTo, searchModel } from './model.mjs';
import * as mendix from './mendix.mjs';
import { send, readBody, foreign, bad } from './server/http.mjs';
import { REV, SIDE, unitAtRev, revAt, readAt, dayDiff, commitDiff, recentCommits, pendingDiff, recentDocs, versions, compare, history, flagCommits, reviewable } from './server/git.mjs';
import { describe, describeAt, problems, snapshotFor } from './server/describe.mjs';
import { runtimeErrors } from './server/runtime-log.mjs';
import { resolveWidget } from './server/widgets.mjs';
import { captureShot, startAutoCapture } from './server/shots.mjs';
import { inappFeedback, feedbackStatus, inappCors } from './server/feedback.mjs';
import { startAsk, askView, asks } from './server/ask.mjs';
import { access } from './server/access.mjs';
import { PUBLIC, SHARED, uiStamp, previewAssets } from './server/assets.mjs';
import { isLoopback, sessionOf, lanUrls, newPairingCode, pair, saveSessions, LOCAL_ONLY } from './server/pairing.mjs';

const APP = APP_URL;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

async function flagsWithCommits() {
  const commits = await flagCommits();
  return listFlags().map((f) => ({ ...f, commit: commits.get(f.id) || null }));
}

// ---------- the routes ----------
//
// One line per route: [method, path, handler]. '*' is any method; a path is the exact pathname or
// a RegExp whose groups reach the handler as c.m. A handler gets c = { req, res, url, q, m, body }
// (body(max) reads the JSON sent) and returns what to send as JSON with 200, or answer(code, …)
// for anything else, or nothing once it has written the response itself. The caller's mistakes
// are thrown (bad(message, status)); handle() turns them into the answer.

const ANSWER = Symbol('answer');
const answer = (code, body, type) => ({ [ANSWER]: true, code, body, type });
const UNIT_PATH = /^mprcontents\/[0-9a-f/]+\/[0-9a-f-]{36}\.mxunit$/;
const ASSET_TYPES = { css: 'text/css', ttf: 'font/ttf', woff: 'font/woff', woff2: 'font/woff2', eot: 'application/vnd.ms-fontobject', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

// The page preview (shared/preview.js) styles its mock DOM with the app's own built theme: the
// CSS, fonts and images under deployment/web, served read-only (no scripts), whether or not the
// app is running. (A theme may also name its fonts by the app's own absolute path, /resources/…)
function appAsset({ res, m }) {
  const rel = decodeURIComponent(m[1] === 'appasset' ? m[2] : `resources/${m[2]}`);
  const webDir = path.join(ROOT, 'deployment', 'web');
  const p = path.resolve(webDir, rel);
  const ext = path.extname(p).slice(1).toLowerCase();
  if (!p.startsWith(webDir + path.sep) || !ASSET_TYPES[ext] || !fs.existsSync(p)) return answer(404, 'not found', 'text/plain');
  res.writeHead(200, { 'content-type': ASSET_TYPES[ext], 'cache-control': 'no-cache' });
  res.end(fs.readFileSync(p));
}

const ROUTES = [
  // ---- the phone, and pairing
  ['*', '/m', ({ res }) => { res.writeHead(302, { location: '/m/' }); res.end(); }],
  ['*', '/api/m/me', ({ req }) => ({ local: isLoopback(req), paired: isLoopback(req) || !!sessionOf(req), project: path.basename(MPR), appPort: new URL(APP).port || '80', ui: uiStamp(), language: language() })],
  ['POST', '/api/m/pair', async ({ req, res, body }) => { await pair(req, res, await body()); }],
  ['POST', '/api/m/code', () => newPairingCode()],
  ['POST', '/api/m/signout-all', () => { saveSessions({}); return { phones: [] }; }],
  ['*', '/api/m/commit', ({ q }) => commitDiff(String(q.hash || ''))],
  ['*', '/api/m/commits', () => recentCommits()],
  ['*', '/api/m/pending', () => pendingDiff()],
  ['*', '/api/m/recent-docs', () => recentDocs()],

  // ---- from inside the running app (handle() checks origin and token before any of these)
  ['POST', '/api/inapp/resolve', async ({ body }) => resolveWidget(await body())],
  ['POST', '/api/inapp/flag', async ({ body }) => {
    const b = await body();
    const r = resolveWidget(b);
    if (!r.doc) throw bad('no page in the model has these widgets');
    const note = String(b.note || '').trim().slice(0, 8000);
    if (!note) throw bad('a note is needed');
    const snapshot = await snapshotFor({ doc: r.doc, element: r.element }).catch(() => '');
    return createFlag({ kind: ['bug', 'change', 'question'].includes(b.kind) ? b.kind : 'change', note, anchor: { doc: r.doc, ...(r.element ? { element: r.element } : {}) }, snapshot, context: { from: 'app', url: String(b.href || '').slice(0, 300), chain: (b.names || []).slice(0, 12), page: r.page || undefined } });
  }],
  ['POST', '/api/inapp/feedback', async ({ body }) => inappFeedback(await body(12e6))],
  ['*', '/api/inapp/feedback/status', ({ q }) => feedbackStatus(String(q.ids || ''))],
  ['POST', /^\/api\/inapp\/feedback\/(F-[\w-]+)\/reply$/, async ({ m, body }) => {
    const text = String((await body()).text || '').trim().slice(0, 4000);
    if (!text) throw bad('empty reply');
    updateFlag(m[1], { reply: text });
    return feedbackStatus(m[1])[0] || {};
  }],

  // ---- flags
  ['GET', '/api/flags', () => flagsWithCommits()],
  ['POST', '/api/flags', async ({ body }) => {
    const b = await body();
    const snapshot = String(b.snapshot || '').slice(0, 60000) || await snapshotFor(b.anchor || {}).catch(() => '');
    return createFlag({ ...b, snapshot });
  }],
  ['POST', /^\/api\/flags\/(F-[\w-]+)$/, async ({ req, m, body }) => {
    const b = await body();
    if (!b.delete) return updateFlag(m[1], b);
    if (!isLoopback(req)) return answer(403, { error: 'Only from the desktop' });
    deleteFlag(m[1]);
    return { deleted: m[1] };
  }],
  ['POST', /^\/api\/flags\/(F-[\w-]+)\/capture$/, async ({ m, q }) => {
    try { readFlag(m[1]); } catch { return answer(404, { error: 'no such flag' }); }
    try { return await captureShot(m[1], q.which === 'before' ? 'before' : 'after'); } catch (e) { return answer(e.code === 409 ? 409 : 400, { error: e.message }); }
  }],
  ['*', /^\/api\/flags\/(F-[\w-]+)\/screenshot$/, ({ res, m, q }) => {
    let f; try { f = readFlag(m[1]); } catch { return answer(404, 'no such flag', 'text/plain'); }
    const p = screenshotPath(q.which === 'after' ? f.afterShot?.file : q.which === 'before' ? f.beforeShot?.file : f.screenshot);
    if (!p || !fs.existsSync(p)) return answer(404, 'no screenshot', 'text/plain');
    res.writeHead(200, { 'content-type': p.endsWith('.png') ? 'image/png' : 'image/jpeg', 'cache-control': 'no-store' });
    res.end(fs.readFileSync(p));
  }],
  // what a flag's anchor looks like right now, made the way a new flag's snapshot is
  ['POST', '/api/snapshot', async ({ body }) => ({ text: await snapshotFor((await body()).anchor || {}) })],

  // ---- the project and the model
  ['*', '/api/info', () => ({ project: path.basename(MPR), name: PROJECT_NAME, root: ROOT, language: language(), appUrl: APP, feedbackToken: feedbackToken() })],
  ['*', '/api/tree', () => projectTree()],
  // what this IDE can do here: the Mendix CLI is optional, and so is Claude for "Ask about this"
  ['*', '/api/tools', async () => ({ mendix: await mendix.mendixCli() })],
  // the model's write stamp; the IDE polls it to refresh tabs the model changed under
  ['*', '/api/stamp', () => ({ stamp: stamp() })],
  ['POST', '/api/hashes', async ({ body }) => {
    const { ids = [] } = await body();
    const out = {};
    for (const id of ids) {
      if (!/^[0-9a-f-]{36}$/.test(id)) continue;
      try { out[id] = unitHash(fs.readFileSync(unitFile(id))); } catch { out[id] = null; }
    }
    return out;
  }],
  ['*', '/api/types', () => loadIndex().types],
  ['*', '/api/unit', async ({ q }) => {
    const u = unitFor(q.kind, q.qn || '');
    if (q.rev) {
      if (!REV.test(q.rev)) throw bad('bad revision');
      if (!u) throw bad(`no unit for ${q.kind} ${q.qn}`, 404);
      const buf = await unitAtRev(u.id, q.rev);
      if (!buf) return answer(404, { error: `${q.qn} did not exist at ${q.rev}`, missing: true });
      return { id: u.id, rev: q.rev, hash: unitHash(buf), doc: redact(decodeUnit(buf)) };
    }
    if (u) return { ...u, doc: redact(u.doc) };
    const sys = (q.qn || '').split('.')[0] === 'System';
    throw bad(sys ? 'The System module is built into the Mendix runtime; it is not stored in the project, so there is nothing to show.' : `no unit for ${q.kind} ${q.qn}`, 404);
  }],
  ['*', '/api/describe', ({ q }) => describe(String(q.kind || ''), String(q.qn || ''), { own: q.own === '1' })],
  ['*', '/api/access', ({ q }) => access(q.kind, q.qn || '', q.entity || '')],
  ['*', '/api/refs', ({ q }) => refsTo(String(q.qn || ''))],
  ['*', '/api/search', ({ q }) => searchModel(String(q.q || '').slice(0, 200))],
  ['*', '/api/problems', ({ q }) => problems({ fresh: q.fresh === '1' })],
  ['*', '/api/runtime-errors', () => runtimeErrors()],
  ['*', '/api/preview-assets', () => previewAssets()],
  ['*', /^\/(appasset|resources)\/(.*)$/, appAsset],

  // ---- the model as it was (git)
  ['*', '/api/revat', async ({ q }) => ({ rev: await revAt(String(q.time || '')) })],
  ['*', '/api/daydiff', ({ q }) => dayDiff({ from: String(q.from || ''), to: String(q.to || ''), mode: ['commits', 'staged', 'worktree'].includes(q.mode) ? q.mode : 'staged' })],
  // any two versions: base and head are a branch, tag or commit (head also WORKTREE); split=1 compares from where they parted
  ['*', '/api/versions', () => versions()],
  ['*', '/api/compare', ({ q }) => compare({ base: String(q.base || ''), head: String(q.head || ''), split: q.split === '1' })],
  // one document's versions, by kind and name, or by its file (a document no longer in the model)
  ['*', '/api/history', ({ q }) => {
    if (q.path && !UNIT_PATH.test(q.path)) throw bad('bad path');
    const u = q.path ? null : unitFor(String(q.kind || ''), String(q.qn || ''));
    if (!q.path && !u) throw bad(`no ${q.kind || 'document'} ${q.qn || ''} in the model`, 404);
    const rel = q.path || u.file.split(path.sep).join('/');
    return history(rel).then((h) => ({ path: rel, ...h }));
  }],
  ['*', '/api/unitat', async ({ q }) => {
    if (!UNIT_PATH.test(q.path || '') || !SIDE.test(q.side || '')) throw bad('bad path or side');
    const buf = await readAt(q.path, q.side);
    if (!buf) return answer(404, { error: 'not there', missing: true });
    return { hash: unitHash(buf), doc: redact(decodeUnit(buf)) };
  }],
  ['*', '/api/fileat', async ({ q }) => {
    const rel = path.normalize(String(q.path || '')).split(path.sep).join('/');
    if (!SIDE.test(q.side || '') || !(await reviewable(rel, q.side))) throw bad('bad path or side');
    const buf = await readAt(rel, q.side);
    if (!buf) return { text: null };
    if (buf.length > 1e6 || buf.subarray(0, 8000).includes(0)) return { binary: true, size: buf.length };
    return { hash: unitHash(buf), text: buf.toString('utf8') };
  }],
  ['*', '/api/describeat', ({ q }) => {
    if (!SIDE.test(q.side || '')) throw bad('bad side');
    const rel = String(q.path || '');
    if (rel && !UNIT_PATH.test(rel)) throw bad('bad path');
    return describeAt(q.side, String(q.kind || ''), String(q.qn || ''), rel || null);
  }],

  // ---- Ask about this
  ['POST', '/api/ask', async ({ body }) => startAsk(await body())],
  ['*', /^\/api\/ask\/(\d+)$/, ({ m }) => { const r = asks.get(m[1]); return r ? askView(r) : answer(404, { error: 'no such question' }); }],
];

// exact paths by "METHOD path" (and "* path"); the patterns in the order written
const EXACT = new Map(ROUTES.filter(([, p]) => typeof p === 'string').map(([method, p, fn]) => [`${method} ${p}`, fn]));
const PATTERNS = ROUTES.filter(([, p]) => p instanceof RegExp);
function route(method, pathname) {
  const fn = EXACT.get(`${method} ${pathname}`) || EXACT.get(`* ${pathname}`);
  if (fn) return { fn, m: null };
  for (const [m0, re, f] of PATTERNS) {
    if (m0 !== '*' && m0 !== method) continue;
    const m = re.exec(pathname);
    if (m) return { fn: f, m };
  }
  return null;
}

// the pages are in public/; the code they share with the server is beside it, at /shared/
function staticFile(pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.endsWith('/') ? pathname.slice(1) + 'index.html' : pathname.slice(1);
  const base = rel.startsWith('shared/') ? SHARED : PUBLIC;
  const file = path.join(base, path.normalize(rel.startsWith('shared/') ? rel.slice('shared/'.length) : rel));
  if (!file.startsWith(base + path.sep) || !MIME[path.extname(file)] || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return answer(404, 'not found', 'text/plain');
  return answer(200, fs.readFileSync(file, 'utf8'), MIME[path.extname(file)]);
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const q = Object.fromEntries(url.searchParams);
  try {
    // who may ask at all
    const why = foreign(req, url);
    if (why) return send(res, 403, { error: why });
    if (!isLoopback(req)) {
      // the phone page, and the code it loads (m.js imports from the folder above and from /shared/): none of it is the project's
      const code = /\.(js|css)$/.test(url.pathname) && !/^\/(api|appasset|resources)\//.test(url.pathname);
      const open = (req.method === 'GET' && (url.pathname === '/m' || url.pathname.startsWith('/m/') || code)) || (url.pathname === '/api/m/pair' && req.method === 'POST');
      if (!open && !sessionOf(req)) {
        if (url.pathname.startsWith('/api/')) return send(res, 401, { error: 'Pair this device first', pair: true });
        res.writeHead(302, { location: '/m/' }); return res.end();
      }
      if (LOCAL_ONLY.has(url.pathname)) return send(res, 403, { error: 'Only from the desktop' });
    }
    const inapp = url.pathname.startsWith('/api/inapp/');
    if (inapp) {
      const ok = inappCors(req, res);
      if (req.method === 'OPTIONS') { res.writeHead(ok ? 204 : 403); return res.end(); }
      if (req.headers.origin && !ok) return send(res, 403, { error: 'origin not allowed' });
      // once the project has a feedback token, only who sends it may leave feedback
      if (!feedbackTokenOk(req.headers['x-ide-token'])) return send(res, 403, { error: 'This IDE wants its feedback token (X-Ide-Token). Get it with: mendix-web-ide-flags feedback-token' });
    }
    const hit = route(req.method, url.pathname);
    const out = hit
      ? await hit.fn({ req, res, url, q, m: hit.m, body: (max) => readBody(req, max) })
      : inapp ? answer(404, { error: 'not found' }) : staticFile(url.pathname);
    if (res.headersSent) return undefined; // the handler wrote the response itself
    if (out?.[ANSWER]) return send(res, out.code, out.body, out.type);
    return send(res, 200, out);
  } catch (e) {
    // the caller's mistake (a bad flag id, a missing note) is a 4xx; anything else is ours
    const status = e?.status || (e?.code === 'ENOENT' ? 404 : 500);
    if (status === 500) console.error(`${req.method} ${url.pathname}: ${e?.stack || e}`);
    if (res.headersSent) return res.end();
    return send(res, status, { error: String(e?.message || e) });
  }
}

// ---------- starting ----------
//
// Nothing listens on import. start() answers with the listening server; a test gives it port 0.

export const createServer = () => http.createServer(handle);

export function start({ port = PORT, host = LAN ? '0.0.0.0' : '127.0.0.1', autoCapture = true } = {}) {
  loadIndex();
  const server = createServer();
  if (autoCapture) startAutoCapture();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

// The command line's start: says where it listens, or why it cannot, in a sentence.
export async function main() {
  try {
    await start();
  } catch (e) {
    if (e.code === 'EADDRINUSE') console.error(`web-ide: port ${PORT} is already in use, probably by another project's IDE. Give this one its own: --port ${PORT + 1}`);
    else if (e.code === 'EACCES') console.error(`web-ide: not allowed to listen on port ${PORT}. Pick one above 1024 with --port.`);
    else console.error(`web-ide: ${e.message}`);
    process.exit(2);
  }
  console.log(`Mendix web IDE: http://127.0.0.1:${PORT}  (${MPR})`);
  if (LAN) console.log(`Phone: ${lanUrls().join('  ')}  (pair with the code from the Phone button)`);
}

// run directly: node server.mjs [project] [options]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

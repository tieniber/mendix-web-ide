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
import { stamp, unitFile, unitHash, loadIndex, unitFor, redact, projectTree, refsTo, searchModel } from './model.mjs';
import * as mendix from './mendix.mjs';
import { send, readBody, foreign } from './server/http.mjs';
import { REV, SIDE, unitAtRev, revAt, readAt, dayDiff, commitDiff, recentCommits, pendingDiff, recentDocs, flagCommits, reviewable } from './server/git.mjs';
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

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const q = Object.fromEntries(url.searchParams);
  try {
    const why = foreign(req, url);
    if (why) return send(res, 403, { error: why });
    if (!isLoopback(req)) {
      // the phone page, and the code it loads (m.js imports from the folder above and from /shared/): none of it is the project's
      const code = /\.(js|css)$/.test(url.pathname) && !/^\/(api|appasset|resources)\//.test(url.pathname);
      const open = (req.method === 'GET' && (url.pathname === '/m' || url.pathname.startsWith('/m/') || code)) || (url.pathname === '/api/m/pair' && req.method === 'POST') || url.pathname === '/api/m/me';
      if (!open && !sessionOf(req)) {
        if (url.pathname.startsWith('/api/')) return send(res, 401, { error: 'Pair this device first', pair: true });
        res.writeHead(302, { location: '/m/' }); return res.end();
      }
      if (LOCAL_ONLY.has(url.pathname)) return send(res, 403, { error: 'Only from the desktop' });
    }
    if (url.pathname === '/m') { res.writeHead(302, { location: '/m/' }); return res.end(); }
    if (url.pathname === '/api/m/me') return send(res, 200, { local: isLoopback(req), paired: isLoopback(req) || !!sessionOf(req), project: path.basename(MPR), appPort: new URL(APP).port || '80', ui: uiStamp() });
    if (url.pathname === '/api/m/pair' && req.method === 'POST') return pair(req, res, await readBody(req));
    if (url.pathname === '/api/m/code' && req.method === 'POST') return send(res, 200, await newPairingCode());
    if (url.pathname === '/api/m/signout-all' && req.method === 'POST') { saveSessions({}); return send(res, 200, { phones: [] }); }
    if (url.pathname === '/api/m/commit') return send(res, 200, await commitDiff(String(q.hash || '')));
    if (url.pathname === '/api/m/commits') return send(res, 200, await recentCommits());
    if (url.pathname === '/api/m/pending') return send(res, 200, await pendingDiff());
    if (url.pathname === '/api/m/recent-docs') return send(res, 200, await recentDocs());
    if (url.pathname.startsWith('/api/inapp/')) {
      const ok = inappCors(req, res);
      if (req.method === 'OPTIONS') { res.writeHead(ok ? 204 : 403); return res.end(); }
      if (req.headers.origin && !ok) return send(res, 403, { error: 'origin not allowed' });
      // once the project has a feedback token, only who sends it may leave feedback
      if (!feedbackTokenOk(req.headers['x-ide-token'])) return send(res, 403, { error: 'This IDE wants its feedback token (X-Ide-Token). Get it with: mendix-web-ide-flags feedback-token' });
      if (url.pathname === '/api/inapp/resolve' && req.method === 'POST') return send(res, 200, resolveWidget(await readBody(req)));
      if (url.pathname === '/api/inapp/flag' && req.method === 'POST') {
        const b = await readBody(req);
        const r = resolveWidget(b);
        if (!r.doc) return send(res, 400, { error: 'no page in the model has these widgets' });
        const note = String(b.note || '').trim().slice(0, 8000);
        if (!note) return send(res, 400, { error: 'a note is needed' });
        const snapshot = await snapshotFor({ doc: r.doc, element: r.element }).catch(() => '');
        return send(res, 200, createFlag({ kind: ['bug', 'change', 'question'].includes(b.kind) ? b.kind : 'change', note, anchor: { doc: r.doc, ...(r.element ? { element: r.element } : {}) }, snapshot, context: { from: 'app', url: String(b.href || '').slice(0, 300), chain: (b.names || []).slice(0, 12), page: r.page || undefined, text: String(b.text || '').slice(0, 200) || undefined } }));
      }
      if (url.pathname === '/api/inapp/feedback' && req.method === 'POST') return send(res, 200, await inappFeedback(await readBody(req, 12e6)));
      if (url.pathname === '/api/inapp/feedback/status') return send(res, 200, feedbackStatus(String(q.ids || '')));
      const rm = /^\/api\/inapp\/feedback\/(F-[\w-]+)\/reply$/.exec(url.pathname);
      if (rm && req.method === 'POST') {
        const text = String((await readBody(req)).text || '').trim().slice(0, 4000);
        if (!text) return send(res, 400, { error: 'empty reply' });
        updateFlag(rm[1], { reply: text });
        return send(res, 200, feedbackStatus(rm[1])[0] || {});
      }
      return send(res, 404, { error: 'not found' });
    }
    const cm = /^\/api\/flags\/(F-[\w-]+)\/capture$/.exec(url.pathname);
    if (cm && req.method === 'POST') {
      try { readFlag(cm[1]); } catch { return send(res, 404, { error: 'no such flag' }); }
      try { return send(res, 200, await captureShot(cm[1], q.which === 'before' ? 'before' : 'after')); } catch (e) { return send(res, e.code === 409 ? 409 : 400, { error: e.message }); }
    }
    const sm = /^\/api\/flags\/(F-[\w-]+)\/screenshot$/.exec(url.pathname);
    if (sm) {
      let f; try { f = readFlag(sm[1]); } catch { return send(res, 404, 'no such flag', 'text/plain'); }
      const p = screenshotPath(q.which === 'after' ? f.afterShot?.file : q.which === 'before' ? f.beforeShot?.file : f.screenshot);
      if (!p || !fs.existsSync(p)) return send(res, 404, 'no screenshot', 'text/plain');
      res.writeHead(200, { 'content-type': p.endsWith('.png') ? 'image/png' : 'image/jpeg', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(p));
    }
    // The page preview (public/preview.js) styles its mock DOM with the app's own built theme: the
    // CSS, fonts and images under deployment/web, served read-only (no scripts), whether or not the
    // app is running.
    // (a theme may also name its fonts by the app's own absolute path, /resources/…)
    if (url.pathname.startsWith('/appasset/') || url.pathname.startsWith('/resources/')) {
      const rel = decodeURIComponent(url.pathname.startsWith('/appasset/') ? url.pathname.slice('/appasset/'.length) : url.pathname.slice(1));
      const webDir = path.join(ROOT, 'deployment', 'web');
      const p = path.resolve(webDir, rel);
      const types = { css: 'text/css', ttf: 'font/ttf', woff: 'font/woff', woff2: 'font/woff2', eot: 'application/vnd.ms-fontobject', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
      const ext = path.extname(p).slice(1).toLowerCase();
      if (!p.startsWith(webDir + path.sep) || !types[ext] || !fs.existsSync(p)) return send(res, 404, 'not found', 'text/plain');
      res.writeHead(200, { 'content-type': types[ext], 'cache-control': 'no-cache' });
      return res.end(fs.readFileSync(p));
    }
    if (url.pathname === '/api/preview-assets') return send(res, 200, previewAssets());
    if (url.pathname === '/api/info') {
      return send(res, 200, { project: path.basename(MPR), name: PROJECT_NAME, root: ROOT, appUrl: APP, feedbackToken: feedbackToken() });
    }
    if (url.pathname === '/api/tree') return send(res, 200, projectTree());
    // what this IDE can do here: the Mendix CLI is optional, and so is Claude for "Ask about this"
    if (url.pathname === '/api/tools') return send(res, 200, { mendix: await mendix.mendixCli() });
    // the model's write stamp; the IDE polls it to refresh tabs the model changed under
    if (url.pathname === '/api/stamp') return send(res, 200, { stamp: stamp() });
    if (url.pathname === '/api/hashes' && req.method === 'POST') {
      const { ids = [] } = await readBody(req);
      const out = {};
      for (const id of ids) {
        if (!/^[0-9a-f-]{36}$/.test(id)) continue;
        try { out[id] = unitHash(fs.readFileSync(unitFile(id))); } catch { out[id] = null; }
      }
      return send(res, 200, out);
    }
    if (url.pathname === '/api/types') return send(res, 200, loadIndex().types);
    if (url.pathname === '/api/describe') return send(res, 200, await describe(String(q.kind || ''), String(q.qn || ''), { own: q.own === '1' }));
    if (url.pathname === '/api/unit' && q.rev) {
      if (!REV.test(q.rev)) return send(res, 400, { error: 'bad revision' });
      const u = unitFor(q.kind, q.qn || '');
      if (!u) return send(res, 404, { error: `no unit for ${q.kind} ${q.qn}` });
      const buf = await unitAtRev(u.id, q.rev);
      if (!buf) return send(res, 404, { error: `${q.qn} did not exist at ${q.rev}`, missing: true });
      return send(res, 200, { id: u.id, rev: q.rev, hash: unitHash(buf), doc: redact(decodeUnit(buf)) });
    }
    if (url.pathname === '/api/daydiff') return send(res, 200, await dayDiff({ from: String(q.from || ''), to: String(q.to || ''), mode: ['commits', 'staged', 'worktree'].includes(q.mode) ? q.mode : 'staged' }));
    if (url.pathname === '/api/unitat') {
      if (!/^mprcontents\/[0-9a-f/]+\/[0-9a-f-]{36}\.mxunit$/.test(q.path || '') || !SIDE.test(q.side || '')) return send(res, 400, { error: 'bad path or side' });
      const buf = await readAt(q.path, q.side);
      if (!buf) return send(res, 404, { error: 'not there', missing: true });
      return send(res, 200, { hash: unitHash(buf), doc: redact(decodeUnit(buf)) });
    }
    if (url.pathname === '/api/fileat') {
      const rel = path.normalize(String(q.path || '')).split(path.sep).join('/');
      if (!SIDE.test(q.side || '') || !(await reviewable(rel, q.side))) return send(res, 400, { error: 'bad path or side' });
      const buf = await readAt(rel, q.side);
      if (!buf) return send(res, 200, { text: null });
      if (buf.length > 1e6 || buf.subarray(0, 8000).includes(0)) return send(res, 200, { binary: true, size: buf.length });
      return send(res, 200, { hash: unitHash(buf), text: buf.toString('utf8') });
    }
    if (url.pathname === '/api/describeat') {
      if (!SIDE.test(q.side || '')) return send(res, 400, { error: 'bad side' });
      const rel = String(q.path || '');
      if (rel && !/^mprcontents\/[0-9a-f/]+\/[0-9a-f-]{36}\.mxunit$/.test(rel)) return send(res, 400, { error: 'bad path' });
      return send(res, 200, await describeAt(q.side, String(q.kind || ''), String(q.qn || ''), rel || null));
    }
    if (url.pathname === '/api/runtime-errors') return send(res, 200, runtimeErrors());
    if (url.pathname === '/api/access') return send(res, 200, access(q.kind, q.qn || '', q.entity || ''));
    if (url.pathname === '/api/ask' && req.method === 'POST') return send(res, 200, startAsk(await readBody(req)));
    const am = /^\/api\/ask\/(\d+)$/.exec(url.pathname);
    if (am) { const r = asks.get(am[1]); return r ? send(res, 200, askView(r)) : send(res, 404, { error: 'no such question' }); }
    if (url.pathname === '/api/problems') return send(res, 200, await problems({ fresh: q.fresh === '1' }));
    if (url.pathname === '/api/refs') return send(res, 200, refsTo(String(q.qn || '')));
    if (url.pathname === '/api/search') return send(res, 200, searchModel(String(q.q || '').slice(0, 200)));
    if (url.pathname === '/api/revat') return send(res, 200, { rev: await revAt(String(q.time || '')) });
    if (url.pathname === '/api/unit') {
      const u = unitFor(q.kind, q.qn || '');
      if (u) return send(res, 200, { ...u, doc: redact(u.doc) });
      const sys = (q.qn || '').split('.')[0] === 'System';
      return send(res, 404, { error: sys ? 'The System module is built into the Mendix runtime; it is not stored in the project, so there is nothing to show.' : `no unit for ${q.kind} ${q.qn}` });
    }
    // what a flag's anchor looks like right now, made the way a new flag's snapshot is
    if (url.pathname === '/api/snapshot' && req.method === 'POST') return send(res, 200, { text: await snapshotFor((await readBody(req)).anchor || {}) });
    if (url.pathname === '/api/flags' && req.method === 'GET') return send(res, 200, await flagsWithCommits());
    if (url.pathname === '/api/flags' && req.method === 'POST') {
      const b = await readBody(req);
      const snapshot = String(b.snapshot || '').slice(0, 60000) || await snapshotFor(b.anchor || {}).catch(() => '');
      return send(res, 200, createFlag({ ...b, snapshot }));
    }
    const fm = /^\/api\/flags\/(F-[\w-]+)$/.exec(url.pathname);
    if (fm && req.method === 'POST') {
      const b = await readBody(req);
      if (b.delete) {
        if (!isLoopback(req)) return send(res, 403, { error: 'Only from the desktop' });
        deleteFlag(fm[1]); return send(res, 200, { deleted: fm[1] });
      }
      return send(res, 200, updateFlag(fm[1], b));
    }
    // static
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.endsWith('/') ? url.pathname.slice(1) + 'index.html' : url.pathname.slice(1);
    // the pages are in public/; the code they share with the server is beside it, at /shared/
    const base = rel.startsWith('shared/') ? SHARED : PUBLIC;
    const file = path.join(base, path.normalize(rel.startsWith('shared/') ? rel.slice('shared/'.length) : rel));
    if (!file.startsWith(base + path.sep) || !MIME[path.extname(file)] || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return send(res, 404, 'not found', 'text/plain');
    return send(res, 200, fs.readFileSync(file, 'utf8'), MIME[path.extname(file)]);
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

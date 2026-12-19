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
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { decodeUnit } from './bson.mjs';
import { listFlags, readFlag, createFlag, updateFlag, deleteFlag, saveScreenshot, screenshotPath, saveAfterShot, saveBeforeShot, FLAG_DIR } from './flags.mjs';
import { MPR, ROOT, PROJECT_NAME, APP_URL, STATE_DIR, RUNTIME_LOGS, PORT, LAN } from './project.mjs';
import { stamp, unitFile, unitHash, loadIndex, readUnit, unitFor, redact, kindOfType, isContainer, isHidden, qnOf, projectTree, refsTo, searchModel } from './model.mjs';
import * as mendix from './mendix.mjs';
import { changedNames } from './public/m/pagetree.js';
import { unitText, outline, widgetOutline } from './public/text.js';
import { buildSteps } from './public/m/steps.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, 'public');

// a request the caller got wrong (400), or one for something that is not there (404)
const bad = (message, status = 400) => Object.assign(new Error(message), { status });

// git's own id for a file's content, so a review mark follows the exact version reviewed
const blobSha = (buf) => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');

// ---------- running git ----------

function run(cmd, argv, { timeout = 60000, cwd = ROOT } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, argv, { cwd, timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

// ---------- a document as text ----------
//
// Two sources. The IDE's own text (public/text.js) is made from the stored unit, so it is always
// there and exists for any revision. When the Mendix CLI is installed, the live model's Text view
// shows the CLI's view instead: the notation the agent reads and writes, with its step numbers.

const QN = /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*){1,2}$/;
const PARTS = ['modulerole', 'userrole', 'demouser', 'navprofile'];

// the part of a unit that a kind names, for kinds that live inside another unit
function partOf(doc, kind, qn) {
  const leaf = String(qn).split('.').pop();
  if (kind === 'modulerole') return (doc.ModuleRoles || []).find((r) => r.Name === leaf);
  if (kind === 'userrole') return (doc.UserRoles || []).find((r) => r.Name === qn);
  if (kind === 'demouser') return (doc.DemoUsers || []).find((r) => r.UserName === qn);
  if (kind === 'navprofile') return (doc.Profiles || []).find((r) => (r.Name || r.Kind) === qn);
  return null;
}

function ownText(doc, kind, qn) {
  const d = redact(doc);
  if (kind === 'entity' || kind === 'association') return unitText(d, { element: { kind, name: String(qn).split('.').pop() } });
  if (PARTS.includes(kind)) { const part = partOf(d, kind, qn); return part ? outline(part) : ''; }
  return unitText(d);
}

// { ok, text, source: 'mendix' | 'ide', steps? }. `wait` bounds how long the CLI's view is waited
// for (a flag's snapshot should not hold the flag up); past it, the IDE's own text is the answer.
async function describe(kind, qn, { own = false, wait = 60000 } = {}) {
  const u = unitFor(kind, qn);
  if (!u) {
    const sys = String(qn).split('.')[0] === 'System';
    return { ok: false, source: null, text: sys ? 'The System module is built into the Mendix runtime; it is not stored in the project.\n' : `There is no ${kind || 'document'} ${qn} in the model.\n` };
  }
  if (!own) {
    const v = await Promise.race([mendix.view(kind, qn, { stamp: stamp() }), new Promise((r) => setTimeout(r, wait, null).unref())]);
    if (v) return { ok: true, source: 'mendix', text: v.text, ...(v.steps ? { steps: v.steps, stepText: v.stepText } : {}) };
  }
  return { ok: true, source: 'ide', text: ownText(u.doc, kind, qn) };
}

// The same document at another revision, always as the IDE's own text, so two sides compare like
// for like. `rel` is the unit's path when the caller has it (a document deleted since has no unit now).
async function describeAt(side, kind, qn, rel) {
  if (!rel) { const u = unitFor(kind, qn); if (u) rel = u.file.split(path.sep).join('/'); }
  if (!rel) return { ok: false, text: '' };
  const buf = await readAt(rel, side);
  if (!buf) return { ok: false, text: '' };
  try { return { ok: true, text: ownText(decodeUnit(buf), kind, qn) }; } catch { return { ok: false, text: '' }; }
}

// ---------- problems ----------

// `mendix app check` over the whole project (a few seconds), kept until the model changes. Without
// the Mendix CLI there is no check: the answer says why, and the IDE works without it.
let checkCache = { stamp: null, p: null };
function problems() {
  const s = stamp();
  if (checkCache.stamp !== s || !checkCache.p) {
    checkCache = { stamp: s, p: mendix.check().then((r) => {
      const ix = loadIndex();
      return { stamp: s, source: r.ok ? 'mendix app check' : null, unavailable: r.ok ? null : r.why, violations: r.problems.map((x) => {
        const u = ix.units.get(x.unitId);
        return { rule: x.rule, severity: x.severity, message: x.message, element: x.element, suggestion: x.suggestion, type: u ? u.kind : '', qn: (u && qnOf(u)) || x.module, module: u?.module || x.module, elementId: x.elementId || null };
      }) };
    }) };
  }
  return checkCache.p;
}

// ---------- history ----------

const REV = /^[0-9a-f]{4,40}\^?$|^HEAD(~\d+)?$/;

// the unit file as it was at a git revision (null when the unit did not exist then)
function unitAtRev(id, rev) {
  return new Promise((resolve) => {
    const rel = path.relative(ROOT, unitFile(id)).split(path.sep).join('/');
    execFile('git', ['show', `${rev}:${rel}`], { cwd: ROOT, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

// the last commit at or before a time
async function revAt(iso) {
  const r = await run('git', ['rev-list', '-1', `--before=${iso}`, 'HEAD'], { timeout: 15000 });
  return r.stdout.trim().slice(0, 12) || null;
}

// ---------- day diff ----------
//
// Everything that changed in a window of time: the commits in it, plus (when the window runs to
// now) what is staged, or staged and unstaged. Before = the last commit before the window opens.

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const ISO = /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:?\d\d)?$/;
const SIDE = /^([0-9a-f]{7,40}|INDEX|WORKTREE)$/;

function readAt(rel, side) {
  if (side === 'WORKTREE') {
    try { return Promise.resolve(fs.readFileSync(path.join(ROOT, rel))); } catch { return Promise.resolve(null); }
  }
  const spec = side === 'INDEX' ? `:${rel}` : `${side}:${rel}`;
  return new Promise((resolve) => execFile('git', ['show', spec], { cwd: ROOT, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (err, out) => resolve(err ? null : out)));
}

// bookkeeping, not changes to review: flag files, tool caches and test artifacts
const NOISE = /^(\.mendix-cache\/|\.web-ide\/|docs\/flags\/|tests\/e2e\/artifacts\/)/;

async function dayDiff({ from, to, mode }) {
  if (!ISO.test(from) || (to && !ISO.test(to))) throw new Error('from/to must be ISO times');
  const rev1 = async (before) => (await run('git', ['rev-list', '-1', `--before=${before}`, 'HEAD'])).stdout.trim();
  const base = (await rev1(from)) || EMPTY_TREE;
  const headRev = to ? await rev1(to) : (await run('git', ['rev-parse', 'HEAD'])).stdout.trim();
  const after = to || mode === 'commits' ? headRev : mode === 'staged' ? 'INDEX' : 'WORKTREE';
  const diffArgs = after === 'INDEX' ? ['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', base]
    : after === 'WORKTREE' ? ['diff', '--raw', '--no-abbrev', '--no-renames', base]
    : ['diff', '--raw', '--no-abbrev', '--no-renames', base, after];
  const [names, untracked, log] = await Promise.all([
    run('git', diffArgs, { timeout: 60000 }),
    after === 'WORKTREE' ? run('git', ['ls-files', '--others', '--exclude-standard'], { timeout: 30000 }) : { stdout: '' },
    base === EMPTY_TREE ? { stdout: '' } : run('git', ['log', '--format=%x1e%h%x09%cI%x09%s', '--name-only', `${base}..${headRev}`], { timeout: 60000 }),
  ]);
  const commits = [];
  const byFile = new Map();
  for (const rec of log.stdout.split('\x1e').slice(1)) {
    const [head, ...files] = rec.trim().split('\n');
    const [hash, at, subject] = head.split('\t');
    commits.push({ hash, at, subject });
    for (const f of files) if (f) (byFile.get(f) || byFile.set(f, []).get(f)).push(hash);
  }
  // with the working tree, new files git does not track yet count too (an all-zero blob is read from disk)
  const z = '0'.repeat(40);
  const added = untracked.stdout.split('\n').filter(Boolean).map((p) => `:000000 100644 ${z} ${z} A\t${p}`).join('\n');
  const { docs, files: all } = await rawDocs(names.stdout + '\n' + added, base, after, byFile);
  const files = all.filter((f) => !NOISE.test(f.path));
  return { from, to: to || null, mode: to ? 'commits' : mode, base: base === EMPTY_TREE ? null : base.slice(0, 12), before: base === EMPTY_TREE ? null : base, after, commits, docs, files };
}

// `git diff --raw` output → the model documents it touched (and the other files)
const PROJECT_DOCS = { settings: 'Settings', navigation: 'Navigation', projectsecurity: 'ProjectSecurity' };
async function rawDocs(raw, base, after, byFile = new Map()) {
  const ix = loadIndex();
  const docs = [], files = [];
  for (const line of raw.split('\n')) {
    // :100644 100644 <old blob> <new blob> M\t<path>; the new blob is all zeros for an unstaged change
    const raw = /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) (\w)\d*\t(.*)$/.exec(line);
    if (!raw) continue;
    const [, , newBlob, st, rel] = raw;
    let blob = /^0+$/.test(newBlob) ? null : newBlob;
    if (!blob && st !== 'D') { try { blob = blobSha(fs.readFileSync(path.join(ROOT, rel))); } catch { /* gone */ } }
    const m = /^mprcontents\/.*\/([0-9a-f-]{36})\.mxunit$/.exec(rel);
    if (!m) { if (rel !== path.basename(MPR)) files.push({ path: rel, status: st, blob, commits: byFile.get(rel) || [] }); continue; }
    const id = m[1];
    let u = ix.units.get(id);
    let type = u?.type, name = u?.name, module = u?.module;
    if (!u || st === 'D') {
      const buf = await readAt(rel, st === 'D' ? base : after);
      try { const d = buf && decodeUnit(buf); type = d?.$Type; name = d?.Name ?? null; } catch { /* unreadable */ }
    }
    const kind = kindOfType(type);
    // folders, modules and project-level units are containers, not documents
    if (isContainer(type) || isHidden(type)) continue;
    // a unit with no name of its own goes by what it is: a module's security, the app's settings
    const label = kind === 'domainmodel' || kind === 'security' ? module : module && name ? `${module}.${name}` : name || (u && PROJECT_DOCS[kind]) || id;
    docs.push({ id, path: rel, status: st, blob, kind, type, module: module || (u ? 'App' : '(no longer in the model)'), qn: label, commits: byFile.get(rel) || [] });
  }
  docs.sort((a, b) => (a.module + a.qn).localeCompare(b.module + b.qn));
  return { docs, files };
}

// One commit: what it changed, before = its parent. The phone's review screen.
async function commitDiff(hash) {
  if (!/^[0-9a-f]{7,40}$/.test(hash)) throw new Error('bad commit');
  const meta = await run('git', ['show', '-s', '--format=%H%x09%P%x09%cI%x09%s%x09%b', hash]);
  if (meta.code !== 0) throw new Error(`no commit ${hash}`);
  const [full, parents, at, subject, body = ''] = meta.stdout.trim().split('\t');
  const parent = parents.split(' ')[0] || EMPTY_TREE;
  const names = await run('git', ['diff', '--raw', '--no-abbrev', '--no-renames', parent, full], { timeout: 60000 });
  const { docs, files } = await rawDocs(names.stdout, parent, full);
  return { hash: full, short: full.slice(0, 7), parent: parent === EMPTY_TREE ? null : parent, at, subject, flags: [...body.matchAll(/^Flag:\s*(F-[\w-]+)/gm)].map((m) => m[1]), docs, files };
}

// Recent commits that changed the model, newest first. `git log -- mprcontents` takes about two
// seconds here, so the answer is kept until HEAD moves.
let commitsCache = { head: '', list: null };
const headRev = async () => (await run('git', ['rev-parse', 'HEAD'])).stdout.trim();
async function recentCommits(n = 40) {
  const head = await headRev();
  if (commitsCache.head === head && commitsCache.list) return commitsCache.list;
  const r = await run('git', ['log', '-n', String(n), '--format=%x1e%h%x09%cI%x09%s%x09%b%x1f', '--name-only', '--', 'mprcontents'], { timeout: 30000 });
  const list = r.stdout.split('\x1e').slice(1).map((rec) => {
    const [head, names = ''] = rec.split('\x1f');
    const [hash, at, subject, body = ''] = head.split('\t');
    return { hash, at, subject, flags: [...body.matchAll(/^Flag:\s*(F-[\w-]+)/gm)].map((m) => m[1]), units: names.split('\n').filter((l) => l.endsWith('.mxunit')).length };
  });
  commitsCache = { head, list };
  return list;
}

// What is changed but not committed yet (the working tree against HEAD), in the shape of
// commitDiff, so the phone can show a fix the agent applied but never committed.
async function pendingDiff() {
  const head = await headRev();
  const [names, untracked] = await Promise.all([
    run('git', ['diff', '--raw', '--no-abbrev', '--no-renames', head], { timeout: 60000 }),
    run('git', ['ls-files', '--others', '--exclude-standard'], { timeout: 30000 }),
  ]);
  // new files git does not track yet, in the same raw form (an all-zero blob is read from disk)
  const z = '0'.repeat(40);
  const added = untracked.stdout.split('\n').filter(Boolean).map((p) => `:000000 100644 ${z} ${z} A\t${p}`).join('\n');
  const { docs, files } = await rawDocs(names.stdout + '\n' + added, head, 'WORKTREE');
  return { hash: 'WORKTREE', short: 'not committed', parent: head, at: new Date().toISOString(), subject: 'Not committed yet', flags: [], pending: true,
    docs, files: files.filter((f) => !NOISE.test(f.path)) };
}

// The documents the most recent model commits touched, newest first (the phone's Browse tab)
let recentDocsCache = { head: '', list: null };
async function recentDocs(n = 30) {
  const head = await headRev();
  if (recentDocsCache.head === head && recentDocsCache.list) return recentDocsCache.list;
  const r = await run('git', ['log', '-n', '60', '--format=%x1e%h%x09%cI', '--name-only', '--', 'mprcontents'], { timeout: 30000 });
  const ix = loadIndex();
  const seen = new Map();
  for (const rec of r.stdout.split('\x1e').slice(1)) {
    const [hd, ...names] = rec.trim().split('\n');
    const [hash, at] = hd.split('\t');
    for (const rel of names) {
      const m = /([0-9a-f-]{36})\.mxunit$/.exec(rel);
      const u = m && ix.units.get(m[1]);
      if (!u || seen.has(u.id) || /^Projects\$/.test(u.type || '')) continue;
      const kind = kindOfType(u.type), module = u.module;
      if (!module || (!u.name && kind !== 'domainmodel')) continue;
      seen.set(u.id, { type: kind, qn: kind === 'domainmodel' ? module : `${module}.${u.name}`, name: u.name || `${module} domain model`, at, hash });
    }
    if (seen.size >= n) break;
  }
  const list = [...seen.values()].slice(0, n);
  recentDocsCache = { head, list };
  return list;
}

// ---------- runtime errors ----------
//
// The running app's log (where `mendix app run` writes it, or MXIDE_RUNTIME_LOG) carries a Mendix stack for
// each microflow error: `\tat Module.Flow (ActionType : 'caption')`, innermost first, after a
// `...MicroflowException: <message>` line. Data-source errors also name the page and widget:
// "Exception while retrieving data for 'Mod.Page.widget' on document 'Mod.Page'". Identical errors
// are grouped; `current` marks those seen since the app last started.

let rtCache = { key: '', data: null };

function runtimeErrors() {
  const RUNTIME_LOG = RUNTIME_LOGS.find((f) => fs.existsSync(f));
  let st; try { st = fs.statSync(RUNTIME_LOG); } catch { return { log: null, errors: [] }; }
  const key = `${st.size}:${st.mtimeMs}`;
  if (rtCache.key === key) return rtCache.data;
  const lines = fs.readFileSync(RUNTIME_LOG, 'utf8').split('\n');
  const groups = new Map();
  let run = 0, head = null, msg = null, extra = [], frames = [];
  const HEAD = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\.\d+ (\w+) - ([^:]+): (.*)/;
  const FRAME = /^\s+at ([A-Za-z]\w*\.\w+)(\.nested\.\S+)?(?: \[[^\]]*\])? \((\w+) : '(.*)'\)\s*$/;
  // a head's traces are resolved together: the plain stack often comes before the exception line
  // that names the message (which follows under "Advanced stacktrace"), so they share it
  let pending = [];
  const flush = () => {
    if (frames.length) pending.push({ msg, extra, frames });
    frames = []; msg = null; extra = [];
  };
  const endHead = () => {
    flush();
    const named = pending.find((t) => t.msg);
    const seen = new Set();
    for (const t of pending) {
      const message = t.msg || named?.msg || '(no message)';
      const detail = (t.msg ? t.extra : named?.extra || []).join('\n');
      const sig = `${message}\n${t.frames.map((f) => `${f.qn}|${f.action}|${f.caption}`).join('\n')}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      const g = groups.get(sig) || { message, detail, frames: t.frames, count: 0, firstAt: head?.at, lastAt: null, run: 0, page: null };
      g.count++; g.lastAt = head?.at || g.lastAt; g.run = run;
      const pm = /for '(\w+\.\w+)\.(\w+)' on document '([\w.]+)'/.exec(head?.text || '');
      if (pm) g.page = { qn: pm[3], widget: pm[2] };
      groups.set(sig, g);
    }
    pending = [];
  };
  for (const line of lines) {
    if (line.startsWith('=== runtime start') || /^\d{4}-\d\d-\d\d [\d:.]+ INFO - Core: Mendix Runtime [\d.]+ \(build/.test(line)) { endHead(); run++; if (!line.startsWith('===')) head = null; continue; }
    const h = HEAD.exec(line);
    if (h) { endHead(); head = { at: h[1], level: h[2], node: h[3], text: h[4] }; continue; }
    const f = FRAME.exec(line);
    if (f) { frames.push({ qn: f[1], nested: !!f[2], action: f[3], caption: f[4] }); continue; }
    if (frames.length) flush();
    const m = /MicroflowException: (.*)/.exec(line);
    if (m) { msg = m[1]; extra = []; continue; }
    if (msg && extra.length < 6 && !/^\s*at |^Advanced stacktrace|^Caused by/.test(line) && line.trim()) extra.push(line.replace(/\s+$/, ''));
  }
  endHead();
  const errors = [...groups.values()].map((g) => ({ ...g, current: g.run === run })).sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));
  rtCache = { key, data: { log: path.relative(ROOT, RUNTIME_LOG), runs: run, errors } };
  return rtCache.data;
}

// ---------- flagging from the running app ----------
//
// The bookmarklet (public/inapp.js, loaded into the app's own page) lets the user click a widget
// in the running app. Mendix renders each named widget with a `mx-name-<Name>` class, so the
// click gives a chain of widget names, innermost first. That chain, plus the URL (/p/<url> names a
// page), is matched against the widget names of every page and snippet in the model.

let widgetIx = { stamp: null, docs: [] };
function widgetIndex() {
  const ix = loadIndex();
  if (widgetIx.stamp === ix.stamp) return widgetIx.docs;
  const docs = [];
  for (const u of ix.units.values()) {
    if (!u.widgets || !u.module || !u.name) continue;
    docs.push({ type: u.kind, qn: `${u.module}.${u.name}`, module: u.module, url: u.url || '', names: u.widgets });
  }
  widgetIx = { stamp: ix.stamp, docs };
  return docs;
}

// How a page is reached by tapping: which widgets open it, read from the model. A widget opens a
// page directly (show page) or through a nanoflow or microflow that shows it (one call deep). The
// flag capture taps these when the page has no address of its own, or the phone layout ignores it.
let openIx = { stamp: null, byPage: new Map(), docOf: new Map() };
function openerIndex() {
  const ix = loadIndex();
  if (openIx.stamp === ix.stamp) return openIx;
  const flowShows = new Map(), flowCalls = new Map(), widgets = [], docOf = new Map();
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
  for (const u of ix.units.values()) {
    const isFlow = u.type === 'Microflows$Microflow' || u.type === 'Microflows$Nanoflow';
    const isForm = u.type === 'Forms$Page' || u.type === 'Forms$Snippet' || u.type === 'Forms$Layout';
    if (!isFlow && !isForm) continue;
    let doc; try { doc = decodeUnit(fs.readFileSync(unitFile(u.id))); } catch { continue; }
    const qn = `${u.module}.${u.name}`;
    if (isForm) docOf.set(qn, u.type === 'Forms$Page' ? 'page' : 'part');
    const walk = (o, owner) => {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) return o.forEach((x) => walk(x, owner));
      const t = String(o.$Type || '');
      const form = o.FormSettings?.Form || (typeof o.Form === 'string' ? o.Form : null);
      if (isFlow) {
        if (t === 'Microflows$ShowFormAction' && form) add(flowShows, qn, form);
        const sub = o.MicroflowCall?.Microflow || o.NanoflowCall?.Nanoflow;
        if (/CallAction$/.test(t) && typeof sub === 'string') add(flowCalls, qn, sub);
      } else if (owner && /Action$/.test(t)) {
        const flow = o.Nanoflow || o.MicroflowSettings?.Microflow || null;
        if (form) widgets.push({ name: owner, doc: qn, page: form });
        else if (typeof flow === 'string') widgets.push({ name: owner, doc: qn, flow });
      }
      const next = isForm && o.Name && o.$Type && o !== doc ? o.Name : owner;
      for (const [k, v] of Object.entries(o)) if (k !== '$ID') walk(v, next);
    };
    walk(doc, null);
  }
  const shows = (f) => new Set([...(flowShows.get(f) || []), ...[...(flowCalls.get(f) || [])].flatMap((g) => [...(flowShows.get(g) || [])])]);
  const byPage = new Map();
  for (const w of widgets) for (const pg of w.page ? [w.page] : shows(w.flow)) {
    if (pg === w.doc) continue;
    if (!byPage.has(pg)) byPage.set(pg, []);
    byPage.get(pg).push({ name: w.name, doc: w.doc });
  }
  openIx = { stamp: ix.stamp, byPage, docOf };
  return openIx;
}

// up to `max` tap routes to a page: lists of widget names, outermost first. A widget on a snippet or
// layout is tapped from wherever the app opens; one on another page needs that page reached first.
function routesTo(page, max = 6) {
  const { byPage, docOf } = openerIndex();
  const out = [];
  const go = (pg, tail, seen) => {
    if (out.length >= max || tail.length >= 3) return;
    for (const o of byPage.get(pg) || []) {
      if (seen.has(o.doc)) continue;
      const route = [o.name, ...tail];
      if (docOf.get(o.doc) !== 'page') out.push(route);
      else { out.push(route); go(o.doc, route, new Set([...seen, o.doc])); }
      if (out.length >= max) return;
    }
  };
  go(page, [], new Set([page]));
  // shortest first, and from a shared part (snippet, layout) before one that needs a page first
  return out.sort((a, b) => a.length - b.length);
}

function resolveWidget({ names = [], path: p = '' }) {
  const chain = names.filter((n) => typeof n === 'string' && /^\w+$/.test(n)).slice(0, 40);
  const url = (/\/p\/([^?#]+)/.exec(p) || [])[1] || '';
  const docs = widgetIndex();
  // innermost name first: the document that defines the clicked widget (a snippet's own widget is
  // in the snippet, not in the page that calls it); more of the chain matched breaks a tie, then
  // the page the URL names, then pages before snippets before layouts
  for (let i = 0; i < chain.length; i++) {
    const hits = docs.filter((d) => d.names.has(chain[i]));
    if (!hits.length) continue;
    const score = (d) => chain.slice(i).filter((n) => d.names.has(n)).length * 10 + (url && d.url === decodeURIComponent(url) ? 5 : 0) + (d.type === 'page' ? 2 : d.type === 'snippet' ? 1 : 0);
    hits.sort((a, b) => score(b) - score(a));
    const d = hits[0];
    // the URL can be stale (a page without a URL keeps the last one); trust it only if that page has the widgets
    const page = url ? docs.find((x) => x.type === 'page' && x.url === decodeURIComponent(url) && chain.some((n) => x.names.has(n))) : null;
    return {
      doc: { type: d.type, qn: d.qn, module: d.module },
      element: { kind: 'widget', name: chain[i], label: d.names.get(chain[i]) },
      page: page && page.qn !== d.qn ? page.qn : null,
      ambiguous: hits.length > 1 && score(hits[1]) === score(d) ? hits.slice(0, 5).map((x) => x.qn) : null,
    };
  }
  const page = url ? docs.find((x) => x.type === 'page' && x.url === decodeURIComponent(url)) : null;
  return page ? { doc: { type: 'page', qn: page.qn, module: page.module }, element: null, page: null } : { doc: null };
}

// Feedback from the in-app button (DevFeedback module). The app's own server forwards it from the
// tester's browser, so it arrives from this machine: the phone never talks to the IDE.
// { kind, note, names, href, text, title, user, roles, screen, screenshot } → a flag on the widget
// the tester picked (or the page), with what they saw.
// where the tester was (JS_Feedback_Wait's spot()): tabs open, scroll offsets, the flagged widget's box
function cleanView(v) {
  if (!v || typeof v !== 'object') return undefined;
  const num = (n) => (Number.isFinite(+n) ? Math.round(+n) : 0);
  const scroll = (Array.isArray(v.scroll) ? v.scroll : []).slice(0, 12).map((x) => ({ sel: String(x?.sel || '').slice(0, 400), top: num(x?.top) }));
  const tabs = (Array.isArray(v.tabs) ? v.tabs : []).map(String).filter((t) => /^[\w-]{1,80}$/.test(t)).slice(0, 10);
  const r = v.rect && typeof v.rect === 'object' ? { x: num(v.rect.x), y: num(v.rect.y), w: num(v.rect.w), h: num(v.rect.h) } : null;
  return { scroll, tabs, rect: r };
}

async function inappFeedback(b) {
  const note = String(b.note || '').trim().slice(0, 8000);
  if (!note) throw new Error('a note is needed');
  const kind = ['bug', 'change', 'question'].includes(b.kind) ? b.kind : 'change';
  const names = Array.isArray(b.names) ? b.names : [];
  const r = resolveWidget({ names, path: String(b.href || '') });
  const doc = r.doc || { type: 'app', qn: '' };
  const snapshot = r.doc ? await snapshotFor({ doc: r.doc, element: r.element }).catch(() => '') : '';
  const flag = createFlag({
    kind, note, anchor: { doc, ...(r.element ? { element: r.element } : {}) }, snapshot,
    context: {
      from: 'app', via: 'feedback button', url: String(b.href || '').slice(0, 300), chain: names.slice(0, 12), page: r.page || undefined,
      title: String(b.title || '').slice(0, 200) || undefined, text: String(b.text || '').slice(0, 200) || undefined,
      user: String(b.user || '').slice(0, 100) || undefined, roles: String(b.roles || '').slice(0, 200) || undefined,
      screen: String(b.screen || '').slice(0, 40) || undefined, view: cleanView(b.view),
    },
  });
  if (b.screenshot) saveScreenshot(flag.id, b.screenshot);
  // the same spot in a real browser, now, before anyone changes anything
  captureShot(flag.id, 'before').catch((e) => console.error(`before ${flag.id}: ${e.message}`));
  return { id: flag.id };
}

// What the app shows in "My feedback": each flag's status and its thread
function feedbackStatus(ids) {
  const want = ids.split(',').map((x) => x.trim()).filter((x) => /^F-[\w-]+$/.test(x)).slice(0, 50);
  const out = [];
  for (const id of want) {
    let f; try { f = readFlag(id); } catch { out.push({ id, gone: true }); continue; }
    out.push({ id, status: f.status, kind: f.kind, note: f.note, created: f.created, updated: f.updated, reviewed: f.reviewed || null,
      where: f.anchor?.doc?.qn ? `${f.anchor.doc.qn}${f.anchor.element?.name ? ' › ' + f.anchor.element.name : ''}` : '',
      thread: (f.thread || []).slice(-10), resolution: f.resolution?.summary || null });
  }
  return out;
}

// only the in-app endpoints answer other origins, and only a local or LAN app's
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/;
function inappCors(req, res) {
  const o = req.headers.origin;
  if (!o || !LOCAL_ORIGIN.test(o)) return false;
  res.setHeader('access-control-allow-origin', o);
  res.setHeader('vary', 'origin');
  res.setHeader('access-control-allow-methods', 'POST, GET, OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('access-control-allow-private-network', 'true');
  return true;
}

// ---------- ask about this ----------
//
// "Ask about this" runs a read-only Claude (the `claude` command, if this machine has it): only the
// Read, Grep and Glob tools, confined to the project folder (--restricted), no MCP servers, no saved session. The element's text is in the prompt;
// the project's files can be read for the why. It cannot run commands or change anything.

const asks = new Map();
let askSeq = 0;
function startAsk({ question, qn, kind, element, mdl, text }) {
  const q = String(question || '').trim().slice(0, 4000);
  if (!q) throw bad('a question is needed');
  const id = String(++askSeq);
  const prompt = `You are answering a question about the Mendix app in this folder (project ${PROJECT_NAME}), asked from a web IDE. Answer in plain language, briefly, for someone who knows the app but not this element. Name documents by their qualified name. You may read the project's files (CLAUDE.md, docs/ and the like) for why it was built this way; you cannot run commands or change anything.

The user is looking at: ${String(kind || '').slice(0, 40)} ${String(qn || '').slice(0, 200)}${element ? `, element: ${String(element).slice(0, 200)}` : ''}.
What it is right now:
\`\`\`
${String(text || mdl || '(not available)').slice(0, 30000)}
\`\`\`

Question: ${q}`;
  const argv = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--restricted', '--tools', 'Read,Grep,Glob', '--strict-mcp-config', '--no-session-persistence'];
  const child = spawn('claude', argv, { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const r = { id, running: true, question: q, qn, startedAt: new Date().toISOString(), log: [], result: null, cost: null, exit: null, child };
  asks.set(id, r);
  for (const k of [...asks.keys()].slice(0, -10)) { const old = asks.get(k); if (old.running) old.child.kill(); asks.delete(k); }
  readStream(child, r);
  return askView(r);
}
const askView = (r) => { const { child, ...v } = r; return v; };

// Claude's stream-json output, one event a line: tool calls and text go to the log as they come,
// the last event carries the answer and what it cost.
function readStream(child, r) {
  let buf = '', err = '';
  const finish = (exit, fallback) => {
    if (!r.running) return;
    r.running = false; r.exit = exit; clearTimeout(timer);
    if (!r.result && fallback) r.result = fallback;
  };
  const timer = setTimeout(() => { child.kill(); finish(-1, 'No answer within three minutes; the question was stopped.'); }, 180000);
  const event = (line) => {
    let e; try { e = JSON.parse(line); } catch { return; }
    if (e.type === 'assistant') {
      for (const c of e.message?.content || []) {
        if (c.type === 'text' && c.text) r.log.push({ kind: 'text', text: c.text });
        if (c.type === 'tool_use') r.log.push({ kind: 'tool', text: `${c.name} ${String(c.input?.file_path || c.input?.pattern || c.input?.path || '').replace(ROOT + path.sep, '')}`.trim() });
      }
      if (r.log.length > 200) r.log.splice(0, r.log.length - 200);
    } else if (e.type === 'result') {
      r.result = typeof e.result === 'string' ? e.result : r.result;
      r.cost = typeof e.total_cost_usd === 'number' ? e.total_cost_usd : null;
    }
  };
  child.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) event(buf.slice(0, i));
  });
  child.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
  child.on('error', (e) => finish(-1, e.code === 'ENOENT' ? 'Asking needs Claude Code (the `claude` command) on this machine; it was not found.' : `Claude could not be started: ${e.message}`));
  child.on('close', (code) => { if (buf.trim()) event(buf); finish(code, code ? `Claude stopped (exit ${code}). ${err.trim().split('\n').pop() || ''}`.trim() : null); });
}

// ---------- who can access ----------

function userRolesByModuleRole() {
  const ix = loadIndex();
  const map = new Map();
  for (const u of ix.units.values()) {
    if (u.type !== 'Security$ProjectSecurity') continue;
    const doc = decodeUnit(fs.readFileSync(unitFile(u.id)));
    for (const ur of doc.UserRoles || []) for (const mr of ur.ModuleRoles || []) (map.get(mr) || map.set(mr, []).get(mr)).push(ur.Name);
    return { map, level: doc.SecurityLevel || '' };
  }
  return { map, level: '' };
}

function access(kind, qn, entity) {
  const { map, level } = userRolesByModuleRole();
  const roles = (list) => (list || []).map((r) => ({ role: r, userRoles: map.get(r) || [] }));
  if (kind === 'domainmodel' && entity) {
    const dm = unitFor('domainmodel', qn);
    const e = (dm?.doc.Entities || []).find((x) => x.Name === entity);
    if (!e) return { error: 'no such entity' };
    const gen = (e.MaybeGeneralization || e.Generalization)?.Generalization;
    if (gen && !(e.AccessRules || []).length) return { level, inherits: gen, rules: [] };
    return {
      level, persistable: e.MaybeGeneralization?.Persistable ?? e.Generalization?.Persistable ?? null,
      rules: (e.AccessRules || []).map((a) => ({
        roles: roles(a.AllowedModuleRoles), create: !!a.AllowCreate, delete: !!a.AllowDelete, defaultRights: a.DefaultMemberAccessRights || '',
        xpath: a.XPathConstraint || '', members: (a.MemberAccesses || []).map((m) => ({ name: String(m.Attribute || m.Association).split('.').pop(), rights: m.AccessRights })),
      })),
    };
  }
  const u = unitFor(kind, qn);
  if (!u) return { error: 'no such document' };
  if (!('AllowedModuleRoles' in u.doc)) return { level, none: true };
  return { level, roles: roles(u.doc.AllowedModuleRoles) };
}

// ---------- flags ----------

// The commit that resolves a flag carries a `Flag: <id>` trailer (the /work-flags skill adds it).
let commitCache = { at: 0, map: new Map() };
async function flagCommits() {
  if (Date.now() - commitCache.at < 10000) return commitCache.map;
  const r = await run('git', ['log', '-n', '2000', '--grep=^Flag: F-', '--format=%h%x09%cI%x09%s%x09%b%x1e'], { timeout: 15000 });
  const map = new Map();
  for (const rec of r.stdout.split('\x1e')) {
    const [hash, at, subject, body = ''] = rec.trim().split('\t');
    if (!hash) continue;
    for (const m of body.matchAll(/^Flag:\s*(F-[\w-]+)/gm)) if (!map.has(m[1])) map.set(m[1], { hash, at, subject });
  }
  commitCache = { at: Date.now(), map };
  return map;
}

async function flagsWithCommits() {
  const commits = await flagCommits();
  return listFlags().map((f) => ({ ...f, commit: commits.get(f.id) || null }));
}

// ---------- the "after" screenshot ----------
//
// A flag raised from the running app carries the address the tester was on and their screen size.
// Once the fix is committed (its `Flag:` trailer), sign in as a demo user, open that address in the
// local app at that size, and photograph it, boxing the widgets the commit added or changed. The
// phone review shows it against the tester's own screenshot. It signs in as one of the model's demo
// users (project security, demo users enabled); the password goes to the capture script on stdin and
// is never logged or sent to the browser.
const APP = APP_URL;
const PAGEISH = new Set(['page', 'snippet', 'layout']);
const capturing = new Set();
const autoTried = new Set();

function demoUsers() {
  for (const u of loadIndex().units.values()) if (u.demo) return u.demo;
  return [];
}

async function captureAfter(id) { return captureShot(id, 'after'); }

async function captureShot(id, which = 'after') {
  const key = `${id}:${which}`;
  if (capturing.has(key)) throw Object.assign(new Error('A capture for this flag is already running.'), { code: 409 });
  const f = readFlag(id);
  const c = f.context || {};
  if (c.from !== 'app') throw new Error('Only flags sent from the running app have an address to photograph.');
  capturing.add(key);
  const before = which === 'before';
  const save = before ? saveBeforeShot : saveAfterShot;
  try {
    const commit = before ? null : (await flagCommits()).get(id) || null;
    // what the fix changed on pages, snippets and layouts
    const names = new Set(), removed = new Set(), pageUrls = [];
    if (commit) {
      const cd = await commitDiff(commit.hash);
      for (const d of cd.docs.filter((x) => PAGEISH.has(x.kind))) {
        const [b, a] = await Promise.all([cd.parent ? readAt(d.path, cd.parent) : null, readAt(d.path, cd.hash)]);
        const bd = b ? decodeUnit(b) : null, ad = a ? decodeUnit(a) : null;
        const ch = changedNames(bd, ad);
        ch.added.concat(ch.changed).forEach((n) => names.add(n));
        ch.removed.forEach((n) => removed.add(n));
        if (d.kind === 'page' && ad?.Url) pageUrls.push(ad.Url);
      }
    }
    // where to look: the tester's own address (on this machine), then pages the fix or the flag names
    const urls = [];
    try { const u = new URL(c.url); urls.push(APP + u.pathname + u.search + u.hash); } catch { /* no address */ }
    const ix = widgetIndex();
    for (const qn of [c.page, f.anchor?.doc?.type === 'page' ? f.anchor.doc.qn : null]) {
      const p = qn && ix.find((d) => d.qn === qn && d.url);
      if (p) pageUrls.push(p.url);
    }
    for (const u of pageUrls) urls.push(`${APP}/p/${u.replace(/^\//, '')}`);
    if (!urls.length) urls.push(APP + '/');
    // who: the tester if they are a demo user, else MXIDE_CAPTURE_USER, else the first that is not an admin
    const users = demoUsers();
    const who = users.find((u) => u.u === c.user) || users.find((u) => u.u === process.env.MXIDE_CAPTURE_USER) || users.find((u) => !/admin/i.test(u.u)) || users[0];
    const fail = (note) => { save(id, { file: null, at: new Date().toISOString(), commit: commit?.hash || null, note }); return readFlag(id)[`${which}Shot`]; };
    if (!who) return fail('The model has no demo users enabled (project security), so the app cannot be signed in to.');
    try { await fetch(APP + '/', { signal: AbortSignal.timeout(4000) }); } catch { return fail(`The app is not running at ${APP}.`); }
    const [, w = 390, h = 844, sc = 2] = /^(\d+)x(\d+)(?:@([\d.]+))?/.exec(c.screen || '') || [];
    const file = `${id}.${which}.jpg`;
    // pages reached only by tapping: the widgets that open them, from the model
    const targets = [...new Set([c.page, f.anchor?.doc?.type === 'page' ? f.anchor.doc.qn : null].filter(Boolean))];
    const routes = targets.flatMap((qn) => routesTo(qn));
    const job = { app: APP, urls: [...new Set(urls)], user: who.u, pass: who.p, width: +w, height: +h, scale: +sc, mobile: +w < 768, view: c.view || null, title: c.title || null,
      names: [...names], anchor: f.anchor?.element?.name || (c.chain || [])[0] || null, routes, out: path.join(FLAG_DIR, file) };
    const r = await new Promise((resolve) => {
      const ch = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'capture.mjs')], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '', err = '';
      const t = setTimeout(() => ch.kill('SIGKILL'), 200000);
      ch.stdout.on('data', (d) => { out += d; });
      ch.stderr.on('data', (d) => { err += d; });
      ch.on('close', () => { clearTimeout(t); try { resolve(JSON.parse(out.trim().split('\n').pop())); } catch { resolve({ ok: false, note: (err.trim().split('\n').pop() || 'the capture script stopped').slice(0, 300) }); } });
      ch.stdin.end(JSON.stringify(job));
    });
    if (!r.ok) return fail(r.note);
    const notes = [r.note || '', before || commit ? '' : 'No commit names this flag yet, so nothing is boxed but the flagged widget.',
      who.u !== c.user ? `Signed in as ${who.u}, not ${c.user || 'the tester'}, so the data may differ.` : ''].filter(Boolean);
    save(id, { file, at: new Date().toISOString(), commit: commit?.hash || null, user: who.u, url: r.url.replace(APP, ''),
      rects: r.rects, found: r.found, changed: [...names], removed: [...removed], anchor: job.anchor, replayed: !!r.replayed, note: notes.join(' ') });
    return readFlag(id)[`${which}Shot`];
  } finally { capturing.delete(key); }
}

// Done app flags whose fix is committed get their after picture once, without anyone asking.
setInterval(async () => {
  try {
    const commits = await flagCommits();
    for (const f of listFlags()) {
      if (f.status !== 'done' || f.context?.from !== 'app' || f.afterShot || autoTried.has(f.id) || !commits.has(f.id)) continue;
      autoTried.add(f.id);
      await captureAfter(f.id).catch((e) => console.error(`capture ${f.id}: ${e.message}`));
    }
  } catch { /* next round */ }
}, 30000).unref();

// What the flagged element looked like when it was flagged, so the agent sees what the user saw:
// the Mendix CLI's own text where there is one (a flow's step with its number, an entity, a whole
// document), else the IDE's. It waits a few seconds for the CLI at most.
const SNAP_WAIT = 8000;
function findIn(doc, test) {
  let hit = null;
  const walk = (o) => {
    if (hit || !o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(walk);
    if (o !== doc && test(o)) { hit = o; return; }
    for (const [k, v] of Object.entries(o)) if (k !== '$ID') walk(v);
  };
  walk(doc);
  return hit;
}
async function snapshotFor(anchor) {
  const doc = anchor?.doc, e = anchor?.element;
  if (!doc?.qn || !doc.type) return '';
  const mod = String(doc.qn).split('.')[0];
  if (e?.kind === 'entity' || e?.kind === 'attribute') return (await describe('entity', `${mod}.${e.entity || e.name}`, { wait: SNAP_WAIT })).text;
  if (e?.kind === 'association') return (await describe('association', `${mod}.${e.name}`, { wait: SNAP_WAIT })).text;
  if (e?.kind === 'activity' && e.id) {
    const d = await describe(doc.type, doc.qn, { wait: SNAP_WAIT });
    const n = d.steps?.[e.id];
    if (n != null && d.stepText?.[n]) return `step ${n} of ${doc.qn}:\n${d.stepText[n]}\n`;
    const st = buildSteps(unitFor(doc.type, doc.qn)?.doc).find((x) => x.id === e.id);
    return st ? `${st.title}${st.detail ? `: ${st.detail}` : ''}\n` : '';
  }
  if (e?.kind === 'widget' && (e.name || e.id)) {
    const u = unitFor(doc.type, doc.qn);
    const w = u && findIn(u.doc, (o) => o.$Type && (e.name ? o.Name === e.name : o.$ID === e.id));
    return w ? widgetOutline(w).join('\n') + '\n' : '';
  }
  if (!e) { const d = await describe(doc.type, doc.qn, { wait: SNAP_WAIT }); return d.ok ? d.text : ''; }
  return '';
}

// the phone page's own code: a page left open on the phone reloads when this changes
// newest change to the IDE's own code (public/ and public/m/), so open pages can tell they are stale
const uiStamp = () => {
  const pub = PUBLIC;
  try {
    const files = [pub, path.join(pub, 'm')].flatMap((dir) => fs.readdirSync(dir).filter((n) => /\.(js|css|html)$/.test(n)).map((n) => path.join(dir, n)));
    return String(Math.max(...files.map((f) => fs.statSync(f).mtimeMs)) | 0);
  } catch { return ''; }
};

// What the page preview needs besides the widget tree: Atlas design properties (Key + option →
// CSS class, from every module's design-properties.json) and where each image document's file is.
function previewAssets() {
  const props = {};
  const ts = path.join(ROOT, 'themesource');
  for (const m of (fs.existsSync(ts) ? fs.readdirSync(ts) : [])) {
    const f = path.join(ts, m, 'web', 'design-properties.json');
    let j; try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
    for (const [widget, list] of Object.entries(j)) for (const d of list || []) {
      if (!d?.name) continue;
      const side = (list) => (list || []).map((o) => ({ name: o.name, top: o.top?.class, right: o.right?.class, bottom: o.bottom?.class, left: o.left?.class }));
      const e = { type: d.type, class: d.class || '', options: (d.options || []).map((o) => ({ name: o.name, class: o.class || '' })), margin: side(d.margin), padding: side(d.padding) };
      (props[d.name] ||= {})[widget] = e;
    }
  }
  const images = {};
  const img = path.join(ROOT, 'deployment', 'web', 'img');
  for (const n of (fs.existsSync(img) ? fs.readdirSync(img) : [])) { const m = /^(.+)\.[a-z]+$/i.exec(n); if (m) images[m[1].replace(/\$/g, '.')] = 'img/' + n; }
  const css = ['theme.compiled.css'].filter((n) => fs.existsSync(path.join(ROOT, 'deployment', 'web', n)));
  return { props, images, css };
}

// ---------- phone access ----------
//
// The server listens on loopback only unless started with --lan. A request from another machine
// needs a session cookie, got by typing a 6-digit pairing code that the desktop IDE shows (valid
// five minutes, five wrong guesses lock pairing for ten). A session lasts 90 days. Handing out codes,
// signing phones out and deleting a flag stay on this machine whatever the cookie says.

const SESSIONS_FILE = path.join(STATE_DIR, 'phone-sessions.json');
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const loadSessions = () => { try { return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')); } catch { return {}; } };
const saveSessions = (s) => { fs.mkdirSync(path.dirname(SESSIONS_FILE), { recursive: true }); fs.writeFileSync(SESSIONS_FILE, JSON.stringify(s, null, 2), { mode: 0o600 }); };
const SESSION_DAYS = 90;
let pairing = null; // { code, expires }
const pairFails = [];

// "This machine" means: a loopback connection, addressed to a local host name, that no proxy forwarded.
// A tunnel (ngrok) also connects from loopback, but sends its own Host and X-Forwarded-* headers, so
// tunnelled requests are treated like any other device: pairing first, and never the LOCAL_ONLY calls.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const PROXIED = /^(x-forwarded-|x-original-|x-real-ip$|forwarded$|via$|cf-|ngrok-|fly-|tailscale-)/;
const isLoopback = (req) => /^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress || '')
  && LOCAL_HOST.test(String(req.headers.host || ''))
  && !Object.keys(req.headers).some((h) => PROXIED.test(h));
const viaHttps = (req) => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
function sessionOf(req) {
  const m = /(?:^|;\s*)mxm=([0-9a-f]{64})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const all = loadSessions();
  const s = all[sha(m[1])];
  if (!s) return null;
  if (Date.now() - Date.parse(s.created || 0) > SESSION_DAYS * 86400000) { delete all[sha(m[1])]; saveSessions(all); return null; }
  if (Date.now() - Date.parse(s.lastSeen || 0) > 60000) { s.lastSeen = new Date().toISOString(); saveSessions(all); }
  return s;
}
function lanUrls() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${PORT}/m/`);
  return out;
}
// a public tunnel to this IDE, if ngrok is running one (its local API on :4040)
async function tunnelUrls() {
  try {
    const r = await fetch('http://127.0.0.1:4040/api/tunnels', { signal: AbortSignal.timeout(800) });
    const { tunnels = [] } = await r.json();
    return tunnels.filter((t) => String(t.config?.addr || '').endsWith(':' + PORT) && t.public_url?.startsWith('https:')).map((t) => t.public_url + '/m/');
  } catch { return []; }
}
async function newPairingCode() {
  pairing = { code: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), expires: Date.now() + 5 * 60000 };
  return { code: pairing.code, expiresAt: new Date(pairing.expires).toISOString(), lan: LAN, urls: [...(LAN ? lanUrls() : []), ...await tunnelUrls()], phones: Object.values(loadSessions()).map((s) => ({ name: s.name, created: s.created, lastSeen: s.lastSeen })) };
}
function pair(req, res, { code, name }) {
  const now = Date.now();
  while (pairFails.length && now - pairFails[0] > 10 * 60000) pairFails.shift();
  if (pairFails.length >= 5) return send(res, 429, { error: 'Too many wrong codes. Wait ten minutes, then get a new code on the desktop.' });
  if (!pairing || now > pairing.expires || String(code || '').trim() !== pairing.code) {
    pairFails.push(now);
    return send(res, 403, { error: 'That code is wrong or has expired. Get a new one on the desktop: Phone button in the IDE header.' });
  }
  pairing = null;
  const token = crypto.randomBytes(32).toString('hex');
  const all = loadSessions();
  const at = new Date().toISOString();
  all[sha(token)] = { name: String(name || 'Phone').slice(0, 60), created: at, lastSeen: at };
  saveSessions(all);
  res.setHeader('set-cookie', `mxm=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${60 * 60 * 24 * SESSION_DAYS}${viaHttps(req) ? '; Secure' : ''}`);
  return send(res, 200, { paired: true });
}
// what a paired phone may not do: hand out pairing codes or sign phones out
const LOCAL_ONLY = new Set(['/api/m/code', '/api/m/signout-all']);

// ---------- http ----------

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readBody(req, max = 5e6) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0, done = false;
    const fail = (e) => { if (!done) { done = true; reject(e); } };
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { fail(bad('the request is too large', 413)); req.destroy(); } else parts.push(c);
    });
    req.on('error', fail);
    req.on('close', () => fail(bad('the request was cut off')));
    req.on('end', () => { if (done) return; done = true; try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch { reject(bad('the request body is not JSON')); } });
  });
}

// A page on another site must not be able to drive the IDE through the user's browser: a flag it
// plants would reach the agent as the user's own words. So every /api/ call but the in-app ones
// (which answer the running app, see inappCors) must come from the IDE's own pages, and a POST must
// be JSON, which a cross-site form cannot send. Tools without a browser (curl, the app's server)
// send neither header and pass.
function foreign(req, url) {
  if (!url.pathname.startsWith('/api/') || url.pathname.startsWith('/api/inapp/')) return null;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && !(site === 'none' && req.method === 'GET')) return 'This call is only answered for the IDE\'s own pages.';
  const origin = req.headers.origin;
  if (origin) { let host = null; try { host = new URL(origin).host; } catch { /* "null" */ } if (host !== req.headers.host) return 'This call is only answered for the IDE\'s own pages.'; }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (req.method !== 'POST') return 'Only GET and POST are answered.';
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return 'A POST must be application/json.';
  }
  return null;
}

// A file a review may show: inside the project (also after following links), and neither git's own
// data, the IDE's state, nor anything git ignores (build output, local secrets).
async function reviewable(rel, side) {
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || /(^|[\\/])\.(git|web-ide)([\\/]|$)/.test(rel)) return false;
  if (side !== 'WORKTREE') return true;
  try { const real = fs.realpathSync(path.join(ROOT, rel)); if (real !== fs.realpathSync(ROOT) && !real.startsWith(fs.realpathSync(ROOT) + path.sep)) return false; } catch { return true; /* not there: nothing to leak */ }
  return (await run('git', ['check-ignore', '-q', '--', rel])).code !== 0;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const q = Object.fromEntries(url.searchParams);
  try {
    const why = foreign(req, url);
    if (why) return send(res, 403, { error: why });
    if (!isLoopback(req)) {
      const open = (req.method === 'GET' && (url.pathname === '/m' || url.pathname.startsWith('/m/'))) || (url.pathname === '/api/m/pair' && req.method === 'POST') || url.pathname === '/api/m/me';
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
      return send(res, 200, { project: path.basename(MPR), name: PROJECT_NAME, root: ROOT, appUrl: APP });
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
    if (url.pathname === '/api/problems') return send(res, 200, await problems());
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
    const file = path.join(PUBLIC, path.normalize(rel));
    if (!file.startsWith(PUBLIC + path.sep) || !MIME[path.extname(file)] || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return send(res, 404, 'not found', 'text/plain');
    return send(res, 200, fs.readFileSync(file, 'utf8'), MIME[path.extname(file)]);
  } catch (e) {
    // the caller's mistake (a bad flag id, a missing note) is a 4xx; anything else is ours
    const status = e?.status || (e?.code === 'ENOENT' ? 404 : /^(not a flag id|kind must be|a flag needs|bad (kind|status))/.test(e?.message || '') ? 400 : 500);
    if (status === 500) console.error(`${req.method} ${url.pathname}: ${e?.stack || e}`);
    if (res.headersSent) return res.end();
    return send(res, status, { error: String(e?.message || e) });
  }
});

loadIndex();
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`web-ide: port ${PORT} is already in use, probably by another project's IDE. Give this one its own: --port ${PORT + 1}`);
  else if (e.code === 'EACCES') console.error(`web-ide: not allowed to listen on port ${PORT}. Pick one above 1024 with --port.`);
  else console.error(`web-ide: ${e.message}`);
  process.exit(2);
});
server.listen(PORT, LAN ? '0.0.0.0' : '127.0.0.1', () => {
  console.log(`Mendix web IDE: http://127.0.0.1:${PORT}  (${MPR})`);
  if (LAN) console.log(`Phone: ${lanUrls().join('  ')}  (pair with the code from the Phone button)`);
});

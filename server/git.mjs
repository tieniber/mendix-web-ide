// The project's history, read with git: a file at a revision, what a day or a commit changed, the
// recent commits, and the commit that names a flag. Nothing here writes.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { decodeUnit } from '../bson.mjs';
import { MPR, ROOT } from '../project.mjs';
import { bad } from './http.mjs';
import { unitFile, loadIndex, kindOfType, isContainer, isHidden } from '../model.mjs';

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
  if (!ISO.test(from) || (to && !ISO.test(to))) throw bad('from/to must be ISO times');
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
  if (!/^[0-9a-f]{7,40}$/.test(hash)) throw bad('not a commit hash');
  const meta = await run('git', ['show', '-s', '--format=%H%x09%P%x09%cI%x09%s%x09%b', hash]);
  if (meta.code !== 0) throw bad(`no commit ${hash}`, 404);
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

// A file a review may show: inside the project (also after following links), and neither git's own
// data, the IDE's state, nor anything git ignores (build output, local secrets).
async function reviewable(rel, side) {
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || /(^|[\\/])\.(git|web-ide)([\\/]|$)/.test(rel)) return false;
  if (side !== 'WORKTREE') return true;
  try { const real = fs.realpathSync(path.join(ROOT, rel)); if (real !== fs.realpathSync(ROOT) && !real.startsWith(fs.realpathSync(ROOT) + path.sep)) return false; } catch { return true; /* not there: nothing to leak */ }
  return (await run('git', ['check-ignore', '-q', '--', rel])).code !== 0;
}

export { run, REV, SIDE, unitAtRev, revAt, readAt, dayDiff, commitDiff, recentCommits, pendingDiff, recentDocs, flagCommits, reviewable };

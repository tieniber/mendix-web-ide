// The review of the model changes between two sides of a Mendix app (MPR v2): what changed, and
// every answer the review UI can ask for, by the /api/... URL it asks with, computed on demand.
// src/gen/static.mjs captures the answers into one self-contained HTML file; src/server.mjs serves
// them as they are asked for.
//
// The review compares merge-base(base, head) with head, as a pull request does: what landed on the
// base meanwhile is not part of the change. Nothing is checked out and nothing is written to the repo.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { git } from './git.mjs';
import { commitSide, worktreeSide, changedFiles, WORKTREE } from './source.mjs';
import { loadModel, findMpr, kindOfType } from './model.mjs';
import { decodeUnit } from './bson.mjs';
import { canon } from '../ui/canon.js';
import { compileTheme, designProperties } from './theme.mjs';

// containers, not documents
const CONTAINER = /^Projects\$(Folder|Module|ModuleImpl|Project)/;
const TEXT_LIMIT = 1e6;
// A document is "converted" only when at least this many of its kind share its exact change pattern.
const UPGRADE_PATTERN_MIN = 3;

export const PREVIEW_KINDS = new Set(['page', 'snippet', 'layout', 'pagetemplate', 'buildingblock']);

// kind → mxcli DESCRIBE keyword
export const DESCRIBE = {
  microflow: 'MICROFLOW', nanoflow: 'NANOFLOW', rule: 'RULE', page: 'PAGE', snippet: 'SNIPPET', layout: 'LAYOUT', enumeration: 'ENUMERATION', constant: 'CONSTANT',
  javaaction: 'JAVA ACTION', javascriptaction: 'JAVASCRIPT ACTION', buildingblock: 'BUILDING BLOCK', importmapping: 'IMPORT MAPPING', exportmapping: 'EXPORT MAPPING',
  jsonstructure: 'JSON STRUCTURE', publishedrestservice: 'PUBLISHED REST SERVICE', scheduledevent: 'SCHEDULED EVENT', regularexpression: 'REGULAR EXPRESSION',
  workflow: 'WORKFLOW', navigation: true, settings: true, projectsecurity: true,
};

// A commit id for a ref, or a clear error.
export async function resolveCommit(repo, ref) {
  const out = await git(repo, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]).catch(() => '');
  if (!out.trim()) throw new Error(`${ref} is not a branch, tag or commit in ${repo}`);
  return out.trim();
}

// The two sides to compare: head (a commit, or the working tree) and the merge base of base and head.
//   o.base       a branch, tag or commit (for the working tree: HEAD when not given)
//   o.head       a branch, tag or commit; ignored with o.worktree
//   o.worktree   compare with the files on disk, committed or not
//   o.mergeBase  already known (src/ci/fetch.sh finds it without fetching history, so git here could not)
export async function resolveSides(repo, o) {
  const headSha = o.worktree ? null : await resolveCommit(repo, o.head);
  const tipForBase = headSha || (await resolveCommit(repo, 'HEAD').catch(() => null));
  let base;
  if (o.mergeBase) base = await resolveCommit(repo, o.mergeBase);
  else {
    const baseTip = await resolveCommit(repo, o.base || 'HEAD');
    base = tipForBase ? (await git(repo, ['merge-base', baseTip, tipForBase]).catch(() => '')).trim() || baseTip : baseTip;
  }
  return { base, head: headSha };
}

// The commits from base to head (newest first): id, author name, date, subject and message body.
// Merges are kept. A shallow clone (CI fetching only the two commits) cannot list them all, so
// `partial` says the list may stop early.
export const COMMIT_MAX = 300;
export async function commitLog(repo, base, head) {
  const out = await git(repo, ['log', `--max-count=${COMMIT_MAX + 1}`, '--format=%H%x1f%an%x1f%aI%x1f%P%x1f%s%x1f%b%x1e', `${base}..${head}`]);
  const list = out.split('\x1e').map((r) => r.replace(/^\n/, '')).filter(Boolean).map((r) => {
    const [sha, author, at, parents, subject, body] = r.split('\x1f');
    return { sha, author, at, merge: parents.trim().split(' ').length > 1 || undefined, subject, body: (body || '').trim() || undefined };
  });
  const shallow = (await git(repo, ['rev-parse', '--is-shallow-repository']).catch(() => 'false')).trim() === 'true';
  return { list: list.slice(0, COMMIT_MAX), more: list.length > COMMIT_MAX || undefined, partial: shallow || undefined };
}

export async function openReview(o) {
  const log = o.log || (() => {});
  const repo = path.resolve(o.repo || '.');
  const t0 = Date.now();
  const { base: baseSha, head: headSha } = await resolveSides(repo, o);
  const baseSide = commitSide(repo, baseSha);
  const headSide = o.worktree ? worktreeSide(repo) : commitSide(repo, headSha);
  const side = { [baseSide.id]: baseSide, [headSide.id]: headSide };
  const mprPath = await findMpr(headSide, o.mpr).catch(async (e) => { if (o.mpr) throw e; return findMpr(baseSide).catch(() => { throw e; }); });
  const [mB, mH] = await Promise.all([loadModel(baseSide, mprPath), loadModel(headSide, mprPath)]);
  const model = { [baseSide.id]: mB, [headSide.id]: mH };
  log(`read ${mB.units.size} + ${mH.units.size} units (Mendix ${mH.version || '?'}) in ${Date.now() - t0} ms`);

  // ---- what changed
  const docs = [], files = [];
  for (const c of await changedFiles(repo, baseSide, headSide)) {
    const { path: rel, status: st, blob } = c;
    if (rel === mprPath || rel === mprPath + '-wal' || rel === mprPath + '-shm') continue; // the unit index: its changes show as the units below
    if (!rel.startsWith(mH.contents + '/')) { files.push({ path: rel, status: st, blob }); continue; }
    if (!rel.endsWith('.mxunit')) continue;
    const u = (st === 'D' ? mB : mH).byPath.get(rel) || mB.byPath.get(rel);
    let type = u?.type, name = u?.name;
    if (!type) {
      // a unit file the index does not list: decode it to say what it is
      try { const d = decodeUnit(await (st === 'D' ? baseSide : headSide).read(rel)); type = d.$Type; name = d.Name ?? null; } catch { type = '?'; }
    }
    if (CONTAINER.test(type || '')) continue;
    const kind = u?.kind || kindOfType(type);
    docs.push({ id: rel.split('/').pop().replace('.mxunit', ''), path: rel, status: st, blob, kind, type, module: u?.module || (u?.qn && !u.module ? '(App)' : '(no longer in the model)'), qn: u?.qn || name || rel });
  }
  const order = (d) => (d.module === '(App)' ? '0' : '1') + d.module + '\u0000' + d.qn;
  docs.sort((a, b) => order(a).localeCompare(order(b)));

  const decoded = new Map();
  const docAt = async (rev, p) => {
    const key = `${rev}:${p}`;
    if (!decoded.has(key)) {
      const u = model[rev].byPath.get(p);
      decoded.set(key, (async () => {
        if (u) return model[rev].doc(u);
        const b = await side[rev].read(p);
        return b ? decodeUnit(b) : null;
      })());
    }
    return decoded.get(key);
  };

  // ---- re-saved, not changed: a Mendix upgrade, or Studio Pro and mxcli writing a unit again,
  // rewrites its bytes (field order, new $IDs, empty lists for new fields) without changing it.
  // Compared by content, those leave the list; the page names them in one collapsed line.
  const resaved = [];
  if (!o.showResaved) {
    for (let i = docs.length - 1; i >= 0; i--) {
      const d = docs[i];
      if (d.status !== 'M') continue;
      const same = await Promise.all([docAt(baseSide.id, d.path), docAt(headSide.id, d.path)]).then(([a, b]) => canon(a) === canon(b)).catch(() => false);
      if (same) { resaved.unshift(d); docs.splice(i, 1); decoded.delete(`${baseSide.id}:${d.path}`); decoded.delete(`${headSide.id}:${d.path}`); }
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
      const ch = changedFields(JSON.parse(canon(await docAt(baseSide.id, d.path))), JSON.parse(canon(await docAt(headSide.id, d.path))));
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

  // ---- the review itself
  let title, at;
  if (headSide.worktree) { title = 'Uncommitted changes'; at = new Date().toISOString(); }
  else [title, at] = (await git(repo, ['show', '-s', '--format=%s%x09%cI', headSha])).trim().split('\t');
  const mxcliVersion = o.mxcli ? await run(o.mxcli, ['--version']).then((r) => r.stdout.trim().split('\n')[0] || null).catch(() => null) : null;
  if (o.mxcli && !mxcliVersion) log(`mxcli at ${o.mxcli} did not run: no MDL view`);
  const commits = await commitLog(repo, baseSide.id, headSide.worktree ? 'HEAD' : headSha).catch(() => null);
  const review = {
    title: o.title || title, repo: o.repoName || path.basename(repo), baseRef: o.baseRef || o.base || 'HEAD', headRef: o.headRef || (headSide.worktree ? 'uncommitted changes' : o.head),
    hash: headSide.id, short: headSide.worktree ? 'uncommitted' : headSha.slice(0, 7), parent: baseSide.id, at, docs, files,
    resaved: resaved.map(({ qn, kind, module }) => ({ qn, kind, module })), converted,
    upgrade: upgraded ? { from: mB.version, to: mH.version } : null, generated: new Date().toISOString(),
    mendix: mH.version, mxcli: mxcliVersion, worktree: headSide.worktree || undefined, commits,
  };

  // ---- answers, by URL
  const appDir = path.posix.dirname(mprPath);
  const unpacked = new Map();
  const unpack = (rev) => {
    if (!unpacked.has(rev)) unpacked.set(rev, (async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-rev-'));
      await side[rev].export([mprPath, mH.contents], dir);
      return dir;
    })());
    return unpacked.get(rev);
  };
  const compute = async (url) => {
    const u = new URL(url, 'http://x');
    const q = (k) => u.searchParams.get(k);
    switch (u.pathname) {
      case '/api/review': return review;
      case '/api/unitat': {
        if (!side[q('side')]) return undefined;
        return { doc: await docAt(q('side'), q('path')) };
      }
      case '/api/unit': {
        const rev = q('rev') || headSide.id;
        if (!model[rev]) return undefined;
        const unit = model[rev].find(q('kind'), q('qn'));
        if (!unit) return { $error: `${q('qn')} is not in the model` };
        return { id: unit.id, rev, doc: await model[rev].doc(unit) };
      }
      case '/api/fileat': {
        if (!side[q('side')]) return undefined;
        const buf = await side[q('side')].read(q('path')).catch(() => null);
        if (!buf) return { text: null };
        if (buf.length > TEXT_LIMIT || buf.subarray(0, 8000).includes(0)) return { binary: true, size: buf.length };
        // line endings as git stores them: a Windows checkout's CRLF is not a change on every line
        return { text: buf.toString('utf8').replace(/\r\n/g, '\n') };
      }
      case '/api/describeat': {
        const rev = q('side'), kind = q('kind'), qn = q('qn');
        if (!review.mxcli || !side[rev] || !DESCRIBE[kind]) return undefined;
        // project-level documents (DESCRIBE[kind] === true) have no DESCRIBE yet that reads well: text instead
        if (DESCRIBE[kind] === true) return undefined;
        const cmd = `DESCRIBE ${DESCRIBE[kind]} ${qn}`;
        const dir = await unpack(rev);
        const r = await run(o.mxcli, ['-q', '-p', path.join(dir, mprPath), '-c', cmd]).catch((e) => ({ code: 1, stdout: '', stderr: e.message }));
        return { ok: r.code === 0 && !!r.stdout.trim(), text: r.code === 0 ? r.stdout : '' };
      }
      case '/api/preview-assets': {
        let cssText = '';
        if (o.theme !== false) {
          const t1 = Date.now();
          const res = await compileTheme(headSide, appDir).catch((e) => ({ css: '', error: e.message }));
          cssText = res.css;
          log(res.error ? `theme not compiled: ${res.error}` : `theme compiled (${Math.round(cssText.length / 1024)} KB) in ${Date.now() - t1} ms${res.warnings ? `, ${res.warnings}` : ''}`);
          review.theme = res.error ? { error: res.error } : { ok: true, skipped: res.skipped || [] };
        }
        return { props: await designProperties(headSide, appDir), images: {}, cssText };
      }
      default: return undefined;
    }
  };
  const answers = new Map();
  const answer = (url) => {
    if (!answers.has(url)) answers.set(url, compute(url).catch((e) => ({ $error: e.message })));
    return answers.get(url);
  };

  return {
    repo, review, docs, files, base: baseSide, head: headSide, models: model, mprPath, answer,
    close() {
      baseSide.close(); headSide.close();
      for (const p of unpacked.values()) p.then((dir) => fs.rmSync(dir, { recursive: true, force: true })).catch(() => {});
    },
  };
}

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

function run(cmd, args, { timeout = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && err.code === 'ENOENT') return reject(err);
      resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

export { WORKTREE };

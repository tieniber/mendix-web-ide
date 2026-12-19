// The review of the model changes between two sides of a Mendix app (MPR v2): what changed, and
// every answer the review UI can ask for, by the /api/... URL it asks with, computed on demand.
// src/gen/static.mjs captures the answers into one self-contained HTML file; src/server.mjs serves
// them as they are asked for.
//
// The review compares merge-base(base, head) with head, as a pull request does: what landed on the
// base meanwhile is not part of the change. Nothing is checked out and nothing is written to the repo.
import path from 'node:path';
import { git } from './git.mjs';
import { commitSide, worktreeSide, WORKTREE } from './source.mjs';
import { changedFiles } from '../../../shared/node/changes.mjs';
import { sameContent, splitResaved } from '../../../shared/changes.js';
import { loadModel, findMpr } from './model.mjs';
import { kindOfType, PREVIEW_KINDS, DESCRIBE } from '../../../shared/kinds.js';
import { decodeUnit } from '../../../bson.mjs';
import { canon } from '../../../shared/canon.js';
import { makeAnswers, mxcliVersion } from './answers.mjs';

// containers, not documents
const CONTAINER = /^Projects\$(Folder|Module|ModuleImpl|Project)/;
// A document is "converted" only when at least this many of its kind share its exact change pattern.
const UPGRADE_PATTERN_MIN = 3;

// which kinds get a preview, and their mxcli DESCRIBE keywords: the kind table
export { PREVIEW_KINDS, DESCRIBE };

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

// The app's default language (project settings), for the text shown from translations.
async function defaultLanguage(model) {
  const u = [...model.units.values()].find((x) => x.type === 'Settings$ProjectSettings');
  const doc = u ? await model.doc(u) : null;
  return (doc?.Settings || []).find((x) => x && typeof x === 'object' && x.DefaultLanguageCode)?.DefaultLanguageCode || null;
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

// o.progress (optional): called with { step, done, total } as the review is read, step being 'model'
// (the units of both versions read; no total yet while their files are listed), 'changes', then
// 'compare' (each changed document compared, for re-saves)
export async function openReview(o) {
  const log = o.log || (() => {});
  const progress = o.progress || (() => {});
  const repo = path.resolve(o.repo || '.');
  const t0 = Date.now();
  const { base: baseSha, head: headSha } = await resolveSides(repo, o);
  const baseSide = commitSide(repo, baseSha);
  const headSide = o.worktree ? worktreeSide(repo) : commitSide(repo, headSha);
  const side = { [baseSide.id]: baseSide, [headSide.id]: headSide };
  const mprPath = await findMpr(headSide, o.mpr).catch(async (e) => { if (o.mpr) throw e; return findMpr(baseSide).catch(() => { throw e; }); });
  // both models read at once; their units counted together
  // (by position: both sides may be the same commit)
  const count = [[0, 0], [0, 0]];
  const reading = (i) => (done, total) => {
    count[i] = [done, total];
    const [[d1, t1], [d2, t2]] = count;
    progress({ step: 'model', done: d1 + d2, total: t1 && t2 ? t1 + t2 : 0 });
  };
  const [mB, mH] = await Promise.all([loadModel(baseSide, mprPath, reading(0)), loadModel(headSide, mprPath, reading(1))]);
  const model = { [baseSide.id]: mB, [headSide.id]: mH };
  log(`read ${mB.units.size} + ${mH.units.size} units (Mendix ${mH.version || '?'}) in ${Date.now() - t0} ms`);

  // ---- what changed
  progress({ step: 'changes' });
  const docs = [], files = [];
  for (const c of await changedFiles(repo, baseSide.id, headSide.id)) {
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
  let resaved = [];
  if (!o.showResaved) {
    const split = await splitResaved(docs, async (d) => sameContent(...await Promise.all([docAt(baseSide.id, d.path), docAt(headSide.id, d.path)])),
      (done, total) => progress({ step: 'compare', done, total }));
    resaved = split.resaved;
    docs.splice(0, docs.length, ...split.changed);
    for (const d of resaved) for (const s of [baseSide, headSide]) decoded.delete(`${s.id}:${d.path}`);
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
  const mxcliVer = await mxcliVersion(o.mxcli);
  if (o.mxcli && !mxcliVer) log(`mxcli at ${o.mxcli} did not run: no MDL view`);
  const language = await defaultLanguage(mH).catch(() => null);
  const commits = await commitLog(repo, baseSide.id, headSide.worktree ? 'HEAD' : headSha).catch(() => null);
  const review = {
    title: o.title || title, repo: o.repoName || path.basename(repo), baseRef: o.baseRef || o.base || 'HEAD', headRef: o.headRef || (headSide.worktree ? 'uncommitted changes' : o.head),
    hash: headSide.id, short: headSide.worktree ? 'uncommitted' : headSha.slice(0, 7), parent: baseSide.id, at, docs, files,
    resaved: resaved.map(({ qn, kind, module }) => ({ qn, kind, module })), converted,
    upgrade: upgraded ? { from: mB.version, to: mH.version } : null, generated: new Date().toISOString(),
    mendix: mH.version, mxcli: mxcliVer, worktree: headSide.worktree || undefined, commits, language: language || undefined,
  };

  // ---- answers, by URL
  const answers = makeAnswers({
    sideOf: (rev) => side[rev], modelOf: (rev) => model[rev], current: headSide, mprPath, log,
    mxcli: mxcliVer ? o.mxcli : null, theme: o.theme, onTheme: (t) => { review.theme = t; }, docAt,
    extra: (p) => (p === '/api/review' ? review : undefined),
  });

  return {
    repo, review, docs, files, base: baseSide, head: headSide, models: model, mprPath, answer: answers.answer,
    close() { baseSide.close(); headSide.close(); answers.close(); },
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


export { WORKTREE };

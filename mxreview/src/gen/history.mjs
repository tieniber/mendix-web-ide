// A document's history: every commit that changed it, oldest first, and the answers the views ask
// for at any of those versions (src/gen/answers.mjs), so the page can show what each commit changed
// and compare any two versions.
//
// In MPR v2 a document is one file, mprcontents/xx/yy/<unit id>.mxunit, whose name never changes:
// a rename or a move to another module is a change to that file, so its history is the file's
// history. Commits that only re-saved it (same content, other bytes) are marked.
import path from 'node:path';
import { git, BlobReader } from './git.mjs';
import { commitSide, worktreeSide, WORKTREE } from './source.mjs';
import { loadModel, findMpr, topStrings } from './model.mjs';
import { decodeUnit } from './bson.mjs';
import { canon } from '../../../shared/canon.js';
import { resolveCommit } from './review.mjs';
import { makeAnswers, mxcliVersion } from './answers.mjs';

export const HISTORY_MAX = 200;

// The document a name means, in a model: a qualified name (Module.Document), a module's name for its
// domain model, a project document's label (Navigation, Project security …), a unit id or the path of
// its .mxunit. Case is ignored when nothing matches exactly. Throws with the close matches otherwise.
export function findDocument(model, name) {
  const want = String(name || '').trim().replace(/\\/g, '/');
  if (!want) throw new Error('name the document: mxreview history <Module.Document>');
  const docs = [...model.units.values()].filter((u) => u.entry && u.kind && !/^Projects\$(Folder|Module|ModuleImpl|Project)/.test(u.type || ''));
  const id = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.mxunit)?$/i.exec(want)?.[1]?.toLowerCase();
  if (id) { const u = model.units.get(id); if (u) return u; }
  const exact = docs.filter((u) => u.qn === want);
  const pick = (list) => {
    if (list.length === 1) return list[0];
    // a module's name: its domain model rather than its module security
    const dm = list.find((u) => u.kind === 'domainmodel');
    return list.length && dm ? dm : null;
  };
  const hit = pick(exact) || pick(docs.filter((u) => u.qn.toLowerCase() === want.toLowerCase()));
  if (hit) return hit;
  // a name with no module (Studio Pro names the open document so): the one document of that name
  if (!want.includes('.')) {
    const named = docs.filter((u) => u.qn.split('.').pop() === want);
    if (named.length === 1) return named[0];
    if (named.length > 1) throw new Error(`more than one document is named ${want}: ${named.map((u) => u.qn).sort().slice(0, 8).join(', ')}`);
  }
  const part = want.toLowerCase().split('.').pop();
  const near = part.length < 3 ? [] : docs.filter((u) => u.qn.toLowerCase().includes(part)).map((u) => u.qn).sort().slice(0, 8);
  throw new Error(`no document ${want} in the app${near.length ? `. Did you mean: ${near.join(', ')}` : ''}`);
}

// A document deleted since: the commits that deleted a unit, newest first, are searched for one with
// that name (its own name read first, the whole model at the commit before only for a likely one).
async function findDeleted(repo, head, contents, name, reader, modelBefore) {
  const last = String(name).split('.').pop().toLowerCase();
  const out = await git(repo, ['log', '--diff-filter=D', '--no-renames', '--format=%x1e%H', '--name-only', head, '--', contents]).catch(() => '');
  for (const rec of out.split('\x1e').filter((r) => r.trim())) {
    const [sha, ...paths] = rec.trim().split('\n').filter(Boolean);
    for (const p of paths.filter((x) => x.endsWith('.mxunit'))) {
      const buf = await reader.read(`${sha}^:${p}`);
      let n = null;
      try { n = buf && topStrings(buf).Name; } catch { /* unreadable */ }
      if (!n || n.toLowerCase() !== last) continue;
      const m = await modelBefore(sha).catch(() => null);
      const u = m && (() => { try { return findDocument(m, name); } catch { return null; } })();
      if (u && u.path === p) return { ...u, deletedIn: sha };
    }
  }
  return null;
}

// o: { repo, doc (a name findDocument knows), head (default HEAD), worktree (default true: uncommitted
//      changes are the newest version), mpr, mxcli, theme, max, log, progress }
// progress (optional): called with { step, done, total } as the history is read, step being
//   'model' (the units of the newest version read; no total yet while its files are listed),
//   'commits' or 'versions' (each one read)
export async function openHistory(o) {
  const opened = [];
  try { return await readHistory(o, opened); } catch (e) { for (const c of opened) c(); throw e; }
}

async function readHistory(o, opened) {
  const log = o.log || (() => {});
  const progress = o.progress || (() => {});
  const repo = path.resolve(o.repo || '.');
  const t0 = Date.now();
  const headSha = await resolveCommit(repo, o.head || 'HEAD');
  const reader = new BlobReader(repo);
  opened.push(() => reader.close());
  const sides = new Map(), models = new Map();
  const sideOf = (rev) => {
    if (!sides.has(rev)) sides.set(rev, rev === WORKTREE ? worktreeSide(repo) : commitSide(repo, rev, reader));
    return sides.get(rev);
  };
  const headSide = sideOf(headSha);
  const mprPath = await findMpr(headSide, o.mpr);
  const modelOf = (rev, onUnits) => {
    if (!models.has(rev)) models.set(rev, loadModel(sideOf(rev), mprPath, onUnits));
    return models.get(rev);
  };
  const withWorktree = o.worktree !== false && !o.head;
  // the document is looked up in the newest version: the files on disk (a document made since the
  // last commit has a history of one), else the head commit
  const reading = (done, total) => progress({ step: 'model', done, total });
  let newest = await modelOf(withWorktree ? WORKTREE : headSha, reading).catch((e) => {
    if (!withWorktree) throw e;
    log(`the app on disk could not be read (${e.message}): its history from the last commit`);
    return null;
  });
  if (!newest) newest = await modelOf(headSha, reading);
  let unit;
  try { unit = findDocument(newest, o.doc); } catch (e) {
    unit = await findDeleted(repo, headSha, newest.contents, o.doc, reader, async (sha) => modelOf((await git(repo, ['rev-parse', `${sha}^`])).trim()));
    if (!unit) throw e;
    log(`${unit.qn} was deleted in ${unit.deletedIn.slice(0, 7)}: its history up to then`);
  }

  // ---- the commits that changed its file, newest first, with what each did to it
  progress({ step: 'commits' });
  const max = o.max || HISTORY_MAX;
  const out = await git(repo, ['log', `--max-count=${max + 1}`, '--format=%x1e%H%x1f%an%x1f%aI%x1f%P%x1f%s%x1f%b%x1f', '--raw', '--no-abbrev', '--no-renames', headSha, '--', unit.path]);
  let list = out.split('\x1e').filter((r) => r.trim()).map((r) => {
    const [sha, author, at, parents, subject, body, raw] = r.split('\x1f');
    const m = /:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) (\w)/.exec(raw || '');
    return { rev: sha, sha, author, at, merge: parents.trim().split(' ').length > 1 || undefined, subject, body: (body || '').trim() || undefined, blob: m ? (/^0+$/.test(m[1]) ? null : m[1]) : undefined };
  });
  // a merge lists no diff: its version of the file, read from the commit
  for (const v of list) if (v.blob === undefined) v.blob = (await git(repo, ['rev-parse', '--verify', '-q', `${v.sha}:${unit.path}`]).catch(() => '')).trim() || null;
  const more = list.length > max;
  list = list.slice(0, max).reverse();
  if (withWorktree) {
    // the file on disk as git would store it (its line-ending conversion included), against the head commit's
    const onDisk = (await git(repo, ['hash-object', '--', unit.path]).catch(() => '')).trim() || null;
    const committed = (await git(repo, ['rev-parse', '--verify', '-q', `${headSha}:${unit.path}`]).catch(() => '')).trim() || null;
    if (onDisk !== committed) list.push({ rev: WORKTREE, sha: null, author: null, at: new Date().toISOString(), subject: 'Uncommitted changes', blob: onDisk, worktree: true });
  }
  if (!list.length) throw new Error(`${unit.qn} has no history: its file ${unit.path} was never committed`);

  // ---- each version's name (a rename shows) and whether it changed the content at all
  let prev = null;
  for (const [i, v] of list.entries()) {
    progress({ step: 'versions', done: i, total: list.length });
    if (!v.blob) { v.deleted = true; prev = null; continue; }
    const buf = v.worktree ? await sideOf(WORKTREE).read(unit.path) : await reader.read(v.blob);
    try { v.name = topStrings(buf).Name ?? null; } catch { /* unreadable */ }
    const c = (() => { try { return canon(decodeUnit(buf)); } catch { return null; } })();
    if (prev !== null && c !== null && c === prev) v.resaved = true;
    prev = c;
  }
  // a version is listed with what it was compared to: the one before it, if it had the document
  list.forEach((v, i) => { v.status = v.deleted ? 'D' : i === 0 || list[i - 1].deleted ? 'A' : 'M'; });

  const mxcliVer = await mxcliVersion(o.mxcli);
  const lang = await (async () => {
    const s = [...newest.units.values()].find((x) => x.type === 'Settings$ProjectSettings');
    const d = s ? await newest.doc(s) : null;
    return (d?.Settings || []).find((x) => x && typeof x === 'object' && x.DefaultLanguageCode)?.DefaultLanguageCode || null;
  })().catch(() => null);
  const history = {
    repo: o.repoName || path.basename(repo), doc: { qn: unit.qn, kind: unit.kind, type: unit.type, module: unit.module, path: unit.path, id: unit.id, deleted: unit.deletedIn ? true : undefined },
    versions: list, more: more || undefined, partial: (await git(repo, ['rev-parse', '--is-shallow-repository']).catch(() => 'false')).trim() === 'true' || undefined,
    mendix: newest.version, mxcli: mxcliVer, language: lang || undefined, generated: new Date().toISOString(),
  };
  log(`${unit.qn}: ${list.length} version(s)${more ? ` (the newest ${max})` : ''} in ${Date.now() - t0} ms`);

  const known = new Set(list.map((v) => v.rev));
  const current = sideOf(list.at(-1).rev);
  const answers = makeAnswers({
    sideOf: (rev) => (known.has(rev) ? sideOf(rev) : null), modelOf, current, mprPath, log,
    mxcli: mxcliVer ? o.mxcli : null, theme: o.theme, onTheme: (t) => { history.theme = t; },
    extra: (p) => (p === '/api/history' ? history : undefined),
  });
  return {
    repo, history, unit, answer: answers.answer,
    close() { reader.close(); for (const s of sides.values()) if (s.worktree) s.close(); answers.close(); },
  };
}

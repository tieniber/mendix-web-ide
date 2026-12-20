// What changed, read with git, for the IDE and MxReview: the files that differ between two versions
// of the project, and the versions of one document.
import fs from 'node:fs';
import path from 'node:path';
import { decodeUnit } from '../../bson.mjs';
import { sameContent } from '../changes.js';
import { kindOfType } from '../kinds.js';
import { git, BlobReader } from './git.mjs';

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
// the two sides that are not a commit (MxReview names them in its addresses as they are written here)
export const WORKTREE = 'worktree';
export const INDEX = 'index';

// What changed from a commit to the other side: [{ path, status A|M|D, oldBlob, blob }].
//   base   a commit (or the empty tree: everything is new)
//   head   a commit, INDEX (what is staged) or WORKTREE (the files on disk)
// To the working tree: staged and unstaged changes to tracked files, and untracked files; a file
// whose content is back to what the commit had is not a change.
export async function changedFiles(repo, base, head) {
  const raw = await git(repo, ['diff', '--raw', '-z', '--no-abbrev', '--no-renames', ...(head === INDEX ? ['--cached', base] : head === WORKTREE ? [base] : [base, head])]);
  const parts = raw.split('\0');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) (\w)/.exec(parts[i]);
    if (!m) continue;
    const zero = (x) => /^0+$/.test(x);
    out.push({ path: parts[i + 1], status: m[3] === 'T' ? 'M' : m[3], oldBlob: zero(m[1]) ? null : m[1], blob: zero(m[2]) ? null : m[2] });
  }
  if (head !== WORKTREE) return out;
  const untracked = await git(repo, ['ls-files', '-z', '-o', '--exclude-standard']);
  for (const p of untracked.split('\0')) if (p) out.push({ path: p, status: 'A', oldBlob: null, blob: null });
  // the blob ids git would store for the files on disk (its line-ending conversion included, so a
  // Windows checkout with core.autocrlf compares as git does), in one call
  const present = [], folders = new Set();
  for (const f of out) {
    if (f.status === 'D') continue;
    const st = fs.statSync(path.join(repo, f.path), { throwIfNoEntry: false });
    // another repository inside this one (a submodule, a worktree) is a folder to git: not a file to compare
    if (st?.isFile()) present.push(f); else if (st) folders.add(f);
  }
  // one file gone or unreadable since git listed it fails the whole call: halve it until that file is alone
  const hash = async (files) => {
    try { return (await git(repo, ['hash-object', '--stdin-paths'], { input: files.map((f) => f.path).join('\n') + '\n' })).trim().split('\n'); } catch {
      if (files.length < 2) return [null];
      const half = files.length >> 1;
      return [...await hash(files.slice(0, half)), ...await hash(files.slice(half))];
    }
  };
  const ids = present.length ? await hash(present) : [];
  present.forEach((f, i) => { f.blob = ids[i]; });
  const kept = [];
  for (const f of out) {
    if (folders.has(f)) continue;
    if (f.status === 'D') kept.push(f);
    else if (!f.blob) { if (f.oldBlob) kept.push({ ...f, status: 'D' }); } // gone since git listed it
    else if (f.blob !== f.oldBlob) kept.push(f);
  }
  return kept.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// changedFiles' answer sorted into model documents and other files: { docs, files }.
//   mpr              the .mpr's path: it and its write-ahead log are left out, for what changed in
//                    the index shows as the units
//   unitOf(id, f)    what the caller's model knows of a changed unit: { type, name, module … }, or
//                    nothing for one that is not in it (then the file itself says its type and name)
//   read(f)          that file's content: as it was, for a deleted one
//   skip(type)       the units that are not documents: folders, modules …
// Each document: { id, path, status, blob, oldBlob, kind, type, name, unit (unitOf's answer) }.
export async function sortChanges(changed, { mpr, unitOf, read, skip }) {
  const dir = path.posix.dirname(mpr), contents = (dir === '.' ? '' : dir + '/') + 'mprcontents/';
  const docs = [], files = [];
  for (const f of changed) {
    if (f.path === mpr || f.path === mpr + '-wal' || f.path === mpr + '-shm') continue;
    if (!f.path.startsWith(contents)) { files.push(f); continue; }
    const id = /\/([0-9a-f-]{36})\.mxunit$/.exec(f.path)?.[1];
    if (!id) continue; // the format's own bookkeeping
    const unit = unitOf(id, f) || null;
    let type = unit?.type, name = unit?.name ?? null;
    if (!type) { try { const d = decodeUnit(await read(f)); type = d.$Type; name = d.Name ?? null; } catch { type = '?'; } }
    if (!skip(type)) docs.push({ id, path: f.path, status: f.status, blob: f.blob, oldBlob: f.oldBlob, kind: kindOfType(type), type, name, unit });
  }
  return { docs, files };
}

// Every version of a document, oldest first. In MPR v2 a document is one file whose name is its
// unit id: a rename or a move to another module changes the file, so its history is the file's.
//   o: { head (a commit), worktree (an uncommitted change is the newest version), max, reader, progress }
// → { versions: [{ rev, sha, author, at, merge, subject, body, blob, name, status A|M|D, deleted,
//     resaved (the same content as the version before), worktree }], more (older ones left out) }
export async function unitHistory(repo, file, o) {
  const progress = o.progress || (() => {});
  const reader = o.reader || new BlobReader(repo);
  try {
    progress({ step: 'commits' });
    const out = await git(repo, ['log', `--max-count=${o.max + 1}`, '--format=%x1e%H%x1f%an%x1f%aI%x1f%P%x1f%s%x1f%b%x1f', '--raw', '--no-abbrev', '--no-renames', o.head, '--', file]);
    let list = out.split('\x1e').filter((r) => r.trim()).map((r) => {
      const [sha, author, at, parents, subject, body, raw] = r.split('\x1f');
      const m = /:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) (\w)/.exec(raw || '');
      return { rev: sha, sha, author, at, merge: parents.trim().split(' ').length > 1 || undefined, subject, body: (body || '').trim() || undefined, blob: m ? (/^0+$/.test(m[1]) ? null : m[1]) : undefined };
    });
    const blobAt = async (rev) => (await git(repo, ['rev-parse', '--verify', '-q', `${rev}:${file}`]).catch(() => '')).trim() || null;
    // a merge lists no diff: its version of the file, read from the commit
    for (const v of list) if (v.blob === undefined) v.blob = await blobAt(v.sha);
    const more = list.length > o.max;
    list = list.slice(0, o.max).reverse();
    if (o.worktree) {
      // the file on disk as git would store it (its line-ending conversion included), against the head commit's
      const onDisk = (await git(repo, ['hash-object', '--', file]).catch(() => '')).trim() || null;
      if (onDisk !== await blobAt(o.head)) list.push({ rev: WORKTREE, sha: null, author: null, at: new Date().toISOString(), subject: 'Uncommitted changes', blob: onDisk, worktree: true });
    }
    // each version's name (a rename shows) and whether it changed the content at all
    let prev = null;
    for (const [i, v] of list.entries()) {
      progress({ step: 'versions', done: i, total: list.length });
      v.status = !v.blob ? 'D' : i === 0 || list[i - 1].deleted ? 'A' : 'M';
      if (!v.blob) { v.deleted = true; prev = null; continue; }
      let doc = null;
      try { doc = decodeUnit(v.worktree ? fs.readFileSync(path.join(repo, file)) : await reader.read(v.blob)); v.name = doc.Name ?? null; } catch { /* unreadable */ }
      if (sameContent(prev, doc)) v.resaved = true;
      prev = doc;
    }
    return { versions: list, more };
  } finally { if (!o.reader) reader.close(); }
}

// One side of a review: a commit, or the working tree (what Studio Pro saved, committed or not).
// Everything that reads the app (the model, other files, the theme, mxcli's copy) goes through
// this interface, so a review can compare any commit with any commit, or with uncommitted work.
//
//   side.id        the name the review's URLs use: a commit id, or 'worktree'
//   side.list(ps)  Map<path, entry> of the files under the pathspecs (all files when none)
//   side.read(p)   a file's bytes, or null
//   side.readEntry(e)
//   side.blobId(p) the git blob id of a file (content-addressed: seen marks and equality)
//   side.export(ps, dir)  the files under the pathspecs, written into dir
import fs from 'node:fs';
import path from 'node:path';
import { git, BlobReader, exportPaths, writeLink } from './git.mjs';

export const WORKTREE = 'worktree';

export function commitSide(repo, sha, reader = new BlobReader(repo)) {
  return {
    id: sha, sha, repo, worktree: false,
    async list(pathspecs = []) {
      const out = await git(repo, ['ls-tree', '-r', '-z', sha, '--', ...pathspecs]);
      const m = new Map();
      for (const rec of out.split('\0')) {
        const t = rec.indexOf('\t');
        if (t < 0) continue;
        const [mode, type, oid] = rec.slice(0, t).split(' ');
        if (type === 'blob') m.set(rec.slice(t + 1), { oid, mode });
      }
      return m;
    },
    read: (p) => reader.read(`${sha}:${p}`),
    readEntry: (e) => reader.read(e.oid),
    async blobId(p) { return (await git(repo, ['rev-parse', '--verify', '-q', `${sha}:${p}`]).catch(() => '')).trim() || null; },
    export: (pathspecs, dir) => exportPaths(repo, sha, pathspecs, dir),
    close: () => reader.close(),
  };
}

// At most n at a time: reading a model asks for every unit file at once, and a large app has tens of
// thousands (on Windows, all of them open at once ran out of file handles: EMFILE).
export function limiter(n) {
  let running = 0;
  const waiting = [];
  const next = () => { if (running < n && waiting.length) { running++; waiting.shift()(); } };
  return (job) => new Promise((resolve, reject) => {
    waiting.push(() => job().then(resolve, reject).finally(() => { running--; next(); }));
    next();
  });
}

// The files on disk. Lists what git would: tracked files that still exist, and untracked files
// that are not ignored (a document Studio Pro just created is an untracked .mxunit).
export function worktreeSide(repo) {
  const limit = limiter(64);
  const abs = (p) => {
    const f = path.resolve(repo, p);
    if (f !== repo && !f.startsWith(repo + path.sep)) throw new Error(`${p} is outside the repository`);
    return f;
  };
  return {
    id: WORKTREE, sha: null, repo, worktree: true,
    async list(pathspecs = []) {
      const out = await git(repo, ['ls-files', '-z', '-c', '-o', '--exclude-standard', '--', ...pathspecs]);
      const m = new Map();
      for (const p of out.split('\0')) {
        if (!p || m.has(p)) continue; // a file in conflict is listed once per stage
        const file = abs(p);
        let st;
        try { st = fs.lstatSync(file); } catch { continue; } // tracked but deleted
        if (!st.isFile() && !st.isSymbolicLink()) continue;
        m.set(p, { file, mode: st.isSymbolicLink() ? '120000' : st.mode & 0o111 ? '100755' : '100644' });
      }
      return m;
    },
    async read(p) { try { return await limit(() => fs.promises.readFile(abs(p))); } catch { return null; } },
    readEntry: (e) => limit(() => fs.promises.readFile(e.file)),
    async blobId(p) { return (await git(repo, ['hash-object', '--', p]).catch(() => '')).trim() || null; },
    async export(pathspecs, dir) {
      const files = await this.list(pathspecs);
      for (const [rel, e] of files) {
        const f = path.join(dir, rel);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        if (e.mode === '120000') writeLink(fs.readlinkSync(e.file), f);
        else fs.copyFileSync(e.file, f);
      }
      return files.size;
    },
    close() {},
  };
}

// What changed from a commit to the other side: [{ path, status A|M|D, oldBlob, blob }].
// To the working tree: staged and unstaged changes to tracked files, and untracked files; a file
// whose content is back to what the commit had is not a change.
export async function changedFiles(repo, base, head) {
  const raw = await git(repo, ['diff', '--raw', '-z', '--no-abbrev', '--no-renames', base.sha, ...(head.worktree ? [] : [head.sha])]);
  const parts = raw.split('\0');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) (\w)/.exec(parts[i]);
    if (!m) continue;
    const zero = (x) => /^0+$/.test(x);
    out.push({ path: parts[i + 1], status: m[3] === 'T' ? 'M' : m[3], oldBlob: zero(m[1]) ? null : m[1], blob: zero(m[2]) ? null : m[2] });
  }
  if (!head.worktree) return out;
  const untracked = await git(repo, ['ls-files', '-z', '-o', '--exclude-standard']);
  for (const p of untracked.split('\0')) if (p) out.push({ path: p, status: 'A', oldBlob: null, blob: null });
  // the blob ids git would store for the files on disk (its line-ending conversion included, so a
  // Windows checkout with core.autocrlf compares as git does), in one call
  const present = [];
  for (const f of out) if (f.status !== 'D' && fs.existsSync(path.join(repo, f.path))) present.push(f);
  const ids = present.length ? (await git(repo, ['hash-object', '--stdin-paths'], { input: present.map((f) => f.path).join('\n') + '\n' })).trim().split('\n') : [];
  present.forEach((f, i) => { f.blob = ids[i]; });
  const kept = [];
  for (const f of out) {
    if (f.status === 'D') kept.push(f);
    else if (!f.blob) { if (f.oldBlob) kept.push({ ...f, status: 'D' }); } // gone since git listed it
    else if (f.blob !== f.oldBlob) kept.push(f);
  }
  return kept.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

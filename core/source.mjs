// One version of the app: a commit, or the working tree (what Studio Pro saved, committed or not).
// Everything that reads the app (the model, other files, the theme) goes through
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
import { git, BlobReader, exportPaths, objectName, writeLink } from './git.mjs';

// the two versions that are not a commit (MxReview names them in its addresses as they are written here)
export const WORKTREE = 'worktree';
export const INDEX = 'index';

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
    read: async (p) => reader.read(await objectName(repo, sha, p)),
    readEntry: (e) => reader.read(e.oid),
    async blobId(p) { return (await git(repo, ['rev-parse', '--verify', '-q', await objectName(repo, sha, p)]).catch(() => '')).trim() || null; },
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

// One file of `dir` at a version (a commit, INDEX or WORKTREE), or null: for a caller that reads one
// now and then, with no side to open and close.
export async function readFileAt(dir, version, p) {
  if (version === WORKTREE) { try { return await fs.promises.readFile(path.join(dir, p)); } catch { return null; } }
  return git(dir, ['cat-file', 'blob', await objectName(dir, version === INDEX ? '' : version, p)], { encoding: 'buffer' }).catch(() => null);
}

// A file that is not a model document, for a line diff: { text }, or { binary, size } for one that is
// not text or is too long to show. Line endings as git stores them: a Windows checkout's CRLF is not a
// change on every line.
const TEXT_LIMIT = 1e6;
export function asText(buf) {
  if (!buf) return { text: null };
  if (buf.length > TEXT_LIMIT || buf.subarray(0, 8000).includes(0)) return { binary: true, size: buf.length };
  return { text: buf.toString('utf8').replace(/\r\n/g, '\n') };
}

// Git for the IDE and MxReview. Plain `git` subprocesses, plus one long-lived `git cat-file --batch`
// to read thousands of blobs quickly.
//
// Every call takes the folder git runs in, and every path is relative to that folder, which need not
// be the top of the repository: an app may live in a folder of a larger one.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';

export function git(repo, args, { encoding = 'utf8', maxBuffer = 512 * 1024 * 1024, input } = {}) {
  return new Promise((resolve, reject) => {
    const p = execFile('git', args, { cwd: repo, encoding: encoding === 'buffer' ? 'buffer' : 'utf8', maxBuffer }, (err, stdout, stderr) => {
      if (err) { err.message = `git ${args.join(' ')}: ${String(stderr || err.message).trim()}`; reject(err); } else resolve(stdout);
    });
    if (input !== undefined) p.stdin.end(input);
  });
}

// The same for a caller that reads the outcome: { code, stdout, stderr }, never a rejection.
export function tryGit(dir, args, { timeout = 60000 } = {}) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd: dir, timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

// Where `dir` is in its repository: '' at the top, else 'folder/in/it/'.
const prefixes = new Map();
export async function prefixOf(dir) {
  if (!prefixes.has(dir)) {
    const r = await tryGit(dir, ['rev-parse', '--show-prefix']);
    if (r.code !== 0) return ''; // no repository (yet)
    prefixes.set(dir, r.stdout.replace(/\n$/, ''));
  }
  return prefixes.get(dir);
}

// What git calls a file of `dir` at a revision ('' for the index): paths in an object's name start
// at the top of the repository, wherever git runs.
export const objectName = async (dir, rev, p) => `${rev}:${await prefixOf(dir)}${p}`;

// The blob ids git would store for files on disk (its line-ending conversion included), in one call;
// it fails when one cannot be read. Git reads these paths from the top of the repository, so it runs there.
export async function hashFiles(dir, files) {
  const prefix = await prefixOf(dir), top = '../'.repeat(prefix.split('/').length - 1) || '.';
  return (await git(dir, ['-C', top, 'hash-object', '--stdin-paths'], { input: files.map((f) => prefix + f).join('\n') + '\n' })).trim().split('\n');
}

// Reads blobs by object id. Requests are queued and answered in order, as cat-file answers them.
export class BlobReader {
  constructor(repo) {
    this.proc = spawn('git', ['cat-file', '--batch'], { cwd: repo, stdio: ['pipe', 'pipe', 'inherit'] });
    this.buf = Buffer.alloc(0);
    this.queue = [];
    // git gone (not installed, not a repository): every read waiting is told, none hangs
    const gone = (e) => { this.failed ||= e || new Error('git cat-file ended'); for (const q of this.queue.splice(0)) q.reject(this.failed); };
    this.proc.on('error', gone);
    this.proc.on('close', () => gone());
    this.proc.stdin.on('error', gone);
    this.proc.stdout.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); this.pump(); });
  }
  pump() {
    while (this.queue.length) {
      const nl = this.buf.indexOf(10);
      if (nl < 0) return;
      const header = this.buf.subarray(0, nl).toString();
      const [, type, size] = header.split(' ');
      if (type === 'missing' || header.endsWith(' missing')) {
        this.buf = this.buf.subarray(nl + 1);
        this.queue.shift().resolve(null);
        continue;
      }
      const n = Number(size);
      if (this.buf.length < nl + 1 + n + 1) return;
      const body = Buffer.from(this.buf.subarray(nl + 1, nl + 1 + n));
      this.buf = this.buf.subarray(nl + 1 + n + 1);
      this.queue.shift().resolve(body);
    }
  }
  read(oid) {
    if (this.failed) return Promise.reject(this.failed);
    return new Promise((resolve, reject) => { this.queue.push({ resolve, reject }); this.proc.stdin.write(oid + '\n'); });
  }
  close() { this.proc.stdin.end(); }
}

// Writes the files under `paths` at `rev` into `dir`, as `git archive rev paths | tar -x` would.
// Not git archive itself: in the partial clone src/ci/fetch.sh makes, archive fetches every missing
// file of the whole tree whatever paths it is given (1,284 files of javasource/, bin/, vendorlib/…
// for a theme export in Sous), where this reads only the files asked for.
export async function exportPaths(repo, rev, paths, dir) {
  const out = await git(repo, ['ls-tree', '-r', '-z', rev, '--', ...paths]);
  const items = [];
  for (const rec of out.split('\0')) {
    const t = rec.indexOf('\t');
    if (t < 0) continue;
    const [mode, type, oid] = rec.slice(0, t).split(' ');
    if (type === 'blob') items.push({ mode, oid, rel: rec.slice(t + 1) });
  }
  const reader = new BlobReader(repo);
  try {
    await Promise.all(items.map(async ({ mode, oid, rel }) => {
      const buf = await reader.read(oid);
      if (!buf) throw new Error(`${rel} (${oid}) is not in the repository`);
      const f = path.join(dir, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (mode === '120000') writeLink(buf.toString(), f);
      else fs.writeFileSync(f, buf, { mode: mode === '100755' ? 0o755 : 0o644 });
    }));
  } finally { reader.close(); }
  return items.length;
}

// A symlink, or where the OS will not make one (Windows without developer mode), a file holding
// its target, as git itself does with core.symlinks=false.
export function writeLink(target, f) {
  try { fs.symlinkSync(target, f); } catch (e) {
    if (e.code !== 'EPERM' && e.code !== 'EACCES' && e.code !== 'ENOTSUP') throw e;
    fs.writeFileSync(f, target);
  }
}

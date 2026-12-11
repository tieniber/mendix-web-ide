// Git access for the generator: plain `git` subprocesses, plus one long-lived `git cat-file --batch`
// to read thousands of unit blobs quickly.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function git(repo, args, { encoding = 'utf8', maxBuffer = 512 * 1024 * 1024, input } = {}) {
  return new Promise((resolve, reject) => {
    const p = execFile('git', args, { cwd: repo, encoding: encoding === 'buffer' ? 'buffer' : 'utf8', maxBuffer }, (err, stdout, stderr) => {
      if (err) { err.message = `git ${args.join(' ')}: ${String(stderr || err.message).trim()}`; reject(err); } else resolve(stdout);
    });
    if (input !== undefined) p.stdin.end(input);
  });
}

// Reads blobs by object id. Requests are queued and answered in order, as cat-file answers them.
export class BlobReader {
  constructor(repo) {
    this.proc = spawn('git', ['cat-file', '--batch'], { cwd: repo, stdio: ['pipe', 'pipe', 'inherit'] });
    this.buf = Buffer.alloc(0);
    this.queue = [];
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
    return new Promise((resolve) => { this.queue.push({ resolve }); this.proc.stdin.write(oid + '\n'); });
  }
  close() { this.proc.stdin.end(); }
}

// `git ls-tree -r` of a path at a revision: Map<path, blob id>
export async function lsTree(repo, rev, path) {
  const out = await git(repo, ['ls-tree', '-r', '-z', rev, '--', path]);
  const m = new Map();
  for (const rec of out.split('\0')) {
    const t = rec.indexOf('\t');
    if (t < 0) continue;
    const [, type, oid] = rec.slice(0, t).split(' ');
    if (type === 'blob') m.set(rec.slice(t + 1), oid);
  }
  return m;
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

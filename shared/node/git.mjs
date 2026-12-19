// Git for the two servers (this folder is server code: nothing a browser loads). Plain `git`
// subprocesses, plus one long-lived `git cat-file --batch` to read thousands of blobs quickly.
import { execFile, spawn } from 'node:child_process';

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

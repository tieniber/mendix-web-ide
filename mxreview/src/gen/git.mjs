// Git access for the generator: the shared subprocess calls (shared/node/git.mjs), and files of a
// revision listed or written out.
import fs from 'node:fs';
import path from 'node:path';
import { git, BlobReader } from '../../../shared/node/git.mjs';

export { git, BlobReader };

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

// What a person picks from: the app's branches, tags and commits, and a quick look at what a
// comparison would hold before it is made. Read-only, except fetch(), which updates the
// remote-tracking branches (never the working copy or local branches).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from '../../core/git.mjs';
import { commitSide, worktreeSide, WORKTREE } from '../../core/source.mjs';
import { changedFiles } from '../../core/changes.mjs';
import { findMpr, mendixVersion } from '../../core/units.mjs';
import { resolveCommit } from './gen/review.mjs';

const SEP = '\x1f';

// The top folder of the git repository holding dir, or null.
export async function repoRoot(dir) {
  try { return path.resolve((await git(dir, ['rev-parse', '--show-toplevel'])).trim()); } catch { return null; }
}

// The branch a review usually goes into: origin's default branch, else a usual name that exists.
export async function defaultBase(repo) {
  const head = (await git(repo, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']).catch(() => '')).trim();
  if (head) return head;
  for (const n of ['main', 'master', 'develop', 'trunk']) for (const r of [`origin/${n}`, n]) {
    if ((await git(repo, ['rev-parse', '--verify', '-q', `${r}^{commit}`]).catch(() => '')).trim()) return r;
  }
  return null;
}

// The repository at a glance: where it is, the app in it, the current branch, uncommitted files.
export async function repoState(repo) {
  const wt = worktreeSide(repo);
  const branch = (await git(repo, ['symbolic-ref', '-q', '--short', 'HEAD']).catch(() => '')).trim() || null;
  const head = (await git(repo, ['rev-parse', '-q', '--verify', 'HEAD']).catch(() => '')).trim() || null;
  let mpr = null, version = null, error = null;
  try { mpr = await findMpr(wt); version = await mendixVersion(wt, mpr); } catch (e) { error = e.message; }
  const status = (await git(repo, ['status', '--porcelain', '-z', '--untracked-files=all']).catch(() => '')).split('\0').filter(Boolean);
  return { repo, name: path.basename(repo), branch, head, mpr, version, error, uncommitted: status.length, defaultBase: await defaultBase(repo) };
}

// Branches (local, then remote) and tags, newest first.
export async function listRefs(repo) {
  const out = await git(repo, ['for-each-ref', '--sort=-committerdate', `--format=%(refname)${SEP}%(objectname)${SEP}%(committerdate:iso-strict)${SEP}%(authorname)${SEP}%(subject)`, 'refs/heads', 'refs/remotes', 'refs/tags']);
  const refs = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [ref, sha, date, author, subject] = line.split(SEP);
    if (/^refs\/remotes\/[^/]+\/HEAD$/.test(ref)) continue;
    const type = ref.startsWith('refs/heads/') ? 'branch' : ref.startsWith('refs/remotes/') ? 'remote' : 'tag';
    refs.push({ name: ref.replace(/^refs\/(heads|remotes|tags)\//, ''), type, sha, date, author, subject });
  }
  return refs;
}

// The commits of a branch (or of any ref), newest first.
export async function listCommits(repo, ref, { max = 50, skip = 0 } = {}) {
  const out = await git(repo, ['log', `--max-count=${max}`, `--skip=${skip}`, `--format=%H${SEP}%cI${SEP}%an${SEP}%s${SEP}%D`, ref, '--']).catch(() => '');
  return out.split('\n').filter(Boolean).map((l) => { const [sha, date, author, subject, refs] = l.split(SEP); return { sha, date, author, subject, refs: refs || '' }; });
}

// What comparing base with head would hold, before the review is made: the merge base, how far
// apart they are, how many model and other files changed, the Mendix versions, and warnings.
// head is a ref, or WORKTREE for the files on disk.
export async function previewComparison(repo, base, head) {
  const warnings = [];
  const baseTip = await resolveCommit(repo, base);
  const worktree = head === WORKTREE;
  const headTip = worktree ? await resolveCommit(repo, 'HEAD') : await resolveCommit(repo, head);
  const mb = (await git(repo, ['merge-base', baseTip, headTip]).catch(() => '')).trim();
  if (!mb) warnings.push('These two have no history in common: the review compares them directly.');
  const from = mb || baseTip;
  const [behind, ahead] = (await git(repo, ['rev-list', '--left-right', '--count', `${baseTip}...${headTip}`]).catch(() => '0\t0')).trim().split(/\s+/).map(Number);
  const baseSide = commitSide(repo, from);
  const headSide = worktree ? worktreeSide(repo) : commitSide(repo, headTip);
  try {
    let mpr = null, vBase = null, vHead = null;
    try { mpr = await findMpr(headSide); } catch (e) { warnings.push(e.message); }
    if (mpr) {
      vHead = await mendixVersion(headSide, mpr).catch(() => null);
      vBase = await mendixVersion(baseSide, mpr).catch(() => null);
      if (vBase && vHead && vBase !== vHead) warnings.push(`The Mendix version changes, ${vBase} → ${vHead}: documents the upgrade converted are grouped apart.`);
      if (!vBase) warnings.push(`${mpr} is not in the older version: everything shows as added.`);
    }
    const contents = mpr ? (path.posix.dirname(mpr) === '.' ? '' : path.posix.dirname(mpr) + '/') + 'mprcontents/' : null;
    if (mpr && !(await headSide.list([contents.slice(0, -1)])).size) warnings.push('This app uses the single-file format (MPR v1), which MxReview does not read yet.');
    const changed = await changedFiles(repo, baseSide.id, headSide.id);
    const units = changed.filter((c) => contents && c.path.startsWith(contents) && c.path.endsWith('.mxunit')).length;
    const others = changed.filter((c) => !(contents && c.path.startsWith(contents)) && c.path !== mpr).length;
    if (!changed.length) warnings.push(worktree ? 'Nothing changed: there are no uncommitted changes to the app.' : 'Nothing changed between these two.');
    if (behind && mb) warnings.push(`${base} has ${behind} commit${behind === 1 ? '' : 's'} the other does not: ${behind === 1 ? 'it is' : 'they are'} not part of the review, as in a pull request.`);
    return { base: baseTip, head: worktree ? WORKTREE : headTip, mergeBase: mb || null, ahead, behind, units, others, mendix: { base: vBase, head: vHead }, warnings };
  } finally { baseSide.close(); headSide.close(); }
}

// git fetch, for every remote: the remote-tracking branches catch up.
export async function fetchRemotes(repo) {
  return (await git(repo, ['fetch', '--all', '--prune', '--quiet'])).trim();
}

// ---- apps on this machine: the ones opened before, and Mendix apps in the usual folders

const configDir = () => (process.platform === 'win32' ? path.join(process.env.APPDATA || os.homedir(), 'mxreview')
  : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'mxreview')
  : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'mxreview'));

export function recentRepos() {
  try { return JSON.parse(fs.readFileSync(path.join(configDir(), 'recent.json'), 'utf8')).filter((p) => fs.existsSync(p)); } catch { return []; }
}
export function rememberRepo(repo) {
  try {
    const list = [repo, ...recentRepos().filter((p) => p !== repo)].slice(0, 12);
    fs.mkdirSync(configDir(), { recursive: true });
    fs.writeFileSync(path.join(configDir(), 'recent.json'), JSON.stringify(list, null, 1));
  } catch { /* a read-only home: not remembered */ }
}

// Studio Pro puts apps in Documents/Mendix/<App>-<branch> by default.
export function suggestedRepos() {
  const roots = [path.join(os.homedir(), 'Documents', 'Mendix'), path.join(os.homedir(), 'Mendix')];
  const found = [];
  for (const r of roots) {
    let names = [];
    try { names = fs.readdirSync(r); } catch { continue; }
    for (const n of names) {
      const d = path.join(r, n);
      try { if (fs.existsSync(path.join(d, '.git')) && fs.readdirSync(d).some((f) => f.endsWith('.mpr'))) found.push(d); } catch { /* unreadable */ }
    }
  }
  return found;
}

// The mxreview command.
import './gen/quiet.mjs';
import pkg from '../package.json' with { type: 'json' };
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { checkTools } from './gen/check.mjs';
import { parseGenerateArgs, writeReviewFile, log } from './gen/generate.mjs';
import { repoRoot, defaultBase, fetchRemotes } from './pick.mjs';

// the one place the version is kept: package.json (bundled into the executable)
export const VERSION = pkg.version;

const HELP = `MxReview ${VERSION}: see what changed in a Mendix app between two versions.

  mxreview                        pick the two versions in your browser
  mxreview <base> [<head>]        review base...head (head: the current commit)
  mxreview <base> --uncommitted   review base...the files on disk, committed or not
  mxreview --uncommitted          what changed since the last commit
  mxreview pick                   pick the two versions in the terminal
  mxreview history <document>     every version of one document, on a timeline
  mxreview serve                  for Studio Pro: stay running, open reviews and histories on request

Like a pull request, a review shows what <head> changed since it split from <base>.
<base> and <head> are any branch, tag or commit id.

A document's history lists every commit that changed it, oldest to newest, with what each one
changed; uncommitted changes are its newest version. <document> is a qualified name
(Module.Document), a module's name for its domain model, or the path of its .mxunit file.

Options:
  -C, --repo <folder>  the app's folder (default: the current folder)
  --out <file.html>    write the review as one HTML file, to share or keep, instead of opening it
  --open               with --out: open the file when it is written
  --fetch              git fetch before comparing, so remote branches are up to date
  --no-open            do not open a browser: print the address
  --port <n>           the port of the local page (default: any free one)
  --mpr <file>         the .mpr, when the repository holds more than one app
  --mxcli <path>       an mxcli to show documents as MDL (default: mxcli on the PATH, if any)
  --no-mxcli           show documents as MxReview's own text, even with mxcli on the PATH
  --max-mb <n>         with --out: the file's size limit (default 50)
  --no-theme           page previews without the app's theme
  --show-resaved       list documents that were only re-saved or converted by an upgrade
  --at <ref>           history: up to this branch, tag or commit, without uncommitted changes
  --max <n>            history: at most the newest n versions (default 200)
  -v, --version        -h, --help

The local page is only reachable from this computer. MxReview reads the repository and changes
nothing in it, except when asked: Fetch updates the remote branches, and Flag this adds a note to docs/flags/.`;

const VALUE_FLAGS = new Set(['--repo', '--base', '--head', '--out', '--mpr', '--title', '--base-ref', '--head-ref', '--repo-name', '--mxcli', '--json', '--max-mb', '--merge-base']);

// A program on the PATH (with Windows' extensions), or undefined.
export function onPath(name, env = process.env) {
  const exts = process.platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean) : [''];
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const f = path.join(dir, name + ext);
      try { if (fs.statSync(f).isFile()) { if (process.platform !== 'win32') fs.accessSync(f, fs.constants.X_OK); return f; } } catch { /* not here */ }
    }
  }
  return undefined;
}

export async function main(argv) {
  const words = [], rest = [];
  const o = { open: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { console.log(HELP); return; }
    if (a === '-v' || a === '--version') { console.log(VERSION); return; }
    if (a === '-C') rest.push('--repo', argv[++i] ?? '');
    else if (a === '--fetch') o.fetch = true;
    else if (a === '--open') o.openFile = true;
    else if (a === '--no-open') o.open = false;
    else if (a === '--port') o.port = Number(argv[++i]);
    else if (a === '--no-mxcli') o.noMxcli = true;
    else if (a === '--at') o.at = argv[++i];
    else if (a === '--max') o.max = Number(argv[++i]);
    else if (VALUE_FLAGS.has(a)) rest.push(a, argv[++i] ?? '');
    else if (a.startsWith('-')) rest.push(a);
    else words.push(a);
  }
  const g = parseGenerateArgs(rest);
  if (o.noMxcli) g.mxcli = undefined;
  else if (!g.mxcli) { g.mxcli = onPath('mxcli'); if (g.mxcli) log(`using ${g.mxcli} for MDL text`); }
  if (!rest.includes('--out')) g.out = null;
  const sub = ['pick', 'history', 'serve'].includes(words[0]) ? words.shift() : null;
  if (sub === 'history') return showHistory(words.join(' '), g, o);
  if (sub === 'serve') return serve(g, o);
  if (words.length > 2) throw new Error(`too many names: ${words.join(' ')} (mxreview <base> [<head>])`);
  if (words.length) { g.base ??= words[0]; if (words[1]) g.head ??= words[1]; }

  checkTools();
  const where = path.resolve(g.repo || '.');
  const repo = await repoRoot(where);
  const wantsReview = g.base || g.head || g.worktree;
  if (!repo && (wantsReview || sub || g.out)) throw new Error(`${where} is not in a git repository: run mxreview in the app's folder, or pass -C <folder>`);
  if (repo && o.fetch) { log('fetching…'); await fetchRemotes(repo).catch((e) => log(`fetch failed: ${e.message}`)); }

  if (sub === 'pick') {
    const { terminalPick } = await import('./tui.mjs');
    const pick = await terminalPick(repo);
    if (!pick) return;
    Object.assign(g, pick);
  } else if (wantsReview || g.out) {
    if (!g.worktree) g.head ??= 'HEAD';
    g.base ??= g.worktree ? 'HEAD' : await defaultBase(repo);
    if (!g.base) throw new Error('name the version to compare with: mxreview <base> [<head>]');
  }
  const reviewOptions = { mpr: g.mpr, mxcli: g.mxcli, theme: g.theme, showResaved: g.showResaved, maxMb: g.maxMb, title: g.title };

  if (g.out) {
    await writeReviewFile({ ...g, repo });
    if (o.openFile) openBrowser(path.resolve(g.out));
    return;
  }

  // served on this machine: the picker, or straight to a review
  const { startServer } = await import('./server.mjs');
  const srv = await startServer({ repo, reviewOptions, port: o.port, log, exitWhenClosed: true, onClose: () => process.exit(0) });
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => srv.close()); // temp folders go too
  let url = srv.url;
  if (g.base) {
    log(`reading ${g.base} and ${g.worktree ? 'the uncommitted changes' : g.head}…`);
    url = await srv.open({ base: g.base, ...(g.worktree ? { worktree: true } : { head: g.head }), baseRef: g.base, headRef: g.worktree ? undefined : g.head });
  }
  console.log(`\nMxReview is open at\n\n  ${url}\n\nIt stops when you close the page (or press Ctrl+C).`);
  if (o.open) openBrowser(url);
}

// mxreview history <document>: served on this machine, like a review.
async function showHistory(doc, g, o) {
  checkTools();
  const where = path.resolve(g.repo || '.');
  const repo = await repoRoot(where);
  if (!repo) throw new Error(`${where} is not in a git repository: run mxreview in the app's folder, or pass -C <folder>`);
  if (!doc) throw new Error('name the document: mxreview history <Module.Document>');
  if (g.out) throw new Error('a history opens in the browser: --out is for reviews');
  if (o.fetch) { log('fetching…'); await fetchRemotes(repo).catch((e) => log(`fetch failed: ${e.message}`)); }
  const { startServer } = await import('./server.mjs');
  const srv = await startServer({ repo, reviewOptions: { mpr: g.mpr, mxcli: g.mxcli, theme: g.theme }, port: o.port, log, exitWhenClosed: true, onClose: () => process.exit(0) });
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => srv.close());
  log(`reading the history of ${doc}…`);
  const url = await srv.openHistory({ doc, head: o.at, max: o.max || undefined }).catch((e) => { srv.close(); throw e; });
  console.log(`\nThe history of ${doc} is open at\n\n  ${url}\n\nIt stops when you close the page (or press Ctrl+C).`);
  if (o.open) openBrowser(url);
}

// mxreview serve: the local server for a program that drives it (the Studio Pro extension). It prints
// one line of JSON with its address, then opens reviews and histories when asked:
//   POST <url>open/history  { doc, at?, max?, background? } → { url } or { error } (background: the
//                           address at once, its page showing the progress and any error)
//   POST <url>open/review   { base?, head? }  (no head: the uncommitted changes) → { url } or { error }
// It runs until its input closes (the program that started it ended) or it is stopped.
async function serve(g, o) {
  checkTools();
  const where = path.resolve(g.repo || '.');
  const repo = await repoRoot(where);
  if (!repo) throw new Error(`${where} is not in a git repository: pass -C <the app's folder>`);
  const { startServer } = await import('./server.mjs');
  const srv = await startServer({ repo, reviewOptions: { mpr: g.mpr, mxcli: g.mxcli, theme: g.theme, showResaved: g.showResaved, maxMb: g.maxMb }, port: o.port, log, onClose: () => process.exit(0) });
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => srv.close());
  process.stdin.on('end', () => srv.close());
  process.stdin.on('error', () => srv.close());
  process.stdin.resume();
  console.log(JSON.stringify({ mxreview: VERSION, url: srv.url, repo }));
}

// The default browser, on each OS.
export function openBrowser(target) {
  const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', target]]
    : process.platform === 'darwin' ? ['open', [target]] : ['xdg-open', [target]];
  try {
    const p = spawn(cmd, args, { stdio: 'ignore', detached: true });
    p.on('error', () => log(`could not open a browser: open ${target} yourself`));
    p.unref();
  } catch { log(`could not open a browser: open ${target} yourself`); }
}


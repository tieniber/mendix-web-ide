// The mxreview command on a developer's machine: uncommitted changes, the local server and its
// picker answers, and the command line.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import '../src/gen/quiet.mjs';
import { startServer } from '../src/server.mjs';
import { openReview } from '../src/gen/review.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-local-'));
const bin = path.join(here, '..', 'bin', 'mxreview.mjs');
const clone = (name) => {
  const repo = path.join(tmp, name);
  execFileSync('git', ['clone', '-q', path.join(here, 'fixtures', 'testapp.bundle'), repo]);
  for (const b of ['feature', 'upgrade']) execFileSync('git', ['-C', repo, 'branch', '-q', b, `origin/${b}`]);
  return repo;
};
const repo = clone('app');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const EXPECTED = [
  'A microflow MyFirstModule.ACT_LoopCopy',
  'D microflow MyFirstModule.ZzMxcliProbe_Trivial',
  'M domainmodel MyFirstModule',
  'M microflow MyFirstModule.MyFirstLogic',
  'M page MyFirstModule.Home_Web',
];

test('uncommitted changes: staged, unstaged, untracked and deleted files all count', async () => {
  // the feature branch's files on disk over main, nothing committed: its new files are untracked,
  // its deleted file is missing, its changes are unstaged
  const wt = clone('wt');
  execFileSync('git', ['-C', wt, 'checkout', '-q', '--detach', 'feature']);
  execFileSync('git', ['-C', wt, 'reset', '-q', '--soft', 'main']);
  execFileSync('git', ['-C', wt, 'reset', '-q']);
  fs.writeFileSync(path.join(wt, 'staged.txt'), 'staged\n');
  execFileSync('git', ['-C', wt, 'add', 'staged.txt']);
  const r = await openReview({ repo: wt, base: 'main', worktree: true, theme: false });
  try {
    assert.deepEqual(r.docs.map((d) => `${d.status} ${d.kind} ${d.qn}`).sort(), EXPECTED);
    assert.deepEqual(r.files.map((f) => `${f.status} ${f.path}`).sort(), ['A javasource/myfirstmodule/actions/Hello.java', 'A staged.txt', 'M README.md']);
    assert.deepEqual(r.review.resaved.map((d) => d.qn), ['MyFirstModule.RetrieveExamples']);
    assert.equal(r.review.hash, 'worktree');
    // a document's blob id is the git id of its bytes on disk (seen marks follow content)
    const added = r.docs.find((d) => d.status === 'A');
    assert.equal(added.blob, execFileSync('git', ['-C', wt, 'hash-object', added.path]).toString().trim());
    const dm = r.docs.find((d) => d.kind === 'domainmodel');
    const doc = (await r.answer(`/api/unitat?path=${encodeURIComponent(dm.path)}&side=worktree`)).doc;
    assert.ok(doc.Entities.find((e) => e.Name === 'Car').Attributes.some((a) => a.Name === 'ModelName'));
  } finally { r.close(); }
  // the same files committed give the same review
  const c = await openReview({ repo, base: 'main', head: 'feature', theme: false });
  try { assert.deepEqual(c.docs.map((d) => `${d.status} ${d.kind} ${d.qn}`).sort(), EXPECTED); } finally { c.close(); }
});

test('a file changed and changed back is not a change', async () => {
  const wt = clone('back');
  const f = path.join(wt, 'README.md');
  const was = fs.readFileSync(f);
  fs.writeFileSync(f, 'changed');
  fs.writeFileSync(f, was);
  const r = await openReview({ repo: wt, worktree: true, theme: false });
  try { assert.deepEqual([...r.docs, ...r.files], []); } finally { r.close(); }
});

test('a Windows checkout (core.autocrlf): CRLF on disk is not a change, and a real edit diffs by line', async () => {
  const wt = clone('crlf');
  execFileSync('git', ['-C', wt, 'config', 'core.autocrlf', 'true']);
  fs.rmSync(path.join(wt, 'README.md'));
  execFileSync('git', ['-C', wt, 'checkout', '-q', 'README.md']);
  assert.match(fs.readFileSync(path.join(wt, 'README.md'), 'utf8'), /\r\n/);
  let r = await openReview({ repo: wt, worktree: true, theme: false });
  try { assert.deepEqual(r.files, []); } finally { r.close(); }
  fs.appendFileSync(path.join(wt, 'README.md'), 'More.\r\n');
  r = await openReview({ repo: wt, worktree: true, theme: false });
  try {
    assert.deepEqual(r.files.map((f) => `${f.status} ${f.path}`), ['M README.md']);
    const [a, b] = await Promise.all([r.base.id, 'worktree'].map(async (side) => (await r.answer(`/api/fileat?path=README.md&side=${side}`)).text));
    assert.equal(b, a + 'More.\n');
  } finally { r.close(); }
});

test('the local server: picker answers, a review served on demand, and nothing for other sites', async () => {
  const srv = await startServer({ repo, reviewOptions: { theme: false } });
  try {
    const call = async (p, init) => { const r = await fetch(srv.url + p, init); return { status: r.status, body: await r.json() }; };
    const st = (await call('pick/state')).body;
    assert.equal(st.mpr, 'TestApp.mpr');
    assert.equal(st.version, '11.14.0');
    assert.equal(st.defaultBase, 'origin/main');
    const refs = (await call('pick/refs')).body.map((r) => `${r.type} ${r.name}`);
    for (const x of ['branch main', 'branch feature', 'remote origin/feature']) assert.ok(refs.includes(x), x);
    assert.ok(!refs.includes('remote origin/HEAD'));

    const pv = (await call('pick/preview?base=main&head=feature')).body;
    assert.equal(pv.ahead, 1);
    assert.equal(pv.units, 6); // 5 documents and 1 re-saved: the preview counts files, before comparing contents
    assert.deepEqual(pv.warnings, []);
    const up = (await call('pick/preview?base=main&head=upgrade')).body;
    assert.match(up.warnings.join(' '), /11\.14\.0 → 11\.99\.0/);
    assert.match((await call('pick/preview?base=main&head=nope')).body.error, /not a branch, tag or commit/);

    const { body: { url } } = await call('pick/compare', { method: 'POST', body: JSON.stringify({ base: 'main', head: 'feature' }), headers: { 'Content-Type': 'application/json' } });
    const page = await (await fetch(srv.url + url)).text();
    assert.match(page, /id="mxr-server"/);
    const rev = (await call(url + 'api/review')).body;
    assert.deepEqual(rev.docs.map((d) => `${d.status} ${d.kind} ${d.qn}`).sort(), EXPECTED);
    const home = rev.docs.find((d) => d.kind === 'page');
    const served = (await call(`${url}api/unitat?path=${encodeURIComponent(home.path)}&side=${rev.hash}`)).body;
    assert.equal(served.doc.Name, 'Home_Web');
    assert.equal((await fetch(`${srv.url}${url}api/unit?kind=layout&qn=Atlas_Core.Nope&rev=${rev.hash}`).then((r) => r.json())).$error, 'Atlas_Core.Nope is not in the model');
    const saved = await fetch(srv.url + url + 'save');
    assert.match(saved.headers.get('content-disposition'), /attachment; filename="mxreview-app-[0-9a-f]{7}\.html"/);
    assert.match(await saved.text(), /id="mxr-data" data-encoding="gzip\+base64"/);

    // other sites: no token, another host name, a cross-origin POST
    assert.equal((await fetch(srv.url.replace(/\/t\/.*/, '/t/x/pick/state'))).status, 403);
    const viaName = await new Promise((resolve) => http.get(srv.url + 'pick/state', { headers: { Host: 'attacker.example' } }, (r) => resolve(r.statusCode)));
    assert.equal(viaName, 421);
    assert.equal((await fetch(srv.url + 'pick/fetch', { method: 'POST', headers: { Origin: 'http://attacker.example' } })).status, 403);
  } finally { srv.close(); }
});

const cli = (args, cwd = repo) => spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8' });

test('the command line: positional versions, --out, and clear errors', () => {
  const out = path.join(tmp, 'cli.html'), json = path.join(tmp, 'cli.json');
  const r = cli(['main', 'feature', '--out', out, '--json', json, '--no-theme']);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /ExperimentalWarning/);
  assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')).documents.map((d) => `${d.status} ${d.kind} ${d.qn}`).sort(), EXPECTED);
  // head defaults to the current commit
  execFileSync('git', ['-C', repo, 'checkout', '-q', 'feature']);
  const r2 = cli(['main', '--out', out, '--json', json, '--no-theme']);
  execFileSync('git', ['-C', repo, 'checkout', '-q', 'main']);
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(JSON.parse(fs.readFileSync(json, 'utf8')).documents.length, 5);
  assert.match(cli(['main', 'nope', '--out', out]).stderr, /nope is not a branch, tag or commit/);
  assert.match(cli(['main', '--out', out], tmp).stderr, /is not in a git repository/);
  assert.match(cli(['--help']).stdout, /mxreview <base> \[<head>\]/);
  assert.match(cli(['pick']).stderr, /mxreview pick needs a terminal/);
});

test('mxcli is found on the PATH', async () => {
  const { onPath } = await import('../src/cli.mjs');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mxr-path-'));
  const name = process.platform === 'win32' ? 'mxcli.EXE' : 'mxcli';
  fs.writeFileSync(path.join(dir, name), '#!/bin/sh\n', { mode: 0o755 });
  try {
    assert.equal(onPath('mxcli', { PATH: ['/nonexistent', dir].join(path.delimiter), PATHEXT: '.EXE' }), path.join(dir, name));
    assert.equal(onPath('mxcli', { PATH: '/nonexistent' }), undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the commits between the two versions are listed, newest first', async () => {
  const { commitLog } = await import('../src/gen/review.mjs');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mxr-log-'));
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Ann', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'Ann', GIT_COMMITTER_EMAIL: 'a@example.com' } }).trim();
  try {
    g('init', '-q');
    g('commit', '-q', '--allow-empty', '-m', 'base');
    const base = g('rev-parse', 'HEAD');
    g('commit', '-q', '--allow-empty', '-m', 'first', '-m', 'why: a reason\nsecond line');
    g('commit', '-q', '--allow-empty', '-m', 'second');
    const k = await commitLog(dir, base, 'HEAD');
    assert.deepEqual(k.list.map((c) => c.subject), ['second', 'first']);
    assert.equal(k.list[1].body, 'why: a reason\nsecond line');
    assert.equal(k.list[0].author, 'Ann');
    assert.ok(!('email' in k.list[0]), 'no e-mail addresses in the review');
    assert.equal(k.partial, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the working tree reads at most 64 files at once (a large app ran out of file handles on Windows)', async () => {
  const { worktreeSide } = await import('../src/gen/source.mjs');
  const repo = clone('many');
  const side = worktreeSide(repo);
  const files = [...(await side.list(['mprcontents'])).values()];
  const real = fs.promises.readFile;
  let open = 0, most = 0;
  fs.promises.readFile = async (...a) => { open++; most = Math.max(most, open); try { await new Promise((r) => setTimeout(r, 1)); return await real(...a); } finally { open--; } };
  try {
    // a model of thousands of units asks for every one at once
    const all = await Promise.all(Array.from({ length: 200 }, (_, i) => (i % 2 ? side.readEntry(files[i % files.length]) : side.read('TestApp.mpr'))));
    assert.ok(all.every((b) => b?.length > 0));
  } finally { fs.promises.readFile = real; }
  assert.ok(most > 1 && most <= 64, `at most 64 at once: ${most}`);
});

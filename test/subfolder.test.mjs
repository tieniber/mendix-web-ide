// An app in a folder of a larger repository: every path the IDE answers with is the project's own,
// and what is outside the project's folder is not its business.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeProject, encodeUnit } from './fixture.mjs';
import { decodeUnit } from '../core/bson.mjs';

const fx = makeProject();
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'mxide-repo-'));
const app = path.join(repo, 'apps', 'shop');
fs.mkdirSync(path.dirname(app));
fs.cpSync(fx.root, app, { recursive: true });
fx.cleanup();
const rel = path.relative(fx.root, fx.files.ACT_Save).split(path.sep).join('/');
const flow = path.join(app, rel);
fs.writeFileSync(path.join(app, 'README.md'), 'one\n');
fs.writeFileSync(path.join(repo, 'outside.txt'), 'one\n');

process.env.MXIDE_PROJECT = path.join(app, 'Shop.mpr');
process.env.MXIDE_MENDIX = 'off';
const git = (...a) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: when } });
let when = new Date(Date.now() - 2 * 864e5).toISOString();
git('init', '-q');
git('add', '-A');
git('commit', '-q', '-m', 'The shop');
when = new Date().toISOString();

const { start } = await import('../server.mjs');
const server = await start({ port: 0, autoCapture: false });
test.after(() => { server.close(); fs.rmSync(repo, { recursive: true, force: true }); });
const get = async (p) => { const r = await fetch(`http://127.0.0.1:${server.address().port}${p}`); return { status: r.status, body: await r.json() }; };
const at = (side, p = rel) => get(`/api/unitat?side=${side}&path=${encodeURIComponent(p)}`);

const rename = (name) => fs.writeFileSync(flow, encodeUnit({ ...decodeUnit(fs.readFileSync(flow)), Documentation: name }));

test('uncommitted changes are changes, not deleted files', async () => {
  rename('Not committed.');
  fs.writeFileSync(path.join(app, 'README.md'), 'two\n');
  fs.writeFileSync(path.join(app, 'new.txt'), 'new\n');
  fs.writeFileSync(path.join(repo, 'outside.txt'), 'two\n');
  const { body } = await get('/api/m/pending');
  assert.deepEqual(body.docs.map((d) => [d.qn, d.status, d.path]), [['Shop.ACT_Save', 'M', rel]]);
  assert.deepEqual(body.files.map((f) => [f.path, f.status]), [['README.md', 'M'], ['new.txt', 'A']]);
  assert.equal((await at('HEAD')).status, 400, 'a side is a commit, INDEX or WORKTREE');
  assert.equal((await at(body.parent)).body.doc.Documentation, 'Saves the order.');
  assert.equal((await at('WORKTREE')).body.doc.Documentation, 'Not committed.');
  assert.equal((await get(`/api/fileat?side=${body.parent}&path=README.md`)).body.text, 'one\n');
});

test('a day, a staged version, a commit and a history', async () => {
  git('add', '-A');
  assert.equal((await at('INDEX')).body.doc.Documentation, 'Not committed.');
  const before = (await get('/api/history?kind=microflow&qn=Shop.ACT_Save')).body.versions;
  assert.deepEqual(before.map((v) => v.rev === 'WORKTREE'), [false, true]);
  git('commit', '-q', '-m', 'Say what it does');
  const after = (await get('/api/history?kind=microflow&qn=Shop.ACT_Save')).body.versions;
  assert.deepEqual(after.map((v) => [v.subject, !!v.worktree]), [['The shop', false], ['Say what it does', false]], 'committed: nothing uncommitted is left');
  const commits = (await get('/api/m/commits')).body;
  assert.equal(commits[0].units, 1);
  const c = (await get(`/api/m/commit?hash=${commits[0].hash}`)).body;
  assert.deepEqual([...c.docs, ...c.files].map((d) => d.path), [rel, 'README.md', 'new.txt']);
  const day = (await get(`/api/daydiff?from=${new Date(Date.now() - 864e5).toISOString()}&mode=worktree`)).body;
  assert.equal(day.docs.find((d) => d.path === rel).commits.length, 1, 'each document names the day\'s commits that changed it');
  assert.equal((await get('/api/unit?kind=microflow&qn=Shop.ACT_Save&rev=HEAD~1')).body.doc.Documentation, 'Saves the order.');
});

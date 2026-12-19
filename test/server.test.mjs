// The server over the fixture project, on a free port: routes, the cross-site check, pairing, history.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeProject, encodeUnit } from './fixture.mjs';

const fx = makeProject();
process.env.MXIDE_PROJECT = fx.mpr;
process.env.MXIDE_MENDIX = 'off';
const log = path.join(fx.root, 'runtime.log');
process.env.MXIDE_RUNTIME_LOG = log;
const git = (...a) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: fx.root, encoding: 'utf8' });
git('init', '-q');
git('add', '-A');
git('commit', '-q', '-m', 'The shop');

const { start } = await import('../server.mjs');
const server = await start({ port: 0, autoCapture: false });
const port = server.address().port;
test.after(() => { server.close(); fx.cleanup(); });

// one request: { status, body } with the body parsed when it is JSON
function call(path, { method = 'GET', body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path, method, headers: { ...(data && !headers['content-type'] ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, body: json ?? text, headers: res.headers }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('the model: the tree, a unit, search without passwords', async () => {
  const tree = await call('/api/tree');
  assert.equal(tree.status, 200);
  assert.ok(JSON.stringify(tree.body).includes('"qualifiedName":"Shop.ACT_Save"'));
  const unit = await call('/api/unit?kind=microflow&qn=Shop.ACT_Save');
  assert.equal(unit.body.doc.Name, 'ACT_Save');
  assert.equal((await call('/api/unit?kind=microflow&qn=Shop.Nope')).status, 404);
  assert.doesNotMatch(JSON.stringify((await call('/api/unit?kind=projectsecurity&qn=ProjectSecurity')).body), /demosecret|adminsecret/);
  assert.deepEqual((await call('/api/search?q=demosecret')).body, []);
  assert.equal((await call('/api/describe?kind=microflow&qn=Shop.ACT_Save')).body.source, 'ide');
});

test('the pages: served from public/, and nothing above it', async () => {
  const home = await call('/');
  assert.equal(home.status, 200);
  assert.match(home.headers['content-type'], /text\/html/);
  assert.equal((await call('/../server.mjs')).status, 404);
  assert.match((await call('/shared/steps.js')).body, /export function buildSteps/);
  assert.equal((await call('/shared/../server.mjs')).status, 404);
  assert.equal((await call('/shared/%2e%2e/flags.mjs')).status, 404);
  assert.equal((await call('/%2e%2e/package.json')).status, 404);
});

test('flags: made, changed, listed and deleted over the API', async () => {
  const made = await call('/api/flags', { method: 'POST', body: { kind: 'change', note: 'Rename it', anchor: { doc: { type: 'microflow', qn: 'Shop.ACT_Save' } } } });
  assert.equal(made.status, 200);
  const id = made.body.id;
  assert.match(made.body.snapshot, /microflow ACT_Save/);
  assert.equal((await call(`/api/flags/${id}`, { method: 'POST', body: { reply: 'and the caption' } })).body.thread.length, 1);
  assert.equal((await call(`/api/flags/${id}`, { method: 'POST', body: { status: 'nonsense' } })).status, 400);
  assert.ok((await call('/api/flags')).body.some((f) => f.id === id && f.commit === null));
  assert.equal((await call('/api/flags', { method: 'POST', body: { kind: 'change', note: '', anchor: { doc: { type: 'page', qn: 'Shop.Order_Edit' } } } })).status, 400);
  assert.equal((await call(`/api/flags/${id}`, { method: 'POST', body: { delete: true } })).body.deleted, id);
  assert.ok(!(await call('/api/flags')).body.some((f) => f.id === id));
});

test('another site cannot drive the IDE through the browser', async () => {
  const flag = { kind: 'change', note: 'planted', anchor: { doc: { type: 'page', qn: 'Shop.Order_Edit' } } };
  assert.equal((await call('/api/flags', { method: 'POST', body: flag, headers: { origin: 'http://evil.example' } })).status, 403);
  assert.equal((await call('/api/flags', { method: 'POST', body: flag, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call('/api/flags', { method: 'POST', body: JSON.stringify(flag), headers: { 'content-type': 'text/plain' } })).status, 403);
  assert.equal((await call('/api/tree', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call('/api/flags', { method: 'DELETE' })).status, 403);
  assert.deepEqual((await call('/api/flags')).body, []);
});

test('a device that is not this machine must pair, and guessing locks pairing', async () => {
  const far = { 'x-forwarded-for': '203.0.113.9' }; // what a tunnel adds
  const tree = await call('/api/tree', { headers: far });
  assert.equal(tree.status, 401);
  assert.equal(tree.body.pair, true);
  assert.equal((await call('/', { headers: far })).status, 302);
  assert.equal((await call('/m/', { headers: far })).status, 200, 'the pairing page itself is open');
  // ...and so is every file its code imports, or the pairing form never draws
  for (const p of ['/m/m.js', '/shared/visual.js', '/shared/preview.js', '/shared/diagrams.js', '/shared/steps.js', '/shared/canon.js', '/shared/pagetree.js', '/shared/widgets.js']) {
    const r = await call(p, { headers: far });
    assert.equal(r.status, 200, p);
    assert.match(r.headers['content-type'], /javascript/, p);
  }
  assert.equal((await call('/api/info', { headers: far })).status, 401);
  assert.equal((await call('/appasset/theme.compiled.css', { headers: far })).status, 302, 'the project\'s own files stay closed');
  assert.equal((await call('/api/m/code', { method: 'POST', body: {}, headers: far })).status, 401, 'no codes for a stranger');
  const { code } = (await call('/api/m/code', { method: 'POST', body: {} })).body;
  assert.match(code, /^\d{6}$/);
  const wrong = code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await call('/api/m/pair', { method: 'POST', body: { code: wrong }, headers: far })).status, 403);
  assert.equal((await call('/api/m/pair', { method: 'POST', body: { code }, headers: far })).status, 429, 'five wrong codes lock it, also for the right one');
});

test('history: the commits that changed the model, and what one changed', async () => {
  const commits = (await call('/api/m/commits')).body;
  assert.equal(commits.length, 1);
  assert.equal(commits[0].subject, 'The shop');
  const diff = (await call(`/api/m/commit?hash=${git('rev-parse', 'HEAD').trim()}`)).body;
  assert.ok(diff.docs.some((d) => d.qn === 'Shop.ACT_Save' && d.status === 'A'));
  assert.equal(diff.parent, null);
  assert.equal((await call('/api/fileat?side=WORKTREE&path=.git/config')).status, 400);
  assert.equal((await call('/api/fileat?side=WORKTREE&path=../outside')).status, 400);
});

test('the app log: read as it grows, a trace cut in two counted once', async () => {
  assert.deepEqual((await call('/api/runtime-errors')).body, { log: null, errors: [] });
  const lines = [
    '2026-12-01 10:00:00.000 INFO - Core: Mendix Runtime 11.6.0 (build 1234) is starting',
    "2026-12-01 10:00:05.123 ERROR - Connector: Exception while retrieving data for 'Shop.Order_Edit.grid1' on document 'Shop.Order_Edit'",
    'com.mendix.modules.microflowengine.MicroflowException: The order has no customer',
    "\tat Shop.ACT_Save (CallMicroflow : 'Check the order')",
    "\tat Shop.SUB_Check (End : 'end')",
    '2026-12-01 10:00:06.000 INFO - Core: something else',
  ];
  // the log so far ends in the middle of the trace, and in the middle of a line
  fs.writeFileSync(log, lines.slice(0, 4).join('\n') + '\n\tat Shop.SUB_Ch');
  let r = (await call('/api/runtime-errors')).body;
  assert.equal(r.errors.length, 1);
  assert.deepEqual(r.errors[0].frames.map((f) => f.qn), ['Shop.ACT_Save'], 'the trace as far as whole lines go');
  fs.appendFileSync(log, "eck (End : 'end')\n" + lines[5] + '\n');
  r = (await call('/api/runtime-errors')).body;
  assert.equal(r.errors.length, 1, 'one error, not the half and the whole');
  assert.equal(r.errors[0].count, 1);
  assert.deepEqual(r.errors[0].frames.map((f) => f.qn), ['Shop.ACT_Save', 'Shop.SUB_Check']);
  assert.equal(r.errors[0].message, 'The order has no customer');
  assert.deepEqual(r.errors[0].page, { qn: 'Shop.Order_Edit', widget: 'grid1' });
  assert.equal(r.runs, 1);
  assert.equal(r.errors[0].current, true);
  // the same error again after a restart, then the log starts over
  fs.appendFileSync(log, [lines[0], ...lines.slice(1, 6)].join('\n') + '\n');
  r = (await call('/api/runtime-errors')).body;
  assert.equal(r.errors[0].count, 2);
  assert.equal(r.runs, 2);
  fs.writeFileSync(log, lines[0] + '\n');
  r = (await call('/api/runtime-errors')).body;
  assert.deepEqual([r.runs, r.errors.length], [1, 0], 'a log that got shorter is read from the start');
});

test('the caller\'s mistakes answer 400 or 404, not 500', async () => {
  assert.equal((await call('/api/daydiff?from=yesterday')).status, 400);
  assert.equal((await call('/api/m/commit?hash=zzz')).status, 400);
  assert.equal((await call('/api/m/commit?hash=0123456789abcdef')).status, 404);
  assert.equal((await call('/api/inapp/feedback', { method: 'POST', body: { note: '', widgets: [] } })).status, 400);
  assert.equal((await call('/api/flags', { method: 'POST', body: { kind: 'nonsense', note: 'x', anchor: { doc: { type: 'page', qn: 'Shop.Home' } } } })).status, 400);
});

test('in-app feedback: once the project has a token, only who sends it gets in', async () => {
  const flags = await import('../flags.mjs');
  const body = { text: 'hello' };
  const before = await call('/api/inapp/feedback/F-20260101-000000-zzz/reply', { method: 'POST', body });
  assert.equal(before.status, 404, 'no token yet: the route answers (no such flag)');
  const token = flags.setFeedbackToken(true);
  assert.match(token, /^[0-9a-f]{48}$/);
  assert.equal(flags.setFeedbackToken(true), token, 'asking again gives the same one');
  try {
    assert.equal((await call('/api/inapp/feedback/F-20260101-000000-zzz/reply', { method: 'POST', body: body })).status, 403);
    assert.equal((await call('/api/inapp/feedback/F-20260101-000000-zzz/reply', { method: 'POST', body: body, headers: { 'x-ide-token': 'wrong' } })).status, 403);
    assert.equal((await call('/api/inapp/feedback/F-20260101-000000-zzz/reply', { method: 'POST', body: body, headers: { 'x-ide-token': token } })).status, 404);
    assert.equal((await call('/api/info')).body.feedbackToken, token, 'the IDE\'s own page can read it, for the bookmarklet');
  } finally { flags.setFeedbackToken(false); }
  assert.equal((await call('/api/inapp/feedback/F-20260101-000000-zzz/reply', { method: 'POST', body: body })).status, 404);
});

test('a flag\'s picture is kept out of docs/flags/, and one already there is still served', async () => {
  const flags = await import('../flags.mjs');
  const f = flags.createFlag({ kind: 'bug', note: 'with a picture', anchor: { doc: { type: 'page', qn: 'Shop.Home' } } });
  flags.saveScreenshot(f.id, 'data:image/png;base64,iVBORw0KGgo=');
  assert.ok(fs.existsSync(path.join(flags.PICTURE_DIR, f.id + '.png')));
  assert.ok(!fs.existsSync(path.join(flags.FLAG_DIR, f.id + '.png')));
  assert.equal((await call(`/api/flags/${f.id}/screenshot`)).status, 200);
  // a flag from before: its picture sits beside it
  fs.renameSync(path.join(flags.PICTURE_DIR, f.id + '.png'), path.join(flags.FLAG_DIR, f.id + '.png'));
  assert.equal((await call(`/api/flags/${f.id}/screenshot`)).status, 200);
  flags.deleteFlag(f.id);
  assert.ok(!fs.existsSync(path.join(flags.FLAG_DIR, f.id + '.png')));
});

test('a document only saved again is set aside; any two versions compare; a document has a history', async () => {
  const unit = (await call('/api/unit?kind=microflow&qn=Shop.ACT_Save')).body;
  const other = (await call('/api/unit?kind=microflow&qn=Shop.SUB_Check')).body;
  const file = path.join(fx.root, unit.file), otherFile = path.join(fx.root, other.file);
  const first = git('rev-parse', 'HEAD').trim();
  // the same content with its fields in another order and a new $ID, as a rewrite of the model stores it
  const again = (doc) => Object.fromEntries(Object.entries({ ...doc, $ID: '00000000-0000-4000-8000-00000000abcd' }).reverse());
  fs.writeFileSync(file, encodeUnit(again(unit.doc)));
  let r = (await call('/api/m/pending')).body;
  assert.deepEqual([r.docs.map((d) => d.qn), r.resaved.map((d) => d.qn)], [[], ['Shop.ACT_Save']], 'uncommitted');
  git('commit', '-q', '-am', 'Saved again');
  r = (await call(`/api/m/commit?hash=${git('rev-parse', 'HEAD').trim()}`)).body;
  assert.deepEqual([r.docs.length, r.resaved.map((d) => d.qn)], [0, ['Shop.ACT_Save']], 'in a commit');

  git('switch', '-q', '-c', 'feature');
  fs.writeFileSync(file, encodeUnit({ ...again(unit.doc), Documentation: 'Saves the order, checked.' }));
  git('commit', '-q', '-am', 'Say it is checked\n\nFlag: F-20260101-000000-abc');
  git('switch', '-q', '-');
  const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
  fs.writeFileSync(otherFile, encodeUnit({ ...other.doc, Documentation: 'On the base meanwhile.' }));
  git('commit', '-q', '-am', 'Landed on the base');
  const compare = async (q) => (await call(`/api/compare?${new URLSearchParams(q)}`)).body;
  const names = (x) => x.docs.map((d) => `${d.status} ${d.qn}`);
  assert.deepEqual(names(await compare({ base: main, head: 'feature' })), ['M Shop.ACT_Save', 'M Shop.SUB_Check'], 'the two as they are');
  const pr = await compare({ base: main, head: 'feature', split: '1' });
  assert.deepEqual(names(pr), ['M Shop.ACT_Save'], 'from where they split, as a pull request');
  assert.deepEqual(pr.commits.map((c) => c.subject), ['Say it is checked']);
  assert.equal(pr.split, true);
  assert.deepEqual(names(await compare({ base: first, head: 'WORKTREE' })), ['M Shop.SUB_Check']);
  const v = (await call('/api/versions')).body;
  assert.deepEqual(v.branches.sort(), ['feature', main].sort());
  assert.equal(v.commits[0].subject, 'Landed on the base');
  for (const base of ['nope', '--all', '', 'HEAD:Shop.mpr']) assert.equal((await call(`/api/compare?${new URLSearchParams({ base, head: main })}`)).status, 404, `not a version: ${base}`);

  git('switch', '-q', 'feature');
  fs.rmSync(file);
  const h = (await call(`/api/history?path=${encodeURIComponent(unit.file)}`)).body;
  assert.deepEqual(h.versions.map((x) => [x.status, x.subject, !!x.resaved]), [
    ['A', 'The shop', false], ['M', 'Saved again', true], ['M', 'Say it is checked', false], ['D', 'Uncommitted changes', false]]);
  assert.deepEqual(h.versions[2].flags, ['F-20260101-000000-abc']);
  assert.equal(h.versions[3].rev, 'WORKTREE');
  git('checkout', '-q', '--', '.');
  assert.equal((await call('/api/history?kind=microflow&qn=Shop.ACT_Save')).body.versions.length, 3);
  assert.equal((await call('/api/history?kind=microflow&qn=Shop.Nope')).status, 404);
  assert.equal((await call('/api/history?path=../../etc/passwd')).status, 400);
  // another repository inside the project, and a name git would quote, do not break the list
  fs.mkdirSync(path.join(fx.root, 'inner'));
  execFileSync('git', ['init', '-q'], { cwd: path.join(fx.root, 'inner') });
  fs.writeFileSync(path.join(fx.root, 'inner', 'x'), 'x');
  fs.writeFileSync(path.join(fx.root, 'café.txt'), 'x');
  r = (await call('/api/m/pending')).body;
  assert.ok(r.files.some((f) => f.path.normalize('NFC') === 'café.txt'), JSON.stringify(r.files));
  assert.ok(!r.files.some((f) => f.path.startsWith('inner')));
});

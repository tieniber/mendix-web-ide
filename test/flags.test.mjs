import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeProject } from './fixture.mjs';

const fx = makeProject();
process.env.MXIDE_PROJECT = fx.mpr;
const flags = await import('../flags.mjs');
test.after(() => fx.cleanup());

const bin = (name) => path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', name);

test('flags: only a file with a flag\'s shape is a flag', () => {
  const f = flags.createFlag({ kind: 'bug', note: 'It breaks', anchor: { doc: { type: 'page', qn: 'Shop.Order_Edit' } } });
  const put = (name, o) => fs.writeFileSync(path.join(flags.FLAG_DIR, name), typeof o === 'string' ? o : JSON.stringify(o));
  // markup where the pages expect a status, an id that is not the file's, something that is no flag at all
  put('F-20260101-000000-aaa.json', { ...f, id: 'F-20260101-000000-aaa', status: 'x"><img src=x onerror=alert(1)>' });
  put('F-20260101-000000-bbb.json', { ...f, id: '"><script>' });
  put('package.json', { name: 'stray' });
  put('F-20260101-000000-ccc.json', 'not json');
  // a real flag whose thread someone edited by hand
  put('F-20260101-000000-ddd.json', { ...f, id: 'F-20260101-000000-ddd', thread: [{ by: '"><b>', at: f.created, text: 'hi' }, null] });
  const list = flags.listFlags();
  assert.deepEqual(list.map((x) => x.id).sort(), [f.id, 'F-20260101-000000-ddd'].sort());
  assert.deepEqual(list.find((x) => x.id.endsWith('ddd')).thread.map((m) => m.by), ['user']);
  assert.throws(() => flags.readFlag('F-20260101-000000-aaa'), /not a readable flag/);
});

test('launcher: the project may come after the options, and a typo is an error', () => {
  const run = (...args) => spawnSync(process.execPath, [bin('mendix-web-ide.mjs'), ...args], { encoding: 'utf8', cwd: fx.root, env: { ...process.env, MXIDE_PROJECT: '' }, timeout: 20000 });
  const nope = path.join(fx.root, 'nope');
  assert.match(run('--port', '4399', nope).stderr, /No \.mpr in .*nope/);
  assert.match(run(fx.root, '--prot', '4399').stderr, /Unknown option --prot/);
  assert.match(run(fx.root, '--port').stderr, /--port needs a value/);
  assert.match(run(fx.root, '--port', 'abc').stderr, /--port must be a number/);
  assert.match(run(fx.root, fx.root).stderr, /One project at a time/);
});

test('flags CLI: its free text is not read as options', () => {
  const id = flags.listFlags()[0].id;
  const out = execFileSync(process.execPath, [bin('mendix-web-ide-flags.mjs'), 'reply', id, 'use', '--port', 'instead'], { encoding: 'utf8', cwd: fx.root, env: { ...process.env, MXIDE_PROJECT: fx.mpr } });
  assert.match(out, /noted/);
  assert.equal(flags.readFlag(id).thread.at(-1).text, 'use --port instead');
});

test('the IDE and the flags CLI writing one flag at once lose nothing', async () => {
  const f = flags.createFlag({ kind: 'change', note: 'Busy flag', anchor: { doc: { type: 'page', qn: 'Shop.Order_Edit' } } });
  const cli = (...args) => new Promise((resolve, reject) => execFile(process.execPath, [bin('mendix-web-ide-flags.mjs'), ...args], { cwd: fx.root, env: { ...process.env, MXIDE_PROJECT: fx.mpr } }, (e, out) => (e ? reject(e) : resolve(out))));
  const N = 12;
  const agents = Array.from({ length: N }, (_, i) => cli('reply', f.id, `agent ${i}`));
  // the server's side, in this process, while those run
  for (let i = 0; i < N; i++) { flags.updateFlag(f.id, { reply: `user ${i}` }); await new Promise((r) => setTimeout(r, 5)); }
  await Promise.all(agents);
  const texts = flags.readFlag(f.id).thread.map((m) => m.text).sort();
  assert.deepEqual(texts, [...Array.from({ length: N }, (_, i) => `agent ${i}`), ...Array.from({ length: N }, (_, i) => `user ${i}`)].sort());
  assert.deepEqual(fs.readdirSync(flags.FLAG_DIR).filter((n) => /\.(tmp|lock)$/.test(n)), [], 'nothing left behind in docs/flags/');
});

test('new flags never take an id that is in use', () => {
  const ids = new Set(Array.from({ length: 60 }, () => flags.createFlag({ kind: 'bug', note: 'x', anchor: { doc: { type: 'page', qn: 'Shop.Home' } } }).id));
  assert.equal(ids.size, 60);
  for (const id of ids) flags.deleteFlag(id);
});

test('archive: closed flags and their pictures move out of the list, and come back', () => {
  const mk = (note) => flags.createFlag({ kind: 'change', note, anchor: { doc: { type: 'page', qn: 'Shop.Home' } } });
  const open = mk('still open'), wont = mk('not doing this'), done = mk('done, not reviewed'), ok = mk('done and approved');
  flags.updateFlag(wont.id, { status: 'wontfix' });
  flags.updateFlag(done.id, { status: 'done' });
  flags.updateFlag(ok.id, { status: 'done', reviewed: true });
  flags.saveScreenshot(ok.id, 'data:image/png;base64,iVBORw0KGgo=');
  // a flag from before pictures left git has its picture beside it
  fs.renameSync(path.join(flags.PICTURE_DIR, ok.id + '.png'), path.join(flags.FLAG_DIR, ok.id + '.png'));
  assert.deepEqual(flags.archiveFlags(), [], 'nothing is 30 days old yet');
  const moved = flags.archiveFlags({ before: '2100-01-01' }).sort();
  assert.deepEqual(moved, [wont.id, ok.id].sort(), 'only what is closed: approved, or won\'t fix');
  const listed = flags.listFlags().map((f) => f.id);
  assert.ok(listed.includes(open.id) && listed.includes(done.id) && !listed.includes(ok.id) && !listed.includes(wont.id));
  assert.deepEqual(flags.listArchived().map((f) => f.id).sort(), moved);
  assert.ok(fs.existsSync(path.join(flags.ARCHIVE_DIR, ok.id + '.png')), 'its picture went with it');
  assert.throws(() => flags.readFlag(ok.id), { code: 'ENOENT' });
  flags.unarchiveFlag(ok.id);
  assert.equal(flags.readFlag(ok.id).screenshot, ok.id + '.png');
  assert.ok(fs.existsSync(path.join(flags.FLAG_DIR, ok.id + '.png')));
  assert.throws(() => flags.unarchiveFlag(ok.id), /no archived flag/);
  assert.throws(() => flags.archiveFlags({ before: 'someday' }), /not a date/);
  const out = execFileSync(process.execPath, [bin('mendix-web-ide-flags.mjs'), 'list', '--archived'], { encoding: 'utf8', cwd: fx.root, env: { ...process.env, MXIDE_PROJECT: fx.mpr } });
  assert.match(out, new RegExp(wont.id));
});

test('a project that is not there is an error to catch: importing never ends the process', async () => {
  const keep = process.env.MXIDE_PROJECT;
  process.env.MXIDE_PROJECT = path.join(fx.root, 'Nowhere.mpr');
  try {
    await assert.rejects(import('../project.mjs?missing'), (e) => e.usage === true && /No such project/.test(e.message));
  } finally { process.env.MXIDE_PROJECT = keep; }
  // and the launcher still says it in one line and exits 2
  const r = spawnSync(process.execPath, [bin('mendix-web-ide-flags.mjs'), 'list', '--project', path.join(fx.root, 'Nowhere.mpr')], { encoding: 'utf8', cwd: fx.root });
  assert.equal(r.status, 2);
  assert.match(r.stderr.trim(), /^web-ide: No such project: .*Nowhere\.mpr$/);
});

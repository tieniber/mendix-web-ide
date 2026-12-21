// End-to-end: clone the test app bundle (built by test/fixtures/build-testapp.py from the
// mxcli-project-toolkit's captured model), run the generator over main...feature and
// main...upgrade, and check what it found and what it captured.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { patch } from '../src/ui/delta.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-test-'));
const repo = path.join(tmp, 'testapp');
execFileSync('git', ['clone', '-q', path.join(here, 'fixtures', 'testapp.bundle'), repo]);
execFileSync('git', ['-C', repo, 'branch', '-q', 'feature', 'origin/feature']);
execFileSync('git', ['-C', repo, 'branch', '-q', 'upgrade', 'origin/upgrade']);
const out = path.join(tmp, 'review.html'), json = path.join(tmp, 'summary.json');
execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(here, '..', 'src', 'gen', 'generate.mjs'),
  '--repo', repo, '--base', 'main', '--head', 'feature', '--out', out, '--json', json, '--no-theme'], { stdio: 'pipe' });
const summary = JSON.parse(fs.readFileSync(json, 'utf8'));
const html = fs.readFileSync(out, 'utf8');
const data = readData(html);

// The data block as the page reads it: gzip + base64 unpacked, and every old-side delta rebuilt
// (kept apart in data.deltas, so tests can see which answers were stored that way).
function readData(page) {
  const m = /<script type="[^"]+" id="mxr-data"( data-encoding="gzip\+base64")?>(.*?)<\/script>/s.exec(page);
  const d = JSON.parse(m[1] ? zlib.gunzipSync(Buffer.from(m[2], 'base64')).toString('utf8') : m[2]);
  d.deltas = new Set();
  const resolve = (k) => { const v = d.api[k]; if (!v || !v['~of']) return v; d.deltas.add(k); return (d.api[k] = patch(resolve(v['~of']), v['~delta'] ?? undefined)); };
  for (const k of Object.keys(d.api)) resolve(k);
  return d;
}
const run = (head, out, ...extra) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(here, '..', 'src', 'gen', 'generate.mjs'),
  '--repo', repo, '--base', 'main', '--head', head, '--out', out, '--no-theme', ...extra], { stdio: 'pipe' });

test('finds every changed document with its status', () => {
  const got = summary.documents.map((d) => `${d.status} ${d.kind} ${d.qn}`).sort();
  assert.deepEqual(got, [
    'A microflow MyFirstModule.ACT_LoopCopy',
    'D microflow MyFirstModule.ZzMxcliProbe_Trivial',
    'M domainmodel MyFirstModule',
    'M microflow MyFirstModule.MyFirstLogic',
    'M page MyFirstModule.Home_Web',
  ]);
  assert.deepEqual(summary.files.map((f) => `${f.status} ${f.path}`).sort(), ['A javasource/myfirstmodule/actions/Hello.java', 'M README.md']);
  assert.equal(summary.mendix, '11.14.0');
});

test('captures both sides of a change, and only the side that exists for added and deleted units', () => {
  const rev = data.api['/api/review'];
  const at = (d, side) => data.api[`/api/unitat?path=${encodeURIComponent(d.path)}&side=${side}`];
  for (const d of rev.docs) {
    assert.equal(!!at(d, rev.parent), d.status !== 'A', `${d.qn} before`);
    assert.equal(!!at(d, rev.hash), d.status !== 'D', `${d.qn} after`);
  }
  const dm = rev.docs.find((d) => d.kind === 'domainmodel');
  const attrs = (doc) => doc.Entities.find((e) => e.Name === 'Car').Attributes.map((a) => a.Name);
  assert.ok(attrs(at(dm, rev.parent).doc).includes('Model'));
  assert.ok(attrs(at(dm, rev.hash).doc).includes('ModelName'));
});

test('captures non-model files as text', () => {
  const rev = data.api['/api/review'];
  assert.match(data.api[`/api/fileat?path=README.md&side=${rev.hash}`].text, /Changed on the feature branch/);
  assert.equal(data.api[`/api/fileat?path=${encodeURIComponent('javasource/myfirstmodule/actions/Hello.java')}&side=${rev.parent}`], undefined);
});

test('the page is self-contained', () => {
  assert.doesNotMatch(html, /<script[^>]+src=/);
  assert.doesNotMatch(html, /<link[^>]+stylesheet/);
});

test('leaves out a document that was re-saved with no change, and names it', () => {
  assert.deepEqual(summary.resaved.map((d) => d.qn), ['MyFirstModule.RetrieveExamples']);
  assert.ok(!summary.documents.some((d) => d.qn === 'MyFirstModule.RetrieveExamples'));
  assert.ok(!Object.keys(data.api).some((k) => k.includes('RetrieveExamples')));
});

test('groups the changes a Mendix upgrade made, and keeps a real edit made with it', () => {
  const j = path.join(tmp, 'upgrade.json');
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(here, '..', 'src', 'gen', 'generate.mjs'),
    '--repo', repo, '--base', 'main', '--head', 'upgrade', '--out', path.join(tmp, 'upgrade.html'), '--json', j, '--no-theme'], { stdio: 'pipe' });
  const s = JSON.parse(fs.readFileSync(j, 'utf8'));
  assert.deepEqual(s.upgrade, { from: '11.14.0', to: '11.99.0' });
  assert.deepEqual(s.documents.map((d) => d.qn), ['MyFirstModule.MyFirstLogic']);
  assert.equal(s.converted.length, 9);
  assert.ok(s.converted.every((d) => d.kind === 'microflow' && d.fields.join() === 'UseNewConverterField'));
});

test('stores the old side of a changed document as a delta that rebuilds it exactly', () => {
  assert.match(html, /data-encoding="gzip\+base64"/);
  const rev = data.api['/api/review'];
  const dm = rev.docs.find((d) => d.kind === 'domainmodel');
  assert.ok(data.deltas.has(`/api/unitat?path=${encodeURIComponent(dm.path)}&side=${rev.parent}`));
  // the same review uncompressed and without deltas has the same answers
  const plain = path.join(tmp, 'plain.html');
  run('feature', plain, '--no-compress');
  const p = readData(fs.readFileSync(plain, 'utf8'));
  for (const k of Object.keys(p.api)) if (k !== '/api/review') assert.deepEqual(data.api[k], p.api[k], k);
});

test('over the size budget, lists the documents that did not fit without their contents', () => {
  const out2 = path.join(tmp, 'small.html'), j = path.join(tmp, 'small.json');
  run('feature', out2, '--max-mb', '0.03', '--json', j);
  const s = JSON.parse(fs.readFileSync(j, 'utf8'));
  const d = readData(fs.readFileSync(out2, 'utf8'));
  const rev = d.api['/api/review'];
  const left = rev.docs.filter((x) => x.notCaptured), kept = rev.docs.filter((x) => !x.notCaptured);
  assert.ok(left.length > 0 && kept.length > 0, `${left.length} left out, ${kept.length} kept`);
  assert.equal(rev.budget.notCaptured, left.length + rev.files.filter((x) => x.notCaptured).length);
  const has = (x, side) => `/api/unitat?path=${encodeURIComponent(x.path)}&side=${side}` in d.api;
  for (const x of left) assert.ok(!has(x, rev.parent) && !has(x, rev.hash), `${x.qn} has no contents`);
  for (const x of kept) assert.ok(has(x, x.status === 'A' ? rev.hash : rev.parent), `${x.qn} has its contents`);
  assert.deepEqual(s.documents.filter((x) => x.notCaptured).map((x) => x.qn).sort(), left.map((x) => x.qn).sort());
  assert.ok(JSON.stringify(d.api).length <= 0.03 * 1048576 + 20000);
});

test('ends with an error, not a hang, when neither version holds an app', () => {
  // a commit with no .mpr, as the first commit of an app's repository often is
  const tree = execFileSync('git', ['-C', repo, 'mktree'], { input: '' }).toString().trim();
  const empty = execFileSync('git', ['-C', repo, 'commit-tree', tree, '-m', 'before the app'], { env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString().trim();
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(here, '..', 'bin', 'mxreview.mjs'),
    empty, empty, '-C', repo, '--out', path.join(tmp, 'none.html'), '--no-theme'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.signal, null, 'the command ended by itself');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no \.mpr/);
});

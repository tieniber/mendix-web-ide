// End-to-end: clone the test app bundle (built by test/fixtures/build-testapp.py from the
// mxcli-project-toolkit's captured model), run the generator over main...feature, and check
// what it found and what it captured.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-test-'));
const repo = path.join(tmp, 'testapp');
execFileSync('git', ['clone', '-q', path.join(here, 'fixtures', 'testapp.bundle'), repo]);
execFileSync('git', ['-C', repo, 'branch', '-q', 'feature', 'origin/feature']);
const out = path.join(tmp, 'review.html'), json = path.join(tmp, 'summary.json');
execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(here, '..', 'src', 'gen', 'generate.mjs'),
  '--repo', repo, '--base', 'main', '--head', 'feature', '--out', out, '--json', json, '--no-theme'], { stdio: 'pipe' });
const summary = JSON.parse(fs.readFileSync(json, 'utf8'));
const html = fs.readFileSync(out, 'utf8');
const data = JSON.parse(/<script type="application\/json" id="mxr-data">(.*?)<\/script>/s.exec(html)[1]);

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

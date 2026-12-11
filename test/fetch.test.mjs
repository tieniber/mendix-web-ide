// src/ci/fetch.sh against a local copy of the test app served over file:// (with partial-clone
// filters allowed, as GitHub allows them): it must find the merge base without the history's files,
// fetch only what the generator reads, and give the same review as the full repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-fetch-'));
const server = path.join(tmp, 'server.git'), full = path.join(tmp, 'full');
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
sh('git', ['clone', '-q', '--bare', path.join(here, 'fixtures', 'testapp.bundle'), server]);
sh('git', ['-C', server, 'config', 'uploadpack.allowFilter', 'true']);
sh('git', ['-C', server, 'config', 'uploadpack.allowAnySHA1InWant', 'true']);
sh('git', ['clone', '-q', server, full]);
const sha = (ref) => sh('git', ['-C', server, 'rev-parse', ref]);
const gen = (repo, out, ...extra) => {
  sh(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(here, '..', 'src', 'gen', 'generate.mjs'), '--repo', repo,
    '--head', sha('feature'), '--out', path.join(tmp, out + '.html'), '--json', path.join(tmp, out + '.json'), '--no-theme', ...extra]);
  return JSON.parse(fs.readFileSync(path.join(tmp, out + '.json'), 'utf8'));
};

test('fetches the merge base and the head without history, and the review is the same', () => {
  const dir = path.join(tmp, 'work');
  const mb = sh('bash', [path.join(here, '..', 'src', 'ci', 'fetch.sh'), 'file://' + server, sha('main'), sha('feature'), dir]);
  assert.equal(mb, sh('git', ['-C', server, 'merge-base', 'main', 'feature']));
  const snap = path.join(dir, 'snap');
  assert.equal(sh('git', ['-C', snap, 'rev-parse', '--is-shallow-repository']), 'true');
  const packs = () => fs.readdirSync(path.join(snap, 'objects', 'pack')).filter((f) => f.endsWith('.pack')).length;
  const before = packs();
  const slim = gen(snap, 'slim', '--base', 'unused', '--merge-base', mb);
  assert.equal(packs(), before, 'nothing fetched on demand while generating');
  const whole = gen(full, 'whole', '--base', 'origin/main');
  assert.deepEqual(slim, whole);
});

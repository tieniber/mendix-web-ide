// The app's passwords never reach a review's page, which may be a file that is uploaded and shared;
// that one changed still shows.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { makeProject, encodeUnit } from '../../test/fixture.mjs';
import { decodeUnit } from '../../core/bson.mjs';
import { openReview } from '../src/gen/review.mjs';
import { openHistory } from '../src/gen/history.mjs';

const fx = makeProject();
after(() => fx.cleanup());
const git = (...a) => execFileSync('git', ['-C', fx.root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...a]);
git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'one');
const file = fx.files['Security$ProjectSecurity'];
fs.writeFileSync(file, encodeUnit({ ...decodeUnit(fs.readFileSync(file)), AdminPassword: 'anothersecret' }));

test('a review and a history say a password changed, without the passwords', async () => {
  const r = await openReview({ repo: fx.root, worktree: true, theme: false });
  const d = r.docs.find((x) => x.kind === 'projectsecurity');
  const ask = (side) => r.answer(`/api/unitat?side=${side}&path=${encodeURIComponent(d.path)}`);
  const [b, a] = [(await ask(r.base.id)).doc, (await ask(r.head.id)).doc];
  const h = await openHistory({ repo: fx.root, doc: 'Project security', theme: false });
  const past = await Promise.all(h.history.versions.map((v) => h.answer(`/api/unitat?side=${v.rev}&path=${encodeURIComponent(h.unit.path)}`)));
  assert.equal(past.length, 2);
  assert.doesNotMatch(JSON.stringify([b, a, past]), /adminsecret|anothersecret|demosecret/);
  assert.match(b.AdminPassword, /^•••/);
  assert.notEqual(a.AdminPassword, b.AdminPassword, 'the admin\'s changed');
  assert.equal(a.DemoUsers[0].Password, b.DemoUsers[0].Password, 'the demo user\'s did not');
  r.close(); h.close();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { flagState, toReview, isClosed, notClosed, stalled, attention, wantsPending, agentCount, STUCK_MS, STALL_MS } from '../shared/flag-state.js';
import { esc } from '../shared/html.js';

const now = Date.parse('2026-12-10T12:00:00Z');
const at = (msAgo) => new Date(now - msAgo).toISOString();
const flag = (o) => ({ id: 'F-20261210-000000-aaa', status: 'open', created: at(3600e3), updated: at(60e3), thread: [], ...o });

test('a flag\'s state, in the order a reviewer acts on it', () => {
  const state = (o) => flagState(flag(o), now);
  assert.deepEqual(state({}), ['open', 'Open']);
  assert.deepEqual(state({ status: 'needs-info' }), ['needs-info', 'Needs you']);
  assert.deepEqual(state({ status: 'in-progress' }), ['in-progress', 'Agent working']);
  assert.deepEqual(state({ status: 'wontfix' }), ['wontfix', "Won't fix"]);
  assert.deepEqual(state({ status: 'done' }), ['review', 'To review']);
  assert.deepEqual(state({ status: 'done', reviewed: at(0) }), ['reviewed', 'Approved']);
  // in progress, nothing written for over twenty minutes
  assert.deepEqual(state({ status: 'in-progress', updated: at(STALL_MS + 1000) }), ['stalled', 'Stalled']);
  assert.deepEqual(state({ status: 'in-progress', updated: at(STALL_MS - 1000) }), ['in-progress', 'Agent working']);
  // the fix was committed over ten minutes ago and the flag was never closed: that wins over stalled
  const commit = { hash: 'abc1234', at: at(STUCK_MS + 1000) };
  assert.deepEqual(state({ status: 'in-progress', commit, updated: at(STALL_MS + 1000) }), ['notclosed', 'Not closed']);
  assert.deepEqual(state({ status: 'in-progress', commit: { ...commit, at: at(STUCK_MS - 1000) } }), ['in-progress', 'Agent working']);
});

test('what waits on the user, and what counts as closed', () => {
  const list = [flag({}), flag({ status: 'needs-info' }), flag({ status: 'done' }), flag({ status: 'done', reviewed: at(0) }), flag({ status: 'wontfix' }),
    flag({ status: 'in-progress', commit: { at: at(STUCK_MS + 1) } }), flag({ status: 'in-progress', updated: at(STALL_MS + 1) })];
  assert.equal(attention(list, now), 3, 'a question, a change to review, a fix committed but not closed');
  assert.deepEqual(list.map(isClosed), [false, false, false, true, true, false, false]);
  assert.deepEqual(list.map(toReview), [false, false, true, false, false, false, false]);
  assert.deepEqual(list.map((f) => notClosed(f, now)), [false, false, false, false, false, true, false]);
  assert.deepEqual(list.map((f) => stalled(f, now)), [false, false, false, false, false, false, true]);
  // nothing names it in a commit: the working tree is what there is to review
  assert.deepEqual(list.map((f) => wantsPending(f, now)), [false, false, true, true, false, false, true]);
  assert.equal(agentCount(flag({ thread: [{ by: 'agent' }, { by: 'user' }, { by: 'agent' }] })), 2);
  assert.equal(agentCount({}), 0);
});

test('esc: safe as content and inside either kind of quote', () => {
  assert.equal(esc(`<a href="x" title='y'>&`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;');
  assert.equal(esc(null), '');
  assert.equal(esc(3), '3');
});

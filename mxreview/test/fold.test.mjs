import test from 'node:test';
import assert from 'node:assert/strict';
import { foldSteps } from '../../shared/steps.js';

const st = (t, depth = 0, op = '') => ({ title: t, depth, op });
const lab = (l, depth) => ({ label: l, depth });

test('long runs of unchanged steps fold, keeping two steps of context either side', () => {
  const rows = [...Array.from({ length: 10 }, (_, i) => st('a' + i)), st('X', 0, '~'), ...Array.from({ length: 10 }, (_, i) => st('b' + i))];
  const out = foldSteps(rows);
  assert.deepEqual(out.map((r) => (r.fold ? `[${r.n}]` : r.title)), ['[8]', 'a8', 'a9', 'X', 'b0', 'b1', '[8]']);
  const open = foldSteps(rows, new Set([out[0].key]));
  assert.equal(open.filter((r) => r.fold).length, 1, 'an opened fold stays open');
});

test('the branch labels leading to the change stay visible', () => {
  const rows = [st('start'), st('d1'), st('d2'), st('d3'), st('if'), lab('if true', 1), st('t1', 1), st('t2', 1), st('t3', 1), st('t4', 1), st('t5', 1), st('t6', 1), st('t7', 1), st('C', 1, '+'), lab('if false', 1), st('end')];
  const out = foldSteps(rows);
  const names = out.map((r) => (r.fold ? `[${r.n}]` : r.label || r.title));
  assert.ok(names.includes('if true'), names.join(' '));
  assert.ok(names.indexOf('if true') < names.indexOf('C'));
  assert.equal(names[names.indexOf('if true') - 1], 'if', 'the decision stays above its label');
});

test('short flows and short runs are not folded', () => {
  const short = [st('a'), st('b'), st('X', 0, '~'), st('c')];
  assert.equal(foldSteps(short), short);
  const rows = [...Array.from({ length: 6 }, (_, i) => st('a' + i)), st('X', 0, '~'), st('Y', 0, '~'), ...Array.from({ length: 6 }, (_, i) => st('b' + i))];
  assert.ok(foldSteps(rows).every((r) => !r.fold || r.n >= 3));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { diffSteps } from '../../shared/steps.js';

const step = (id, props, extra = {}) => ({ id, kind: 'action', title: 'Set $X', detail: '= 1', sig: 'action|Set $X', depth: 0, props, ...extra });

test('a step is unchanged when only the order of its properties differs', () => {
  const b = [step('1', [['ChangeVariableName', 'X'], ['Value', '1'], ['ErrorHandlingType', 'Rollback']])];
  const a = [step('1', [['ErrorHandlingType', 'Rollback'], ['ChangeVariableName', 'X'], ['Value', '1']])];
  assert.deepEqual(diffSteps(b, a).map((s) => s.op), ['']);
});

test('a step is unchanged when only whitespace in a value differs', () => {
  const b = [step('1', [['Value', 'if $a\n    then 1\n    else 2']], { detail: '= if $a\n    then 1' })];
  const a = [step('1', [['Value', 'if $a\r\n      then 1  \r\n      else 2']], { detail: '= if $a\r\n      then 1' })];
  assert.deepEqual(diffSteps(b, a).map((s) => s.op), ['']);
});

test('a real change is still a change, and names the property that changed', () => {
  const b = [step('1', [['ChangeVariableName', 'X'], ['Value', '1']])];
  const a = [step('1', [['Value', '2'], ['ChangeVariableName', 'X']], { detail: '= 2' })];
  const [s] = diffSteps(b, a);
  assert.equal(s.op, '~');
  assert.deepEqual(s.changedProps, ['Value']);
});

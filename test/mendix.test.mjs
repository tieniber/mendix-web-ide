import test from 'node:test';
import assert from 'node:assert/strict';
import { makeProject } from './fixture.mjs';

const fx = makeProject();
process.env.MXIDE_PROJECT = fx.mpr;
process.env.MXIDE_MENDIX = 'off';
const { parseDatum, pretty, view, check, mendixCli } = await import('../mendix.mjs');
test.after(() => fx.cleanup());

test('a printed datum is read and laid out one part a line', () => {
  const src = '(microflow Shop.ACT_Save (parameter Order Shop.Order) (1 call Shop.SUB_Check (caption "Check (the) order \\"now\\"")) (2 end "$Ok and $Order/Shop.Order_Customer != empty") #<ref Microflows$EndEvent "x" step 2 in Shop.ACT_Save>)';
  const d = parseDatum(src);
  assert.equal(d[0], 'microflow');
  assert.equal(d[3][3][1], '"Check (the) order \\"now\\""');
  assert.equal(d[5], '#<ref Microflows$EndEvent "x" step 2 in Shop.ACT_Save>');
  const out = pretty(d, 0, 60).split('\n');
  assert.equal(out[0], '(microflow Shop.ACT_Save');
  assert.equal(out[1], '  (parameter Order Shop.Order)');
  assert.ok(out.every((l) => l.length <= 80));
  assert.equal(pretty(parseDatum('(a b)')), '(a b)');
});

test('without the Mendix CLI there is no view and no check, and neither throws', async () => {
  assert.equal((await mendixCli()).ok, false);
  assert.equal(await view('microflow', 'Shop.ACT_Save'), null);
  const c = await check();
  assert.equal(c.ok, false);
  assert.deepEqual(c.problems, []);
});

test('a name that is not a qualified name never reaches a script', async () => {
  assert.equal(await view('microflow', "Shop.X) (save!"), null);
});

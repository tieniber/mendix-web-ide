import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeProject, encodeUnit } from './fixture.mjs';
import { decodeUnit } from '../core/bson.mjs';

const fx = makeProject();
process.env.MXIDE_PROJECT = fx.mpr;
const model = await import('../model.mjs');
const { unitText, outline } = await import('../shared/text.js');
test.after(() => fx.cleanup());

const flat = (nodes, out = []) => { for (const n of nodes) { out.push(n); flat(n.children || [], out); } return out; };

test('bson: a unit decodes to what was stored, ids as GUID text, array markers stripped', () => {
  const doc = { $ID: '00000000-0000-4000-8000-0000000000aa', $Type: 'X$Y', Name: 'n', List: ['a', 'b'], Flag: true, N: 3, D: 1.5, Nothing: null };
  assert.deepEqual(decodeUnit(encodeUnit(doc)), doc);
});

test('tree: modules, folders, documents, entities and project documents, from the files alone', () => {
  const all = flat(model.projectTree());
  const has = (type, qn) => all.some((n) => n.type === type && n.qualifiedName === qn);
  assert.ok(has('module', 'Shop'));
  assert.ok(has('microflow', 'Shop.ACT_Save') && has('page', 'Shop.Order_Edit'));
  assert.ok(has('entity', 'Shop.Customer') && has('association', 'Shop.Order_Customer') && has('modulerole', 'Shop.User'));
  assert.ok(has('projectsecurity', 'ProjectSecurity') && has('userrole', 'Clerk') && has('demouser', 'demo_clerk') && has('navprofile', 'Responsive'));
  assert.equal(all.find((n) => n.type === 'folder' && n.label === 'Flows').children.length, 2);
  assert.equal(all.find((n) => n.type === 'module').sortIndex, 1.5);
});

test('usages: a called microflow, a shown page, an entity through its association', () => {
  assert.deepEqual(model.refsTo('Shop.SUB_Check').map((r) => r.qn), ['Shop.ACT_Save']);
  assert.deepEqual(model.refsTo('Shop.ACT_Save').map((r) => `${r.type} ${r.qn}`), ['page Shop.Order_Edit']);
  assert.ok(model.refsTo('Shop.Customer').some((r) => r.qn === 'Shop.ACT_Save' && r.kind === 'over Order_Customer'));
  assert.ok(model.refsTo('Shop.Order_Edit').some((r) => r.type === 'navigation'));
  assert.throws(() => model.refsTo('X; DROP ENTITY A.B'), /qualified name/);
});

test('search: captions and expressions, marked', () => {
  const hits = model.searchModel('save the');
  assert.equal(hits[0].qn, 'Shop.Order_Edit');
  assert.match(hits[0].match, />>>Save the<<< order/);
  assert.ok(model.searchModel('!= empty').some((h) => h.qn === 'Shop.ACT_Save'));
  assert.deepEqual(model.searchModel('   '), []);
});

test('text: a flow as steps, a page as its widgets, an entity on its own', () => {
  const flow = unitText(model.unitFor('microflow', 'Shop.ACT_Save').doc);
  assert.match(flow, /^microflow ACT_Save\n {2}parameter Order: Shop\.Order\n {2}returns Boolean\n {2}allowed roles: Shop\.User/);
  assert.match(flow, /- Call SUB_Check: → \$Ok\n- Return: /);
  const page = unitText(model.unitFor('page', 'Shop.Order_Edit').doc);
  assert.match(page, /title: "Edit the order"/);
  assert.match(page, /btnSave "Save the order" {2}\[Microflow: Shop\.ACT_Save\]/);
  const ent = unitText(model.unitFor('entity', 'Shop.Customer').doc, { element: { kind: 'entity', name: 'Customer' } });
  assert.match(ent, /^entity Customer\n {2}Name: String\(200\)\nassociation Order_Customer: Order → Customer/);
  assert.doesNotMatch(ent, /Total/);
});

test('passwords never leave the server: the project security unit is served without them', () => {
  const sec = model.redact(model.unitFor('projectsecurity', 'ProjectSecurity').doc);
  assert.doesNotMatch(JSON.stringify(sec) + outline(sec), /demosecret|adminsecret/);
  assert.equal(model.loadIndex().units.get(model.unitFor('projectsecurity', '').id).demo[0].p, 'demosecret');
});

test('passwords are not in the search index either', () => {
  assert.deepEqual(model.searchModel('demosecret'), []);
  assert.deepEqual(model.searchModel('adminsecret'), []);
  assert.ok(model.searchModel('demo_clerk').some((h) => h.qn === 'ProjectSecurity'), 'the rest of project security is still found');
});

test('steps: a decision nothing leaves yet ends the flow instead of throwing', async () => {
  const { buildSteps } = await import('../shared/steps.js');
  const flow = (from, to) => ({ $ID: `f-${from}-${to}`, $Type: 'Microflows$SequenceFlow', OriginPointer: from, DestinationPointer: to, IsErrorHandler: false });
  const steps = buildSteps({ $Type: 'Microflows$Microflow', Name: 'Half',
    ObjectCollection: { Objects: [{ $ID: 's', $Type: 'Microflows$StartEvent' }, { $ID: 'd', $Type: 'Microflows$ExclusiveSplit', Caption: 'Ready?' }] },
    Flows: [flow('s', 'd')] });
  assert.ok(steps.some((x) => x.id === 'd'), 'the decision is listed');
});

test('tap routes: which widgets open a page, straight or through a flow, read from the index alone', async () => {
  const ix = model.loadIndex();
  const sum = (kind, qn) => ix.units.get(model.unitFor(kind, qn).id);
  assert.deepEqual(sum('page', 'Shop.Home').opens, [{ name: 'btnOpen', page: 'Shop.Order_Edit' }, { name: 'btnGo', flow: 'Shop.ACT_Go' }]);
  assert.deepEqual(sum('microflow', 'Shop.SUB_Show').shows, ['Shop.Order_Edit']);
  assert.deepEqual(sum('microflow', 'Shop.ACT_Go').calls, ['Shop.SUB_Show']);
  const { routesTo, resolveWidget } = await import('../server/widgets.mjs');
  // shortest first; a widget on another page needs that page reached first (btnHome, on a snippet)
  assert.deepEqual(routesTo('Shop.Order_Edit'), [['btnOpen'], ['btnGo'], ['btnHome', 'btnOpen'], ['btnHome', 'btnGo']]);
  assert.deepEqual(routesTo('Shop.Home'), [['btnHome']]);
  assert.deepEqual(routesTo('Shop.Nowhere'), []);
  assert.equal(resolveWidget({ names: ['btnGo', 'boxNav'], path: '/p/home' }).doc.qn, 'Shop.Home');
});

test('the index re-reads only what changed, and tries a half-written unit again', async () => {
  const bump = () => { const t = new Date(Date.now() + 5000 + Math.random() * 1e6); fs.utimesSync(fx.mpr, t, t); };
  const file = fx.files.SUB_Check;
  const good = fs.readFileSync(file);
  const before = model.loadIndex();
  const kept = before.units.get(model.unitFor('microflow', 'Shop.ACT_Save').id);
  fs.writeFileSync(file, good.subarray(0, 40)); // cut off mid-write
  bump();
  const broken = model.loadIndex();
  assert.notEqual(broken, before);
  assert.equal(broken.units.get(kept.id).refs, kept.refs, 'an unchanged unit keeps its summary');
  assert.equal(model.unitFor('microflow', 'Shop.SUB_Check'), null);
  assert.ok(broken.retryAt, 'a retry is planned');
  fs.writeFileSync(file, good);
  await new Promise((r) => setTimeout(r, 1600));
  assert.ok(model.unitFor('microflow', 'Shop.SUB_Check'), 'read again without the model stamp changing');
});

test('a unit written after the .mpr is found on the second look, and counts as a change', async () => {
  const file = fx.files.SUB_Check;
  const good = fs.readFileSync(file);
  const t = new Date(Date.now() + 2e7); fs.utimesSync(fx.mpr, t, t); // the .mpr is written first...
  const first = model.stamp();
  assert.ok(model.loadIndex().retryAt, 'a second look is planned after every change');
  const doc = decodeUnit(good);
  fs.writeFileSync(file, encodeUnit({ ...doc, Documentation: 'Written late, after the index looked.' })); // ...its unit a moment later
  assert.equal(model.stamp(), first, 'not noticed before the second look');
  assert.deepEqual(model.searchModel('written late'), []);
  await new Promise((r) => setTimeout(r, 1600));
  assert.notEqual(model.stamp(), first, 'open pages are told the model changed');
  assert.equal(model.searchModel('written late')[0].qn, 'Shop.SUB_Check');
  const settled = model.stamp();
  await new Promise((r) => setTimeout(r, 1600));
  assert.equal(model.stamp(), settled, 'and it comes to rest');
  assert.equal(model.loadIndex().retryAt, null);
  fs.writeFileSync(file, good);
});

test('module security is found by its kind and by the one it had before 0.4.0', () => {
  const now = model.unitFor('modulesecurity', 'Shop');
  assert.equal(now.doc.$Type, 'Security$ModuleSecurity');
  assert.equal(model.unitFor('security', 'Shop').id, now.id);
});

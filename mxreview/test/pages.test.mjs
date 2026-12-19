import test from 'node:test';
import assert from 'node:assert/strict';
import { pageDiff } from '../../shared/pagetree.js';
import { textOf, setLanguage } from '../../shared/language.js';
import { kindOfType, FLOW_KINDS, PREVIEW_KINDS, PAGE_KINDS, KIND_RANK, badgeOf, DOC_KINDS } from '../../shared/kinds.js';

let n = 0;
const id = () => `id-${++n}`;
const txt = (s) => ({ $ID: id(), $Type: 'Forms$DynamicText', Name: s, Content: { $Type: 'Forms$ClientTemplate', Template: { $Type: 'Texts$Text', Items: [{ $Type: 'Texts$Translation', LanguageCode: 'en_US', Text: s }] } } });
const box = (name, kids) => ({ $ID: id(), $Type: 'Forms$DivContainer', Name: name, Widgets: kids });
const page = (widgets) => ({ $ID: id(), $Type: 'Forms$Page', Name: 'P', LayoutCall: { $Type: 'Forms$LayoutCall', Form: 'Atlas_Core.Atlas_Default', Arguments: [{ $ID: id(), $Type: 'Forms$FormCallArgument', Parameter: 'Main', Widgets: widgets }] } });

test('one page diff: an added container counts once, a child added inside a widget does not change the widget', () => {
  const B = page([box('outer', [txt('a')])]);
  const A = page([box('outer', [txt('a'), txt('b')]), box('newbox', [txt('c'), txt('d')])]);
  const d = pageDiff(B, A);
  assert.deepEqual(d.counts, { '+': 2, '~': 0, '-': 0 }, 'b, and newbox with its two texts once');
  assert.equal(d.marks.after.size, 2);
  assert.equal(d.widgets.length, 0);
});

test('one page diff: new ids with the same names is no change; a text edit is one changed widget', () => {
  const B = page([box('outer', [txt('a')])]);
  const same = page([box('outer', [txt('a')])]); // every $ID differs
  assert.deepEqual(pageDiff(B, same).counts, { '+': 0, '~': 0, '-': 0 });
  const A = page([box('outer', [txt('a')])]);
  A.LayoutCall.Arguments[0].Widgets[0].Widgets[0].Content.Template.Items[0].Text = 'a!';
  const d = pageDiff(B, A);
  assert.deepEqual(d.counts, { '+': 0, '~': 1, '-': 0 });
  assert.equal(d.widgets[0].name, 'a');
  assert.ok(d.widgets[0].rows.some(([, b, a]) => b === 'a' && a === 'a!'), JSON.stringify(d.widgets[0].rows));
  assert.equal(d.marks.before.size, 1); assert.equal(d.marks.after.size, 1);
});

test('translations: the app language, else English, else the first', () => {
  const t = { $Type: 'Texts$Text', Items: [{ LanguageCode: 'nl_NL', Text: 'Hallo' }, { LanguageCode: 'en_US', Text: 'Hello' }] };
  setLanguage('nl_NL'); assert.equal(textOf(t), 'Hallo');
  setLanguage('de_DE'); assert.equal(textOf(t), 'Hello');
  assert.equal(textOf({ Items: [{ LanguageCode: 'fr_FR', Text: 'Bonjour' }] }), 'Bonjour');
  assert.equal(textOf('plain'), 'plain');
  setLanguage('en_US');
});

test('the kind table: types, views and ranks line up', () => {
  assert.equal(kindOfType('Microflows$Rule'), 'rule');
  assert.equal(kindOfType('JavaActions$JavaAction'), 'javaaction');
  assert.ok(FLOW_KINDS.has('rule') && PREVIEW_KINDS.has('pagetemplate') && PAGE_KINDS.has('pagetemplate') && !PAGE_KINDS.has('snippet'));
  assert.ok(KIND_RANK.includes('workflow'), 'a kind with neither a type nor a picture of its own is a document too');
  assert.ok(KIND_RANK.indexOf('domainmodel') < KIND_RANK.indexOf('constant'));
  assert.ok(!KIND_RANK.includes('entity'), 'badge-only kinds are not documents');
  const badges = [...DOC_KINDS].filter(([k]) => KIND_RANK.includes(k)).map(([k]) => badgeOf(k)[0]);
  assert.equal(new Set(badges).size, badges.length, 'no two document kinds share a badge');
});

test('the preview marks the same widgets the page diff counts', async () => {
  const { widgetChanges } = await import('../../shared/preview.js');
  const B = page([box('outer', [txt('a')])]);
  const edited = txt('a'); edited.Content.Template.Items[0].Text = 'a!';
  const A = page([box('outer', [edited, txt('b')])]);
  const w = widgetChanges(B, A);
  assert.deepEqual(w.counts, { added: 1, changed: 1, removed: 0 });
  assert.deepEqual([...w.marks.after.values()].sort(), ['chg', 'new']);
});

test('the domain model is drawn with each card at the size entityBox gives', async () => {
  const { renderDomainModel, entityBox } = await import('../../shared/diagrams.js');
  const e = (name, x, attrs) => ({ $ID: id(), $Type: 'DomainModels$Entity', Name: name, Location: `${x};0`, Attributes: attrs.map(([n, t, len]) => ({ $ID: id(), Name: n, NewType: { $Type: `DomainModels$${t}AttributeType`, Length: len } })) });
  const dm = { Entities: [e('Customer', 0, [['Name', 'String', 200], ['Age', 'Integer']]), e('Order', 400, [])] };
  const r = renderDomainModel(dm);
  for (const t of ['Customer', 'Order', 'Name', 'String(200)', 'Age', 'Integer']) assert.ok(r.markup.includes(`>${t}<`), t);
  const b = entityBox(dm.Entities[0]);
  assert.ok(r.markup.includes(`width="${b.w}"`), 'the card has the width entityBox reports');
  assert.ok(entityBox(dm.Entities[1]).h < b.h, 'fewer attributes, a shorter card');
});

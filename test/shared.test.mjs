// The renderers and comparisons the IDE and MxReview share (shared/): what each of the two needs of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedNames, pageDiff } from '../shared/pagetree.js';
import { previewDeps } from '../shared/deps.js';
import { previewHtml } from '../shared/preview.js';
import { buildSteps, domainText } from '../shared/steps.js';
import { sameContent, splitResaved } from '../shared/changes.js';
import { setLanguage, textOf } from '../shared/language.js';
import { savedDevice, setDevicePrefs } from '../shared/device.js';

let n = 0;
const id = () => `w${++n}`;
const words = (en, nl) => ({ $Type: 'Texts$Text', Items: [{ LanguageCode: 'nl_NL', Text: nl ?? en }, { LanguageCode: 'en_US', Text: en }] });
const label = (Name, t) => ({ $ID: id(), $Type: 'Forms$Label', Name, Caption: words(t) });
const box = (Name, Widgets) => ({ $ID: id(), $Type: 'Forms$DivContainer', Name, Widgets });
const snippet = (Widgets) => ({ $ID: id(), $Type: 'Forms$Snippet', Widgets });

test('changed widgets are matched by name: new ids are no change, and a new container names what is in it', () => {
  const B = snippet([box('outer', [label('a', 'one'), label('gone', 'x')])]);
  assert.deepEqual(changedNames(B, snippet([box('outer', [label('a', 'one'), label('gone', 'x')])])), { added: [], changed: [], removed: [] });
  const A = snippet([box('outer', [label('a', 'two'), box('extra', [label('inside', 'y')])])]);
  assert.deepEqual(changedNames(B, A), { added: ['extra', 'inside'], changed: ['a'], removed: ['gone'] });
  assert.deepEqual(pageDiff(B, A).counts, { '+': 1, '~': 1, '-': 1 }, 'the count takes a container as one');
  assert.deepEqual(changedNames(null, snippet([label('a', 'one')])).added, ['a']);
});

test('layouts and snippets are asked for a level at a time, each once', async () => {
  const call = (Form) => ({ $Type: 'Forms$SnippetCall', Form });
  const docs = { 'M.A': { x: call('M.C') }, 'M.B': { x: call('M.C') }, 'M.C': { x: call('M.A') } };
  const asked = [];
  let open = 0, most = 0;
  const got = await previewDeps({ w: [call('M.A'), call('M.B')] }, async (kind, qn) => {
    asked.push(qn); most = Math.max(most, ++open);
    await new Promise((r) => setTimeout(r, 5));
    open--;
    return docs[qn];
  });
  assert.deepEqual(asked, ['M.A', 'M.B', 'M.C']);
  assert.equal(most, 2, 'a level is loaded together');
  assert.deepEqual([...got.keys()], ['M.A', 'M.B', 'M.C']);
});

test('the preview frame runs no script, and still lets the page listen in it', async () => {
  const api = async () => ({ props: {}, images: {}, head: '<base href="/appasset/">' });
  const html = await previewHtml(snippet([label('a', '<script>alert(1)</script>')]), 'snippet', { api });
  assert.match(html, /Content-Security-Policy" content="script-src 'none'/);
  assert.match(html, /<base href="\/appasset\/">/);
  assert.match(html, /pv-label/);
  assert.doesNotMatch(html, /<script/);
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'shared', 'preview.js'), 'utf8');
  assert.doesNotMatch(src, /<iframe[^>]*\ssandbox=/, 'WebKit drops our own click listeners in a sandboxed frame');
});

test('text is shown in the app\'s default language', () => {
  assert.equal(textOf(words('Save', 'Opslaan')), 'Save');
  setLanguage('nl_NL');
  assert.equal(textOf(words('Save', 'Opslaan')), 'Opslaan');
  setLanguage(null);
  assert.equal(textOf(words('Save', 'Opslaan')), 'Opslaan', 'no language known: as it was');
  setLanguage('en_US');
});

test('a decision nothing leaves yet ends the flow', () => {
  const steps = buildSteps({ $Type: 'Microflows$Microflow', ObjectCollection: { Objects: [
    { $ID: 's', $Type: 'Microflows$StartEvent' }, { $ID: 'd', $Type: 'Microflows$ExclusiveSplit', Caption: 'Ready?' }] },
    Flows: [{ $ID: 'f', $Type: 'Microflows$SequenceFlow', OriginPointer: 's', DestinationPointer: 'd', CaseValues: [] }] });
  assert.ok(steps.some((s) => s.title.includes('Ready?')));
});

test('the domain model text names what an entity extends', () => {
  assert.match(domainText({ Entities: [{ $ID: 'e', Name: 'Player', MaybeGeneralization: { $Type: 'DomainModels$Generalization', Generalization: 'System.User' } }] }), /entity Player extends System\.User/);
});

test('each front end keeps the device under its own key, with its own default', () => {
  assert.equal(savedDevice(), 'phone');
  setDevicePrefs({ key: 'x', fallback: 'desktop' });
  assert.equal(savedDevice(), 'desktop');
});

test('a document only saved again is told from one that changed; one that cannot be read stays listed', async () => {
  const a = { $ID: '1', $Type: 'T', Name: 'A', Items: [], Text: 'x\r\ny' }, b = { Text: 'x\ny', Name: 'A', $Type: 'T', $ID: '2' };
  assert.equal(sameContent(a, b), true);
  assert.equal(sameContent(a, { ...b, Name: 'B' }), false);
  assert.equal(sameContent(null, null), false, 'two unreadable sides are not the same');
  const docs = [{ status: 'M', qn: 'same' }, { status: 'M', qn: 'other' }, { status: 'M', qn: 'broken' }, { status: 'A', qn: 'new' }];
  const { changed, resaved } = await splitResaved(docs, (d) => { if (d.qn === 'broken') throw new Error('x'); return d.qn !== 'other'; });
  assert.deepEqual([changed.map((d) => d.qn), resaved.map((d) => d.qn)], [['other', 'broken', 'new'], ['same']]);
});

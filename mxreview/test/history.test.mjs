// A document's history (mxreview history): the versions of a document in the test app, found by
// any of its names, a deleted one, an uncommitted re-save, the answers the page asks for, and the
// page itself in a browser (where Playwright is installed).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import '../src/gen/quiet.mjs';
import { openHistory } from '../src/gen/history.mjs';
import { decodeUnit } from '../../core/bson.mjs';
import { startServer } from '../src/server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-history-'));
const repo = path.join(tmp, 'testapp');
execFileSync('git', ['clone', '-q', path.join(here, 'fixtures', 'testapp.bundle'), repo]);
execFileSync('git', ['-C', repo, 'checkout', '-q', '-b', 'feature', 'origin/feature']);
const opened = [];
const open = async (o) => { const h = await openHistory({ repo, ...o }); opened.push(h); return h; };
after(() => { for (const h of opened) h.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// A minimal BSON writer, enough to store a unit again with its fields in another order: what Studio
// Pro or mxcli saving it again may do without changing it.
function bson(o) {
  const parts = [];
  for (const [k, v] of Object.entries(o)) {
    const key = Buffer.from(k + '\0');
    if (v === null || v === undefined) parts.push(Buffer.from([0x0a]), key);
    else if (typeof v === 'string') { const s = Buffer.from(v + '\0'); const n = Buffer.alloc(4); n.writeInt32LE(s.length); parts.push(Buffer.from([0x02]), key, n, s); }
    else if (typeof v === 'boolean') parts.push(Buffer.from([0x08]), key, Buffer.from([v ? 1 : 0]));
    else if (typeof v === 'number') { const b = Buffer.alloc(8); b.writeDoubleLE(v); parts.push(Buffer.from([0x01]), key, b); }
    else if (Array.isArray(v)) parts.push(Buffer.from([0x04]), key, bson(Object.fromEntries(v.map((x, i) => [String(i), x]))));
    else parts.push(Buffer.from([0x03]), key, bson(v));
  }
  const body = Buffer.concat(parts);
  const len = Buffer.alloc(4); len.writeInt32LE(body.length + 5);
  return Buffer.concat([len, body, Buffer.from([0])]);
}
const reversed = (v) => (Array.isArray(v) ? v.map(reversed) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)])) : v);

test('every commit that changed a document, oldest first, with its message', async () => {
  const h = await open({ doc: 'MyFirstModule.MyFirstLogic', head: 'feature' });
  const v = h.history.versions;
  assert.deepEqual(v.map((x) => [x.status, x.subject]), [['A', 'Base model'], ['M', 'Feature: review test changes']]);
  assert.equal(h.history.doc.kind, 'microflow');
  assert.match(v[1].sha, /^[0-9a-f]{40}$/);
  assert.ok(v[1].author && v[1].at);
  // the page's answers: the document at a version, and nothing for a version not in the history
  const at = await h.answer(`/api/unitat?path=${encodeURIComponent(h.unit.path)}&side=${v[0].rev}`);
  assert.equal(at.doc.Name, 'MyFirstLogic');
  assert.equal(await h.answer('/api/unitat?path=x&side=0000000'), undefined);
  assert.equal((await h.answer('/api/history')).versions.length, 2);
});

test('a document is found by its module (domain model), its .mxunit path or its id; a wrong name lists close ones', async () => {
  const dm = await open({ doc: 'MyFirstModule', head: 'feature' });
  assert.equal(dm.history.doc.kind, 'domainmodel');
  const byPath = await open({ doc: dm.unit.path, head: 'feature' });
  assert.equal(byPath.unit.id, dm.unit.id);
  const byId = await open({ doc: dm.unit.id.toUpperCase(), head: 'feature' });
  assert.equal(byId.unit.id, dm.unit.id);
  const lower = await open({ doc: 'myfirstmodule.myfirstlogic', head: 'feature' });
  assert.equal(lower.unit.qn, 'MyFirstModule.MyFirstLogic');
  await assert.rejects(open({ doc: 'MyFirstModule.FirstLogic', head: 'feature' }), /no document MyFirstModule\.FirstLogic.*Did you mean: .*MyFirstModule\.MyFirstLogic/);
});

test('a deleted document: its history up to the commit that deleted it', async () => {
  const h = await open({ doc: 'MyFirstModule.ZzMxcliProbe_Trivial', head: 'feature' });
  assert.equal(h.history.doc.deleted, true);
  assert.deepEqual(h.history.versions.map((x) => x.status), ['A', 'D']);
  assert.equal(h.history.versions[1].deleted, true);
});

test('uncommitted changes are the newest version; a re-save with no change to the content is marked', async () => {
  const h0 = await open({ doc: 'MyFirstModule.MyFirstLogic' });
  assert.equal(h0.history.versions.length, 2, 'nothing uncommitted yet');
  const file = path.join(repo, h0.unit.path);
  const before = fs.readFileSync(file);
  fs.writeFileSync(file, bson(reversed(decodeUnit(before))));
  try {
    const h = await open({ doc: 'MyFirstModule.MyFirstLogic' });
    const last = h.history.versions.at(-1);
    assert.equal(h.history.versions.length, 3);
    assert.equal(last.worktree, true);
    assert.equal(last.rev, 'worktree');
    assert.equal(last.resaved, true, 'the same content, its fields in another order');
    const at = await h.answer(`/api/unitat?path=${encodeURIComponent(h.unit.path)}&side=worktree`);
    assert.equal(at.doc.Name, 'MyFirstLogic');
  } finally { fs.writeFileSync(file, before); }
});

test('mxreview serve: a program asks for a history or a review and gets its address', async () => {
  const srv = await startServer({ repo, reviewOptions: { theme: false } });
  try {
    const ask = (what, body, headers = {}) => fetch(srv.url + 'open/' + what, { method: 'POST', body: JSON.stringify(body), headers }).then(async (r) => ({ status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }));
    const h = await ask('history', { doc: 'MyFirstModule.MyFirstLogic', at: 'feature' });
    assert.match(h.body.url, /\/h\/[0-9a-f]+\/$/);
    const page = await fetch(h.body.url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Loading the history/);
    assert.equal((await (await fetch(h.body.url + 'api/history')).json()).versions.length, 2);
    const r = await ask('review', { base: 'main', head: 'feature' });
    assert.match(r.body.url, /\/r\/[0-9a-f]+\/$/);
    // both sides the same commit (the merge base of feature and main is main): nothing changed
    const same = await ask('review', { base: 'feature', head: 'main' });
    assert.equal((await (await fetch(same.body.url + 'api/review')).json()).docs.length, 0);
    const bad = await ask('history', { doc: 'Nope.Nothing' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /no document Nope\.Nothing/);
    // in the background: the address at once, its progress, then the history (or the error)
    const progressOf = async (url) => {
      for (;;) {
        const p = await (await fetch(url + 'api/progress')).json();
        if (p.ready || p.error) return p;
        assert.ok(['start', 'model', 'commits', 'versions', 'changes', 'compare'].includes(p.step), `a known step: ${p.step}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    const bg = await ask('history', { doc: 'MyFirstModule.MyFirstLogic', at: 'feature', background: true });
    assert.match(bg.body.url, /\/h\/[0-9a-f]+\/$/);
    assert.match(await (await fetch(bg.body.url)).text(), /"progress":"api\/progress"/, 'the page is told to show the progress');
    assert.deepEqual(await progressOf(bg.body.url), { ready: true });
    assert.equal((await (await fetch(bg.body.url + 'api/history')).json()).versions.length, 2);
    const bgBad = await ask('history', { doc: 'Nope.Nothing', background: true });
    assert.equal(bgBad.status, 200);
    assert.match((await progressOf(bgBad.body.url)).error, /no document Nope\.Nothing/);
    assert.equal((await fetch(bgBad.body.url + 'api/history')).status, 400);
    // by its name alone, as Studio Pro names the open document (a JavaScript action)
    const named = await ask('history', { doc: 'MyFirstLogic', at: 'feature' });
    assert.equal((await (await fetch(named.body.url + 'api/history')).json()).doc.qn, 'MyFirstModule.MyFirstLogic');
    // the uncommitted changes, in the background: the address at once, its progress, then the review
    const rbg = await ask('review', { base: 'HEAD', background: true });
    assert.match(rbg.body.url, /\/r\/[0-9a-f]+\/$/);
    assert.match(await (await fetch(rbg.body.url)).text(), /"progress":"api\/progress"/, 'the page is told to show the progress');
    assert.deepEqual(await progressOf(rbg.body.url), { ready: true });
    assert.equal((await (await fetch(rbg.body.url + 'api/review')).json()).worktree, true);
    assert.doesNotMatch(await (await fetch(rbg.body.url)).text(), /"progress":"api\/progress"/, 'once read, no progress');
    const rbgBad = await ask('review', { base: 'nope', background: true });
    assert.ok((await progressOf(rbgBad.body.url)).error);
    assert.equal((await fetch(rbgBad.body.url + 'api/review')).status, 400);
    // the picker, on this app
    assert.equal((await ask('picker', {})).body.url, srv.url);
    // a web page cannot ask
    assert.equal((await ask('history', { doc: 'MyFirstModule' }, { Origin: 'http://example.com' })).status, 403);
  } finally { srv.close(); }
});

// ---- the page, in a browser
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* not installed */ }

test('the history page: a stop per version, each commit with what it changed', { skip: chromium ? false : 'Playwright is not installed' }, async () => {
  const srv = await startServer({ repo, reviewOptions: { theme: false } });
  const browser = await chromium.launch();
  try {
    const url = await srv.openHistory({ doc: 'MyFirstModule', head: 'feature' });
    const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    await page.locator('.hs-dot').first().waitFor();
    const drawn = () => page.locator('#view:not(:has(.loading:text("Drawing…")))').waitFor();
    assert.equal(await page.locator('.hs-dot').count(), 2);
    assert.match(await page.locator('.hs-commit .cm-h').textContent(), /Feature: review test changes/, 'the newest version is selected');
    await drawn();
    await page.locator('#view .vis svg').first().waitFor();
    assert.match(await page.locator('.hs-cmp .cnt').textContent(), /[+−~]\d/, 'what the commit changed, counted');
    await page.locator('.seg-top button', { hasText: 'Text' }).click();
    await page.locator('#view .ld').first().waitFor();
    // the oldest version: it created the document; the tab stays Text
    await page.keyboard.press('ArrowLeft');
    await page.locator('.hs-commit .cm-h', { hasText: 'Base model' }).waitFor();
    await drawn();
    assert.match(await page.locator('.hs-cmp').textContent(), /created the document/);
    assert.equal(await page.locator('.seg-top button[aria-selected="true"]').textContent(), 'Text');
    assert.match(page.url(), /#[0-9a-f]{40}$/, 'the address names the version');
    // the newest compared with the oldest, picked in the list
    await page.keyboard.press('End');
    await page.selectOption('#base', { index: 1 });
    await page.locator('.hs-dot.base').waitFor();
    await drawn();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); srv.close(); }
});

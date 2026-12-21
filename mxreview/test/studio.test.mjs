// Studio Pro showing MxReview's pages (mxreview serve, started by the extension): a page asks for a
// tab of its own or a document's editor through the server's host route, which hands the extension
// one request each. The pages' buttons are checked in Chromium where Playwright is installed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import '../src/gen/quiet.mjs';
import { startServer } from '../src/server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-studio-'));
const repo = path.join(tmp, 'app');
execFileSync('git', ['clone', '-q', path.join(here, 'fixtures', 'testapp.bundle'), repo]);
execFileSync('git', ['-C', repo, 'branch', '-q', 'feature', 'origin/feature']);
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* not installed */ }

const asked = [];
let srv, plain, reviewUrl, id;
const post = (base, route, body) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, body: await r.json() }));
before(async () => {
  srv = await startServer({ repo, reviewOptions: { theme: false }, host: (m) => asked.push(m) });
  plain = await startServer({ repo, reviewOptions: { theme: false } });
  reviewUrl = (await post(srv.url, 'open/review', { base: 'main', head: 'feature' })).body.url;
  id = /\/r\/([0-9a-f]+)\//.exec(reviewUrl)[1];
});
after(() => { srv?.close(); plain?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('a page asks for a tab of its own: the extension is handed its title and address', async () => {
  asked.length = 0;
  const path_ = 'mprcontents/ab/cd/x.mxunit';
  assert.deepEqual(await post(srv.url, 'host', { open: 'doc', review: id, path: path_, title: 'MyFirstModule.X', theme: 'dark' }), { status: 200, body: { ok: true } });
  assert.deepEqual(asked, [{ open: { title: 'MyFirstModule.X', url: `${srv.url}r/${id}/?theme=dark#doc=${encodeURIComponent(path_)}` } }]);
  // a history opens at once, its page showing how far it has come
  await post(srv.url, 'host', { open: 'history', doc: 'MyFirstModule.MyFirstLogic', title: 'MyFirstModule.MyFirstLogic' });
  assert.equal(asked[1].open.title, 'History: MyFirstModule.MyFirstLogic');
  assert.match(asked[1].open.url, new RegExp(`^${srv.url}h/[0-9a-f]+/$`));
  await post(srv.url, 'host', { open: 'picker', theme: 'light' });
  assert.deepEqual(asked[2], { open: { title: 'Compare commits', url: `${srv.url}?theme=light` } });
});

test('a document opens in its editor by its unit id: from its file, or looked up by name', async () => {
  asked.length = 0;
  const uuid = '0a1b2c3d-1111-2222-3333-444455556666';
  await post(srv.url, 'host', { edit: { path: `mprcontents/0a/1b/${uuid}.mxunit`, qn: 'M.Doc' } });
  assert.deepEqual(asked[0], { edit: { id: uuid, name: 'M.Doc' } });
  await post(srv.url, 'host', { edit: { qn: 'MyFirstModule.MyFirstLogic', review: id } });
  assert.match(asked[1].edit.id, /^[0-9a-f-]{36}$/);
  assert.equal((await post(srv.url, 'host', { edit: { qn: 'Nope.Nothing', review: id } })).body.error, 'Nope.Nothing is not a document of this app');
});

test('only this server\'s own pages, and only for a program that listens', async () => {
  assert.equal((await post(srv.url, 'host', { open: 'doc', review: 'ffff', path: 'x' })).status, 400);
  assert.equal((await post(srv.url, 'host', { open: 'https://example.com/' })).body.error, 'nothing to open');
  assert.equal((await post(plain.url, 'host', { open: 'picker' })).status, 404);
});

test('in Studio Pro, a card opens in a tab of its own, and that tab shows only it', { skip: chromium ? false : 'Playwright is not installed' }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(reviewUrl);
    await page.waitForSelector('.doc');
    const n = await page.locator('.doc').count();
    asked.length = 0;
    const logic = page.locator('.doc', { has: page.locator('button.h b', { hasText: 'MyFirstLogic' }) });
    await logic.locator('.optab').click();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await logic.locator('button.h').getAttribute('aria-expanded'), 'false', 'the card itself stays closed');
    assert.equal(asked.length, 1);
    assert.equal(asked[0].open.title, 'MyFirstModule.MyFirstLogic');
    // the card's own buttons
    await logic.locator('button.h').click();
    await logic.locator('.tools').waitFor();
    assert.deepEqual(await logic.locator('.tools button').allTextContents(), ['⚑ Flag this document', 'Open in Studio Pro', 'History', 'Open in new tab']);
    await logic.locator('.tools button', { hasText: 'Open in Studio Pro' }).click();
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(asked.at(-1).edit, 'the editor is asked for');
    // the tab of its own (a new web view in Studio Pro): the one card, open, and no list
    await page.goto('about:blank');
    await page.goto(asked[0].open.url);
    await page.waitForSelector('.doc .body');
    assert.equal(await page.locator('.doc').count(), 1);
    assert.match(await page.locator('.hd b').textContent(), /MyFirstLogic$/);
    assert.equal(await page.locator('.tools button', { hasText: 'Open in new tab' }).count(), 0);
    assert.ok(n > 1);
    // outside Studio Pro: none of it
    const free = await (await fetch(plain.url + 'open/review', { method: 'POST', body: JSON.stringify({ base: 'main', head: 'feature' }) })).json();
    await page.goto(free.url);
    await page.waitForSelector('.doc');
    assert.equal(await page.locator('.optab').count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

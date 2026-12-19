// "Flag this": a review on this machine writes a flag the web IDE can read; a saved file cannot.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import '../src/gen/quiet.mjs';
import { startServer } from '../src/server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-flag-'));
const repo = path.join(tmp, 'app');
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
execFileSync('git', ['clone', '-q', path.join(here, 'fixtures', 'testapp.bundle'), repo]);
git('branch', '-q', 'feature', 'origin/feature');
const srv = await startServer({ repo, reviewOptions: { theme: false } });
after(() => { srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const dir = path.join(repo, 'docs', 'flags');
const flags = () => (fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))) : []);

test('a flag from a review: on a document of that review only, in the shape the IDE reads', async () => {
  const url = await srv.open({ base: 'main', head: 'feature' });
  const { docs, parent, hash } = await (await fetch(url + 'api/review')).json();
  const d = docs.find((x) => x.qn === 'MyFirstModule.MyFirstLogic');
  const send = (body, headers = {}) => fetch(url + 'flag', { method: 'POST', body: JSON.stringify(body), headers });
  assert.equal((await send({ path: '../../x', kind: 'bug', note: 'x' })).status, 400);
  assert.equal((await send({ path: d.path, kind: 'bug', note: ' ' })).status, 400, 'a note is needed');
  assert.equal((await send({ path: d.path, kind: 'nonsense', note: 'x' })).status, 400);
  assert.equal((await send({ path: d.path, kind: 'bug', note: 'x' }, { Origin: 'http://example.com' })).status, 403);
  assert.deepEqual(flags(), [], 'nothing written for any of them');
  const r = await send({ path: d.path, kind: 'bug', note: 'It is wrong', element: { kind: 'activity', id: 'abc', label: 'Step', extra: '<b>' }, snapshot: 'was' });
  const { id } = await r.json();
  const [f] = flags();
  assert.deepEqual([f.id, f.status, f.note, f.snapshot], [id, 'open', 'It is wrong', 'was']);
  assert.deepEqual(f.anchor, { doc: { type: 'microflow', qn: d.qn, module: 'MyFirstModule' }, element: { kind: 'activity', id: 'abc', label: 'Step' } });
  assert.deepEqual(f.context, { from: 'review', before: parent.slice(0, 12), after: hash.slice(0, 12) });
  // the IDE's own flags command reads it
  const shown = execFileSync(process.execPath, [path.join(here, '..', '..', 'bin', 'mendix-web-ide-flags.mjs'), 'show', id], { cwd: repo, encoding: 'utf8' });
  assert.match(shown, /MyFirstModule\.MyFirstLogic › activity Step/);
  fs.rmSync(dir, { recursive: true });
});

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* not installed */ }
test('in the page: a document, a step and an entity are flagged; a saved file has no such button', { skip: chromium ? false : 'Playwright is not installed' }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const url = await srv.open({ base: 'main', head: 'feature' });
    await page.goto(url);
    const open = async (name) => {
      const c = page.locator('.doc', { has: page.locator('button.h b', { hasText: new RegExp(`^(\\w+\\.)?${name}$`) }) });
      await c.locator('button.h').click();
      await c.locator('.body:not(:has(.loading:text("Drawing…")))').waitFor();
      return c;
    };
    const raise = async (note) => {
      await page.locator('#sheet textarea').fill(note);
      await page.keyboard.press('Escape');
      assert.ok(await page.locator('#sheet textarea').isVisible(), 'Escape does not drop a note being written');
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
      await page.locator('#sheet button', { hasText: 'Raise flag' }).click();
      await page.locator('#sheet h2', { hasText: 'Flag raised' }).waitFor();
      await page.locator('#sheet button', { hasText: 'Close' }).click();
      return flags().find((f) => f.note === note);
    };
    const flow = await open('MyFirstLogic');
    await flow.locator('button', { hasText: 'Flag this document' }).click();
    const whole = await raise('the whole flow');
    assert.equal(whole.anchor.element, null);
    assert.match(whole.snapshot, /^microflow MyFirstLogic/);
    await flow.locator('.seg-top button', { hasText: 'Steps' }).click();
    await flow.locator('.steps .step').first().click();
    await page.locator('#sheet button', { hasText: 'Flag this' }).click();
    const step = await raise('this step');
    assert.equal(step.anchor.element.kind, 'activity');
    assert.match(step.anchor.element.id, /^[0-9a-f-]{36}$/);
    const dm = await open('MyFirstModule');
    await dm.locator('.vis :is(.v-add, .v-chg, .v-del)[data-vid]').first().click();
    await page.locator('#sheet button', { hasText: 'Flag this' }).click();
    const entity = await raise('this entity');
    assert.equal(entity.anchor.doc.type, 'domainmodel');
    assert.equal(entity.anchor.element.kind, 'entity');
    assert.ok(entity.snapshot);
    // saved as a file: the same review, nothing to write with
    const file = path.join(tmp, 'saved.html');
    fs.writeFileSync(file, await (await fetch(url + 'save')).text());
    await page.goto(pathToFileURL(file).href);
    const saved = await open('MyFirstLogic');
    await saved.locator('.seg-top button', { hasText: 'Steps' }).click();
    await saved.locator('.steps .step').first().click();
    await page.locator('#sheet .panel').waitFor();
    assert.equal(await page.locator('button', { hasText: 'Flag this' }).count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

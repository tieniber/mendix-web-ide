// The phone IDE (public/m) in a real browser, on the test app: it is the other page that uses the
// shared review (shared/review/), so it is checked here, where CI has Playwright. Skipped without it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* not installed */ }
const skip = chromium ? false : 'Playwright is not installed';

let browser, page, server, repo, url;
const errors = [];
before(async () => {
  if (skip) return;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxide-phone-'));
  repo = path.join(tmp, 'testapp');
  execFileSync('git', ['clone', '-q', '-b', 'feature', path.join(here, 'fixtures', 'testapp.bundle'), repo]);
  // port 0 is not taken from the command line: start() gives it
  const root = path.join(here, '..', '..');
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e',
    `process.argv[1] = ''; process.argv.push(${JSON.stringify(repo)});
     const { start } = await import(${JSON.stringify(new URL('../../server.mjs', import.meta.url).href)});
     const s = await start({ port: 0, autoCapture: false }); console.log('PORT ' + s.address().port);`], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise((resolve, reject) => {
    let out = '';
    server.stdout.on('data', (d) => { out += d; const m = /PORT (\d+)/.exec(out); if (m) resolve(m[1]); });
    server.on('exit', (c) => reject(new Error(`the IDE stopped (${c}): ${out}`)));
  });
  url = `http://127.0.0.1:${port}`;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', (e) => errors.push(e.message));
  const [last] = await (await fetch(`${url}/api/m/commits`)).json();
  await page.goto(`${url}/m/#/review/${last.hash}`);
  await page.waitForSelector('.doc');
});
after(async () => { await browser?.close(); server?.kill(); });

const card = (name) => page.locator('.doc', { has: page.locator('button.h b', { hasText: new RegExp(`^(\\w+\\.)?${name}$`) }) });
async function open(name) {
  const c = card(name);
  if ((await c.locator('button.h').getAttribute('aria-expanded')) !== 'true') await c.locator('button.h').click();
  await c.locator('.body .tools').waitFor();
  return c;
}
const flags = () => (fs.existsSync(path.join(repo, 'docs', 'flags')) ? fs.readdirSync(path.join(repo, 'docs', 'flags')).filter((f) => /^F-.*\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(repo, 'docs', 'flags', f), 'utf8'))) : []);

test('a commit\'s documents open on the view a phone reads best', { skip }, async () => {
  assert.equal(await page.locator('.doc').count(), 7);
  const on = async (name) => (await open(name)).locator('.seg-top button[aria-selected="true"]').textContent();
  assert.equal(await on('ACT_LoopCopy'), 'Steps');
  assert.equal(await on('Home_Web'), 'Preview');
  assert.equal(await on('MyFirstModule'), 'Picture');
  assert.match(await card('ACT_LoopCopy').locator('.cnt').textContent(), /\+6/);
});

test('a picture fits the width it is shown at', { skip }, async () => {
  const c = await open('ZzMxcliProbe_Trivial');
  await c.locator('.seg-top button', { hasText: 'Picture' }).click();
  await c.locator('.vis-stage svg').waitFor();
  await page.waitForTimeout(200);
  const [svg, stage] = await c.locator('.vis-stage').evaluate((s) => [s.querySelector('svg').getBoundingClientRect().width, s.clientWidth]);
  assert.ok(svg > stage * 0.9 && svg <= stage, `${svg} px in ${stage}`);
});

test('a step opens its sheet, and its flag is anchored to the step and the commit', { skip }, async () => {
  const c = await open('ACT_LoopCopy');
  await c.locator('.step', { hasText: 'For each' }).click();
  assert.equal(await page.locator('#sheet .row .btn').first().textContent(), '? Ask');
  await page.locator('#sheet .btn.primary').click();
  await page.locator('#sheet .btn.primary').click(); // no note yet
  assert.equal(await page.locator('#fe').textContent(), 'Write a note first.');
  await page.fill('#fn', 'Skip the inactive users');
  await page.locator('#sheet .scrim').click({ position: { x: 5, y: 5 } });
  assert.equal(await page.inputValue('#fn'), 'Skip the inactive users', 'a tap beside the sheet keeps the note');
  await page.locator('#sheet .btn.primary').click();
  await page.locator('#sheet').waitFor({ state: 'hidden' });
  const [f] = flags();
  assert.equal(f.note, 'Skip the inactive users');
  assert.equal(f.anchor.doc.qn, 'MyFirstModule.ACT_LoopCopy');
  assert.equal(f.anchor.element.kind, 'activity');
  assert.match(f.snapshot, /For each/);
  assert.equal(f.context.from, 'review');
});

test('the text of a change has every stored property one tap away', { skip }, async () => {
  const c = await open('Home_Web');
  await c.locator('.seg-top button', { hasText: 'Text' }).click();
  await c.locator('.ld .a').first().waitFor();
  assert.match(await c.locator('.ld').first().textContent(), /Welcome to the review test/);
  assert.equal(await c.locator('details.stored').count(), 1);
});

test('a document\'s steps show in Browse, with the open flag on its step', { skip }, async () => {
  await page.goto(`${url}/m/#/doc/microflow/MyFirstModule.ACT_LoopCopy`);
  await page.locator('.step .fl').waitFor();
  await page.locator('.step', { has: page.locator('.fl') }).click();
  assert.match(await page.locator('#sheet a.card').textContent(), /Skip the inactive users/);
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#sheet').isHidden());
});

test('a flag on no document, from the Inbox', { skip }, async () => {
  await page.goto(`${url}/m/#/inbox`);
  await page.locator('[aria-label="New flag"]').click();
  await page.fill('#nf-doc', 'No.Such');
  await page.fill('#fn', 'Everything should be bigger');
  await page.locator('#sheet .btn.primary').click();
  assert.match(await page.locator('#fe').textContent(), /No document called No\.Such/);
  await page.fill('#nf-doc', '');
  await page.locator('#sheet .btn.primary').click();
  await page.waitForURL(/#\/flag\/F-/);
  assert.equal(flags().find((f) => /bigger/.test(f.note)).anchor.doc.type, 'project');
  assert.deepEqual(errors, []);
});

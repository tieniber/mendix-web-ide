// The review page in a real browser: a review of the test app (main...feature) opened in Chromium
// and used the way a reviewer does. Needs Playwright with its Chromium; skipped where there is
// none (CI installs it).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* not installed */ }
const skip = chromium ? false : 'Playwright is not installed';

let browser, page, errors = [], file;
before(async () => {
  if (skip) return;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mxreview-ui-'));
  const repo = path.join(tmp, 'testapp');
  execFileSync('git', ['clone', '-q', path.join(here, 'fixtures', 'testapp.bundle'), repo]);
  execFileSync('git', ['-C', repo, 'branch', '-q', 'feature', 'origin/feature']);
  file = path.join(tmp, 'review.html');
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(here, '..', 'src', 'gen', 'generate.mjs'),
    '--repo', repo, '--base', 'main', '--head', 'feature', '--out', file, '--no-theme'], { stdio: 'pipe' });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('file://' + file);
  await page.waitForSelector('.doc');
});
after(async () => { await browser?.close(); });

// the card of a document, by the name it shows
const card = (name) => page.locator('.doc', { has: page.locator('button.h b', { hasText: new RegExp(`^(\\w+\\.)?${name.replace(/[.]/g, "\\.")}$`) }) });
async function open(name) {
  const c = card(name);
  if ((await c.locator('button.h').getAttribute('aria-expanded')) !== 'true') await c.locator('button.h').click();
  await c.locator('.body:not(:has(.loading:text("Drawing…")))').waitFor();
  return c;
}
const tab = (c, label) => c.locator('.seg-top button', { hasText: label });
const selected = (c) => c.locator('.seg-top button[aria-selected="true"]').textContent();

test('lists every changed document and file, with no errors', { skip }, async () => {
  assert.equal(await page.locator('.doc').count(), 7);
  assert.match(await page.locator('.seencnt').textContent(), /^0\/7 seen$/);
  assert.deepEqual(errors, []);
});

test('the domain model opens on its picture, with counts', { skip }, async () => {
  const c = await open('MyFirstModule');
  assert.equal(await selected(c), 'Picture');
  await c.locator('.vis svg').first().waitFor();
  assert.match(await c.locator('.cnt').textContent(), /[+−~]\d/);
});

test('a page has Preview, Structure and Text, and they agree on the counts', { skip }, async () => {
  const c = await open('Home_Web');
  assert.equal(await selected(c), 'Preview');
  const preview = await c.locator('.cnt').textContent();
  await tab(c, 'Structure').click();
  await c.locator('.vis').waitFor();
  assert.equal(await selected(c), 'Structure');
  assert.equal(await c.locator('.cnt').textContent(), preview, 'the Preview and Structure count the same widgets');
  await tab(c, 'Text').click();
  await c.locator('.ld').first().waitFor();
  assert.ok(await c.locator('.ld .a, .ld .d').count(), 'the text shows changed lines');
  assert.doesNotMatch(await c.locator('.ld').first().textContent(), /"\$Type"/, 'readable text without mxcli, not stored JSON');
  assert.equal(await c.locator('details.stored').count(), 1, 'with every stored property that differs behind it');
});

test('a flow shows its steps; a step opens its sheet', { skip }, async () => {
  const c = await open('MyFirstLogic');
  await tab(c, 'Steps').click();
  await c.locator('.steps .step').first().waitFor();
  for (const m of ['Before', 'After', 'Changes']) {
    await c.locator('.seg:not(.seg-top) button', { hasText: m }).click();
    await c.locator(`.seg:not(.seg-top) button[aria-selected="true"]:text("${m}")`).waitFor();
  }
  await c.locator('.steps .step').first().click();
  assert.equal(await page.locator('#sheet').isHidden(), false);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#sheet').isHidden(), true);
});

test('find narrows the list; Escape clears it', { skip }, async () => {
  await page.fill('#find', 'logic');
  assert.equal(await page.locator('.doc:visible').count(), 1);
  assert.equal(await page.locator('#findn').textContent(), '1 of 7');
  await page.focus('#find');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.doc:visible').count(), 7);
});

test('a click redraws only its own card: other pictures stay, the handler table stays small', { skip }, async () => {
  const dm = await open('MyFirstModule');
  await dm.evaluate((el) => { el.dataset.kept = 'yes'; });
  const readme = card('README.md');
  for (let k = 0; k < 60; k++) await readme.locator('button.h').click();
  assert.equal(await page.locator('.doc[data-kept="yes"] .vis svg').count() > 0, true, 'the domain model card and its picture were not drawn again');
  const handlers = await page.evaluate(() => globalThis.mxreviewDebug.handlers());
  assert.ok(handlers < 500, `${handlers} click handlers registered`);
});

test('a seen mark closes the card and counts', { skip }, async () => {
  const c = await open('ACT_LoopCopy');
  await c.locator('.seenbox input').check();
  assert.match(await page.locator('.seencnt').textContent(), /^1\/7 seen$/);
  assert.equal(await card('ACT_LoopCopy').locator('.body').count(), 0);
  assert.deepEqual(errors, []);
});
